import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approach, limitOf, zoomOfKey, zoomed } from '../src/zoom.ts';

const press = (key: string, more = {}) => zoomOfKey({ key, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...more });

test('1回の拡大で地表までの距離が3割減り、縮小で元に戻る', () => {
  assert.ok(Math.abs(zoomed(2, 1) - 1.4) < 1e-9);
  assert.ok(Math.abs(zoomed(zoomed(2, 1), -1) - 2) < 1e-9);
});

test('拡大と縮小を繰り返すと、ホイールと同じ範囲の端で止まる', () => {
  let near = 2.4;
  let far = 2.4;
  assert.equal(limitOf(near), null);
  for (let count = 0; count < 20; count += 1) [near, far] = [zoomed(near, 1), zoomed(far, -1)];
  assert.ok(Math.abs(near - 0.18) < 1e-9);
  assert.equal(far, 7);
  assert.equal(limitOf(near), 1);
  assert.equal(limitOf(far), -1);
});

test('なめらかに近づき、行き過ぎずに目標の距離になる', () => {
  let altitude = 2;
  for (let frame = 0; frame < 60; frame += 1) {
    const next = approach(altitude, 1.4, 16);
    assert.ok(next <= altitude && next >= 1.4);
    altitude = next;
  }
  assert.equal(altitude, 1.4);
});

test('動きを減らす設定では、すぐに目標の距離になる', () => {
  assert.equal(approach(2, 1.4, Infinity), 1.4);
});

test('+ と - だけを受け付け、Ctrl などと一緒のときと変換中は受け付けない', () => {
  assert.equal(press('+'), 1);
  assert.equal(press('-'), -1);
  assert.equal(press('='), null);
  for (const more of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) assert.equal(press('+', more), null);
});
