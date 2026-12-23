import type { Comment, Item } from './model.ts';

/** 報道された記事1本。キーワード・論調・場所は、GDELT が記事から機械で読み取ったもの。 */
export interface Article {
  title: string;
  url: string;
  /** 記事に出る人・組織・場所などの名前。見出しに出るものを優先する。 */
  keywords: string[];
  /** GDELT の論調の値。0が中立で、負なら否定的、正なら肯定的。 */
  tone: number;
  at: number;
  /** 都市まで分からない記事は lat と lon が null。場所が分からない記事は place も null。 */
  place: string | null;
  lat: number | null;
  lon: number | null;
}

export const TONES = [
  { name: '否定的', color: '#ff8a5c' },
  { name: '中立', color: '#dfe6e8' },
  { name: '肯定的', color: '#62b8ff' },
] as const;

/** 吹き出しの「報道」の色。論調の3色と区別する。 */
const NEWS_COLOR = '#cfc0f7';

export const toneIndex = (tone: number): 0 | 1 | 2 => (tone <= -2 ? 0 : tone < 2 ? 1 : 2);
export const toneCounts = (articles: Article[]): [number, number, number] => {
  const counts: [number, number, number] = [0, 0, 0];
  for (const article of articles) counts[toneIndex(article.tone)] += 1;
  return counts;
};
export const toneText = (counts: number[]): string =>
  TONES.map(({ name }, index) => [name, counts[index]] as const).filter(([, count]) => count > 0)
    .map(([name, count]) => `${name} ${count}`).join('　');
export const siteName = (url: string): string => new URL(url).hostname.replace(/^www\./, '');

export const OTHER = 'そのほか';
/** キーワードごとの記事。多い順で、2件以上の記事に出るものだけ。残りの記事は最後の「そのほか」に入れる。 */
export function byKeyword(articles: Article[], limit = 40): Map<string, Article[]> {
  const all = new Map<string, Article[]>();
  for (const article of articles) for (const keyword of article.keywords) {
    const list = all.get(keyword);
    if (list) list.push(article);
    else all.set(keyword, [article]);
  }
  const shown = new Map([...all].filter(([, list]) => list.length > 1).sort((a, b) => b[1].length - a[1].length).slice(0, limit));
  const rest = articles.filter((article) => !article.keywords.some((keyword) => shown.has(keyword)));
  return rest.length > 0 ? shown.set(OTHER, rest) : shown;
}

/** 同じ場所の記事を1つの点にまとめる。keyword は選んでいるキーワード。 */
export function newsItems(articles: Article[], keyword: string | null): Item[] {
  const placed = articles.filter((article) => article.lat !== null);
  const totals = new Map<string, Article[]>();
  for (const article of articles) for (const name of article.keywords) totals.set(name, [...totals.get(name) ?? [], article]);
  const comments = (article: Article): Comment[] => {
    const { name: toneName, color: tone } = TONES[toneIndex(article.tone)];
    const base = { id: article.url, text: article.title, color: NEWS_COLOR, tone };
    if (keyword !== null && keyword !== OTHER) return [{ ...base, kicker: `「${keyword}」${articles.length}件`, counts: toneCounts(articles) }];
    // 分布が分かるように、2件以上の記事に出るキーワードを優先する。
    const shared = article.keywords.filter((name) => totals.get(name)!.length > 1);
    if (shared.length === 0) return [{ ...base, kicker: `「${article.keywords[0] ?? article.place}」1件　${toneName}` }];
    return shared.map((name) => ({ ...base, kicker: `「${name}」${totals.get(name)!.length}件`, counts: toneCounts(totals.get(name)!) }));
  };
  return [...Map.groupBy(placed, (article) => `${article.lat},${article.lon}`)].map(([id, group]): Item => {
    const counts = toneCounts(group);
    const top = counts.indexOf(Math.max(...counts));
    return {
      layer: 'news', id, title: group[0].place!, summary: toneText(counts), lat: group[0].lat, lon: group[0].lon,
      at: Math.max(...group.map((article) => article.at)), timeLabel: '登録時刻', color: TONES[top].color,
      shares: TONES.map(({ color }, index) => ({ color, count: counts[index] })),
      reports: group.length, radius: Math.min(0.45 + Math.sqrt(group.length) * 0.18, 1.5),
      facts: [['報道', `${group.length}件`], ['論調', toneText(counts)],
        ['キーワード', [...new Set(group.flatMap((article) => article.keywords))].slice(0, 8).join('、') || 'なし']],
      links: group.map((article) => ({
        text: article.title, url: article.url, note: `${TONES[toneIndex(article.tone)].name}　${siteName(article.url)}`,
      })),
      comments: group.flatMap(comments),
      note: 'キーワード・論調・場所は、記事から機械で読み取ったものです。誤りを含むことがあります。',
    };
  }).sort((a, b) => b.reports! - a.reports!);
}
