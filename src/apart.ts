import type { Shape } from './model.ts';

/** 点の半径の、画面での最小と最大（ピクセル） */
export const LEAST: Record<Shape, number> = { orb: 2.7, ring: 4.4, diamond: 2.7, target: 2.7, square: 1.5, speck: 1, arc: 2.7, triangle: 2.2, plus: 2.2, drift: 1.9, dish: 2.8, disc: 2.6, block: 2.8 };
export const MOST = 12;
/** 点の中心から、形の端までの長さ。半径を1とする。target は外側の輪まで含む。 */
export const REACH: Record<Shape, number> = { orb: 1.05, ring: 1.05, diamond: 1.2, target: 1.85, square: 1.3, speck: 1.05, arc: 1.05, triangle: 1.3, plus: 1.15, drift: 1.2, dish: 1.05, disc: 1.05, block: 1.3 };
/** 選んだ点に付ける輪の、外側の端 */
export const CHOSEN_REACH = 2.2;

/** 画面での点。x と y は元の位置、half は中心から端までの長さ、dx と dy はずらしている距離（ピクセル）。 */
export interface Dot { x: number; y: number; half: number; dx: number; dy: number }

/** 隣り合う点の間を空ける長さ（ピクセル） */
const GAP = 0.5;
/** 元の位置へ近づけるとき、1回でずらす距離をこの割合にする。 */
const BACK = 0.94;

/** 重なる点どうしを、同じ距離ずつ反対の向きへ離す。dots は x の小さい順。 */
function part(dots: Dot[], widest: number): void {
  for (let at = 0; at < dots.length; at += 1) {
    const a = dots[at];
    for (let to = at + 1; to < dots.length; to += 1) {
      const b = dots[to];
      const right = b.x + b.dx - a.x - a.dx;
      if (right > a.half + widest + GAP) break;
      const down = b.y + b.dy - a.y - a.dy;
      const need = a.half + b.half + GAP;
      const away = Math.hypot(right, down);
      if (away >= need) continue;
      // 同じ位置の点は、左右に並べる。
      const [side, rise] = away < 0.01 ? [1, 0] : [right / away, down / away];
      const push = (need - away) / 2;
      a.dx -= side * push;
      a.dy -= rise * push;
      b.dx += side * push;
      b.dy += rise * push;
    }
  }
}

/** いまの位置の、x の小さい順に並べ直す。ほとんど並んでいるので、隣との入れ替えで済ませる。 */
function sort(dots: Dot[]): void {
  for (let at = 1; at < dots.length; at += 1) {
    const dot = dots[at];
    const x = dot.x + dot.dx;
    let to = at - 1;
    for (; to >= 0 && dots[to].x + dots[to].dx > x; to -= 1) dots[to + 1] = dots[to];
    dots[to + 1] = dot;
  }
}

/**
 * どの点も重ならないように、dx と dy を決める。元の位置へ近づけることと、重なりを離すことを繰り返すので、重ならない点は元の位置に戻る。
 * 前の dx と dy から続けて計算する。rounds は繰り返す回数。
 */
export function spread(dots: Dot[], rounds: number): void {
  const widest = Math.max(0, ...dots.map(({ half }) => half));
  const order = [...dots].sort((a, b) => a.x + a.dx - b.x - b.dx);
  for (let round = 0; round < rounds; round += 1) {
    for (const dot of order) {
      dot.dx = Math.abs(dot.dx) < 0.05 ? 0 : dot.dx * BACK;
      dot.dy = Math.abs(dot.dy) < 0.05 ? 0 : dot.dy * BACK;
    }
    sort(order);
    part(order, widest);
  }
  for (let round = 0; round < 6; round += 1) {
    sort(order);
    part(order, widest);
  }
}
