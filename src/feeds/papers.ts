import type { Country } from '../places.ts';
import { PAPER_COLOR, type Item, type LayerSet } from '../model.ts';
import { request } from '../task.ts';
import { span } from '../time.ts';
import type { Source } from './sets.ts';

const INTERVAL = 10 * 60_000;
const ROWS = 200;
/** 1つの国の吹き出しに使う論文の数の上限 */
const COMMENTS = 12;

export interface Paper { doi: string; title: string; at: number; countries: string[] }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** 題名から、上付き・下付きなどのタグと改行を除く。登録した側が、タグを &lt;b&gt; のように書いていることもある。 */
export function plainTitle(title: string): string {
  return title.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (whole, ten?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = ten ? Number(ten) : parseInt(hex!, 16);
    return code > 31 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
  }).replace(/\s*<(sub|sup)\b[^<>]*>\s*/gi, '').replace(/<\/?(?:b|i|u|em|strong|sub|sup|scp|sc|span|p|br|italic|bold|(?:mml|jats):[\w-]+)(?:\s[^<>]*)?\/?>/gi, '')
    .replace(/\s+/g, ' ').trim();
}

/** 所属先の文字の終わりにある、英語の国名。別の書き方だけをここに書く。 */
const ALIASES: [string, string][] = [
  ['usa', 'US'], ['u.s.a', 'US'], ['united states of america', 'US'], ['uk', 'GB'], ['u.k', 'GB'], ['england', 'GB'], ['scotland', 'GB'], ['wales', 'GB'], ['northern ireland', 'GB'],
  ['korea', 'KR'], ["democratic people's republic of korea", 'KP'], ['viet nam', 'VN'], ['turkey', 'TR'], ['turkiye', 'TR'], ['czech republic', 'CZ'], ['russian federation', 'RU'],
  ['hong kong', 'HK'], ['macau', 'MO'], ['macao', 'MO'], ['ivory coast', 'CI'], ['myanmar', 'MM'], ['uae', 'AE'], ['the netherlands', 'NL'], ['bosnia and herzegovina', 'BA'],
  ['democratic republic of the congo', 'CD'], ['republic of the congo', 'CG'], ['palestine', 'PS'],
];
/** 国ではなくなった記号と、国ではない記号 */
const NOT_COUNTRY = new Set(['AC', 'AN', 'BU', 'CP', 'CQ', 'CS', 'DD', 'DG', 'DY', 'EA', 'EU', 'EZ', 'FX', 'HV', 'IC', 'NH', 'NT', 'QO', 'RH', 'SU', 'TA', 'TP', 'UK', 'UN', 'VD', 'XA', 'XB', 'YD', 'YU', 'ZR', 'ZZ']);

const names: [string, string][] = (() => {
  const english = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
  const list = [...ALIASES];
  for (let first = 65; first < 91; first += 1) {
    for (let second = 65; second < 91; second += 1) {
      const code = String.fromCharCode(first, second);
      const name = NOT_COUNTRY.has(code) ? undefined : english.of(code);
      if (name) list.push([name.toLowerCase().replace(/’/g, "'"), code]);
    }
  }
  return list.sort(([a], [b]) => b.length - a.length);
})();

/** 米国の州（New Jersey、New Mexico、Georgia）を、同じ名前の国と取り違えない。 */
const notState = (code: string, before: string, text: string): boolean =>
  !((code === 'JE' || code === 'MX') && /\bnew\s*$/.test(before)) && !(code === 'GE' && !/tbilisi|batumi|kutaisi|telavi|republic of\s*$/.test(text.slice(0, -'georgia'.length)));

/** 所属先の文字が国の名前で終わるときだけ、国の記号を返す。大学の名前などからは推測しない。 */
export function countryOf(affiliation: string): string | null {
  const text = affiliation.toLowerCase().replace(/’/g, "'").replace(/\S+@\S+/g, '').replace(/[\s.,;)\]]+$/, '');
  const found = names.find(([name]) => text.endsWith(name) && !/[\p{L}\p{N}]/u.test(text.at(-name.length - 1) ?? ' '));
  return found && notState(found[1], text.slice(0, -found[0].length), text) ? found[1] : null;
}

interface Work { DOI?: string; title?: string[]; created?: { timestamp?: number }; author?: { affiliation?: { name?: string; place?: string[] }[] }[] }

