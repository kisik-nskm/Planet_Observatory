import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRAG, Touch } from '../src/touch.ts';

const press = (more: object = {}) => ({
  pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: 100, clientY: 100, button: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...more,
});
const at = (clientX: number, pointerId = 1) => ({ pointerId, clientX, clientY: 100 });

test('地球の上では、押した時点で始まる', () => {
  for (const pointerType of ['mouse', 'touch', 'pen']) {
    const touch = new Touch();
    assert.equal(touch.down(press({ pointerType }), true), true);
    assert.equal(touch.move(at(200)), false);
  }
});

test('地球の外では、押しただけでは始まらず、ドラッグで動いたときに一度だけ始まる', () => {
  const touch = new Touch();
  assert.equal(touch.down(press(), false), false);
  assert.equal(touch.move(at(100 + DRAG)), false);
  assert.equal(touch.move(at(101 + DRAG)), true);
  assert.equal(touch.move(at(150)), false);
});

test('離した後に動かしても始まらない', () => {
  const touch = new Touch();
  touch.down(press(), false);
  touch.up({ pointerId: 1 });
  assert.equal(touch.move(at(200)), false);
});

test('2本指では、地球の外でも2本目が触れた時点で始まる', () => {
  const touch = new Touch();
  assert.equal(touch.down(press({ pointerType: 'touch' }), false), false);
  assert.equal(touch.down(press({ pointerType: 'touch', pointerId: 2, isPrimary: false }), false), true);
});

test('地球の向きを変えないボタンの操作では始まらない', () => {
  for (const more of [{ button: 1 }, { button: 2 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
    const touch = new Touch();
    assert.equal(touch.down(press(more), true), false);
    assert.equal(touch.move(at(200)), false);
  }
});

test('離したことが伝わらなかった指が残っていても、次の1本指を2本指とみなさない', () => {
  const touch = new Touch();
  touch.down(press({ pointerType: 'touch', pointerId: 1 }), false);
  assert.equal(touch.down(press({ pointerType: 'touch', pointerId: 2 }), false), false);
});
