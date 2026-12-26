// 国・地域の点を出す都市の緯度・経度を、Natural Earth の都市データ（パブリックドメイン）から取り出し、src/assets/capitals.json に書く。
// 使い方： node scripts/make-capitals.mjs
//
// 首都が1つに決まる国は首都、首都の無い地域は最も人口の多い都市にする。地図に形の無い国・地域は書かない。
// 都市データの版か、下の CHOSEN を変えたときだけ実行する。

import { writeFile } from 'node:fs/promises';
import world from 'world-atlas/countries-50m.json' with { type: 'json' };

const SOURCE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_10m_populated_places_simple.geojson';
/** 都市データの区分だけでは首都が1つに決まらないか、法律上の首都と違う国・地域（Issue #45 で利用者が決めたもの）。 */
const CHOSEN = {
  ZA: 'Pretoria', BO: 'Sucre', CI: 'Yamoussoukro', MM: 'Naypyidaw', TZ: 'Dodoma', BJ: 'Porto-Novo', LK: 'Sri Jayawardenepura Kotte', IL: 'Jerusalem', PS: 'Ramallah',
};

const response = await fetch(SOURCE);
if (!response.ok) throw new Error(`都市データを取得できません（${response.status}）`);
const cities = (await response.json()).features.map(({ properties }) => properties);

// 地図データでも都市データでも、コソボには国の記号がない。
const codeOf = ({ id, properties }) => (id === undefined ? (properties.name === 'Kosovo' ? 'XK' : undefined) : new Intl.Locale(`und-${String(id).padStart(3, '0')}`).region);
const codes = [...new Set(world.objects.countries.geometries.map(codeOf).filter(Boolean))].sort();
const inCountry = (code) => cities.filter((city) => (code === 'XK' ? city.adm0name === 'Kosovo' : city.iso_a2 === code));

const places = {};
const report = { largest: [], none: [] };
for (const code of codes) {
  const all = inCountry(code);
  const capitals = all.filter(({ featurecla }) => featurecla === 'Admin-0 capital');
  const chosen = CHOSEN[code] ? all.filter(({ name }) => name === CHOSEN[code]) : capitals;
  if (chosen.length > 1 || (CHOSEN[code] && chosen.length === 0)) throw new Error(`${code} の都市が1つに決まりません：${chosen.map(({ name }) => name).join('、')}`);
  const city = chosen[0] ?? all.toSorted((a, b) => b.pop_max - a.pop_max)[0];
  if (!city) { report.none.push(code); continue; }
  if (!chosen[0]) report.largest.push(`${code} ${city.name}`);
  places[code] = [city.latitude, city.longitude].map((value) => Number(value.toFixed(3)));
}

await writeFile(new URL('../src/assets/capitals.json', import.meta.url), `{\n${Object.entries(places).map(([code, place]) => `  "${code}": ${JSON.stringify(place)}`).join(',\n')}\n}\n`);
console.log(`地図にある国・地域 ${codes.length}、都市が決まったもの ${Object.keys(places).length}`);
console.log(`最も人口の多い都市にしたもの：${report.largest.join('、')}`);
console.log(`都市データに都市の無いもの：${report.none.join('、')}`);
