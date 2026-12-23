import type { Article } from './news.ts';
import { countryName, placeName } from './regions.ts';

/** lastupdate.txt から、記事の一覧（GKG）のファイルの URL を読む。 */
export function gkgUrl(list: string): string {
  const url = list.split('\n').map((line) => line.trim().split(/\s+/).at(-1)!).find((each) => each.endsWith('.gkg.csv.zip'));
  if (!url) throw new Error('GDELT の一覧に .gkg.csv.zip がありません');
  return url.replace(/^http:/, 'https:');
}

/** 記事から取り出された名前のうち、内容を表さないもの。 */
const SKIP = /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|christmas|christmas day|christmas eve|new year|boxing day|reuters|associated press|afp|getty images|facebook|twitter|instagram|youtube|google|google play|app store|whatsapp|linkedin|tiktok|read more|news|press release|prime minister|supreme court|high court|white house press|chief executive|vice president|united|state|city|county|national|international|english)$/i;
const TITLE = /^(the|president|minister|prime minister|chief minister|senator|sen\.?|rep\.?|mr|mrs|ms|dr|sir|king|pope|state|secretary) /i;

const ENTITIES: Record<string, string> = { quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' };
const decode = (value: string): string => value
  .replace(/&#(x[0-9a-f]+|\d+);/gi, (all, code: string) => {
    const point = Number(code[0] === 'x' || code[0] === 'X' ? `0${code}` : code);
    return point <= 0x10ffff ? String.fromCodePoint(point) : all;
  })
  .replace(/&(quot|apos|lt|gt|amp);/g, (_, name: string) => ENTITIES[name])
  .replace(/\s+/g, ' ').trim();

/** Windows-1252 の文字から、元のバイトの値を引く表。 */
const CP1252 = new Map<string, number>(Array.from({ length: 256 }, (_, byte) => [new TextDecoder('windows-1252').decode(new Uint8Array([byte])), byte]));
/** UTF-8 を Windows-1252 として読んで化けた見出し（「GardaÃ­」など）を元に戻す。戻せない絵文字の残りは取り除く。 */
export function mend(value: string): string {
  if (!/[ÃÂâðÅ][\u0080-\u2122]/.test(value)) return value;
  const bytes = [...value].map((letter) => CP1252.get(letter));
  if (!bytes.includes(undefined)) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes as number[]));
    } catch { /* 元に戻せない文字列は、下で化けた部分だけを取り除く */ }
  }
  return value.replace(/\u00f0\u0178\S{1,2}\s*/g, '').trim();
}
const clean = (value: string): string => mend(decode(value));

interface Spot { type: number; full: string; code: string; lat: string; lon: string; offset: number }
/** GDELT は「Iwo Jima」に、薩摩硫黄島の座標を付ける。火山列島の硫黄島に直す。 */
const IWO_JIMA = { wrong: '30.8,130.3', lat: '24.78', lon: '141.32' };
/** 記事の初めとみなす文字数と、記事の場所とみなす回数 */
const LEAD = 400;
const OFTEN = 3;
/** 場所の列。「種類#名前#国#州#…#緯度#経度#…#記事の中の位置」が ; で並ぶ。種類の1は国、3と4は都市。 */
const spots = (column: string): Spot[] => column.split(';').filter(Boolean).map((part) => {
  const [type, full = '', code, , , lat, lon, , offset] = part.split('#');
  const place = full.startsWith('Iwo Jima,') && `${lat},${lon}` === IWO_JIMA.wrong ? IWO_JIMA : { lat, lon };
  return { type: Number(type), full, code, lat: place.lat, lon: place.lon, offset: Number(offset ?? NaN) };
});

