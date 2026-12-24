/** オーロラの明るさが変わる周期（ミリ秒） */
const PERIOD = 5000;
/** 最も暗いときと、最も明るいとき。1 は、予測の強さをそのまま示す明るさ。 */
const [LOW, HIGH] = [0.35, 1.25];

/** 目立たせるための明るさの変化。予測の強さとは関係しない。 */
export const auroraPulse = (at: number): number => LOW + (HIGH - LOW) * (0.5 - 0.5 * Math.cos(at / PERIOD * 2 * Math.PI));
