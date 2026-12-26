import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Topology } from 'topojson-specification';
import world from 'world-atlas/countries-50m.json' with { type: 'json' };
import { countryFinder, countryIndex } from '../src/places.ts';

test('緯度経度から国の名前を調べる。飛び地・島・日付変更線の近くも調べ、海の上は null にする', () => {
  const find = countryFinder(world as unknown as Topology);
  const cases: [number, number, string | null][] = [
    [35.68, 139.77, '日本'], [26.21, 127.7, '日本'], [64.8, -147.7, 'アメリカ合衆国'], [66.5, -172, 'ロシア'], [54.71, 20.51, 'ロシア'],
    [-17.8, 178, 'フィジー'], [-80, 0, '南極'], [-29.5, 28.2, 'レソト'], [0, -30, null], [35, 145, null],
  ];
  for (const [lat, lon, name] of cases) assert.equal(find(lat, lon), name, `${lat}, ${lon}`);
});

test('国の点は首都に出す。首都の無い地域は最大の都市、都市データに無い地域は国土の中心、地図に形の無い国は null にする', () => {
  const country = countryIndex(world as unknown as Topology);
  const cases: [string, number, number][] = [
    ['JP', 35.7, 139.7], ['US', 38.9, -77], ['AU', -35.3, 149.1], ['GB', 51.5, -0.1], ['FR', 48.9, 2.3], ['XK', 42.7, 21.2], ['HK', 22.3, 114.2], ['JE', 49.2, -2.1],
    // 都市データの区分だけでは決まらないため、利用者が決めた国・地域
    ['ZA', -25.7, 28.2], ['BO', -19, -65.3], ['CI', 6.8, -5.3], ['MM', 19.8, 96.1], ['TZ', -6.2, 35.8], ['BJ', 6.5, 2.6], ['LK', 6.9, 80], ['IL', 31.8, 35.2], ['PS', 31.9, 35.2],
  ];
  for (const [code, lat, lon] of cases) {
    const { place } = country(code);
    assert.ok(Math.abs(place!.lat - lat) < 0.1 && Math.abs(place!.lon - lon) < 0.1, `${code} ${JSON.stringify(place)}`);
  }
  assert.deepEqual(country('GF'), { name: '仏領ギアナ', place: null });
});
