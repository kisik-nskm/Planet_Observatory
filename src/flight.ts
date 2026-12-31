export interface View { lat: number; lng: number; altitude: number }
const STEPS = 80;
const RAD = Math.PI / 180;

/**
 * from から to まで動く間の、カメラの向きと高さ（地球の半径を1とする）。
 * 高さは比で変え、地表を横へ動く速さを高さに比例させるので、画面の中の動きの速さがそろう。遠い場所どうしでは、途中で高く上がる。
 */
export function flight(from: View, to: View): (passed: number) => View {
  const turn = ((to.lng - from.lng) % 360 + 540) % 360 - 180;
  const apart = Math.acos(Math.min(Math.max(Math.sin(from.lat * RAD) * Math.sin(to.lat * RAD) + Math.cos(from.lat * RAD) * Math.cos(to.lat * RAD) * Math.cos(turn * RAD), -1), 1));
  const rise = Math.max(Math.log(apart * 0.8 / Math.max(from.altitude, to.altitude)), 0);
  const altitude = (at: number): number => Math.exp(Math.log(from.altitude) + Math.log(to.altitude / from.altitude) * at + rise * Math.sin(Math.PI * at));
  const sums = [0];
  for (let at = 0; at < STEPS; at += 1) sums.push(sums[at] + altitude((at + 0.5) / STEPS));
  return (passed) => {
    const at = passed < 0.5 ? 2 * passed ** 2 : 1 - 2 * (1 - passed) ** 2;
    const low = Math.min(Math.floor(at * STEPS), STEPS - 1);
    const part = (sums[low] + (sums[low + 1] - sums[low]) * (at * STEPS - low)) / sums[STEPS];
    return { lat: from.lat + (to.lat - from.lat) * part, lng: from.lng + turn * part, altitude: altitude(at) };
  };
}
