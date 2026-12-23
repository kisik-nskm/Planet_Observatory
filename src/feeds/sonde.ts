import { coord, isPlace, num, numberOrNull } from '../format.ts';
import { sondeColor, type Item, type LayerState } from '../model.ts';
import { MqttConnection } from '../mqtt.ts';
import { Task, request } from '../task.ts';
import { KEEP, phaseOf, type Feed, type Status } from './feed.ts';

const API = 'https://api.v2.sondehub.org/sondes';
/** 開いたときに取得する範囲（秒）。最後の受信が20分以内の風船。 */
const RECENT = 1200;
/** 新しく見つかった風船の、最初の1回だけが届くトピック */
const NEW_TOPIC = 'sondes-new/#';
const LIVE = 2 * 60_000;
/** 選んだ風船の軌跡に、位置を加える間隔 */
const TRACK_STEP = 5_000;
/** 地球儀に出す風船の数の上限。超えたら、受信の古いものから外す。 */
const LIMIT = 1000;
/** 接続がこれより長く続いた後に切れたときは、失敗として数えない。 */
const STEADY = 60_000;
/** 続けてこの回数だけ接続に失敗したら、取得の失敗として示す。 */
const GIVE_UP = 3;

type Frame = Record<string, unknown>;

/** 受信した値から、画面に出すものだけを選ぶ。受信地点と受信者の値は読まない。 */
export function sondeItem(frame: Frame): Item | null {
  const id = typeof frame.serial === 'string' ? frame.serial : '';
  const [lat, lon, meters, climb, temp, humidity, pressure] = ['lat', 'lon', 'alt', 'vel_v', 'temp', 'humidity', 'pressure'].map((key) => numberOrNull(frame[key]));
  const at = Date.parse(String(frame.datetime));
  if (!id || lat === null || lon === null || !isPlace(lat, lon) || (lat === 0 && lon === 0) || meters === null || Number.isNaN(at)) return null;
  const km = meters / 1000;
  const withUnit = (value: number | null, unit: string): string => (value === null ? '値なし' : `${num(value)}${unit}`);
  return {
    layer: 'sonde', id, title: id, summary: `高度 ${num(km)}km`, lat, lon, at,
    timeLabel: '観測時刻', color: sondeColor(km), radius: 0.1, altitudeKm: km,
    comments: [{ kicker: climb === null ? '' : climb >= 0 ? '上昇中' : '下降中', text: `高度 ${num(km)}km${temp === null ? '' : `　${num(temp)}℃`}` }],
    facts: [
      ['高度', `${num(km)}km`],
      ['昇降', climb === null ? '値なし' : `${climb >= 0 ? '上昇' : '下降'} 毎秒 ${num(Math.abs(climb))}m`],
      ['気温', withUnit(temp, '℃')], ['湿度', withUnit(humidity, '%')], ['気圧', withUnit(pressure, 'hPa')], ['位置', coord(lat, lon)],
    ],
    links: [{ text: 'SondeHub でこの風船を見る', url: `https://sondehub.org/${encodeURIComponent(id)}` }],
    note: '値は校正されていないことがあります。',
  };
}

/** 軌跡の最後に加える。間隔が短いときは最後の位置を置き換え、1時間より古い位置は外す。 */
export function extendTrack(track: Item[], item: Item): Item[] {
  const kept = track.filter((each) => each.at > item.at - KEEP && each.at < item.at);
  const [before, last] = kept.slice(-2);
  if (last && last.at - before.at < TRACK_STEP) kept.pop();
  return [...kept, item];
}

export class SondeFeed implements Feed {
  readonly #changed: () => void;
  readonly #items = new Map<string, Item>();
  readonly #tracks = new Map<string, Item[]>();
  readonly #snapshot: Task;
  readonly #stream: Task;
  /** 提供元の求めに従い、接続ごとに変え、先頭にこの画面だけの文字を付ける。 */
  readonly #clientId = `earth-globe-viewer-${crypto.randomUUID()}`;
  #sorted: Item[] | null = null;
  #connection: MqttConnection | null = null;
  #url: string | null = null;
  #selected: string | null = null;
  #selectedAt: number | null = null;
  #receivedAt: number | null = null;
  #since: number | null = null;

