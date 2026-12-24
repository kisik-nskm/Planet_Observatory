import { coord, isPlace, numberOrNull } from '../format.ts';
import type { Item, LayerState } from '../model.ts';
import { Task, request } from '../task.ts';
import { phaseOf, type Feed, type Status } from './feed.ts';

const API = 'https://live.orcasound.net/api/json';
/** 報告の文章、聞いていた人の数、IP アドレスの列は求めない。 */
export const FEEDS_URL = `${API}/feeds?fields[feed]=name,node_name,slug,visible,lat_lng`;
export const DETECTIONS_URL = `${API}/detections?page[limit]=250&sort=-timestamp&filter[category]=whale&fields[detection]=timestamp,category,feed_id,source,playlist_timestamp`;
const INTERVAL = 10 * 60_000;
const DAY = 86_400_000;
/** 同じ地点の報告を1つにまとめる間隔 */
const NEAR = 10 * 60_000;
export const ORCA_COLOR = '#f7a8c4';

/** 同じ地点で続けて届いた報告。node と playlist は、残っている音の置き場所。 */
export interface Heard { from: number; to: number; human: number; machine: number; playlist: number }
export interface Mic { node: string; heard: Heard[]; total: number }

interface Row<T> { id: string; attributes: T }
interface FeedRow { name: string; node_name: string; slug: string; visible: boolean; lat_lng: { lat: number; lng: number } }
interface DetectionRow { timestamp: string; category: string; feed_id: string; source: string; playlist_timestamp: number }

export function parseMics(feeds: Row<FeedRow>[], detections: Row<DetectionRow>[], now: number): Item[] {
  return feeds.flatMap(({ id, attributes: feed }): Item[] => {
    const [lat, lon] = [numberOrNull(feed.lat_lng?.lat), numberOrNull(feed.lat_lng?.lng)];
    if (!feed.visible || lat === null || lon === null || !isPlace(lat, lon)) return [];
    const heard: Heard[] = [];
    const reports = detections.map(({ attributes }) => ({ ...attributes, at: Date.parse(attributes.timestamp) }))
      .filter((each) => each.feed_id === id && each.category === 'whale' && each.at > now - DAY).sort((a, b) => b.at - a.at);
    for (const each of reports) {
      const last = heard.at(-1);
      const group = last && last.from - each.at < NEAR ? last : heard[heard.push({ from: each.at, to: each.at, human: 0, machine: 0, playlist: each.playlist_timestamp }) - 1];
      group.from = each.at;
      group.playlist = each.playlist_timestamp;
      group[each.source === 'machine' ? 'machine' : 'human'] += 1;
    }
    const count = reports.length === 0 ? '過去24時間の報告はありません' : `過去24時間の報告 ${reports.length}件`;
    return [{
      layer: 'orca', id: feed.node_name, title: feed.name, summary: count, lat, lon, at: reports[0]?.at ?? now, timeLabel: '最後の報告',
      color: ORCA_COLOR, radius: 0.12, mic: { node: feed.node_name, heard, total: reports.length },
      comments: [{ kicker: '水中マイク', text: `${feed.name}　${count}` }],
      facts: [['マイクの位置', coord(lat, lon)]],
      links: [{ text: 'Orcasound でこの地点を聞く', url: `https://live.orcasound.net/listen/${encodeURIComponent(feed.slug)}` }],
    }];
  }).sort((a, b) => b.mic!.total - a.mic!.total);
}

export class OrcaFeed implements Feed {
  #items: Item[] = [];
  #feeds: Row<FeedRow>[] | null = null;
  #receivedAt: number | null = null;
  #since: number | null = null;
  #startedAt = 0;
  readonly #task: Task;
  constructor(changed: () => void) {
    this.#task = new Task(async (signal) => {
      this.#feeds ??= (await (await request(FEEDS_URL, signal)).json() as { data: Row<FeedRow>[] }).data;
      const { data } = await (await request(DETECTIONS_URL, signal)).json() as { data: Row<DetectionRow>[] };
      this.#receivedAt = Date.now();
      this.#items = parseMics(this.#feeds, data, this.#receivedAt);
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
  state(now: number): LayerState { return { ...this.status(now), items: this.#items }; }
}
