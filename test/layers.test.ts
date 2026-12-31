import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { AREA_LAYERS } from '../src/areas.ts';
import { OrcaFeed, parseMics } from '../src/feeds/orca.ts';
import { FAR, RADIO_QUERY, RadioFeed, parseRadio } from '../src/feeds/radio.ts';
import { SpaceFeed, parseSpace, xrayGrade } from '../src/feeds/space.ts';
import type { Feed } from '../src/feeds/feed.ts';
import { Hub } from '../src/hub.ts';
import { LAYERS, type LayerId } from '../src/model.ts';
import { auroraPulse } from '../src/pulse.ts';
import { extractAac } from '../src/sound.ts';

// 下の値はすべて、試験のために作ったもの。提供元には接続しない。

const START = Date.parse('2026-12-24T06:00:00Z');
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done)); };
const advance = async (ms: number): Promise<void> => { mock.timers.tick(ms); await settle(); };
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START }));
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });
const iso = (at: number): string => new Date(at).toISOString();

// ---- オーロラの明るさ ----

test('オーロラの明るさは、5秒の周期で35%から125%まで変わる', () => {
  assert.equal(auroraPulse(0), 0.35);
  assert.equal(auroraPulse(2500), 1.25);
  assert.ok(Math.abs(auroraPulse(5000) - 0.35) < 1e-9);
  const values = Array.from({ length: 500 }, (_, at) => auroraPulse(at * 10));
  assert.ok(Math.min(...values) >= 0.35 && Math.max(...values) <= 1.25);
  assert.ok(values.every((value, at) => at === 0 || Math.abs(value - values[at - 1]) < 0.01), '急に変わらない');
});

// ---- 太陽風・地磁気・フレア ----

const wind = [['time_tag', 'speed', 'density', 'temperature', 'bx', 'by', 'bz', 'bt', 'vx', 'vy', 'vz', 'propagated_time_tag'],
  ['2026-12-24 05:58:00.000', '451.2', '5.1', '1', '1', '1', '-3.4', '5', '1', '1', '1', '2026-12-24 06:40:00.000'],
  ['2026-12-24 05:59:00.000', null, '5.2', '1', '1', '1', '2', '5', '1', '1', '1', '2026-12-24 06:41:00.000']];

test('太陽風の表は、列の名前で読み、欠けた値を0にしない', () => {
  const { speed, density, north } = parseSpace(wind, [], [], [], []);
  assert.deepEqual(speed, [{ at: Date.parse('2026-12-24T05:58:00Z'), value: 451.2 }]);
  assert.equal(density.length, 2);
  assert.deepEqual(north.map(({ value }) => value), [-3.4, 2]);
  assert.throws(() => parseSpace([['time_tag', 'other']], [], [], [], []), /形式/);
});

test('X線は長い波長だけを使い、強さを等級にする', () => {
  const xray = [{ time_tag: '2026-12-24T05:00:00Z', flux: 2.5e-6, energy: '0.1-0.8nm' }, { time_tag: '2026-12-24T05:00:00Z', flux: 1e-8, energy: '0.05-0.4nm' }, { time_tag: '2026-12-24T05:01:00Z', flux: 0, energy: '0.1-0.8nm' }];
  assert.equal(parseSpace(wind, xray, [], [], []).xray.length, 1);
  assert.deepEqual([3e-9, 1e-7, 2.5e-6, 1e-5, 1e-4, 2.3e-3].map(xrayGrade), ['A0.3', 'B1.0', 'C2.5', 'M1.0', 'X1.0', 'X23.0']);
});

test('Kp とフレアを読み、フレアは新しい順にする', () => {
  const space = parseSpace(wind, [], [{ time_tag: '2026-12-24T03:00:00', Kp: 4.67 }], [{ time_tag: '2026-12-24T05:59:00', estimated_kp: 3.33 }],
    [{ begin_time: '2026-12-23T01:00:00Z', max_time: '2026-12-23T01:10:00Z', end_time: '2026-12-23T01:20:00Z', max_class: 'C1.0' },
      { begin_time: '2026-12-24T01:00:00Z', max_time: '2026-12-24T01:10:00Z', end_time: null, max_class: 'M2.0' }, { begin_time: 'Unk', max_time: null, max_class: 'B1.0' }]);
  assert.deepEqual(space.kp, [{ at: Date.parse('2026-12-24T03:00:00Z'), value: 4.67 }]);
  assert.equal(space.kpNow[0].value, 3.33);
  assert.deepEqual(space.flares.map(({ grade }) => grade), ['M2.0', 'C1.0']);
});

