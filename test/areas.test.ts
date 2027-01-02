import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { Vector3 } from 'three';
import { AREAS, AREA_LAYERS } from '../src/areas.ts';
import maps from '../src/assets/maps.json' with { type: 'json' };
import { parseVelo, shipGroup, shipSource, trainSource, veloSource } from '../src/feeds/areas.ts';
import type { Feed } from '../src/feeds/feed.ts';
import { flight } from '../src/flight.ts';
import { Hub } from '../src/hub.ts';
import { column, latOf, line, lngOf } from '../src/mercator.ts';
import { LAYERS, layerInfo, type LayerId } from '../src/model.ts';
import { edgeOf, lower } from '../src/points.ts';
import { limitOf, setLow, zoomed } from '../src/zoom.ts';

// 下の値はすべて、試験のために作ったもの。提供元には接続しない。

const NOW = Date.parse('2026-12-30T10:00:00Z');
const MINUTE = 60_000;
const ago = (minutes: number): string => new Date(NOW - minutes * MINUTE).toISOString();
const never = new AbortController().signal;
beforeEach(() => mock.timers.enable({ apis: ['Date'], now: NOW }));
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

// ---- 地域とレイヤー ----

test('地域ごとのレイヤーには情報と地図があり、世界のレイヤーの一覧には混ざらない', () => {
  for (const { id, map, layers, box: [south, west, north, east] } of AREAS) {
    assert.ok(layers.every((layer) => layerInfo(layer) && !LAYERS.some((each) => each.id === layer)));
    const levels = (maps as unknown as Record<string, number[][]>)[map ?? id];
    assert.ok(levels.every(([, w, s, e, n]) => w <= west && s <= south && e >= east && n >= north), `${id} の地図は、ズームする範囲を含む`);
  }
  assert.deepEqual(AREA_LAYERS.map(({ id }) => id).sort(), AREAS.flatMap(({ layers }) => layers).sort());
});

test('地域のレイヤーは、選んでいる間だけ取得する。画面を隠すと止まり、観測モードの取得は変わらない', () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: NOW });
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  Object.assign(globalThis, { document: page });
  const running = new Set<LayerId>();
  const status = { phase: 'ok', receivedAt: 0, since: 0, live: false, waiting: false };
  const feeds = Object.fromEntries([...LAYERS, ...AREA_LAYERS].map(({ id }) => [id, {
    start: () => running.add(id), stop: () => running.delete(id), retry: () => {}, status: () => status, state: () => ({ ...status, items: [] }),
  } as unknown as Feed])) as Record<LayerId, Feed>;
  const hub = new Hub(() => feeds, () => {}, () => {});
  hub.run();
  hub.setMode('humanity');
  const world = [...running];
  hub.setArea(['velo']);
  assert.deepEqual([...running], [...world, 'velo']);
  hub.setArea(['ship', 'train']);
  assert.deepEqual([...running], [...world, 'ship', 'train']);
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  mock.timers.tick(20_000);
  assert.equal(running.size, 0);
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  hub.setArea([]);
  assert.deepEqual([...running], world);
  delete (globalThis as { document?: unknown }).document;
});

// ---- パリのレンタサイクル ----

const station = (code: string, mechanical: number | null, ebike: number, docks: number, minutes = 60, place: { lat: number; lon: number } | null = { lat: 48.85, lon: 2.35 }) =>
  ({ stationcode: code, name: `試験 ${code}`, numdocksavailable: docks, mechanical: mechanical as number, ebike, duedate: ago(minutes), coordonnees_geo: place });

test('貸し出し場所を自転車の多い順に並べ、台数で色を分け、合計と最新の観測を出す', () => {
  const { items, numbers, observed } = parseVelo([station('a', 0, 0, 20), station('b', 3, 1, 10, 70), station('c', 10, 5, 0), station('d', 6, 6, 5)], NOW);
  assert.deepEqual(items.map(({ id }) => id), ['c', 'd', 'b', 'a']);
  assert.equal(new Set(items.map(({ color }) => color)).size, 4);
  assert.equal(items[2].summary, '自転車 4台　空き 10台分');
  assert.deepEqual(numbers, [['自転車', '31', '台'], ['うち電動', '12', '台'], ['空き', '35', '台分']]);
  assert.equal(observed, NOW - 60 * MINUTE);
});

test('1日より古い値、欠けた値、場所の無いものは出さず、0件は失敗にしない', () => {
  assert.deepEqual(parseVelo([station('a', 1, 1, 1, 1441), station('b', null, 1, 1), station('c', 1, 1, 1, 60, null)], NOW).items, []);
  assert.equal(parseVelo([], NOW).numbers, undefined);
});

test('パリは、必要な列だけを求める', async () => {
  const asked = mock.method(globalThis, 'fetch', async (_url: string) => new Response(JSON.stringify([station('a', 1, 1, 1)])));
  assert.equal((await veloSource().load(never)).items.length, 1);
  assert.match(String(asked.mock.calls[0].arguments[0]), /select=stationcode,name,numdocksavailable,mechanical,ebike,duedate,coordonnees_geo&/);
});

// ---- フィンランド周辺の船と列車 ----

test('船の種類を4つに分け、プレジャーボートと漁船と不明なものは出さない', () => {
  assert.deepEqual([70, 80, 60, 52, 31, 30, 36, 37, 0, undefined].map(shipGroup), [0, 1, 2, 3, 3, null, null, null, null, null]);
});

