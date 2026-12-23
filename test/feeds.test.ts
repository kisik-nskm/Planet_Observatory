import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { OsmFeed } from '../src/feeds/osm.ts';
import { QuakeFeed } from '../src/feeds/quake.ts';
import { SondeFeed } from '../src/feeds/sonde.ts';
import { WikiFeed } from '../src/feeds/wiki.ts';
import { PacketReader, packet } from '../src/mqtt.ts';

// 提供元には接続しない。応答も接続も、下の模擬のものに置き換える。

const START = Date.parse('2026-12-24T00:00:00Z');
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const settle = async (): Promise<void> => { for (let i = 0; i < 12; i += 1) await turn(); };
/** 展開は別のスレッドで行われるため、終わるまで待つ。 */
const until = async (done: () => boolean): Promise<void> => { for (let i = 0; i < 20_000 && !done(); i += 1) await turn(); };
const advance = async (ms: number): Promise<void> => { mock.timers.tick(ms); await settle(); };

type Reply = () => Response | Promise<Response>;
let replies: Record<string, Reply>;
let asked: string[];
const answer = (body: unknown, status = 200, headers?: HeadersInit): Reply => () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readonly sent: { type: number; text: string }[] = [];
  readyState = 0;
  binaryType = '';
  constructor() { super(); FakeSocket.all.push(this); }
  send(bytes: Uint8Array): void {
    for (const { type, payload } of new PacketReader().push(bytes)) this.sent.push({ type, text: new TextDecoder().decode(payload) });
  }
  close(): void { this.readyState = 3; }
  accept(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
    this.receive(packet(0x20, new Uint8Array([0, 0])));
  }
  receive(bytes: Uint8Array<ArrayBuffer>): void { this.dispatchEvent(new MessageEvent('message', { data: bytes.buffer })); }
  publish(topic: string, body: unknown): void {
    const name = new TextEncoder().encode(topic);
    this.receive(packet(0x30, new Uint8Array([0, name.length]), name, new TextEncoder().encode(JSON.stringify(body))));
  }
  drop(): void { this.readyState = 3; this.dispatchEvent(new Event('close')); }
}

class FakeSource extends EventTarget {
  static all: FakeSource[] = [];
  closed = false;
  constructor() { super(); FakeSource.all.push(this); }
  close(): void { this.closed = true; }
  emit(data: unknown): void { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })); }
}

const real = { WebSocket: globalThis.WebSocket, EventSource: globalThis.EventSource };
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  mock.method(Math, 'random', () => 0);
  replies = {};
  asked = [];
  FakeSocket.all = [];
  FakeSource.all = [];
  mock.method(globalThis, 'fetch', async (url: string) => {
    asked.push(url);
    const key = Object.keys(replies).find((each) => url.includes(each));
    if (!key) throw new TypeError('fetch failed');
    return replies[key]();
  });
  Object.assign(globalThis, { WebSocket: FakeSocket, EventSource: FakeSource });
});
afterEach(() => { mock.timers.reset(); mock.restoreAll(); Object.assign(globalThis, real); });

const quakes = (...ids: string[]) => ({
  metadata: { generated: Date.now() },
  features: ids.map((id) => ({ id, properties: { mag: 3, place: 'x', time: Date.now(), url: 'https://earthquake.usgs.gov/', type: 'earthquake' }, geometry: { coordinates: [1, 2, 3] } })),
});

test('地震：初めの取得に失敗し、503 の後に回復する', async () => {
  const feed = new QuakeFeed(() => {});
  feed.start();
  assert.equal(feed.state(Date.now()).phase, 'loading');
  await advance(0);
  assert.equal(feed.state(Date.now()).phase, 'error');
  replies.all_hour = answer(quakes('a'));
  feed.retry();
  await advance(0);
  assert.equal(feed.state(Date.now()).phase, 'ok');

  replies.all_hour = answer('', 503);
  await advance(60_000);
  const broken = feed.state(Date.now());
  assert.deepEqual([broken.phase, broken.waiting, broken.items.length, broken.receivedAt], ['error', true, 1, START], '前の値と、取得した時刻を残す');

  replies.all_hour = answer(quakes('b'));
  await advance(60_000);
  assert.deepEqual([feed.state(Date.now()).phase, feed.state(Date.now()).items.map(({ id }) => id)], ['ok', ['b']]);
  feed.stop();
});

