import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PerspectiveCamera } from 'three';
import { spread, type Dot } from '../src/apart.ts';
import { Lights, type Light } from '../src/points.ts';

const dot = (x: number, y: number, half = 10): Dot => ({ x, y, half, dx: 0, dy: 0 });
/** 重なりの最大の深さ（ピクセル）。重ならないときは0以下。 */
const deepest = (dots: Dot[]): number => Math.max(...dots.flatMap((a, at) => dots.slice(at + 1).map((b) => a.half + b.half - Math.hypot(a.x + a.dx - b.x - b.dx, a.y + a.dy - b.y - b.dy))));

test('重ならない点は、元の位置から動かさない', () => {
  const dots = [dot(0, 0), dot(30, 0), dot(0, 25), dot(200, 100)];
  spread(dots, 80);
  assert.ok(dots.every(({ dx, dy }) => dx === 0 && dy === 0));
});

test('重なる2つの点は、同じ距離ずつ動いて離れる。同じ位置の点は左右に並ぶ', () => {
  const near = [dot(0, 0), dot(0, 6)];
  spread(near, 80);
  assert.ok(deepest(near) <= 0.01);
  assert.ok(Math.abs(near[0].dy + near[1].dy) < 1e-6 && near[0].dy < 0 && near[0].dx === 0);
  const same = [dot(50, 50), dot(50, 50), dot(50, 50, 4)];
  spread(same, 80);
  assert.ok(deepest(same) <= 0.5);
  assert.ok(same.every(({ dy }) => dy === 0));
  assert.equal(new Set(same.map(({ dx }) => Math.round(dx))).size, 3);
});

test('多くの点が集まる所でも、重なりをなくす。離れれば元の位置に戻す', () => {
  let seed = 11;
  const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const dots = Array.from({ length: 200 }, () => dot(random() * 300, random() * 200, 3 + random() * 9));
  assert.ok(deepest(dots) > 5);
  spread(dots, 80);
  for (let frame = 0; frame < 60; frame += 1) spread(dots, 2);
  assert.ok(deepest(dots) < 0.5, `${deepest(dots)}`);
  for (const each of dots) Object.assign(each, { x: each.x * 40, y: each.y * 40 });
  for (let frame = 0; frame < 120; frame += 1) spread(dots, 2);
  assert.ok(dots.filter(({ dx, dy }) => dx === 0 && dy === 0).length > 190);
});

const light = (key: string, apart = true): Light => ({ key, position: { x: 0, y: 0, z: 100 }, color: '#ffffff', shape: 'plus', radius: 1, chosen: false, apart, shift: { x: 0, y: 0 } });
const draw = (lights: Lights): void => {
  const camera = new PerspectiveCamera(50, 1);
  camera.position.z = 300;
  camera.updateMatrixWorld();
  const render = lights.object.onBeforeRender as unknown as (renderer: object, scene: null, camera: PerspectiveCamera) => void;
  render({ domElement: { clientWidth: 900, clientHeight: 900 }, getPixelRatio: () => 1 }, null, camera);
};
const apartBy = ([a, b]: Light[]): number => Math.hypot(a.shift.x - b.shift.x, a.shift.y - b.shift.y);

test('描く点の重なりをなくす。取得し直して点を作り直しても、ずらした位置から続ける', () => {
  const lights = new Lights(false);
  const pair = [light('a'), light('b')];
  lights.set(pair);
  draw(lights);
  const distance = apartBy(pair);
  assert.ok(distance > 10);
  const again = [light('a'), light('b')];
  lights.set(again);
  assert.ok(Math.abs(apartBy(again) - distance) < 1);
  assert.equal(lights.object.geometry.getAttribute('aShift').getX(0), Math.fround(again[0].shift.x));
});

test('自然科学編の点は動かさない', () => {
  const lights = new Lights(true);
  const pair = [light('a', false), light('b', false)];
  lights.set(pair);
  draw(lights);
  assert.equal(apartBy(pair), 0);
});
