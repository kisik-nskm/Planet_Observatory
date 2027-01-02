import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { nearTown, parseRoad, parseWalk, roadSource, walkSource } from '../src/feeds/areas.ts';

// 下の値はすべて、試験のために作ったもの。提供元には接続しない。

const NOW = Date.parse('2027-01-02T10:00:00Z');
const MINUTE = 60_000;
const ago = (minutes: number): string => new Date(NOW - minutes * MINUTE).toISOString();
const never = new AbortController().signal;
beforeEach(() => mock.timers.enable({ apis: ['Date'], now: NOW }));
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

// ---- フィンランドの除雪・道路維持管理 ----

const work = (id: number, tasks: string[], minutes = 1, geometry: { type: string; coordinates: number[] | number[][] } | null = { type: 'Point', coordinates: [24.94, 60.17, 0] }, direction: number | null = null) =>
  ({ properties: { id, time: ago(minutes), tasks, direction }, geometry });

test('道路の作業を新しい順に並べ、除雪、凍結防止、そのほかの順に色を決める', () => {
  const { items } = parseRoad({ features: [
    work(1, ['PATCHING'], 9), work(2, ['SALTING'], 5), work(3, ['LEVELLING_OF_ROAD_SURFACE', 'PLOUGHING_AND_SLUSH_REMOVAL'], 2, undefined, 92), work(4, ['NEW_TASK', 'OTHER'], 12), work(5, [], 13),
  ] }, NOW);
  assert.deepEqual(items.map(({ title }) => title), ['除雪、路面をならす作業', '塩の散布', '舗装の補修', 'そのほかの作業', 'そのほかの作業']);
  assert.equal(new Set(items.slice(0, 3).map(({ color }) => color)).size, 3);
  assert.deepEqual(items[0].facts.slice(0, 2), [['場所', 'ヘルシンキ付近'], ['進む向き', '東']]);
  assert.ok(!items[1].facts.some(([name]) => name === '進む向き'));
});

test('線で届いた作業は最後の位置に出し、古いものと場所の無いものは出さない', () => {
  const { items } = parseRoad({ features: [work(1, ['SALTING'], 1, { type: 'LineString', coordinates: [[25, 61], [25.5, 62]] }), work(2, ['SALTING'], 70), work(3, ['SALTING'], 1, null)] }, NOW);
  assert.deepEqual(items.map(({ lat, lon }) => [lat, lon]), [[62, 25.5]]);
});

test('道路の作業が0件のときは、失敗にしない', async () => {
  mock.method(globalThis, 'fetch', async () => new Response('{"features":[]}'));
  assert.deepEqual((await roadSource().load(never)).items, []);
});

test('近い町からの距離を出す', () => {
  assert.equal(nearTown(60.17, 24.94), 'ヘルシンキ付近');
  assert.match(nearTown(69.5, 25), /から約\d+km$/);
});

// ---- メルボルンの歩行者 ----

const sensor = (id: number, ways: [string, string] | null = ['North', 'South']) =>
  ({ location_id: id, sensor_description: `試験 ${id}`, direction_1: ways?.[0] ?? null, direction_2: ways?.[1] ?? null, latitude: -37.81, longitude: 144.96 });
const walk = (id: number, minutes: number, one: number, two: number) =>
  ({ location_id: id, sensing_datetime: ago(minutes), direction_1: one, direction_2: two, total_of_directions: one + two });

test('1分ごとのセンサーと5分ごとのセンサーを、どちらも15分間の人数にする', () => {
  const rows = [...Array.from({ length: 30 }, (_, at) => walk(1, 30 + at, 1, 2)), ...Array.from({ length: 6 }, (_, at) => walk(2, 30 + at * 5, 5, 10))];
  const { items, numbers, observed } = parseWalk([sensor(1), sensor(2)], rows, NOW);
  assert.deepEqual(items.map(({ summary }) => summary), ['15分間に 45人', '15分間に 45人']);
  assert.deepEqual(items[0].facts.slice(1, 4), [['15分間の人数', '45人'], ['北向き', '15人'], ['南向き', '30人']]);
  assert.deepEqual(numbers![0], ['15分間の人数（延べ）', '90', '人']);
  assert.equal(observed, NOW - 30 * MINUTE);
});

test('人数の多い順に並べて色を分け、15分間に記録の無いセンサーは0人としない', () => {
  const { items } = parseWalk([1, 2, 3, 4, 5].map((id) => sensor(id)), [walk(1, 30, 49, 0), walk(2, 30, 199, 0), walk(3, 30, 200, 0), walk(4, 45, 300, 0)], NOW);
  assert.deepEqual(items.map(({ id, summary }) => [id, summary]), [['3', '15分間に 200人'], ['2', '15分間に 199人'], ['1', '15分間に 49人'], ['4', '15分間の記録なし']]);
  assert.equal(new Set(items.map(({ color }) => color)).size, 4);
});

test('向きの名前の無いセンサーは、合計だけを出す', () => {
  const [item] = parseWalk([sensor(1, null)], [walk(1, 30, 3, 4)], NOW).items;
  assert.deepEqual(item.facts.map(([name]) => name), ['現地の時刻', '15分間の人数', '位置']);
  assert.equal(item.summary, '15分間に 7人');
});

test('現地の時刻は、夏時間に合わせる', () => {
  const clockAt = (at: string): string => parseWalk([sensor(1)], [{ ...walk(1, 0, 1, 0), sensing_datetime: at }], Date.parse(at)).items[0].facts[0][1];
  assert.equal(clockAt('2027-01-02T12:25:00+00:00'), '23:25');
  assert.equal(clockAt('2027-07-02T12:25:00+00:00'), '22:25');
});

test('メルボルンの1日より古い記録と、0件は、点にしない', () => {
  assert.deepEqual(parseWalk([sensor(1)], [walk(1, 1441, 1, 1)], NOW).items, []);
  assert.deepEqual(parseWalk([sensor(1)], [], NOW).items, []);
});

test('センサーの場所は、1回取得できたら取得し直さない', async () => {
  const asked: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify(url.includes('sensor-locations') ? [sensor(1)] : [walk(1, 30, 1, 1)]));
  });
  const source = walkSource();
  await source.load(never);
  assert.equal((await source.load(never)).items.length, 1);
  assert.equal(asked.filter((url) => url.includes('sensor-locations')).length, 1);
  assert.equal(asked.filter((url) => url.includes('counts-per-minute')).length, 2);
});
