import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { BuoyFeed, buoySet, distance, monthOf, parseFixes, type Fix } from '../src/feeds/buoy.ts';
import { BUOY_COLORS, BUOY_UNKNOWN, buoyColor } from '../src/model.ts';
import worker from '../worker/index.ts';

// 下の値はすべて、試験のために作ったもの。提供元には接続しない。

const NOW = Date.parse('2026-12-26T09:00:00Z');
const HOUR = 3_600_000;
const HEAD = 'platform_code,time,latitude,longitude,sst\n,UTC,degrees_north,degrees_east,Deg C\n';
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done)); };
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW }); });
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

/** 6時間ごとに、東へ step 度ずつ動くブイ */
const drift = (id: string, step: number, count = 5, temperature: number | null = 20): Fix[] =>
  Array.from({ length: count }, (_, index) => ({ id, at: NOW - (count - index) * 6 * HOUR + 4 * HOUR, lat: 0, lon: index * step, temperature }));

test('続けて渡された CSV を読み、欠測と、ありえない水温を値なしにする', () => {
  const fixes = parseFixes(`${HEAD}1,2026-12-26T06:00:00Z,10.5,-20.25,22.4\n2,2026-12-26T06:00:00Z,1,1,NaN\n3,2026-12-26T06:00:00Z,NaN,1,20\n\n${HEAD}4,2026-12-26T06:00:00Z,1,1,-12.6\n5,2026-12-26T06:00:00Z,91,1,20\n6,2026-12-26T06:00:00Z,1,1,-1.8\n`);
  assert.deepEqual(fixes.map(({ id, temperature }) => [id, temperature]), [['1', 22.4], ['2', null], ['4', null], ['6', -1.8]]);
  assert.deepEqual([fixes[0].lat, fixes[0].lon, fixes[0].at], [10.5, -20.25, Date.parse('2026-12-26T06:00:00Z')]);
  assert.equal(parseFixes(`${HEAD}1,2026-12-26T06:00:00Z,1,1,20\n`.replaceAll('\n', '\r\n')).length, 1);
  assert.throws(() => parseFixes('Error {\n code=500;\n}'), /形式/);
});

test('水温の区分の境目と、値なしの色', () => {
  assert.deepEqual([4.9, 5, 14.9, 15, 24.9, 25].map((value) => BUOY_COLORS.findIndex(({ color }) => color === buoyColor(value))), [0, 1, 1, 2, 2, 3]);
  assert.equal(buoyColor(null), BUOY_UNKNOWN);
});

test('移動の大きい順に並べ、動いていないブイ、速すぎるブイ、古いブイを点にしない', () => {
  const old = drift('old', 0.1).map((fix) => ({ ...fix, at: fix.at - 30 * HOUR }));
  const { items, tally } = buoySet([...drift('slow', 0.05), ...drift('far', 0.1), ...drift('still', 0.001), ...drift('ship', 1), ...old], NOW);
  assert.deepEqual(items.map(({ id }) => id), ['far', 'slow']);
  assert.deepEqual(tally!.rows.map(([, count]) => count), [1, 1]);
  assert.equal(items[0].title, '水温 20.0℃');
  assert.equal(items[0].summary, '3日間で約44km 移動');
  assert.equal(items[0].trail!.length, 5);
});

test('最新の観測を点の位置にし、同じ時刻の観測は1つにする。間の短い観測では速さを調べない', () => {
  const path = drift('a', 0.05);
  const last = path.at(-1)!;
  const { items } = buoySet([{ ...last, at: last.at + 60_000, lon: last.lon + 0.01, temperature: null }, ...path, last], NOW);
  assert.equal(items[0].lon, last.lon + 0.01);
  assert.equal(items[0].at, last.at + 60_000);
  assert.equal(items[0].title, '水温 値なし');
  assert.equal(items[0].trail!.length, 6);
});

test('180度の経線をまたぐ移動を、地球1周と数えない', () => {
  const at = (lon: number): Fix => ({ id: 'a', at: 0, lat: 0, lon, temperature: null });
  assert.ok(Math.abs(distance(at(179.9), at(-179.9)) - 22.24) < 0.1);
});