/** 応答から、題名・DOI・登録の時刻・国だけを取り出す。著者の名前と識別子は読まない。 */
export function parsePapers(json: { message?: { items?: Work[] } }): Paper[] {
  const works = json.message?.items;
  if (!Array.isArray(works)) throw new Error('Crossref の応答を読めません');
  return works.flatMap((work): Paper[] => {
    const [title, at] = [plainTitle(work.title?.[0] ?? ''), work.created?.timestamp];
    if (!work.DOI?.startsWith('10.') || title === '' || typeof at !== 'number') return [];
    const places = (work.author ?? []).flatMap((author) => author.affiliation ?? []).flatMap(({ name, place }) => [name, ...place ?? []].flatMap((text) => (text ? countryOf(text) : null) ?? []));
    return [{ doi: work.DOI, title, at, countries: [...new Set(places)] }];
  });
}

/** 同じ論文が、版ごとに別の DOI で登録されることがある。題名と国が同じものは、新しい1件だけを残す。「Editorial」のような短い題名は、別の論文でも同じになるので残す。 */
export function uniquePapers(papers: Paper[]): Paper[] {
  const seen = new Set<string>();
  return [...papers].sort((a, b) => b.at - a.at).filter(({ title, countries }) => {
    const key = `${title.toLowerCase()}|${[...countries].sort().join()}`;
    if (title.length < 30 || !seen.has(key)) { seen.add(key); return true; }
    return false;
  });
}

const doiUrl = (doi: string): string => `https://doi.org/${doi.split('/').map(encodeURIComponent).join('/')}`;

export function paperSet(papers: Paper[], country: (code: string) => Country, now: number): Omit<LayerSet, 'receivedAt'> {
  const groups = new Map<string, Paper[]>();
  for (const paper of papers) for (const code of paper.countries) groups.set(code, [...groups.get(code) ?? [], paper]);
  const all = [...groups].sort(([, a], [, b]) => b.length - a.length || b[0].at - a[0].at).map(([code, list]): Item => {
    const { name, place } = country(code);
    return {
      layer: 'paper', id: code, title: `${name}　${list.length}件`, summary: list[0].title, lat: place?.lat ?? null, lon: place?.lon ?? null, at: list[0].at,
      timeLabel: '最新の登録', color: PAPER_COLOR, radius: Math.min(0.55 + 0.3 * Math.sqrt(list.length), 3),
      comments: list.slice(0, COMMENTS).map(({ doi, title }) => ({ id: doi, kicker: name, text: title })),
      facts: [['論文の数', `${list.length}件`]],
      links: list.map(({ doi, title, countries }) => ({ text: title, url: doiUrl(doi), note: countries.length > 1 ? `著者の所属先：${countries.map((each) => country(each).name).join('、')}` : undefined })),
      note: '点は国を代表する位置で、大学や研究所の場所ではありません。複数の国の著者がいる論文は、それぞれの国で数えます。',
    };
  });
  const known = papers.filter(({ countries }) => countries.length > 0).length;
  const times = papers.map(({ at }) => at);
  return {
    items: all.filter((item) => item.lat !== null),
    scope: papers.length === 0 ? undefined : `${span(Math.min(...times), Math.max(...times), now)} に登録された${papers.length}件のうち、国が分かる${known}件`,
    tally: { title: '点にしていない論文', rows: ([['所属先の国を読み取れなかったもの', papers.length - known], ...all.filter((item) => item.lat === null).map((item) => [country(item.id).name, item.links.length])] as [string, number][]).filter(([, count]) => count > 0) },
  };
}

/** 所属先のある学術誌の論文を、新しく登録された順に求める。求める項目に author があるのは、所属先だけを求められないため。 */
export const papersUrl = (now: number): string =>
  `https://api.crossref.org/works?rows=${ROWS}&sort=created&order=desc&filter=from-created-date:${new Date(now - 86_400_000).toISOString().slice(0, 10)},type:journal-article,has-affiliation:true&select=DOI,title,created,author`;

export const paperSource = (country: (code: string) => Country): Source => ({
  interval: INTERVAL,
  load: async (signal) => {
    const response = await request(papersUrl(Date.now()), signal, 45_000);
    return paperSet(uniquePapers(parsePapers(await response.json())), country, Date.now());
  },
});
