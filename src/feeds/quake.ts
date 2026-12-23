import { coord, isPlace, num, numberOrNull } from '../format.ts';
import { depthColor, type Item, type LayerState } from '../model.ts';
import { Task, request } from '../task.ts';
import { phaseOf, type Feed, type Status } from './feed.ts';

const URL_HOUR = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson';
const INTERVAL = 60_000;
const HOUR = 3_600_000;

interface UsgsFeed {
  metadata: { generated: number };
  features: {
    id: string;
    properties: { mag: number | null; place: string | null; time: number; url: string; type: string };
    geometry: { coordinates: [number, number, number | null] } | null;
  }[];
}

/** 採石場の発破なども配信されるため、種類が earthquake のものだけを使う。 */
export function parseQuakes(feed: UsgsFeed): Item[] {
  return feed.features.flatMap(({ id, properties, geometry }): Item[] => {
    const [lon, lat, rawDepth] = geometry?.coordinates ?? [];
    const depth = numberOrNull(rawDepth);
    const magnitude = numberOrNull(properties.mag);
    const at = numberOrNull(properties.time);
    if (properties.type !== 'earthquake' || lat === undefined || lon === undefined || !isPlace(lat, lon) || depth === null || at === null) return [];
    const size = magnitude === null ? 'M 不明' : `M ${num(magnitude)}`;
    return [{
      layer: 'quake', id, title: `${size}　${properties.place ?? ''}`, summary: `深さ ${num(depth, 0)}km`,
      lat, lon, at, timeLabel: '発生時刻', color: depthColor(depth),
      radius: 0.35 + Math.max(magnitude ?? 0, 0) * 0.14, depthKm: depth, magnitude: magnitude ?? 0,
      comments: [{ kicker: `${size}　深さ ${num(depth, 0)}km`, text: properties.place ?? '場所の名前なし' }],
      facts: [['マグニチュード', magnitude === null ? '値なし' : num(magnitude)], ['深さ', `${num(depth)}km`], ['震源の位置', coord(lat, lon)]],
      links: [{ text: 'USGS の詳細を見る', url: properties.url }],
    }];
  });
}

/**
 * 新しい一覧で置き換える。一覧の対象（直近1時間）から外れた地震は、時間軸で1時間前まで戻せるように2時間分を残す。
 * 対象の時間内なのに一覧に無い地震は、提供元が取り消したものなので消す。
 */
export function mergeQuakes(before: Item[], fresh: Item[], generated: number): Item[] {
  const ids = new Set(fresh.map((item) => item.id));
  const older = before.filter((item) => !ids.has(item.id) && item.at < generated - HOUR && item.at > generated - 2 * HOUR);
  return [...fresh, ...older].sort((a, b) => b.at - a.at);
}

export class QuakeFeed implements Feed {
  #items: Item[] = [];
  #receivedAt: number | null = null;
  #since: number | null = null;
  #startedAt = 0;
  readonly #task: Task;

  constructor(changed: () => void) {
    this.#task = new Task(async (signal) => {
      const feed = await (await request(URL_HOUR, signal)).json() as UsgsFeed;
      this.#items = mergeQuakes(this.#items, parseQuakes(feed), feed.metadata.generated);
      this.#receivedAt = Date.now();
      this.#since ??= this.#receivedAt;
      return INTERVAL;
    }, changed);
  }

  start(): void { this.#startedAt = Date.now(); this.#task.start(); }
  stop(): void { this.#task.stop(); }
  retry(): void { this.#task.retry(); }

  status(now: number): Status {
    return {
      phase: phaseOf(this.#task, this.#receivedAt, now, { interval: INTERVAL, startedAt: this.#startedAt }),
      receivedAt: this.#receivedAt, since: this.#since, live: false, waiting: this.#task.waiting,
    };
  }

  state(now: number): LayerState {
    return { ...this.status(now), items: this.#items };
  }
}