const inTitle = (word: string, title: string): boolean =>
  new RegExp(`(^|[^\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'iu').test(title);

/** 人名・組織名・固有名詞・場所のうち、見出しに出るものを3つまで選ぶ。見出しに無いときは、記事に最も多く（3回以上）出るものを1つ選ぶ。 */
function keywordsOf(row: string[], title: string, nations: Map<string, string>): string[] {
  const found = new Map<string, { count: number; person: boolean }>();
  const add = (name: string, person = false): void => {
    const key = clean(name).replace(TITLE, '').trim();
    if (key.length < 3 || SKIP.test(key)) return;
    const entry = found.get(key) ?? { count: 0, person };
    entry.count += 1;
    entry.person ||= person;
    found.set(key, entry);
  };
  for (const part of row[12].split(';')) add(part.split(',')[0], true);
  for (const part of `${row[14]};${row[23]}`.split(';')) add(part.split(',')[0]);
  for (const { type, full, code } of spots(row[10])) if (full) add(type === 1 ? nations.get(code) ?? full : full.split(',')[0]);

  const names = [...found].map(([key, { count, person }]) => {
    const last = key.split(' ').at(-1)!;
    return { key, count, shown: inTitle(key, title) || (person && last.length > 3 && key.includes(' ') && inTitle(last, title)) };
  });
  const shown = names.filter((name) => name.shown).sort((a, b) => b.key.length - a.key.length);
  const candidates = shown.length > 0 ? shown : names.filter((name) => name.count >= 3).sort((a, b) => b.count - a.count).slice(0, 1);
  const chosen: string[] = [];
  for (const { key } of candidates) {
    if (chosen.length === 3) break;
    const lower = key.toLowerCase();
    const similar = (other: string): boolean => other.toLowerCase().includes(lower) || lower.includes(other.toLowerCase())
      || key.split(' ').at(-1) === other.split(' ').at(-1);
    if (!chosen.some(similar)) chosen.push(key);
  }
  return chosen;
}

/** 「Trump」のような姓だけのキーワードを、同じ姓で最も多い（3件以上の）人名にそろえる。 */
function joinSurnames(lists: string[][]): string[][] {
  const people = new Map<string, Map<string, number>>();
  for (const name of lists.flat()) {
    const [, surname, ...rest] = name.split(' ');
    if (!surname || rest.length > 0) continue;
    const counts = people.get(surname) ?? new Map<string, number>();
    people.set(surname, counts.set(name, (counts.get(name) ?? 0) + 1));
  }
  return lists.map((list) => [...new Set(list.map((name) => {
    const [best, count] = [...people.get(name) ?? []].sort((a, b) => b[1] - a[1])[0] ?? [name, 0];
    return count >= 3 ? best : name;
  }))]);
}

/** GKG ファイルの中身を記事にする。同じ見出しの記事は、最初の1本だけを使う。列の意味は GKG 2.1 の Codebook による。 */
export function parseGkg(text: string): Article[] {
  const rows = text.split('\n').map((line) => line.split('\t')).filter((row) => row.length >= 27 && row[4].startsWith('http') && URL.canParse(row[4]));
  // 国だけの場所は「Australian」のような形で入ることがあるため、都市の名前に付いた国名から直す。
  const nations = new Map(rows.flatMap((row) => spots(row[10])).filter(({ type, full }) => type > 1 && full.includes(','))
    .map(({ code, full }) => [code, full.split(',').at(-1)!.trim()]));
  const seen = new Set<string>();
  const found: (Article & { city: string | null })[] = [];
  for (const row of rows) {
    const title = clean(/<PAGE_TITLE>(.*?)<\/PAGE_TITLE>/.exec(row[26])?.[1] ?? '');
    const at = Date.parse(row[1].replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6Z'));
    const tone = Number.parseFloat(row[15]);
    if (!title || seen.has(title) || Number.isNaN(at) || Number.isNaN(tone)) continue;
    seen.add(title);
    // 場所は、記事に出た回数が最も多い都市。見出しにも記事の初めにも無く、回数も少ない都市は、映画の題名などで触れただけのことが多いので使わない。
    // 使える都市が無ければ、国や州・県の名前だけを使い、座標は使わない。
    const places = new Map<string, Spot & { count: number }>();
    for (const spot of spots(row[10])) {
      if (!spot.full || !spot.lat || !spot.lon) continue;
      const key = `${spot.lat},${spot.lon}`;
      const place = places.get(key) ?? { ...spot, full: spot.type === 1 ? nations.get(spot.code) ?? spot.full : spot.full, count: 0 };
      place.count += 1;
      place.offset = Math.min(place.offset, spot.offset);
      places.set(key, place);
    }
    const sorted = [...places.values()].sort((a, b) => b.count - a.count);
    const isCity = ({ type }: Spot): boolean => type === 3 || type === 4;
    const top = sorted.find(isCity);
    const city = top && (top.count >= OFTEN || top.offset < LEAD || inTitle(top.full.split(',')[0].trim(), title)) ? top : undefined;
    const place = city ?? sorted.find((spot) => !isCity(spot));
    found.push({
      title, url: row[4], tone, at, keywords: keywordsOf(row, title, nations), city: city ? city.full.split(',')[0].trim() : null,
      place: place ? placeName(place.full) : null, lat: city ? Number(city.lat) : null, lon: city ? Number(city.lon) : null,
    });
  }
  const joined = joinSurnames(found.map((article) => article.keywords));
  return found.map(({ city, ...article }, index) => {
    const keywords = joined[index];
    // 地球儀に点を出す都市の名前も、キーワードに加える。
    if (city && !keywords.some((name) => name.includes(city) || city.includes(name))) keywords.push(city);
    return { ...article, keywords: [...new Set(keywords.map(countryName))] };
  });
}
