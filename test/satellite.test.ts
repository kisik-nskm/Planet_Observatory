import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { SatelliteFeed, parseCsv, satelliteItem } from '../src/feeds/satellite.ts';
import { locate, satrec, squash } from '../src/orbit.ts';
import { ORBIT_LIFE, type Saved, type Store } from '../src/orbits.ts';

// 提供元には接続しない。軌道のデータは、公開されている ISS の値の形に合わせた、試験用の値。
const HEAD = 'OBJECT_NAME,OBJECT_ID,EPOCH,MEAN_MOTION,ECCENTRICITY,INCLINATION,RA_OF_ASC_NODE,ARG_OF_PERICENTER,MEAN_ANOMALY,EPHEMERIS_TYPE,CLASSIFICATION_TYPE,NORAD_CAT_ID,ELEMENT_SET_NO,REV_AT_EPOCH,BSTAR,MEAN_MOTION_DOT,MEAN_MOTION_DDOT';
const row = (name: string, number: number, motion = 15.5): string => `${name},1998-067A,2026-12-24T00:00:00.000000,${motion},.0005,51.6,120,80,280,0,U,${number},999,1,.0001,.0001,0`;
const csv = (...rows: string[]): string => [HEAD, ...rows].join('\n');
const START = Date.parse('2026-12-24T01:00:00Z');
const MINUTE = 60_000;

const settle = async (): Promise<void> => { for (let i = 0; i < 60; i += 1) await new Promise((done) => setImmediate(done)); };
const advance = async (ms: number): Promise<void> => { mock.timers.tick(ms); await settle(); };
const memory = (): Store & { all: Map<string, Saved> } => {
  const all = new Map<string, Saved>();
  return { all, read: async (name) => all.get(name) ?? null, write: async (name, saved) => { all.set(name, saved); } };
};
let asked: string[];
let reply: (group: string) => Response;
const open = (store: Store): SatelliteFeed => new SatelliteFeed(() => {}, () => '日本', store);

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  mock.method(console, 'warn', () => {});
  asked = [];
  reply = (group) => new Response(csv(row(group, [...group].reduce((sum, each) => sum * 31 + each.charCodeAt(0), 7) % 90_000)));
  mock.method(globalThis, 'fetch', async (url: string) => { const group = new URL(url).searchParams.get('GROUP')!; asked.push(group); return reply(group); });
});
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

test('SGP4 の位置は、ISS の高さと速さになる', () => {
  const fix = locate(satrec(Object.fromEntries(HEAD.split(',').map((name, index) => [name, row('ISS', 25544).split(',')[index]]))), START)!;
  assert.ok(fix.km > 380 && fix.km < 450, `${fix.km}`);
  assert.ok(fix.speed > 7.5 && fix.speed < 7.8, `${fix.speed}`);
  assert.ok(Math.abs(fix.lat) <= 51.8 && Math.abs(Math.hypot(fix.x, fix.y, fix.z) - 1) < 1e-9);
  assert.ok(squash(400) < squash(20_000) && squash(35_786) < 0.7);
});

test('ISS から放出された衛星に、ISS の打ち上げの年を出さない', () => {
  const [iss, released, other] = parseCsv(csv(row('ISS', 25544), row('CUBE', 60000), row('GPS', 60001).replace('1998-067A', '2024-010A')))
    .map((each) => satelliteItem(each, 'station', 'stations', () => null).orbit!.launched);
  assert.deepEqual([iss, released, other], ['1998', null, '2024']);
});

test('同じデータは2時間に1回だけ取得し、OFF と ON を繰り返しても、開き直しても増えない', async () => {
  const store = memory();
  const feed = open(store);
  feed.start();
  await advance(0);
  const first = ['stations', 'gps-ops', 'weather', 'geo', 'iridium-NEXT'];
  assert.deepEqual(asked, first);
  assert.equal(feed.state(Date.now()).items.length, 5);
  for (let i = 0; i < 5; i += 1) { feed.stop(); feed.start(); await advance(10 * MINUTE); }
  const again = open(store);
  again.start();
  await advance(0);
  assert.equal(again.status(Date.now()).receivedAt, START, '残したデータの、元の取得時刻を出す');
  assert.deepEqual(asked, first);
  again.stop();
  await advance(ORBIT_LIFE - 50 * MINUTE - 1);
  assert.deepEqual(asked, first);
  await advance(1);
  assert.deepEqual(asked, [...first, ...first], '2時間を過ぎたら1回だけ取得する');
});

