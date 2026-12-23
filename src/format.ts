export const num = (value: number, digits = 1): string => value.toLocaleString('ja-JP', { maximumFractionDigits: digits });
export const coord = (lat: number, lon: number): string =>
  `${lat >= 0 ? '北緯' : '南緯'} ${num(Math.abs(lat), 2)}°　${lon >= 0 ? '東経' : '西経'} ${num(Math.abs(lon), 2)}°`;

/** 数として読めない値は null（欠測）にする。空文字を 0 と読まない。 */
export const numberOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
export const isPlace = (lat: number | null, lon: number | null): boolean =>
  lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

const languages = new Intl.DisplayNames('ja', { type: 'language' });
/** Wikipedia のアドレスの先頭（「ja」など）を言語の名前にする。 */
export function languageName(code: string): string {
  if (code === 'simple') return 'やさしい英語';
  try {
    return languages.of(code) ?? code;
  } catch {
    return code;
  }
}
