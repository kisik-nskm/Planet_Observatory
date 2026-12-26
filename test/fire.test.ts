import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { fireSet } from '../src/feeds/fire.ts';
import { gather } from '../src/fires.ts';
import worker from '../worker/index.ts';

// 下の値はすべて、試験のために作ったもの。提供元には接続しない。

const HEAD = 'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight';
const row = (lat: number | string, lon: number, day: string, time: string, trust: string, power: number | string): string => `${lat},${lon},330,0.5,0.5,${day},${time},N20,${trust},2.0NRT,300,${power},D`;
const NOW = Date.parse('2026-12-26T10:00:00Z');
const FROM = NOW - 24 * 3_600_000;
afterEach(() => mock.restoreAll());

test('2つのファイルの検出を1度の升目にまとめ、信頼度の低いもの、24時間より古いもの、読めないものを除く', () => {
  const first = [HEAD, row(10.2, 20.2, '2026-12-25', '1001', 'nominal', 5), row(10.4, 20.6, '2026-12-26', '0005', 'high', 90.5), row(10.5, 20.5, '2026-12-26', '0100', 'low', 999),
    row(10.5, 20.5, '2026-12-25', '1000', 'nominal', 999), row('x', 20.5, '2026-12-26', '0100', 'nominal', 999)].join('\n');
  const second = [HEAD, row(10.6, 20.7, '2026-12-26', '745', 'nominal', ''), row(-0.5, -0.5, '2026-12-26', '0100', 'nominal', 1), ''].join('\r\n');
  const cells = gather([first, second], FROM);
  assert.deepEqual(cells.map(({ id, count }) => [id, count]), [['10,20', 3], ['-1,-1', 1]]);
  const [cell] = cells;
  assert.ok(Math.abs(cell.lat - 10.4) < 1e-9 && Math.abs(cell.lon - 20.5) < 1e-9);
  assert.equal(cell.power, 90.5);
  assert.equal(cell.first, Date.parse('2026-12-25T10:01:00Z'));
  assert.equal(cell.last, Date.parse('2026-12-26T07:45:00Z'));
});

test('列の無い応答は失敗にし、見出しの行だけのファイルは0件にする', () => {
  assert.throws(() => gather(['<!DOCTYPE html>\n<html>'], FROM), /列 latitude/);
  assert.deepEqual(gather([HEAD], FROM), []);
  assert.deepEqual(fireSet([], () => null, NOW), { items: [] });
});

test('火災と決めつけず、国の名前は使うときにだけ調べ、吹き出しは検出の多い40か所だけにする', () => {
  let calls = 0;
  const cells = Array.from({ length: 60 }, (_, index) => ({ id: String(index), lat: 1, lon: index, count: 1200 - index, power: 1, first: FROM, last: NOW }));
  const { items, scope } = fireSet(cells, () => { calls += 1; return null; }, NOW);
  assert.equal(items.filter(({ comments }) => comments).length, 40);
  assert.equal(calls, 40);
  assert.equal(items[50].title, '海の上か沿岸　1,150回');
  assert.equal(items[50].title, items[50].title);
  assert.equal(calls, 41);
  assert.ok(items[0].facts.some(([, value]) => value === '不明（火災とは限りません）'));
  assert.match(scope!, /^検出 70,230回　最新の観測 19:00$/);
});

test('Worker は、FIRMS のファイルを変えずに渡し、失敗の内容は渡さない', async () => {
  let answer = (): Response => new Response('a,b\n1,2');
  const urls: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string) => { urls.push(url); return answer(); });
  mock.method(console, 'error', () => {});
  const get = (path: string, method = 'GET') => worker.fetch(new Request(`https://example.com${path}`, { method }), { RADAR_TOKEN: 'EXAMPLE-VALUE' });
  assert.equal((await get('/api/firms/other')).status, 404);
  assert.equal((await get('/api/firms/noaa20', 'POST')).status, 405);
  assert.equal(urls.length, 0);
  const good = await get('/api/firms/noaa21');
  assert.deepEqual([good.status, good.headers.get('content-type'), await good.text()], [200, 'text/plain; charset=utf-8', 'a,b\n1,2']);
  assert.match(urls[0], /^https:\/\/firms\.modaps\.eosdis\.nasa\.gov\/.*J2_VIIRS_C2_Global_24h\.csv$/);
  answer = () => new Response('DETAIL', { status: 429, headers: { 'retry-after': '40' } });
  const busy = await get('/api/firms/noaa20');
  assert.deepEqual([busy.status, busy.headers.get('retry-after'), await busy.text()], [429, '40', '{}']);
  answer = () => new Response('DETAIL', { status: 500 });
  const failed = await get('/api/firms/noaa20');
  assert.deepEqual([failed.status, await failed.text()], [502, '{}']);
});