test('太陽風は5分ごとに5つのファイルを取得し、1つでも失敗したら、前の値を残して失敗と示す', async () => {
  let broken = false;
  const asked: string[] = [];
  mock.method(Math, 'random', () => 0);
  mock.method(globalThis, 'fetch', async (url: string) => {
    asked.push(url);
    return url.includes('xrays') && broken ? new Response('', { status: 500 }) : new Response(JSON.stringify(url.includes('solar-wind') ? wind : []));
  });
  const feed = new SpaceFeed(() => {});
  feed.start();
  await advance(0);
  assert.equal(asked.length, 5);
  assert.equal(feed.state(Date.now()).phase, 'ok');
  broken = true;
  await advance(5 * 60_000);
  assert.equal(asked.length, 10);
  const { phase, space, receivedAt } = feed.state(Date.now());
  assert.deepEqual([phase, space!.speed.length, receivedAt], ['error', 1, START]);
  feed.stop();
});

// ---- 微弱な短波の電波 ----

test('電波の照会は、コールサインと細かい位置の列を求めない', () => {
  assert.doesNotMatch(RADIO_QUERY, /sign|_loc|\*\s*FROM/i);
  for (const name of ['tx_lat', 'tx_lon', 'rx_lat', 'rx_lon']) assert.match(RADIO_QUERY, new RegExp(`floor\\(${name}`));
  assert.match(RADIO_QUERY, new RegExp(`distance >= ${FAR}`));
  assert.match(RADIO_QUERY, /LIMIT 20 BY band/);
});

const heard = [14, START / 1000, 35.5, 139, -33.5, 151, 7800, -21, 23, 3, 900];
test('電波の記録を、強さ・距離・国名のある弧にする', () => {
  const { items, tally } = parseRadio([[7, START / 1000, 10.5, 1, 50.5, 1, 4400, -10, 37, 1, 40], heard], (lat) => (lat > 30 && lat < 40 ? '日本' : null));
  assert.equal(items[0].title, '日本 → 海の上');
  assert.match(items[0].summary, /14MHz帯　7,800km　送信 0\.2W/);
  assert.match(items[1].summary, /送信 5W/);
  assert.deepEqual(tally, [['7MHz帯', 40], ['14MHz帯', 900]]);
  assert.notEqual(items[0].color, items[1].color);
});

test('電波は10分ごとに1回だけ取得し、時間軸のために60分の記録を残す', async () => {
  let asked = 0;
  mock.method(globalThis, 'fetch', async () => { asked += 1; return new Response(JSON.stringify({ data: asked === 2 ? [] : [heard] })); });
  const feed = new RadioFeed(() => {}, () => null);
  feed.start();
  await advance(0);
  await advance(10 * 60_000);
  assert.equal(asked, 2);
  assert.deepEqual([feed.state(Date.now()).phase, feed.state(Date.now()).items.length], ['ok', 0], '0件は失敗ではない');
  for (let i = 0; i < 8; i += 1) await advance(10 * 60_000);
  assert.equal(asked, 10);
  assert.ok(feed.state(Date.now()).sets!.length <= 7);
  feed.stop();
});

// ---- シャチの声 ----

const mic = (id: string, node_name: string, visible = true) => ({ id, attributes: { name: `試験 ${id}`, node_name, slug: id, visible, lat_lng: { lat: 48.5, lng: -123.1 } } });
const report = (feed_id: string, minutes: number, source = 'machine', category = 'whale') =>
  ({ id: `${feed_id}${minutes}`, attributes: { timestamp: iso(START - minutes * 60_000), category, feed_id, source, playlist_timestamp: 1000 + minutes } });

