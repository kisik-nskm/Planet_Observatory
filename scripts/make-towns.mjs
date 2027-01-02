// フィンランドの町の位置（src/assets/towns.json）を、地図のファイルから作り直す。ふだんは使わない。
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { latOf, lngOf } from '../src/mercator.ts';
import { countryFinder } from '../src/places.ts';

const country = countryFinder(JSON.parse(readFileSync(new URL(import.meta.resolve('world-atlas/countries-50m.json')), 'utf8')));
const towns = new Map();
const z = 7;
for (const file of readdirSync(`public/map/finland/${z}`)) {
  const [x, y] = file.match(/\d+/g).map(Number);
  const layer = new VectorTile(new PbfReader(gunzipSync(readFileSync(`public/map/finland/${z}/${file}`)))).layers.places;
  for (let at = 0; at < (layer?.length ?? 0); at += 1) {
    const shape = layer.feature(at);
    const { name, rank } = shape.properties;
    const [[point]] = shape.loadGeometry();
    const [lat, lng] = [latOf(y + point.y / layer.extent, z), lngOf(x + point.x / layer.extent, z)];
    if (!name || country(lat, lng) !== 'フィンランド') continue;
    if (!(towns.get(name)?.[3] >= rank)) towns.set(name, [name, Number(lat.toFixed(2)), Number(lng.toFixed(2)), rank]);
  }
}
const list = [...towns.values()].sort((a, b) => b[3] - a[3]);
console.log(list.length, list.map(([name, , , rank]) => `${name}${rank}`).join(' '));
writeFileSync('src/assets/towns.json', `[\n${list.map(([name, lat, lng]) => JSON.stringify([name, lat, lng])).join(',\n')}\n]\n`);