test('30日間の動きは、離れすぎた1点を除き、船で運ばれた間より後だけを使う', () => {
  const path = drift('a', 0.05, 120);
  const spike = path.map((fix, index) => (index === 50 ? { ...fix, lat: 40 } : fix));
  assert.equal(monthOf(spike).trail.length, 119);
  assert.equal(monthOf(spike).days, 30);
  const shipped = path.map((fix, index) => (index < 80 ? { ...fix, lat: 10 } : fix));
  assert.deepEqual([monthOf(shipped).trail.length, monthOf(shipped).days], [40, 10]);
  assert.throws(() => monthOf([]), /記録がありません/);
});

test('選んだブイの動きを取得し、取得中と失敗を伝え、失敗の後は選び直すと取得し直す', async () => {
  Object.assign(globalThis, { location: { href: 'https://example.com/' } });
  const calls: string[] = [];
  let ok = false;
  mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return ok ? new Response(`${HEAD}1234567,2026-12-26T00:00:00Z,0,0,20\n1234567,2026-12-26T06:00:00Z,0,0.1,20\n`) : new Response('', { status: 502 });
  });
  let changes = 0;
  const feed = new BuoyFeed(() => { changes += 1; });
  feed.select('1234567');
  assert.equal(feed.state(NOW).month!.phase, 'loading');
  assert.equal(changes, 1);
  await settle();
  assert.equal(feed.state(NOW).month!.phase, 'error');
  ok = true;
  feed.select('1234567');
  await settle();
  assert.equal(feed.state(NOW).month!.phase, 'ok');
  assert.equal(feed.state(NOW).month!.trail.length, 2);
  feed.select(null);
  feed.select('1234567');
  assert.deepEqual(calls, ['https://example.com/api/buoys/1234567', 'https://example.com/api/buoys/1234567']);
  // 取得の途中で別のブイを選んだときは、後のブイの動きだけを残す。
  feed.select('7654321');
  feed.select('1111111');
  await settle();
  assert.equal(feed.state(NOW).month!.id, '1111111');
});

test('Worker は、漂流ブイを1つずつ順に問い合わせ、トークンを渡さず、値を残す', async () => {
  let [running, most, status] = [0, 0, 200];
  let body = `${HEAD}1,2026-12-26T06:00:00Z,1,1,20\n`;
  const calls: { url: string; headers: object }[] = [];
  mock.method(globalThis, 'fetch', async (url: string, { headers }: { headers: object }) => {
    calls.push({ url, headers });
    most = Math.max(most, running += 1);
    await new Promise((done) => setImmediate(done));
    running -= 1;
    return new Response(body, { status, headers: status === 429 ? { 'retry-after': '40' } : {} });
  });
  mock.method(console, 'error', () => {});
  const get = (path: string) => worker.fetch(new Request(`https://example.com${path}`), { RADAR_TOKEN: 'EXAMPLE-VALUE' });

  for (const path of ['/api/buoys/', '/api/buoys/12', '/api/buoys/12345678', '/api/buoys/12345a7', '/api/buoys/1234567/x', '/api/buoys/1234567%22']) assert.equal((await get(path)).status, 404, path);
  assert.equal(calls.length, 0);

  status = 429;
  const busy = await get('/api/buoys');
  assert.deepEqual([busy.status, busy.headers.get('retry-after'), calls.length], [429, '40', 1]);
  status = 200;
  body = 'Error {}';
  assert.equal((await get('/api/buoys')).status, 502);

  body = `${HEAD}1,2026-12-26T06:00:00Z,1,1,20\n`;
  calls.length = 0;
  const first = await get('/api/buoys');
  assert.match(first.headers.get('content-type')!, /^text\/plain/);
  assert.equal(parseFixes(await first.text()).length, 4);
  await get('/api/buoys');
  assert.deepEqual([calls.length, most], [4, 1]);
  assert.ok(calls.every(({ url, headers }) => url.startsWith('https://osmc.noaa.gov/') && Object.keys(headers).length === 0 && !url.includes('"') && !url.includes(' ')));

  await get('/api/buoys/1234567');
  assert.ok(calls.at(-1)!.url.includes('platform_code=%221234567%22'));
});