test('取得の途中で止めて始め直しても、同じデータを2回取得しない', async () => {
  let release!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  const quick = reply;
  mock.method(globalThis, 'fetch', async (url: string) => { const group = new URL(url).searchParams.get('GROUP')!; asked.push(group); await gate; return quick(group); });
  const feed = open(memory());
  feed.start();
  await advance(0);
  feed.stop();
  feed.start();
  await advance(0);
  release();
  await settle();
  assert.equal(asked.filter((group) => group === 'stations').length, 1);
  assert.equal(feed.status(Date.now()).phase, 'ok');
});

test('スペースデブリは、選んだときにだけ取得する', async () => {
  const feed = open(memory());
  feed.start();
  await advance(0);
  feed.show('debris', true);
  await advance(0);
  assert.deepEqual(asked.slice(5), ['cosmos-2251-debris', 'iridium-33-debris', 'fengyun-1c-debris']);
  feed.show('debris', false);
  assert.equal(feed.state(Date.now()).items.length, 5);
  feed.show('debris', true);
  await advance(0);
  assert.equal(asked.length, 8);
});

for (const [status, wait] of [[403, ORBIT_LIFE], [404, ORBIT_LIFE], [500, 15 * MINUTE], [503, 15 * MINUTE]] as const) {
  test(`${status} の後は、${wait / MINUTE}分のあいだ、再試行・種類の追加・開き直しでも取得しない`, async () => {
    reply = () => new Response('', { status });
    const store = memory();
    const feed = open(store);
    feed.start();
    await advance(0);
    assert.deepEqual(asked, ['stations'], '1つ失敗したら、残りも取得しない');
    const { phase, waiting, retryAt } = feed.status(Date.now());
    assert.deepEqual({ phase, waiting, retryAt }, { phase: 'error', waiting: true, retryAt: START + wait });
    feed.retry();
    feed.show('debris', true);
    feed.stop();
    feed.start();
    const again = open(store);
    again.start();
    await advance(wait - 1);
    again.retry();
    await advance(0);
    assert.equal(asked.length, 1);
    await advance(ORBIT_LIFE);
    assert.equal(asked.length, 1, '時間が過ぎても、自動では取得しない');
    assert.equal(feed.status(Date.now()).waiting, false);
    reply = (group) => new Response(csv(row(group, asked.length)));
    feed.retry();
    await advance(0);
    assert.equal(feed.status(Date.now()).phase, 'ok');
    assert.equal(asked.length, 9);
  });
}

test('200 でも軌道のデータでない応答は、失敗として扱う', async () => {
  reply = () => new Response('Invalid query');
  const feed = open(memory());
  feed.start();
  await advance(0);
  assert.equal(feed.status(Date.now()).phase, 'error');
  assert.equal(asked.length, 1);
});

test('失敗したときも、前に受信した位置は残す', async () => {
  const feed = open(memory());
  feed.start();
  await advance(0);
  reply = () => new Response('', { status: 503 });
  await advance(ORBIT_LIFE);
  assert.equal(feed.status(Date.now()).phase, 'error');
  assert.equal(feed.state(Date.now()).items.length, 5);
});

test('2つの種類に入っている衛星は、先の種類だけに入れる', async () => {
  reply = (group) => new Response(csv(...(group === 'gps-ops' || group === 'geo' ? [row('SAME', 12345)] : [])));
  const feed = open(memory());
  feed.start();
  await advance(0);
  const { items } = feed.state(Date.now());
  assert.deepEqual(items.map(({ orbit }) => orbit!.kind), ['gps']);
});