  constructor(changed: () => void) {
    this.#changed = changed;
    this.#snapshot = new Task(async (signal) => {
      const all = await (await request(`${API}?last=${RECENT}`, signal)).json() as Record<string, Frame>;
      for (const frame of Object.values(all)) this.#take(frame);
      this.#receivedAt = Date.now();
      this.#since ??= this.#receivedAt;
      // 提供元の求めに従い、一覧の取得は画面を開いてから1回だけにする。
      return Infinity;
    }, changed);
    this.#stream = new Task(async (signal) => {
      this.#url ??= (await (await request(`${API}/websocket`, signal)).text()).trim().replace(/^"|"$/g, '');
      if (!this.#url.startsWith('wss://')) throw new Error('SondeHub の接続先を読めません');
      const openedAt = Date.now();
      const topics = [NEW_TOPIC, ...this.#selected === null ? [] : [`sondes/${this.#selected}`]];
      const connection = this.#connection = new MqttConnection(this.#url, this.#clientId, topics, signal, changed, (_, body) => this.#receive(body));
      try {
        await connection.closed;
      } catch (error) {
        if (Date.now() - openedAt < STEADY) throw error;
      } finally {
        if (this.#connection === connection) this.#connection = null;
      }
      return 1000 + Math.random() * 4000;
    }, changed);
  }

  start(): void { this.#snapshot.start(); this.#stream.start(); }
  stop(): void { this.#snapshot.stop(); this.#stream.stop(); }
  retry(): void { if (this.#snapshot.error !== null) this.#snapshot.retry(); else this.#stream.retry(); }

  /** 選んだ風船だけ、続けて受信する。 */
  select(id: string | null): void {
    if (id === this.#selected) return;
    if (this.#selected !== null) this.#connection?.remove(`sondes/${this.#selected}`);
    this.#selected = id;
    this.#selectedAt = null;
    if (id !== null) this.#connection?.add(`sondes/${id}`);
  }

  #take(frame: Frame): Item | null {
    const item = sondeItem(frame);
    if (!item || (this.#items.get(item.id)?.at ?? -Infinity) >= item.at) return null;
    this.#items.set(item.id, item);
    this.#sorted = null;
    return item;
  }

  #receive(body: string): void {
    const data = JSON.parse(body) as Frame | Frame[];
    for (const frame of Array.isArray(data) ? data : [data]) {
      const before = this.#items.get(String(frame.serial));
      const item = this.#take(frame);
      if (!item) continue;
      this.#receivedAt = Date.now();
      if (item.id !== this.#selected) continue;
      this.#selectedAt = this.#receivedAt;
      this.#tracks.set(item.id, extendTrack(this.#tracks.get(item.id) ?? (before ? [before] : []), item));
    }
    if (this.#items.size > LIMIT) {
      const extra = [...this.#items.values()].sort((a, b) => a.at - b.at).slice(0, this.#items.size - LIMIT);
      for (const { id } of extra) this.#items.delete(id);
    }
    this.#changed();
  }

  state(now: number): LayerState {
    this.#sorted ??= [...this.#items.values()].sort((a, b) => b.altitudeKm! - a.altitudeKm!);
    return { ...this.status(now), items: this.#sorted, tracks: this.#tracks };
  }

  status(now: number): Status {
    const phase = phaseOf(this.#snapshot, this.#since, now);
    const cut = phase === 'ok' && this.#stream.failures >= GIVE_UP && !this.#connection?.ready;
    return {
      phase: cut ? 'error' : phase,
      receivedAt: this.#receivedAt, since: this.#since,
      live: this.#connection !== null && this.#selectedAt !== null && now - this.#selectedAt < LIVE,
      waiting: cut ? this.#stream.waiting : this.#snapshot.waiting,
    };
  }
}
