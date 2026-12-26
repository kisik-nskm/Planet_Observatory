import type { Country } from '../places.ts';
import { DROP_COLORS, TRAFFIC_COLOR, type Item, type LayerSet } from '../model.ts';
import { request } from '../task.ts';
import { moment } from '../time.ts';
import type { Source } from './sets.ts';

/** worker/index.ts が返す形 */
export interface Traffic { from: number; to: number; shares: { code: string; percent: number }[] }
/** 通信量の急減。whole は国・地域の全体、service は国に出さないサービスのもの。cause から先は、公表された障害と対応するときだけ入る。 */
export interface Drop { id: string; from: number; to: number | null; code: string; whole: boolean; service: boolean; name: string; status: string; cause: string; text: string; url: string }
export interface Drops { drops: Drop[] }

const CAUSES: Record<string, string> = {
  BLOCKING: '通信の遮断', CABLE_CUT: 'ケーブルの切断', CYBERATTACK: 'サイバー攻撃', DNS: 'DNS の障害', FIRE: '火災', GOVERNMENT_DIRECTED: '政府の指示', MAINTENANCE: '保守の作業',
  MECHANICAL: '機械の故障', MILITARY_ACTION: '軍事行動', MISCONFIGURATION: '設定の誤り', NATURAL_DISASTER: '自然災害', NETWORK_PROBLEM: 'ネットワークの問題', POWER_OUTAGE: '停電',
  SOFTWARE: 'ソフトウェアの問題', TECHNICAL_PROBLEM: '技術的な問題', WEATHER: '天候',
};
const STATUS: Record<string, string> = { UNVERIFIED: '未確認（自動検出のまま）', TP: 'Radar が確認済み', VERIFIED: 'Radar と外部の情報で確認済み' };
const causeName = (cause: string): string => CAUSES[cause] ?? '不明';
const percent = (value: number): string => (value < 0.01 ? '0.01% 未満' : `${value.toLocaleString('ja-JP', { maximumFractionDigits: value < 1 ? 2 : 1 })}%`);

export function trafficSet({ from, to, shares }: Traffic, country: (code: string) => Country, now: number): Omit<LayerSet, 'receivedAt'> {
  const all = [...shares].sort((a, b) => b.percent - a.percent).map(({ code, percent: value }, index): Item => {
    const { name, east } = country(code);
    return {
      layer: 'traffic', id: code, title: `${name}　${percent(value)}`, summary: `${index + 1}番目に多い`, lat: east?.lat ?? null, lon: east?.lon ?? null, at: to,
      timeLabel: '集計の終わり', color: TRAFFIC_COLOR, radius: Math.min(0.4 + 0.75 * Math.sqrt(value), 5),
      comments: [{ kicker: name, text: `Cloudflare 経由の通信の ${percent(value)}` }],
      facts: [['割合', percent(value)], ['順位', `${index + 1}番目`], ['集計の始まり', moment(from, now)]], links: [],
      note: 'Cloudflare のネットワークを通った通信の中での割合です。国全体の通信量や、世界の通信の中での割合ではありません。点は国を代表する位置です。',
    };
  });
  const lost = all.filter((item) => item.lat === null).length;
  return { items: all.filter((item) => item.lat !== null), tally: { title: '点にしていない国・地域', rows: lost > 0 ? [['地図に位置がないもの', lost]] : [] } };
}

export function dropSet({ drops }: Drops, country: (code: string) => Country, now: number): Omit<LayerSet, 'receivedAt'> {
  const sorted = [...drops].sort((a, b) => b.from - a.from);
  const placed = ({ code, service }: Drop): boolean => !service && code !== '' && country(code).center !== null;
  const when = ({ from, to }: Drop): string => (to === from ? `${moment(from, now)} ごろ` : `${moment(from, now)} から${to === null ? '　終わりの記録なし' : ` ${moment(to, now)} まで`}`);
  const target = ({ whole, name }: Drop): string => (whole ? '全体' : name || '名前の記載なし');
  const color = (list: Drop[]): string => DROP_COLORS[list.some(({ to }) => to === null) ? 'open' : 'ended'];
  const groups = Map.groupBy(sorted.filter(placed), ({ code }) => code);
  const points = [...groups].map(([code, list]): Item => {
    const { name, center } = country(code);
    return {
      layer: 'drop', id: code, title: `${name}　${list.length > 1 ? `${list.length}件` : target(list[0])}`, summary: when(list[0]), lat: center!.lat, lon: center!.lon, at: list[0].from,
      timeLabel: '最新の始まり', color: color(list), radius: 1.1,
      comments: list.map((drop) => ({ id: drop.id, kicker: name, text: `${target(drop)}の通信が急減　${when(drop)}` })),
      facts: list.flatMap((drop): [string, string][] => [
        ['対象', drop.whole ? '国・地域の全体' : `${target(drop)}（通信会社など）`], ['期間', when(drop)], ['確認', STATUS[drop.status] ?? '記載なし'],
        ...drop.cause ? [['原因', causeName(drop.cause)] as [string, string]] : [], ...drop.text ? [['説明', drop.text] as [string, string]] : [],
      ]),
      links: list.filter(({ url }) => url !== '').map((drop) => ({ text: `${target(drop)}の急減の情報源を見る`, url: drop.url, note: new URL(drop.url).hostname })),
      note: '点は国を代表する位置で、急減が起きた場所ではありません。「終わりの記録なし」は、続いているとは限りません。',
    };
  });
  // サービスのものや、国が分からないもの。一覧にだけ出す。
  const elsewhere = sorted.filter((drop) => !placed(drop)).map((drop): Item => ({
    layer: 'drop', id: `none-${drop.id}`, title: drop.code !== '' && !drop.service ? `${country(drop.code).name}　${target(drop)}` : target(drop), summary: [when(drop), drop.text].filter(Boolean).join('　'), lat: null, lon: null, at: drop.from,
    timeLabel: '始まり', color: color([drop]), radius: 1.1, facts: [], links: drop.url === '' ? [] : [{ text: '情報源を見る', url: drop.url }],
  }));
  return { items: [...points, ...elsewhere] };
}

export const trafficSource = (country: (code: string) => Country): Source => ({
  interval: 30 * 60_000,
  load: async (signal) => trafficSet(await (await request('/api/radar/traffic', signal)).json() as Traffic, country, Date.now()),
});
export const dropSource = (country: (code: string) => Country): Source => ({
  interval: 10 * 60_000,
  load: async (signal) => dropSet(await (await request('/api/radar/drops', signal)).json() as Drops, country, Date.now()),
});