test('地震：止めている間は取得せず、始め直した直後に「遅れ」と示さない', async () => {
  replies.all_hour = answer(quakes('a'));
  const feed = new QuakeFeed(() => {});
  feed.start();
  await advance(0);
  feed.stop();
  await advance(600_000);
  assert.equal(asked.length, 1);
  feed.start();
  assert.equal(feed.state(Date.now()).phase, 'ok');
  await advance(0);
  assert.equal(asked.length, 2);
  feed.stop();
});

const osmFile = (id: number): Reply => () => new Response(gzipSync(`<changeset id="${id}" created_at="${new Date().toISOString()}" num_changes="1" min_lat="1" max_lat="1" min_lon="1" max_lon="1"/>`));

test('OpenStreetMap：新しい差分だけを取得し、増えないときは「遅れ」と示す', async () => {
  replies['state.yaml'] = answer('sequence: 100');
  replies['000/000/100.osm.gz'] = osmFile(1);
  const feed = new OsmFeed(() => {}, () => '日本');
  feed.start();
  await advance(0);
  await until(() => feed.state(Date.now()).items.length === 1);
  await settle();
  await advance(60_000);
  assert.equal(asked.filter((url) => url.endsWith('.gz')).length, 1, '同じ差分をもう一度取得しない');
  await advance(60_000);
  assert.equal(feed.state(Date.now()).phase, 'ok');
  await advance(16_000);
  assert.equal(feed.state(Date.now()).phase, 'late');

  replies['state.yaml'] = answer('sequence: 120');
  for (let n = 116; n <= 120; n += 1) replies[`000/000/${n}.osm.gz`] = osmFile(n);
  await advance(60_000);
  await until(() => feed.state(Date.now()).items.length === 6);
  assert.deepEqual([feed.state(Date.now()).phase, feed.state(Date.now()).items.length], ['ok', 6], '大きく空いたときは、最後の5つだけを取得する');
  feed.stop();
});

const sonde = (serial: string, seconds: number) => ({ serial, datetime: new Date(START + seconds * 1000).toISOString(), lat: 10, lon: 20, alt: 1000 + seconds });