test('鳴き声の報告は、地点ごとに、10分以内のものをまとめる', () => {
  const items = parseMics([mic('a', 'rpi_a'), mic('b', 'rpi_b'), mic('c', 'rpi_c', false)],
    [report('b', 5), report('b', 12, 'human'), report('b', 90), report('b', 25 * 60), report('b', 3, 'human', 'vessel')], START);
  assert.deepEqual(items.map(({ id }) => id), ['rpi_b', 'rpi_a'], '報告の多い順。公開していない地点は出さない');
  const { heard: groups, total } = items[0].mic!;
  assert.equal(total, 3);
  assert.deepEqual(groups.map(({ human, machine, playlist }) => [human, machine, playlist]), [[1, 1, 1012], [0, 1, 1090]]);
  assert.equal(items[1].summary, '過去24時間の報告はありません');
});

test('Orcasound には、必要な列だけを求め、地点の一覧は1回だけ取得する', async () => {
  const asked: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string) => { asked.push(url); return new Response(JSON.stringify({ data: url.includes('/feeds') ? [mic('a', 'rpi_a')] : [] })); });
  const feed = new OrcaFeed(() => {});
  feed.start();
  await advance(0);
  await advance(10 * 60_000);
  assert.equal(asked.filter((url) => url.includes('/feeds')).length, 1);
  assert.equal(asked.filter((url) => url.includes('/detections')).length, 2);
  for (const url of asked) {
    assert.match(url, /fields\[/);
    assert.doesNotMatch(url, /source_ip|description|listener/);
  }
  assert.ok(asked.every((url) => !url.includes('amazonaws')), '音は、押すまで取得しない');
  feed.stop();
});

test('MPEG-TS から AAC のフレームだけを取り出す', () => {
  const frame = (fill: number): Uint8Array => { const bytes = new Uint8Array(60).fill(fill); bytes.set([0xff, 0xf1, 0x50, 0x80, 60 >> 3, (60 & 7) << 5, 0xfc]); return bytes; };
  const packet = (pid: number, start: boolean, body: Uint8Array): Uint8Array => {
    const bytes = new Uint8Array(188).fill(0xff);
    const blank = 184 - body.length;
    bytes.set([0x47, (start ? 0x40 : 0) | pid >> 8, pid & 0xff, blank > 0 ? 0x30 : 0x10]);
    if (blank > 0) bytes.set([blank - 1, 0], 4);
    bytes.set(body, 188 - body.length);
    return bytes;
  };
  const pes = new Uint8Array([0, 0, 1, 0xc0, 0, 0, 0x80, 0, 0]);
  const file = Buffer.concat([packet(0, true, new Uint8Array(20)), packet(257, true, Buffer.concat([pes, frame(1), frame(2).subarray(0, 30)])), packet(300, false, new Uint8Array(50)), packet(257, false, frame(2).subarray(30))]);
  const frames = extractAac(new Uint8Array(file));
  assert.deepEqual(frames.map((each) => [each.length, each.at(-1)]), [[60, 1], [60, 2]]);
  assert.throws(() => extractAac(new Uint8Array(376)), /形式/);
});

// ---- 画面を隠したとき ----

test('画面を隠すと、20秒後に取得を止めて知らせる。20秒より前に戻ったときは止めない', async () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  Object.assign(globalThis, { document: page });
  const running = new Set<LayerId>();
  const feeds = Object.fromEntries([...LAYERS, ...AREA_LAYERS].map(({ id }) => [id, {
    start: () => running.add(id), stop: () => running.delete(id), retry: () => {},
    status: () => ({ phase: 'ok', receivedAt: 0, since: 0, live: false, waiting: false }), state: () => ({ phase: 'ok', receivedAt: 0, since: 0, live: false, waiting: false, items: [] }),
  } as unknown as Feed])) as Record<LayerId, Feed>;
  let hidden = 0;
  new Hub(() => feeds, () => {}, () => { hidden += 1; }).run();
  const turn = (state: string): void => { page.visibilityState = state; page.dispatchEvent(new Event('visibilitychange')); };
  assert.deepEqual([...running], ['sonde', 'quake', 'aurora', 'space', 'satellite', 'radio', 'signal', 'orca', 'buoy', 'fire']);
  turn('hidden');
  await advance(19_000);
  turn('visible');
  await advance(60_000);
  assert.deepEqual([hidden, running.size], [0, 10]);
  turn('hidden');
  await advance(20_000);
  assert.deepEqual([hidden, running.size], [1, 0]);
  turn('visible');
  assert.deepEqual([hidden, running.size], [1, 10]);
  delete (globalThis as { document?: unknown }).document;
});
