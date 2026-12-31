// 地域のレイヤーを選んだときの地図（public/map/）を作り直す。地図を新しくするときと、地域を加えるときに使う。
// 使い方： node scripts/make-map.mjs <配布ファイルの日付> <地域の id>
//   例： node scripts/make-map.mjs 20261229 paris
//
// 範囲は src/assets/maps.json に、[段階, 西, 南, 東, 北] で書く。
// Protomaps の配布ファイル（https://maps.protomaps.com/builds/ 。過去1週間分だけある）から、必要な範囲だけを取得する。
// 画面で使う形と属性だけを残し、gzip で圧縮して保存する。

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { PbfReader, PbfWriter } from 'pbf';
import { PMTiles } from 'pmtiles';
import { column, line } from '../src/mercator.ts';

const [date, id] = process.argv.slice(2);
const levels = JSON.parse(await readFile('src/assets/maps.json', 'utf8'))[id];
if (!/^\d{8}$/.test(date ?? '') || !levels) throw new Error('配布ファイルの日付と、src/assets/maps.json にある地域の id を指定してください');

const GREEN = new Set(['park', 'forest', 'wood', 'cemetery', 'grass', 'garden', 'nature_reserve', 'national_park', 'golf_course', 'recreation_ground', 'pitch']);
const PLACES = new Set(['city', 'town', 'village', 'suburb', 'quarter', 'state', 'province']);
/** 地名は日本語があれば日本語、無ければ現地の名前。 */
const named = (from, rest) => { const name = from['name:ja'] ?? from.name; return name ? { ...rest, name } : rest; };
/** 層ごとに、残す属性を返す。null は、描かないので捨てる。 */
const KEEP = {
  earth: ({ kind }) => (kind === 'earth' ? {} : null),
  water: (from) => (['swimming_pool', 'fountain'].includes(from.kind) ? null : named(from, { kind: from.kind })),
  landuse: ({ kind }) => (GREEN.has(kind) ? {} : null),
  boundaries: ({ kind }) => (kind === 'country' ? {} : null),
  roads: ({ kind }, z) => (['highway', 'major_road', 'rail'].includes(kind) || z >= 13 && kind === 'minor_road' ? { kind } : null),
  places: (from) => (from.kind !== 'country' && (from.kind_detail === undefined || PLACES.has(from.kind_detail)) ? named(from, { rank: Number(from.population_rank ?? 0) }) : null),
};

// 形式は https://github.com/mapbox/vector-tile-spec/tree/master/2.1 。
const endOf = (pbf) => pbf.readVarint() + pbf.pos;

function readValue(pbf) {
  const end = endOf(pbf);
  let value;
  while (pbf.pos < end) {
    const tag = pbf.readVarint() >> 3;
    value = tag === 1 ? pbf.readString() : tag === 2 ? pbf.readFloat() : tag === 3 ? pbf.readDouble() : tag === 4 ? pbf.readVarint64()
      : tag === 5 ? pbf.readVarint() : tag === 6 ? pbf.readSVarint() : pbf.readBoolean();
  }
  return value;
}

function readShape(pbf) {
  const end = endOf(pbf);
  const shape = { tags: [], type: 0, geometry: new Uint8Array() };
  while (pbf.pos < end) {
    const head = pbf.readVarint();
    if (head >> 3 === 2) for (const last = endOf(pbf); pbf.pos < last;) shape.tags.push(pbf.readVarint());
    else if (head >> 3 === 3) shape.type = pbf.readVarint();
    else if (head >> 3 === 4) shape.geometry = pbf.readBytes();
    else pbf.skip(head);
  }
  return shape;
}

function readLayer(pbf) {
  const end = endOf(pbf);
  const layer = { name: '', extent: 4096, keys: [], values: [], shapes: [] };
  while (pbf.pos < end) {
    const head = pbf.readVarint();
    const tag = head >> 3;
    if (tag === 1) layer.name = pbf.readString();
    else if (tag === 2) layer.shapes.push(readShape(pbf));
    else if (tag === 3) layer.keys.push(pbf.readString());
    else if (tag === 4) layer.values.push(readValue(pbf));
    else if (tag === 5) layer.extent = pbf.readVarint();
    else pbf.skip(head);
  }
  return layer;
}

function slim(bytes, z) {
  const [from, to] = [new PbfReader(bytes), new PbfWriter()];
  while (from.pos < from.length) {
    const head = from.readVarint();
    if (head >> 3 !== 3) { from.skip(head); continue; }
    const { name, extent, keys, values, shapes } = readLayer(from);
    if (!KEEP[name]) continue;
    const [newKeys, newValues] = [[], []];
    const at = (list, each) => { const found = list.indexOf(each); return found < 0 ? list.push(each) - 1 : found; };
    const kept = shapes.flatMap((shape) => {
      const all = {};
      for (let index = 0; index < shape.tags.length; index += 2) all[keys[shape.tags[index]]] = values[shape.tags[index + 1]];
      const rest = KEEP[name](all, z);
      return rest ? [{ ...shape, tags: Object.entries(rest).flatMap(([key, value]) => [at(newKeys, key), at(newValues, value)]) }] : [];
    });
    if (kept.length === 0) continue;
    to.writeMessage(3, (_, layer) => {
      layer.writeVarintField(15, 2);
      layer.writeStringField(1, name);
      for (const { tags, type, geometry } of kept) {
        layer.writeMessage(2, (_, shape) => {
          if (tags.length > 0) shape.writePackedVarint(2, tags);
          shape.writeVarintField(3, type);
          shape.writeBytesField(4, geometry);
        }, null);
      }
      for (const key of newKeys) layer.writeStringField(3, key);
      for (const value of newValues) layer.writeMessage(4, (_, each) => (typeof value === 'string' ? each.writeStringField(1, value) : each.writeVarintField(5, value)), null);
      layer.writeVarintField(5, extent);
    }, null);
  }
  return to.finish();
}

const file = new PMTiles(`https://build.protomaps.com/${date}.pmtiles`);
const out = `public/map/${id}`;
const jobs = levels.flatMap(([z, west, south, east, north]) => {
  const [x0, x1, y0, y1] = [column(west, z), column(east, z), line(north, z), line(south, z)].map(Math.floor);
  return Array.from({ length: (x1 - x0 + 1) * (y1 - y0 + 1) }, (_, at) => [z, x0 + at % (x1 - x0 + 1), y0 + Math.floor(at / (x1 - x0 + 1))]);
});
await rm(out, { recursive: true, force: true });
for (const [z] of levels) await mkdir(`${out}/${z}`, { recursive: true });
const sums = {};
await Promise.all(Array.from({ length: 12 }, async () => {
  for (let job = jobs.pop(); job; job = jobs.pop()) {
    const [z, x, y] = job;
    const tile = await file.getZxy(z, x, y);
    if (!tile) throw new Error(`配布ファイルに ${z}/${x}/${y} がありません`);
    const bytes = gzipSync(slim(new Uint8Array(tile.data), z), { level: 9 });
    await writeFile(`${out}/${z}/${x}-${y}.bin`, bytes);
    for (const key of [`段階${z}`, '合計']) {
      const sum = sums[key] ??= { 枚数: 0, バイト: 0, 最大: 0 };
      [sum.枚数, sum.バイト, sum.最大] = [sum.枚数 + 1, sum.バイト + bytes.length, Math.max(sum.最大, bytes.length)];
    }
  }
}));
console.table(sums);
