import { geoInterpolate } from 'd3-geo';
import { num } from '../format.ts';
import type { Item, LayerState } from '../model.ts';
import { Task, request } from '../task.ts';
import { KEEP, phaseOf, type Feed, type Status } from './feed.ts';

const INTERVAL = 10 * 60_000;
const PER_BAND = 20;
export const FAR = 3000;
/** wspr.live の band の値と、周波数（MHz） */
const BANDS: Record<number, string> = { 3: '3.5', 5: '5', 7: '7', 10: '10', 14: '14', 18: '18', 21: '21', 24: '24', 28: '28' };
export const RADIO_COLORS = [
  { color: '#d95926', name: '3.5〜7MHz', to: 7 }, { color: '#199e70', name: '10〜18MHz', to: 18 }, { color: '#3987e5', name: '21〜28MHz', to: 28 },
];
/**
 * 位置は、提供元のデータベースの中で約2度×1度の升目にまとめ、升目の中心だけを受け取る。
 * コールサインと、細かい位置は要求しない。集まるまでに数分かかるので、4分前までの10分間を対象にする。
 */
export const RADIO_QUERY = `SELECT band, toUnixTimestamp(max(time)) AS t, floor(tx_lat)+0.5 AS ta, floor(tx_lon/2)*2+1 AS tb, floor(rx_lat)+0.5 AS ra, floor(rx_lon/2)*2+1 AS rb, round(avg(distance)) AS km, max(snr) AS s, min(power) AS p, count() AS n, sum(count()) OVER (PARTITION BY band) AS total FROM wspr.rx WHERE time > now() - 840 AND time <= now() - 240 AND band IN (${Object.keys(BANDS)}) AND distance >= ${FAR} GROUP BY band,ta,tb,ra,rb ORDER BY rand() LIMIT ${PER_BAND} BY band FORMAT JSONCompact`;

const watts = (dbm: number): string => {
  const w = 10 ** (dbm / 10) / 1000;
  return w >= 1 ? `${num(w, 0)}W` : `${num(Number(w.toPrecision(1)), 4)}W`;
};

/** 升目の中心が海の上のときは、同じ升目の中の、ほかの場所の国を使う。 */
export const near = (lat: number, lon: number, country: (lat: number, lon: number) => string | null): string => {
  for (const [up, right] of [[0, 0], [0, 0.6], [0, -0.6], [0.35, 0], [-0.35, 0], [0.4, 0.9], [0.4, -0.9], [-0.4, 0.9], [-0.4, -0.9]]) {
    const name = country(lat + up, lon + right);
    if (name !== null) return name;
  }
  return '海の上';
};

export function parseRadio(rows: number[][], country: (lat: number, lon: number) => string | null): { items: Item[]; tally: [string, number][] } {
  const tally = new Map<number, number>();
  const items = rows.map((row): Item => {
    const [band, t, ta, tb, ra, rb, km, snr, dbm, , total] = row.map(Number);
    tally.set(band, total);
    const [lon, lat] = geoInterpolate([tb, ta], [rb, ra])(0.5);
    const [from, to] = [near(ta, tb, country), near(ra, rb, country)];
    const far = `${num(km, 0)}km`;
    return {
      layer: 'radio', id: `${t}:${band}:${ta}:${tb}:${ra}:${rb}`, title: `${from} → ${to}`, summary: `${BANDS[band]}MHz帯　${far}　送信 ${watts(dbm)}`,
      lat, lon, at: t * 1000, timeLabel: '受信時刻', color: RADIO_COLORS.find((each) => band <= each.to)!.color, radius: 0.1,
      path: { from: { lat: ta, lon: tb }, to: { lat: ra, lon: rb }, km },
      comments: [{ kicker: `${BANDS[band]}MHz帯`, text: `${watts(dbm)} の電波が ${far} 先に届いた　${from} → ${to}` }],
      facts: [['送信地点', `${from}（約2度×1度の升目の中心）`], ['受信地点', `${to}（約2度×1度の升目の中心）`], ['距離', far], ['周波数', `${BANDS[band]}MHz帯`],
        ['送信の強さ', `${watts(dbm)}（送信した人の申告）`], ['信号と雑音の比', `${snr}dB`]],
      links: [], note: '弧は2地点を結ぶ最短の経路で描いたもので、電波が実際に通った経路ではありません。',
    };
  }).sort((a, b) => b.path!.km - a.path!.km);
  return { items, tally: [...tally].sort(([a], [b]) => a - b).map(([band, total]) => [`${BANDS[band]}MHz帯`, total]) };
}

export class RadioFeed implements Feed {
  #sets: { receivedAt: number; items: Item[]; tally: [string, number][] }[] = [];
  #receivedAt: number | null = null;
  #since: number | null = null;
  #startedAt = 0;
  readonly #task: Task;
  constructor(changed: () => void, country: (lat: number, lon: number) => string | null) {
    this.#task = new Task(async (signal) => {
      const { data } = await (await request(`https://db1.wspr.live/?query=${encodeURIComponent(RADIO_QUERY)}`, signal)).json() as { data: number[][] };
      const now = Date.now();
      this.#sets = [...this.#sets.filter((set) => set.receivedAt > now - KEEP), { receivedAt: now, ...parseRadio(data, country) }];
      this.#receivedAt = now;
      this.#since ??= now;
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
    const last = this.#sets.at(-1);
    return { ...this.status(now), items: last?.items ?? [], sets: this.#sets, tally: last && { title: `周波数ごとの受信（${FAR.toLocaleString('ja-JP')}km 以上）`, rows: last.tally } };
  }
}
