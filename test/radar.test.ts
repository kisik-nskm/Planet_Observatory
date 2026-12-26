import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import type { Topology } from 'topojson-specification';
import world from 'world-atlas/countries-50m.json' with { type: 'json' };
import { dropSet, trafficSet, type Drops, type Traffic } from '../src/feeds/radar.ts';
import { countryIndex } from '../src/places.ts';
import worker, { readDrops, readTraffic } from '../worker/index.ts';

// 下の値はすべて、試験のために作ったもの。提供元には接続しない。

const NOW = Date.parse('2026-12-25T03:00:00Z');
const country = countryIndex(world as unknown as Topology);
afterEach(() => mock.restoreAll());

const range = [{ startTime: '2026-12-24T03:00:00Z', endTime: '2026-12-25T03:00:00Z' }];

test('通信の割合は、多い順に並べ、地図に位置の無い国は件数だけにする', () => {
  const traffic = readTraffic({ meta: { normalization: 'PERCENTAGE', dateRange: range }, top_0: [{ clientCountryAlpha2: 'JP', value: '0.254' }, { clientCountryAlpha2: 'US', value: '10.52' }, { clientCountryAlpha2: 'GF', value: '0.001' }, { clientCountryAlpha2: '', value: '1' }] }) as Traffic;
  assert.equal(traffic.shares.length, 3);
  const { items, tally } = trafficSet(traffic, country, NOW);
  assert.deepEqual(items.map(({ title }) => title), ['アメリカ合衆国　10.5%', '日本　0.25%']);
  assert.deepEqual(tally!.rows, [['地図に位置がないもの', 1]]);
});

test('割合でない値は、間違った単位で出さないように失敗にする', () => {
  assert.throws(() => readTraffic({ meta: { normalization: 'MIN_MAX', dateRange: range }, top_0: [] }), /割合ではない/);
});

const base = { startDate: '2026-12-24T03:00:00Z', endDate: null, status: 'VERIFIED', outageId: null, locationDetails: null, asnDetails: null, originDetails: null };
const drops = readDrops({
  trafficAnomalies: [
    { ...base, uuid: 'a', type: 'LOCATION', locationDetails: { code: 'XK' }, outageId: '5' },
    { ...base, uuid: 'b', type: 'AS', status: 'TP', endDate: base.startDate, asnDetails: { asn: '98765', name: 'EXAMPLE-NET', location: { code: 'CO' } } },
    { ...base, uuid: 'c', type: 'AS', asnDetails: { asn: '1', name: 'EXAMPLE-SERVICE', location: { code: 'US' } }, outageId: '6' },
    { ...base, uuid: 'd', type: 'ORIGIN', originDetails: { name: 'Example Cloud' } },
    { ...base, uuid: 'e', type: 'LOCATION', locationDetails: { code: 'GF' } },
  ],
}, {
  annotations: [
    { id: 5, outage: { outageCause: 'CABLE_CUT', outageType: 'NATIONWIDE' }, description: 'Example', linkedUrl: 'javascript:alert(1)' },
    { id: '6', outage: { outageCause: 'UNKNOWN', outageType: 'PLATFORM' }, description: 'Example', linkedUrl: 'https://example.com/a' },
  ],
}) as Drops;

test('通信量の急減に、対応する障害の原因を加える。http と https 以外のリンクは渡さない', () => {
  assert.equal(drops.drops[0].cause, 'CABLE_CUT');
  assert.equal(drops.drops[0].url, '');
  assert.equal(drops.drops[1].cause, '');
  assert.ok(!JSON.stringify(drops).includes('98765'));
});

test('サービスの急減は国の点にせず、一覧にだけ出す', () => {
  const { items } = dropSet(drops, country, NOW);
  const placed = items.filter(({ lat }) => lat !== null);
  assert.deepEqual(placed.map(({ title }) => title), ['コソボ　全体', 'コロンビア　EXAMPLE-NET']);
  assert.match(placed[0].summary, /終わりの記録なし$/);
  assert.match(placed[1].summary, /ごろ$/);
  assert.deepEqual(items.filter(({ lat }) => lat === null).map(({ title }) => title), ['EXAMPLE-SERVICE', 'Example Cloud', '仏領ギアナ　全体']);
});

test('国の2つの点は、代表の位置の左右に分かれる', () => {
  for (const code of ['JP', 'US', 'SG', 'BE', 'XK']) {
    const { center, west, east } = country(code);
    assert.ok(west!.lon < center!.lon && center!.lon < east!.lon && east!.lon - west!.lon < 13, code);
  }
  assert.deepEqual(country('GF'), { name: '仏領ギアナ', center: null, west: null, east: null });
});

test('Worker は、決めたアドレスの GET だけに答え、値を残して要求を減らし、失敗の内容を渡さない', async () => {
  let status = 403;
  const calls: { url: string; auth: string }[] = [];
  mock.method(globalThis, 'fetch', async (url: string, init: { headers: { Authorization: string } }) => {
    calls.push({ url, auth: init.headers.Authorization });
    return status === 200 ? Response.json({ result: { annotations: [], trafficAnomalies: [] } }) : new Response('DETAIL', { status, headers: status === 429 ? { 'retry-after': '40' } : {} });
  });
  const logs: string[] = [];
  mock.method(console, 'error', (...parts: unknown[]) => { logs.push(parts.join(' ')); });
  const get = (path: string, method = 'GET') => worker.fetch(new Request(`https://example.com${path}`, { method }), { RADAR_TOKEN: 'EXAMPLE-VALUE' });

  for (const path of ['/', '/api/radar', '/api/radar/other', '/constructor']) assert.equal((await get(path)).status, 404, path);
  assert.equal((await get('/api/radar/drops', 'POST')).status, 405);
  assert.equal(calls.length, 0);

  const failed = await get('/api/radar/drops');
  assert.deepEqual([failed.status, await failed.text()], [502, '{}']);
  status = 429;
  const busy = await get('/api/radar/drops');
  assert.deepEqual([busy.status, busy.headers.get('retry-after')], [429, '40']);

  status = 200;
  calls.length = 0;
  for (let i = 0; i < 3; i += 1) assert.equal(await (await get('/api/radar/drops')).text(), '{"drops":[]}');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ url, auth }) => url.startsWith('https://api.cloudflare.com/client/v4/radar/') && auth === 'Bearer EXAMPLE-VALUE'));
  assert.ok(!logs.join().includes('EXAMPLE-VALUE'));
});
