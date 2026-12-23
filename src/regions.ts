const english = new Intl.DisplayNames('en', { type: 'region' });
const japanese = new Intl.DisplayNames('ja', { type: 'region' });
/** GDELT の英語の国名のうち、Intl の英語の名前と違うもの。 */
const countries = new Map<string, string>([
  ['Burma', 'ミャンマー'], ['Turkey', 'トルコ'], ['Czech Republic', 'チェコ'], ['Gaza Strip', 'ガザ地区'], ['West Bank', 'ヨルダン川西岸'],
  ['Ivory Coast', 'コートジボワール'], ['Hong Kong', '香港'], ['Bosnia-Herzegovina', 'ボスニア・ヘルツェゴビナ'],
]);
for (let first = 65; first < 91; first += 1) {
  for (let second = 65; second < 91; second += 1) {
    const code = String.fromCharCode(first, second);
    const name = english.of(code);
    if (name && name !== code) countries.set(name, japanese.of(code)!);
  }
}

/** 英語の国名を日本語にする。国名でないときは、そのまま返す。 */
export const countryName = (name: string): string => countries.get(name) ?? name;

/** 「Tehran, Tehran, Iran」を「Tehran（イラン）」にする。 */
export function placeName(full: string): string {
  const parts = full.split(',').map((part) => part.trim());
  const country = countryName(parts.at(-1)!);
  return parts.length > 1 && parts[0] !== country ? `${parts[0]}（${country}）` : country;
}
