import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { parseSignals } from '../src/feeds/signal.ts';
import worker from '../worker/index.ts';
import { nation } from '../worker/nation.ts';
import { nextPage, readReceptions, satnogsUrl } from '../worker/satnogs.ts';

// 下の値はすべて、試験のために作ったもの。提供元には接続しない。

afterEach(() => { mock.restoreAll(); mock.timers.reset(); });

const PICTURE = 'https://s3.eu-central-1.wasabisys.com/satnogs-network/data_obs/example.png';
/** 1日に15.2回まわる（高度は約500km）、試験用の軌道の要素。使うのは53〜63文字目だけ。 */
const tle2 = `2 99999 ${'0'.repeat(44)}15.20000000    1`;
const base = {
  id: 1, start: '2026-12-26T12:00:00Z', end: '2026-12-26T12:08:00Z', ground_station: 7, norad_cat_id: 99999, station_name: 'EXAMPLE-STATION', observer: 'EXAMPLE-PERSON',
  station_lat: 35.6812, station_lng: 139.7671, client_metadata: '{"device":"EXAMPLE-DEVICE"}', tle0: '0 EXAMPLESAT', tle1: 'EXAMPLE-LINE', tle2, status: 'good',
  rise_azimuth: 350, set_azimuth: 190, max_altitude: 45, observation_frequency: 436_150_000, transmitter_mode: 'GMSK', waterfall: PICTURE, payload: 'https://example.com/EXAMPLE-AUDIO.ogg',
};

test('受信局の名前、番号、観測者、設定、細かい位置、軌道の要素、音声は渡さない', () => {
  const { receptions: [one] } = readReceptions([[base]]);
  assert.deepEqual(Object.keys(one).sort(), ['above', 'from', 'id', 'lat', 'lon', 'nation', 'number', 'picture', 'satellite', 'signals', 'to']);
  assert.ok(!/EXAMPLE-|35\.68|139\.76|15\.2/.test(JSON.stringify(one)));
  assert.deepEqual([one.lat, one.lon, one.nation, one.satellite], [35.5, 139.5, '392', 'EXAMPLESAT']);
});

test('衛星の位置は、現れた向きと沈んだ向きの中間の側に、周期から求めた高さで出す', () => {
  const { receptions: [west, over, none] } = readReceptions([[
    base, { ...base, id: 2, norad_cat_id: 2, max_altitude: 90 }, { ...base, id: 3, norad_cat_id: 3, tle2: null },
  ]]);
  // 350度に現れ190度に沈むので、最も高いのは西（270度）。高度約500km を45度で見ると、真下の地点は約430km 離れる。
  assert.ok(west.above!.km > 450 && west.above!.km < 550, String(west.above!.km));
  assert.ok(west.above!.lon < 136 && west.above!.lon > 134 && Math.abs(west.above!.lat - 35.68) < 0.5, JSON.stringify(west.above));
  assert.deepEqual([over.above!.lat, over.above!.lon], [35.7, 139.8]);
  assert.equal(none.above, null);
});

test('同じ受信局が同じ衛星を同時に受信した記録は1つにまとめ、別の局、別の衛星、別の時刻はまとめない', () => {
  const { receptions } = readReceptions([[
    { ...base, waterfall: null }, { ...base, id: 2, end: '2026-12-26T12:09:00Z', observation_frequency: 145_900_000 },
  ], [
    { ...base, id: 3, ground_station: 8 }, { ...base, id: 4, norad_cat_id: 5 }, { ...base, id: 5, start: '2026-12-26T13:30:00Z', end: '2026-12-26T13:36:00Z' },
  ]]);
  assert.deepEqual(receptions.map(({ id }) => id).sort(), [2, 3, 4, 5]);
  const joined = receptions.find(({ id }) => id === 2)!;
  assert.deepEqual([joined.signals.length, joined.picture, joined.to], [2, PICTURE, Date.parse('2026-12-26T12:09:00Z')]);
});

