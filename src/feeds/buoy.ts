import { coord, isPlace, num, numberOrNull } from '../format.ts';
import { buoyColor, type Item, type LayerSet, type LayerState, type Month } from '../model.ts';
import { request } from '../task.ts';
import { SetFeed } from './sets.ts';

const INTERVAL = 30 * 60_000;
const DAY = 24 * 3_600_000;
/** 選んだブイの30日間の動きを、取得し直さない時間 */
const MONTH_KEEP = 30 * 60_000;
/** 3日間の移動がこれより短いブイは、動いていないとみなす（km） */
const STILL = 1;
/** これより速い動きは、船で運ばれているか、位置の誤りとみなす（km/時）。毎秒3m。 */
const FAST = 10.8;
/** 間がこれより短い2つの観測では、位置の丸めの影響が大きいので、速さを調べない（ミリ秒） */
const CLOSE = 3_600_000;
/** 水温として使う範囲（℃） */
const [COLDEST, WARMEST] = [-2, 35];

export interface Fix { id: string; at: number; lat: number; lon: number; temperature: number | null }

/** worker/index.ts が渡す、NOAA の CSV。複数の CSV が空行で区切られて続く。 */
export function parseFixes(text: string): Fix[] {
  return text.split(/\r?\n\r?\n/).filter((part) => part.trim() !== '').flatMap((part) => {
    const [head, , ...rows] = part.trim().split(/\r?\n/);
    if (head !== 'platform_code,time,latitude,longitude,sst') throw new Error('漂流ブイの表の形式が違います');
    return rows.flatMap((row): Fix[] => {
      const [id, time, rawLat, rawLon, rawTemperature] = row.split(',');
      const [at, lat, lon, value] = [Date.parse(time), numberOrNull(rawLat), numberOrNull(rawLon), numberOrNull(rawTemperature)];
      if (!id || Number.isNaN(at) || lat === null || lon === null || !isPlace(lat, lon)) return [];
      return [{ id, at, lat, lon, temperature: value !== null && value >= COLDEST && value <= WARMEST ? value : null }];
    });
  });
}

const RADIAN = Math.PI / 180;
export function distance(a: Fix, b: Fix): number {
  const half = Math.sin((b.lat - a.lat) * RADIAN / 2) ** 2 + Math.cos(a.lat * RADIAN) * Math.cos(b.lat * RADIAN) * Math.sin((b.lon - a.lon) * RADIAN / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(Math.sqrt(half), 1));
}
/** 始めの位置から、最も離れた所までの直線の距離（km） */
const reach = (fixes: Fix[]): number => fixes.reduce((most, fix) => Math.max(most, distance(fixes[0], fix)), 0);
const tooFast = (a: Fix, b: Fix): boolean => b.at - a.at >= CLOSE && distance(a, b) / ((b.at - a.at) / 3_600_000) > FAST;
/** 古い順に並べ、同じ時刻の観測は1つにする。 */
const inOrder = (fixes: Fix[]): Fix[] => [...new Map(fixes.map((fix) => [fix.at, fix])).values()].sort((a, b) => a.at - b.at);

const kilometers = (km: number): string => `約${num(km, 0)}km`;
const degrees = (temperature: number | null): string => (temperature === null ? '値なし' : `${temperature.toFixed(1)}℃`);

