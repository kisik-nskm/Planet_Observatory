import { gstime, json2satrec, propagate, type SatRec } from 'satellite.js';

export type { SatRec };
const EARTH = 6371;

/** 時間軸で表示している時刻と、いまの時刻との差（ミリ秒）。人工衛星の位置と吹き出しを、表示する時刻に合わせる。 */
export const shown = { shift: 0 };

/** ある時刻の、計算した位置。x・y・z は地球の中心からの向き（長さ1。three-globe の座標）。 */
export interface Fix { lat: number; lon: number; km: number; speed: number; x: number; y: number; z: number }

export const satrec = (row: Record<string, string>): SatRec => json2satrec(row as never);

/** 軌道のデータから SGP4 で位置を計算する。計算できないとき（落下した後など）は null。 */
export function locate(rec: SatRec, at: number): Fix | null {
  const date = new Date(at);
  const state = propagate(rec, date);
  if (!state || !state.position || typeof state.position === 'boolean') return null;
  const { x, y, z } = state.position;
  const turn = gstime(date);
  const r = Math.hypot(x, y, z);
  if (!Number.isFinite(r) || r < EARTH) return null;
  const east = (y * Math.cos(turn) - x * Math.sin(turn)) / r;
  const front = (x * Math.cos(turn) + y * Math.sin(turn)) / r;
  const v = state.velocity as { x: number; y: number; z: number };
  return {
    lat: Math.asin(z / r) * 180 / Math.PI, lon: Math.atan2(east, front) * 180 / Math.PI, km: r - EARTH,
    speed: Math.hypot(v.x, v.y, v.z), x: east, y: z / r, z: front,
  };
}

/** 画面での高さ（地球の半径を1とする）。近い軌道はほぼ実際の高さで、遠い軌道ほど縮める。 */
export const squash = (km: number): number => 0.17 * Math.log1p(km / 1000);