test('読めない記録は除き、決めたサーバー以外の画像は渡さない', () => {
  const { receptions } = readReceptions([[{ ...base, station_lat: null }, { ...base, id: 2, start: 'x' }, { ...base, id: 3, waterfall: 'https://example.com/a.png' }]]);
  assert.deepEqual(receptions.map(({ id, picture }) => [id, picture]), [[3, null]]);
});

test('国の番号は、国境のある升目でも実際の位置で決め、近くに国の無い海では null にする', () => {
  assert.equal(nation(1.35, 103.82), '702'); // シンガポール
  assert.equal(nation(1.6, 103.65), '458'); // マレーシア
  assert.equal(nation(-33.87, 151.21), '036');
  assert.equal(nation(0.5, -150.5), null);
});

test('一覧は新しく終わった順で、名前と周波数を出し、同じ升目の局は1つの点にまとめる', () => {
  const { receptions } = readReceptions([[base, { ...base, id: 2, ground_station: 8, station_lat: 35.1, end: '2026-12-26T12:20:00Z', norad_cat_id: 5, tle0: '' }]]);
  const items = parseSignals([...receptions, receptions[0]], () => null);
  assert.deepEqual(items.map(({ title }) => title), ['衛星 5 → 日本', 'EXAMPLESAT → 日本']);
  assert.deepEqual(items.map(({ point }) => point), ['35.5,139.5', '35.5,139.5']);
  assert.deepEqual(items[1].comments, [{ kicker: '436.15MHz', text: 'EXAMPLESAT の電波を受信　日本' }]);
  assert.equal(items[1].links[0].url, 'https://network.satnogs.org/observations/1/');
});

test('次のページは、SatNOGS の観測の一覧のときだけ使う', () => {
  const next = `${satnogsUrl(0)}&cursor=abc`;
  assert.equal(nextPage(`<https://example.com/>; rel="prev", <${next}>; rel="next"`), next);
  for (const link of [null, '', `<${next}>; rel="prev"`, '<https://example.com/?a>; rel="next"']) assert.equal(nextPage(link), null);
});

test('Worker は、30分の区切りごとに続きのページまで取得し、20分は取得し直さない', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T12:20:00Z') });
  const calls: string[] = [];
  let status = 200;
  mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    if (status !== 200) return new Response('DETAIL', { status, headers: { 'retry-after': '40' } });
    return url.includes('cursor') ? Response.json([{ ...base, id: 2, ground_station: 8 }]) : Response.json([base], { headers: { link: `<${url}&cursor=2>; rel="next"` } });
  });
  const logs: string[] = [];
  mock.method(console, 'error', (...parts: unknown[]) => { logs.push(parts.join(' ')); });
  const get = (path: string) => worker.fetch(new Request(`https://example.com${path}`), { RADAR_TOKEN: '' });
  for (const path of ['/api/satnogs', '/api/satnogs/5', '/api/satnogs/10', '/api/satnogs/a']) assert.equal((await get(path)).status, 404, path);
  assert.equal(calls.length, 0);

  const answer = await (await get('/api/satnogs/1')).json() as { receptions: unknown[] };
  assert.equal(answer.receptions.length, 2);
  assert.equal(calls.length, 2);
  const asked = new URL(calls[0]).searchParams;
  assert.deepEqual([asked.get('status'), asked.get('end__gt'), asked.get('end')], ['good', '2026-12-26T11:30:00Z', '2026-12-26T12:00:00Z']);
  await get('/api/satnogs/1');
  assert.equal(calls.length, 2);
  // 時刻が次の区切りに入ると、同じ番号でも別の30分になる。
  mock.timers.setTime(Date.parse('2026-12-26T12:31:00Z'));
  status = 429;
  const busy = await get('/api/satnogs/1');
  assert.deepEqual([busy.status, busy.headers.get('retry-after'), await busy.text()], [429, '40', '{}']);
  assert.equal(new URL(calls[2]).searchParams.get('end'), '2026-12-26T12:30:00Z');
  status = 500;
  assert.equal((await get('/api/satnogs/2')).status, 200); // 12:20 に取得した区切り
  assert.equal((await get('/api/satnogs/3')).status, 502);
  assert.ok(logs.length === 1 && !logs[0].includes('DETAIL'));
});

