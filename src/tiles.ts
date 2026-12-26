import { Vector3, type Camera } from 'three';

/** 細かい画像は、地球全体を横16、縦8に分けてある。1枚は22.5度四方。 */
export const [COLS, ROWS] = [16, 8];
/** 1枚の画素数は SIZE 四方。周りの EDGE 画素は隣の画像と重なり、残りの CORE 四方が22.5度にあたる。 */
export const [SIZE, EDGE] = [1024, 8];
export const CORE = SIZE - EDGE * 2;
/** 地球の中心からの距離（地球の半径を100とする）が START より近いときに細かい画像を使い、STOP より遠くなったらやめる。 */
export const [START, STOP] = [155, 165];
/** 同時に使う枚数の上限。端末のメモリーを使いすぎないため。 */
export const LIMIT = 20;

const [ACROSS, DOWN] = [32, 20];
const ray = new Vector3();

/**
 * 画面に入っている画像の番号（row × COLS + col）。画面の中央に近い順に並べる。
 * 地球は原点にあり、半径は100。画面を縦横に区切った点から地表へ線を伸ばして調べる。
 */
export function visibleTiles(camera: Camera): number[] {
  const near = new Map<number, number>();
  camera.updateMatrixWorld();
  const eye = camera.position;
  const outside = eye.lengthSq() - 100 * 100;
  for (let j = 0; j <= DOWN; j += 1) {
    for (let i = 0; i <= ACROSS; i += 1) {
      const [x, y] = [i / ACROSS * 2 - 1, 1 - j / DOWN * 2];
      ray.set(x, y, 0.5).unproject(camera).sub(eye).normalize();
      const along = -eye.dot(ray);
      const inside = along * along - outside;
      // 表示する場所の幅が0のときは、数値にならない。
      if (!(inside >= 0 && along >= 0)) continue;
      const tile = tileAt(ray.multiplyScalar(along - Math.sqrt(inside)).add(eye));
      near.set(tile, Math.min(near.get(tile) ?? Infinity, x * x + y * y));
    }
  }
  return [...near].sort((a, b) => a[1] - b[1]).map(([tile]) => tile);
}

/** 地表の点を含む画像の番号。three-globe は、経度0度を z 軸、東経90度を x 軸の向きに置く。 */
export function tileAt({ x, y, z }: { x: number; y: number; z: number }): number {
  const col = Math.floor((Math.atan2(x, z) / (2 * Math.PI) + 0.5) * COLS) % COLS;
  const row = Math.min(Math.floor(Math.acos(Math.min(Math.max(y / 100, -1), 1)) / Math.PI * ROWS), ROWS - 1);
  return row * COLS + col;
}