test('船の識別番号と名前を渡さず、種類の一覧は1時間に1回だけ取得する', async () => {
  const ship = (mmsi: number, sog: number, cog: number, minutes = 1) => ({ mmsi, geometry: { coordinates: [25, 60] }, properties: { mmsi, sog, cog, timestampExternal: NOW - minutes * MINUTE } });
  const asked: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify(url.includes('/vessels') ? [{ mmsi: 999000001, name: 'EXAMPLE', shipType: 70 }, { mmsi: 999000002, name: 'EXAMPLE', shipType: 60 }, { mmsi: 999000003, name: 'EXAMPLE', shipType: 37 }]
      : { features: [ship(999000001, 10, 90), ship(999000002, 102.3, 360), ship(999000003, 5, 0), ship(999000004, 5, 0), ship(999000001, 5, 0, 31)] }));
  });
  const source = shipSource();
  const { items } = await source.load(never);
  assert.deepEqual(items.map(({ title, summary }) => [title, summary]), [['貨物船', '時速19km　東へ'], ['客船', '速さの値なし']]);
  assert.doesNotMatch(JSON.stringify(items), /99900000|EXAMPLE/);
  const again = await source.load(never);
  assert.deepEqual(again.items.map(({ id }) => id), items.map(({ id }) => id), '同じ船には、同じ番号を付ける');
  assert.equal(asked.filter((url) => url.includes('/vessels')).length, 1);
  assert.equal(asked.filter((url) => url.includes('/locations')).length, 2);
});

test('列車を速い順に並べ、15分より古いものを除く', async () => {
  const train = (trainNumber: number, speed: number, minutes = 1) => ({ trainNumber, departureDate: '2026-12-30', timestamp: ago(minutes), speed, location: { coordinates: [25, 61] } });
  mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify([train(1, 0), train(2, 140), train(3, 90, 16)])));
  const { items } = await trainSource().load(never);
  assert.deepEqual(items.map(({ title, summary }) => [title, summary]), [['列車 2', '時速140km'], ['列車 1', '止まっている']]);
});

// ---- 地域へのズーム ----

test('ズームは今の見え方から始まって目的の見え方で終わり、近い方の経度へ回る', () => {
  const [from, to] = [{ lat: 24, lng: 170, altitude: 2.4 }, { lat: 48.86, lng: -170, altitude: 0.004 }];
  const at = flight(from, to);
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;
  assert.ok(near(at(0).lat, 24) && near(at(0).lng, 170) && near(at(0).altitude, 2.4));
  assert.ok(near(at(1).lat, 48.86) && near(at(1).lng, 190) && near(at(1).altitude, 0.004));
  assert.ok(at(0.5).lng > 170 && at(0.5).lng <= 190);
});

test('離れた地域へは、いったん高く上がって移る', () => {
  const at = flight({ lat: 48.86, lng: 2.3, altitude: 0.004 }, { lat: 62.5, lng: 24.7, altitude: 0.18 });
  assert.ok(Math.max(...Array.from({ length: 50 }, (_, step) => at(step / 49).altitude)) > 0.18);
});

test('地域を選んでいる間だけ、近づける限界が変わる', () => {
  setLow(100.07);
  assert.equal(limitOf(0.18), null);
  assert.ok(Math.abs(zoomed(0.0008, 1) - 0.0007) < 1e-9);
  setLow(118);
  assert.equal(limitOf(0.18), 1);
});

test('点は近づいたときだけ低くし、離れているときの高さと、縁の判定は変えない', () => {
  assert.equal(lower(new Vector3(0, 0, 100.4), 240).length(), 100.4);
  assert.equal(lower(new Vector3(0, 0, 130), 100.1).length(), 130, '風船と衛星は動かさない');
  assert.ok(lower(new Vector3(0, 0, 100.4), 100.07).length() < 100.01);
  for (const far of [118.5, 160, 340]) assert.ok(Math.abs(edgeOf(far) - (100 / far + 0.1)) < 1e-9);
  assert.ok(edgeOf(100.4) < 1);
});

// ---- 地図 ----

test('地図の番号と緯度経度は、互いに戻せる', () => {
  assert.equal(Math.floor(column(2.35, 11)), 1037);
  assert.equal(Math.floor(line(48.86, 11)), 704);
  assert.ok(Math.abs(latOf(line(48.86, 14), 14) - 48.86) < 1e-9 && Math.abs(lngOf(column(-2.35, 14), 14) + 2.35) < 1e-9);
});

test('地図のファイルは、maps.json の範囲にすべてあり、読める', () => {
  for (const [id, levels] of Object.entries(maps as unknown as Record<string, number[][]>)) {
    for (const [z, west, south, east, north] of levels) {
      const [x0, x1, y0, y1] = [column(west, z), column(east, z), line(north, z), line(south, z)].map(Math.floor);
      const files = readdirSync(`public/map/${id}/${z}`);
      assert.equal(files.length, (x1 - x0 + 1) * (y1 - y0 + 1), `${id} の段階${z}`);
      const [x, y] = [column((west + east) / 2, z), line((south + north) / 2, z)].map(Math.floor);
      const { layers } = new VectorTile(new PbfReader(gunzipSync(readFileSync(`public/map/${id}/${z}/${x}-${y}.bin`))));
      assert.ok(layers.earth ?? layers.water, `${id} の段階${z} の中央`);
      for (const name of Object.keys(layers)) assert.ok(['earth', 'water', 'landuse', 'boundaries', 'roads', 'places'].includes(name));
    }
  }
});

test('地域のデータの取得先は、_headers で許可している', () => {
  const headers = readFileSync('public/_headers', 'utf8');
  for (const host of ['opendata.paris.fr', 'meri.digitraffic.fi', 'rata.digitraffic.fi', 'tie.digitraffic.fi', 'data.melbourne.vic.gov.au']) assert.ok(headers.includes(`https://${host} `));
});
