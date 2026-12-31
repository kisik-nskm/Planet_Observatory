const RAD = Math.PI / 180;

/** 地図の1枚の番号（段階 z の、左から x 枚目、上から y 枚目）と、緯度経度の対応。小数の部分は、1枚の中の位置。 */
export const column = (lng: number, z: number): number => (lng + 180) / 360 * 2 ** z;
export const line = (lat: number, z: number): number => (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2 * 2 ** z;
export const lngOf = (x: number, z: number): number => x / 2 ** z * 360 - 180;
export const latOf = (y: number, z: number): number => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) / RAD;

/** src/assets/maps.json に書く、地域の地図の段階と範囲（度）。 */
export type Level = [z: number, west: number, south: number, east: number, north: number];
