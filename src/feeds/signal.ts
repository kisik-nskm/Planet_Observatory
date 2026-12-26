import type { Reception } from '../../worker/satnogs.ts';
import { num } from '../format.ts';
import { SIGNAL_COLOR, type Item, type LayerState } from '../model.ts';
import { nameOf } from '../places.ts';
import { Task, request } from '../task.ts';
import { clock } from '../time.ts';
import { phaseOf, type Feed, type Status } from './feed.ts';
import { near } from './radio.ts';

const INTERVAL = 30 * 60_000;
/** Worker が渡す30分ごとの区切りの数。時間軸の60分前から、さらに1時間前までに足りる。 */
const SLICES = 5;

const megahertz = (hz: number): string => `${num(hz / 1e6, 3)}MHz`;

/** 新しく終わった順に並べる。 */
export function parseSignals(receptions: Reception[], country: (lat: number, lon: number) => string | null): Item[] {
  return [...new Map(receptions.map((each) => [each.id, each])).values()].sort((a, b) => b.to - a.to).map((each): Item => {
    const { lat, lon, above, signals } = each;
    const place = (each.nation === null ? null : nameOf(each.nation)) ?? near(lat, lon, country);
    const satellite = each.satellite || `衛星 ${each.number}`;
    const bands = [...new Set(signals.map(({ hz }) => megahertz(hz)))].join('、') || '周波数の値なし';
    const modes = [...new Set(signals.map(({ mode }) => mode).filter(Boolean))].join('、') || '値なし';
    return {
      layer: 'signal', id: String(each.id), point: `${lat},${lon}`, title: `${satellite} → ${place}`, summary: bands,
      lat, lon, at: each.to, timeLabel: '受信の終了', color: SIGNAL_COLOR, radius: 0.55,
      above: above ?? undefined, picture: each.picture ?? undefined,
      comments: [{ kicker: bands, text: `${satellite} の電波を受信　${place}` }],
      facts: [['受信の開始', clock(each.from)], ['衛星', satellite], ['衛星の番号', String(each.number)], ['受信した国', place], ['周波数', bands], ['電波の方式', modes],
        ['衛星の高度', above ? `約${num(above.km, 0)}km（計算値）` : '値なし']],
      links: [{ text: 'SatNOGS で元の記録を見る', url: `https://network.satnogs.org/observations/${each.id}/` }],
      note: '線の先は、受信局から最も高く見えたときの衛星の位置で、計算値です。遠い軌道ほど高さを縮めて表示しています。受信局の位置は約100km 単位に丸めています。',
    };
  });
}

export class SignalFeed implements Feed {
  #items: Item[] = [];
  #receivedAt: number | null = null;
  #since: number | null = null;
  #startedAt = 0;
  readonly #task: Task;
  constructor(changed: () => void, country: (lat: number, lon: number) => string | null) {
    this.#task = new Task(async (signal) => {
      const slices = await Promise.all(Array.from({ length: SLICES }, async (_, back) => {
        const response = await request(new URL(`/api/satnogs/${back}`, location.href).href, signal, 90_000);
        return (await response.json() as { receptions: Reception[] }).receptions;
      }));
      this.#items = parseSignals(slices.flat(), country);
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
  state(now: number): LayerState { return { ...this.status(now), items: this.#items }; }
}
