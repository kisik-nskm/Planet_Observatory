/** 地球の半径を100としたときの、カメラと地球の中心の距離の範囲。 */
export const [NEAR, FAR] = [118, 800];
const HIGH = FAR / 100 - 1;
let LOW = NEAR / 100 - 1;
/** いちばん近づける距離を変える。 */
export const setLow = (near: number): void => { LOW = near / 100 - 1; };
/** 1回の拡大で、地表までの距離をこの割合にする。縮小は、この割合で割る。 */
const RATIO = 0.7;
/** なめらかに動かすときの、残りの差が約37%になるまでの時間（ミリ秒） */
const EASE = 90;

/** 拡大は 1、縮小は -1。 */
export type Zoom = 1 | -1;

/** 1回拡大か縮小をした後の、地表までの距離（地球の半径を1とする）。 */
export const zoomed = (altitude: number, zoom: Zoom): number =>
  Math.min(Math.max(zoom === 1 ? altitude * RATIO : altitude / RATIO, LOW), HIGH);

/** passed ミリ秒の間に、altitude から goal へ近づいた距離。差がわずかになったら goal にする。 */
export function approach(altitude: number, goal: number, passed: number): number {
  const rest = Math.log(altitude / goal) * Math.exp(-passed / EASE);
  return Math.abs(rest) < 0.002 ? goal : goal * Math.exp(rest);
}

/** それ以上変えられない向き。途中の距離では null。 */
export const limitOf = (altitude: number): Zoom | null => (altitude <= LOW * 1.006 ? 1 : altitude >= HIGH - 0.001 ? -1 : null);

/** 押したキーが表す向き。Ctrl などと一緒に押したキーは、ブラウザーの操作に任せる。 */
export function zoomOfKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing'>): Zoom | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return null;
  return event.key === '+' ? 1 : event.key === '-' ? -1 : null;
}