test('風船：一覧は1回だけ取得し、選んだ風船だけを続けて受信する', async () => {
  replies['sondes?last'] = answer({ A: sonde('A', -60), B: sonde('B', -30) });
  replies['sondes/websocket'] = answer('"wss://example.org/"');
  const feed = new SondeFeed(() => {});
  feed.start();
  await advance(0);
  const [socket] = FakeSocket.all;
  socket.accept();
  assert.deepEqual(socket.sent.map(({ type }) => type), [1, 8]);
  assert.match(socket.sent[1].text, /sondes-new\/#/);
  assert.deepEqual([feed.state(Date.now()).phase, feed.state(Date.now()).items.length, feed.state(Date.now()).live], ['ok', 2, false]);

  socket.publish('sondes-new/C', sonde('C', 0));
  assert.equal(feed.state(Date.now()).items.length, 3);

  feed.select('A');
  assert.match(socket.sent.at(-1)!.text, /sondes\/A/);
  socket.publish('sondes/A', sonde('A', 0));
  const live = feed.state(Date.now());
  assert.deepEqual([live.live, live.tracks!.get('A')!.length], [true, 2]);
  assert.equal(feed.state(Date.now() + 121_000).live, false, '2分受信が無ければ LIVE と示さない');

  feed.select('B');
  assert.deepEqual(socket.sent.slice(-2).map(({ type }) => type), [10, 8], '前の風船の受信をやめる');

  feed.stop();
  await advance(3_600_000);
  feed.start();
  await advance(0);
  assert.equal(asked.filter((url) => url.includes('last=')).length, 1);
  assert.equal(asked.filter((url) => url.includes('websocket')).length, 1);
  assert.equal(FakeSocket.all.length, 2);
  feed.stop();
});

test('風船：接続が切れると間隔を延ばしてつなぎ直し、3回続けて失敗すると失敗と示す', async () => {
  replies['sondes?last'] = answer({ A: sonde('A', -60) });
  replies['sondes/websocket'] = answer('wss://example.org/');
  const feed = new SondeFeed(() => {});
  feed.start();
  await advance(0);
  feed.select('A');
  for (const [count, wait] of [[1, 5000], [2, 10_000], [3, 20_000]]) {
    assert.equal(feed.state(Date.now()).phase, 'ok');
    FakeSocket.all.at(-1)!.drop();
    await settle();
    await advance(wait - 1);
    assert.equal(FakeSocket.all.length, count);
    if (count === 3) assert.equal(feed.state(Date.now()).phase, 'error');
    await advance(1);
    assert.equal(FakeSocket.all.length, count + 1);
  }
  FakeSocket.all.at(-1)!.accept();
  assert.match(FakeSocket.all.at(-1)!.sent.map(({ text }) => text).join(), /sondes\/A/, 'つなぎ直した後も、選んだ風船を購読する');
  assert.equal(feed.state(Date.now()).phase, 'ok', 'つながったら、失敗と示さない');
  await advance(61_000);
  FakeSocket.all.at(-1)!.drop();
  await settle();
  assert.equal(feed.state(Date.now()).phase, 'ok', '長く続いた接続の後の切断は、失敗に数えない');
  feed.stop();
});

const edit = (title: string, more = {}) => ({ server_name: 'ja.wikipedia.org', namespace: 0, type: 'edit', title, timestamp: Date.now() / 1000, bot: false, user: '192.0.2.1', ...more });
const pages = (...list: [string, boolean][]) => ({ query: { pages: list.map(([title, placed]) => ({ title, ...(placed ? { coordinates: [{ lat: 35, lon: 139, globe: 'earth' }] } : {}) })) } });

test('Wikipedia：座標を照会してから表示し、同じ記事を照会し直さない', async () => {
  replies['ja.wikipedia.org'] = answer(pages(['東京', true], ['数学', false]));
  const feed = new WikiFeed(() => {});
  feed.start();
  await advance(0);
  const [source] = FakeSource.all;
  source.dispatchEvent(new Event('open'));
  source.emit(edit('東京'));
  source.emit(edit('数学'));
  source.emit(edit('自動', { bot: true }));
  assert.equal(feed.state(Date.now()).items.length, 0, '場所を照会する前に、場所のない記事と示さない');
  await advance(2000);
  const state = feed.state(Date.now());
  assert.deepEqual([state.live, state.items.map(({ title, lat }) => [title, lat]).sort()], [true, [['数学', null], ['東京', 35]].sort()]);
  assert.doesNotMatch(JSON.stringify(state), /192\.0\.2\.1/);
  source.emit(edit('東京'));
  await advance(10_000);
  assert.equal(asked.length, 1);
  assert.equal(feed.state(Date.now()).items.length, 2, '同じ記事は1件にまとめる');
  feed.stop();
  await settle();
  assert.equal(source.closed, true);
});

test('Wikipedia：照会が 429 のときは待ってから同じ記事を照会し、接続が切れたらつなぎ直す', async () => {
  replies['ja.wikipedia.org'] = answer('', 429, { 'Retry-After': '20' });
  const feed = new WikiFeed(() => {});
  feed.start();
  await advance(0);
  FakeSource.all[0].emit(edit('東京'));
  await advance(2000);
  replies['ja.wikipedia.org'] = answer(pages(['東京', true]));
  await advance(19_999);
  assert.equal(asked.length, 1);
  await advance(1);
  assert.equal(feed.state(Date.now()).items.length, 1);

  FakeSource.all[0].dispatchEvent(new Event('error'));
  await settle();
  assert.deepEqual([FakeSource.all[0].closed, feed.state(Date.now()).phase, feed.state(Date.now()).live], [true, 'error', false]);
  await advance(5000);
  assert.equal(FakeSource.all.length, 2);
  assert.equal(feed.state(Date.now()).phase, 'error');
  FakeSource.all[1].dispatchEvent(new Event('open'));
  assert.equal(feed.state(Date.now()).phase, 'ok', 'つながったら、失敗と示さない');
  feed.stop();
});
