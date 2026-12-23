import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Topology } from 'topojson-specification';
import world from 'world-atlas/countries-50m.json' with { type: 'json' };
import { countryFinder } from '../src/places.ts';

test('緯度経度から国の名前を調べる。飛び地・島・日付変更線の近くも調べ、海の上は null にする', () => {
  const find = countryFinder(world as unknown as Topology);
  const cases: [number, number, string | null][] = [
    [35.68, 139.77, '日本'], [26.21, 127.7, '日本'], [64.8, -147.7, 'アメリカ合衆国'], [66.5, -172, 'ロシア'], [54.71, 20.51, 'ロシア'],
    [-17.8, 178, 'フィジー'], [-80, 0, '南極'], [-29.5, 28.2, 'レソト'], [0, -30, null], [35, 145, null],
  ];
  for (const [lat, lon, name] of cases) assert.equal(find(lat, lon), name, `${lat}, ${lon}`);
});
