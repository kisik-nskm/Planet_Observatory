// 緯度経度から国の番号を引く表 worker/nations.json を、world-atlas の国の形から作る。提供元には接続しない。
// 使い方： node scripts/make-nations.mjs
//
// Worker の無料プランの処理時間では、国の形の内側かを要求のたびに計算できないため、0.1度ごとの答えを先に作っておく。
// 1度の升目に国が1つなら、国の番号だけを書く。2つ以上なら、升目の中の 10×10 の答えを、南西から順に「何番目の国が何個続くか」で書く。
// 海の所には、同じ升目の中で最も近い国を入れる。国の無い升目は書かない。

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { feature } from 'topojson-client';

const FINE = 10;
const [WIDTH, HEIGHT] = [360 * FINE, 180 * FINE];
const world = JSON.parse(readFileSync(createRequire(import.meta.url).resolve('world-atlas/countries-50m.json'), 'utf8'));
const ids = [null];
const map = new Uint16Array(WIDTH * HEIGHT);

for (const { id, geometry } of feature(world, world.objects.countries).features) {
  if (id === undefined || geometry === null) continue;
  const mark = ids.push(String(id).padStart(3, '0')) - 1;
  for (const rings of geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates) {
    // 緯度の線ごとに、輪郭と交わる経度を求め、1つ目から2つ目、3つ目から4つ目の間を塗る。
    const crossings = new Map();
    for (const ring of rings) for (let at = 1; at < ring.length; at += 1) {
      const [[ax, ay], [bx, by]] = [ring[at - 1], ring[at]];
      const [low, high] = [Math.min(ay, by), Math.max(ay, by)];
      for (let row = Math.max(Math.ceil((low + 90) * FINE - 0.5), 0); row < HEIGHT && (row + 0.5) / FINE - 90 < high; row += 1) {
        const lat = (row + 0.5) / FINE - 90;
        if (lat < low) continue;
        if (!crossings.has(row)) crossings.set(row, []);
        crossings.get(row).push((bx - ax) * (lat - ay) / (by - ay) + ax);
      }
    }
    for (const [row, lons] of crossings) {
      lons.sort((a, b) => a - b);
      for (let at = 0; at + 1 < lons.length; at += 2) {
        const [from, to] = [Math.ceil((lons[at] + 180) * FINE - 0.5), Math.floor((lons[at + 1] + 180) * FINE - 0.5)];
        if (from <= to) map.fill(mark, row * WIDTH + Math.max(from, 0), row * WIDTH + Math.min(to, WIDTH - 1) + 1);
      }
    }
  }
}

const cells = {};
for (let south = 0; south < 180; south += 1) for (let west = 0; west < 360; west += 1) {
  const cell = Array.from({ length: FINE * FINE }, (_, at) => map[(south * FINE + Math.floor(at / FINE)) * WIDTH + west * FINE + at % FINE]);
  const land = cell.flatMap((mark, at) => (mark === 0 ? [] : { mark, x: at % FINE, y: Math.floor(at / FINE) }));
  const marks = [...new Set(land.map(({ mark }) => mark))];
  if (marks.length === 0) continue;
  const key = south * 360 + west;
  if (marks.length === 1) { cells[key] = ids[marks[0]]; continue; }
  const filled = cell.map((mark, at) => {
    if (mark !== 0) return mark;
    const away = ({ x, y }) => (x - at % FINE) ** 2 + (y - Math.floor(at / FINE)) ** 2;
    return land.reduce((best, each) => (away(each) < away(best) ? each : best)).mark;
  });
  const runs = [];
  for (const mark of filled) {
    const order = marks.indexOf(mark);
    if (runs.at(-1)?.[0] === order) runs.at(-1)[1] += 1;
    else runs.push([order, 1]);
  }
  cells[key] = `${marks.map((mark) => ids[mark]).join(',')}:${runs.map(([order, count]) => `${order}x${count}`).join(' ')}`;
}
const text = `${JSON.stringify(cells)}\n`;
writeFileSync(new URL('../worker/nations.json', import.meta.url), text);
console.log(`${Object.keys(cells).length}升目（国が2つ以上：${Object.values(cells).filter((each) => each.includes(':')).length}）、${text.length.toLocaleString('ja-JP')}バイト`);
