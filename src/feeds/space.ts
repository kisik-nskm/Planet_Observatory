import { numberOrNull } from '../format.ts';
import type { LayerState } from '../model.ts';
import { Task, request } from '../task.ts';
import { phaseOf, type Feed, type Status } from './feed.ts';

const HOST = 'https://services.swpc.noaa.gov';
const INTERVAL = 5 * 60_000;
/** 太陽風（1時間）、X線（6時間）、3時間ごとの Kp、1分ごとの Kp の推定値、フレア（7日間） */
export const SPACE_PATHS = [
  '/products/geospace/propagated-solar-wind-1-hour.json', '/json/goes/primary/xrays-6-hour.json',
  '/products/noaa-planetary-k-index.json', '/json/planetary_k_index_1m.json', '/json/goes/primary/xray-flares-7-day.json',
] as const;

export interface Reading { at: number; value: number }
export interface Flare { begin: number; peak: number; end: number | null; grade: string }
export interface SpaceWeather {
  /** 太陽風の速さ（km/秒）、密度（個/cm³）、磁場の南北成分（nT。負が南向き） */
  speed: Reading[]; density: Reading[]; north: Reading[];
  /** 波長 0.1〜0.8nm の X線の強さ（W/m²） */
  xray: Reading[];
  /** 3時間ごとの Kp と、1分ごとの推定値 */
  kp: Reading[]; kpNow: Reading[];
  flares: Flare[];
}

const time = (value: unknown): number => {
  const text = String(value);
  return Date.parse(/Z$/.test(text) ? text : `${text}Z`);
};
const reading = (at: unknown, value: unknown): Reading[] => {
  const [when, number] = [time(at), numberOrNull(value)];
  return Number.isNaN(when) || number === null ? [] : [{ at: when, value: number }];
};

/** X線の強さを、A・B・C・M・X の等級にする。1つ上がるごとに10倍。 */
export function xrayGrade(flux: number): string {
  const step = Math.min(Math.max(Math.floor(Math.log10(flux) + 8 + 1e-9), 0), 4);
  return `${'ABCMX'[step]}${(flux / 10 ** (step - 8)).toFixed(1)}`;
}

type Row = Record<string, unknown>;
export function parseSpace(wind: unknown[][], xrays: Row[], kp: Row[], kpNow: Row[], flares: Row[]): SpaceWeather {
  const [names, ...rows] = wind;
  const column = (name: string): Reading[] => {
    const at = names.indexOf(name);
    if (at < 0) throw new Error('太陽風の形式が想定と違います');
    return rows.flatMap((row) => reading(row[0], row[at]));
  };
  return {
    speed: column('speed'), density: column('density'), north: column('bz'),
    xray: xrays.filter((row) => row.energy === '0.1-0.8nm').flatMap((row) => reading(row.time_tag, row.flux)).filter(({ value }) => value > 0),
    kp: kp.flatMap((row) => reading(row.time_tag, row.Kp)),
    kpNow: kpNow.flatMap((row) => reading(row.time_tag, row.estimated_kp)),
    flares: flares.flatMap((row) => {
      const [begin, peak, end] = [time(row.begin_time), time(row.max_time), time(row.end_time)];
      return Number.isNaN(begin) || Number.isNaN(peak) || typeof row.max_class !== 'string' ? [] : [{ begin, peak, end: Number.isNaN(end) ? null : end, grade: row.max_class }];
    }).sort((a, b) => b.peak - a.peak),
  };
}

export class SpaceFeed implements Feed {
  #space: SpaceWeather | undefined;
  #receivedAt: number | null = null;
  #since: number | null = null;
  #startedAt = 0;
  readonly #task: Task;

  constructor(changed: () => void) {
    this.#task = new Task(async (signal) => {
      const files = await Promise.all(SPACE_PATHS.map(async (path) => await (await request(`${HOST}${path}`, signal)).json()));
      this.#space = parseSpace(...files as Parameters<typeof parseSpace>);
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
  state(now: number): LayerState { return { ...this.status(now), items: [], space: this.#space }; }
}