/** 24時間以内に観測のあるブイを、移動の大きい順に並べる。動いていないブイと、速すぎるブイは件数だけにする。 */
export function buoySet(fixes: Fix[], now: number): Omit<LayerSet, 'receivedAt'> {
  let [still, fast] = [0, 0];
  const found: { item: Item; km: number }[] = [];
  for (const [id, list] of Map.groupBy(fixes, (fix) => fix.id)) {
    const path = inOrder(list);
    const last = path.at(-1)!;
    if (last.at < now - DAY) continue;
    if (path.some((fix, index) => index > 0 && tooFast(path[index - 1], fix))) { fast += 1; continue; }
    const km = reach(path);
    if (km < STILL) { still += 1; continue; }
    const [water, moved] = [`水温 ${degrees(last.temperature)}`, `3日間で${kilometers(km)} 移動`];
    found.push({
      km,
      item: {
        layer: 'buoy', id, title: water, summary: moved, lat: last.lat, lon: last.lon, at: last.at, timeLabel: '観測時刻', color: buoyColor(last.temperature), radius: 0.2,
        trail: path.map(({ lat, lon }) => ({ lat, lon })),
        comments: [{ kicker: '', text: `${water}　${moved}` }],
        facts: [['水温', degrees(last.temperature)], ['位置', coord(last.lat, last.lon)], ['3日間の移動', kilometers(km)]], links: [],
        note: '移動は、期間の始めの位置から最も離れた所までの直線の距離です。線はブイが通った位置を結んだもので、海流そのものの観測値ではありません。',
      },
    });
  }
  const rows: [string, number][] = [['動いていないブイ（3日間に1km未満）', still], ['速すぎる動きのあるブイ（時速約11km を超える）', fast]];
  return { items: found.sort((a, b) => b.km - a.km).map(({ item }) => item), tally: { title: '地図に出していないブイ', rows: rows.filter(([, count]) => count > 0) } };
}

/**
 * 選んだブイの、長い期間の動き。前後のどちらとも離れすぎている位置は、誤りとして除く。
 * 残った速すぎる動きは、船で運ばれていた間とみなし、後の部分だけを使う。
 */
export function monthOf(fixes: Fix[]): Pick<Month, 'trail' | 'km' | 'days'> {
  const all = inOrder(fixes);
  const kept = all.filter((fix, index) => !(index > 0 && index < all.length - 1 && tooFast(all[index - 1], fix) && tooFast(fix, all[index + 1])));
  const path = kept.slice(Math.max(kept.findLastIndex((fix, index) => index > 0 && tooFast(kept[index - 1], fix)), 0));
  if (path.length === 0) throw new Error('ブイの記録がありません');
  return { trail: path.map(({ lat, lon }) => ({ lat, lon })), km: reach(path), days: Math.max(Math.round((path.at(-1)!.at - path[0].at) / DAY), 1) };
}

const api = (path: string): string => new URL(path, location.href).href;

export class BuoyFeed extends SetFeed {
  readonly #changed: () => void;
  #month: Month | null = null;
  #monthAt = 0;
  #controller: AbortController | null = null;

  constructor(changed: () => void) {
    super(changed, {
      interval: INTERVAL,
      // Worker は、提供元への4つの問い合わせを順に行う。
      load: async (signal) => buoySet(parseFixes(await (await request(api('/api/buoys'), signal, 90_000)).text()), Date.now()),
    });
    this.#changed = changed;
  }

  /** 選んだブイの、30日間の動きを取得する。失敗したときは、選び直すと取得し直す。 */
  select(id: string | null): void {
    if (id !== null && this.#month?.id === id && this.#month.phase !== 'error' && Date.now() - this.#monthAt < MONTH_KEEP) return;
    this.#controller?.abort();
    this.#controller = null;
    // 選ぶのをやめても、取得できたものは残し、同じブイを選び直したときに使う。
    if (id === null) { if (this.#month?.phase !== 'ok') this.#month = null; this.#changed(); return; }
    const controller = new AbortController();
    this.#controller = controller;
    this.#month = { id, phase: 'loading', trail: [], km: 0, days: 0 };
    this.#changed();
    void this.#loadMonth(id, controller.signal);
  }

  async #loadMonth(id: string, signal: AbortSignal): Promise<void> {
    let month: Month;
    try {
      month = { id, phase: 'ok', ...monthOf(parseFixes(await (await request(api(`/api/buoys/${id}`), signal, 60_000)).text())) };
    } catch {
      month = { id, phase: 'error', trail: [], km: 0, days: 0 };
    }
    if (signal.aborted) return;
    this.#month = month;
    this.#monthAt = Date.now();
    this.#changed();
  }

  override state(now: number): LayerState {
    const { pages, ...state } = super.state(now);
    return { ...state, tally: pages?.at(-1)?.tally, month: this.#month ?? undefined };
  }
}
