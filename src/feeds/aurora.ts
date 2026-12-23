import type { Aurora, LayerState } from '../model.ts';
import { Task, request } from '../task.ts';
import { KEEP, phaseOf, type Feed, type Status } from './feed.ts';

const URL_LATEST = 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';
const INTERVAL = 5 * 60_000;

interface Ovation { 'Observation Time': string; 'Forecast Time': string; coordinates: [number, number, number][] }

export function parseAurora(data: Ovation, receivedAt: number): Aurora {
  const observed = Date.parse(data['Observation Time']);
  const forecast = Date.parse(data['Forecast Time']);
  if (Number.isNaN(observed) || Number.isNaN(forecast) || !Array.isArray(data.coordinates)) throw new Error('オーロラ予測の形式が想定と違います');
  const grid = new Uint8Array(360 * 181);
  for (const [lon, lat, value] of data.coordinates) {
    if (Number.isInteger(lon) && Number.isInteger(lat) && lon >= 0 && lon < 360 && Math.abs(lat) <= 90) grid[(lat + 90) * 360 + lon] = Math.min(Math.max(value, 0), 100);
  }
  return { grid, observed, forecast, receivedAt };
}

export class AuroraFeed implements Feed {
  #auroras: Aurora[] = [];
  #receivedAt: number | null = null;
  #since: number | null = null;
  #startedAt = 0;
  readonly #task: Task;

  constructor(changed: () => void) {
    this.#task = new Task(async (signal) => {
      const now = Date.now();
      const latest = parseAurora(await (await request(URL_LATEST, signal)).json() as Ovation, now);
      // 同じ予測をもう一度受け取ったときは、受信した時刻だけを新しくする。
      const last = this.#auroras.at(-1);
      if (last?.forecast !== latest.forecast || last.observed !== latest.observed) {
        this.#auroras = [...this.#auroras.filter((aurora) => aurora.receivedAt > now - KEEP), latest];
      }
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
    return { ...this.status(now), items: [], auroras: this.#auroras };
  }
}
