import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { PerspectiveCamera } from 'three';
import { COLS, LIMIT, ROWS, START, tileAt, visibleTiles } from '../src/tiles.ts';
import { monthOf } from '../src/time.ts';

const place = (lat: number, lng: number, r = 100) => {
  const [up, turn] = [lat * Math.PI / 180, lng * Math.PI / 180];
  return { x: r * Math.cos(up) * Math.sin(turn), y: r * Math.sin(up), z: r * Math.cos(up) * Math.cos(turn) };
};
const camera = (lat: number, lng: number, distance: number, aspect = 1.6) => {
  const view = new PerspectiveCamera(50, aspect, 0.1, 5000);
  const { x, y, z } = place(lat, lng, distance);
  view.position.set(x, y, z);
  view.lookAt(0, 0, 0);
  view.updateMatrixWorld();
  return view;
};

test('月は日本時間で決まる', () => {
  assert.equal(monthOf(Date.parse('2026-12-31T14:59:59Z')), '12');
  assert.equal(monthOf(Date.parse('2026-12-31T15:00:00Z')), '01');
});

test('地表の点から、画像の列と行が決まる', () => {
  assert.equal(tileAt(place(35.7, 139.8)), 2 * COLS + 14);
  assert.equal(tileAt(place(-33.9, -70)), 5 * COLS + 4);
  assert.equal(tileAt(place(-90, 0)) >> 4, ROWS - 1);
});

test('いちばん拡大すると、中央の画像を先頭に数枚だけになる', () => {
  const seen = visibleTiles(camera(35.7, 139.8, 118));
  assert.equal(seen[0], 2 * COLS + 14);
  assert.ok(seen.length <= 4, `${seen.length}枚`);
});

test('細かい画像を使い始める距離でも、画面に入る枚数は上限に収まる', () => {
  for (let lat = -80; lat <= 80; lat += 10) {
    const { length } = visibleTiles(camera(lat, 11, START, 0.55));
    assert.ok(length > 0 && length <= LIMIT, `緯度${lat}で${length}枚`);
  }
});

test('表示する場所の幅が0のときは、どの画像も求めない', () => {
  assert.deepEqual(visibleTiles(camera(0, 0, 118, NaN)), []);
});

test('12か月と夜の画像が、1枚も欠けずにそろっている', () => {
  for (const name of [...Array.from({ length: 12 }, (_, at) => String(at + 1).padStart(2, '0')), 'night']) {
    assert.ok(statSync(`public/surface/${name}.webp`).size > 0);
    const files = new Set(readdirSync(`public/surface/${name}`));
    assert.equal(files.size, COLS * ROWS);
    for (let id = 0; id < COLS * ROWS; id += 1) assert.ok(files.has(`${id % COLS}-${Math.floor(id / COLS)}.webp`));
  }
});