/** 試験用の KV。別々に動く Worker の代わりに、worker/index.ts を2回読み込んで使う。 */
function store() {
  const values = new Map<string, { value: string; metadata: unknown; ttl: number }>();
  const waiting: Promise<unknown>[] = [];
  return {
    values, waiting, context: { waitUntil: (each: Promise<unknown>) => { waiting.push(each); } },
    kv: {
      getWithMetadata: async (key: string) => values.get(key) ?? { value: null, metadata: null },
      put: async (key: string, value: string, { expirationTtl, metadata }: { expirationTtl: number; metadata: unknown }) => { values.set(key, { value, metadata, ttl: expirationTtl }); },
    },
  };
}
const another = async (name: string): Promise<typeof worker> => (await import(`../worker/index.ts?${name}`)).default;
const NOON = Date.parse('2026-12-27T12:10:00Z');
const ask = (path = '/api/satnogs/0') => new Request(`https://example.com${path}`);

test('別に動いた Worker とも SatNOGS の値を共有し、最初の取得から20分で取得し直す', async () => {
  mock.timers.enable({ apis: ['Date'], now: NOON });
  const get = mock.method(globalThis, 'fetch', async () => Response.json([base]));
  const { kv, context, values, waiting } = store();
  const [a, b] = [await another('share-a'), await another('share-b')];
  const first = await (await a.fetch(ask(), { RADAR_TOKEN: '', KEPT: kv }, context)).text();
  await Promise.all(waiting);
  assert.deepEqual([...values.values()].map(({ value, ttl }) => [value, ttl]), [[first, 20 * 60]]);
  assert.ok(!/EXAMPLE-|35\.68|139\.76|15\.2/.test(JSON.stringify([...values])));

  mock.timers.setTime(NOON + 15 * 60_000);
  const second = await b.fetch(ask(), { RADAR_TOKEN: '', KEPT: kv }, context);
  assert.deepEqual([await second.text(), second.headers.get('cache-control'), get.mock.callCount()], [first, 'no-store', 1]);
  // b が受け取ったのは15分後でも、期限は最初の取得から数える。KV に古い値が残っていても使わない。
  mock.timers.setTime(NOON + 20 * 60_000 - 1);
  await b.fetch(ask('/api/satnogs/0'), { RADAR_TOKEN: '', KEPT: kv }, context);
  assert.equal(get.mock.callCount(), 1);
  mock.timers.setTime(NOON + 20 * 60_000);
  await b.fetch(ask('/api/satnogs/1'), { RADAR_TOKEN: '', KEPT: kv }, context);
  assert.equal(get.mock.callCount(), 2);
});

test('KV を読めないときも書けないときも、SatNOGS から取得して渡す', async () => {
  mock.method(globalThis, 'fetch', async () => Response.json([base]));
  const logs = mock.method(console, 'error', () => {});
  const { context, waiting } = store();
  const broken = async (): Promise<never> => { throw new Error('KV の上限'); };
  const answer = await (await another('broken')).fetch(ask(), { RADAR_TOKEN: '', KEPT: { getWithMetadata: broken, put: broken } }, context);
  await Promise.all(waiting);
  assert.deepEqual([answer.status, (await answer.json() as { receptions: unknown[] }).receptions.length, logs.mock.callCount()], [200, 1, 2]);
});

test('取得の失敗と、SatNOGS のほかの値は、KV に残さない', async () => {
  let status = 429;
  mock.method(globalThis, 'fetch', async (url: string) => (url.includes('satnogs') ? new Response('', { status }) : new Response('platform_code,time,latitude,longitude,sst\n')));
  mock.method(console, 'error', () => {});
  const { kv, context, values } = store();
  const one = await another('failed');
  const get = async (path: string) => (await one.fetch(ask(path), { RADAR_TOKEN: '', KEPT: kv }, context)).status;
  assert.equal(await get('/api/satnogs/0'), 429);
  status = 500;
  assert.equal(await get('/api/satnogs/0'), 502);
  assert.equal(await get('/api/buoys'), 200);
  assert.equal(values.size, 0);
});
