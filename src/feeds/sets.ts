import type { LayerSet, LayerState } from '../model.ts';
import { Task } from '../task.ts';
import { KEEP, phaseOf, type Feed, type Status } from './feed.ts';

export interface Source {
  /** 取得の間隔（ミリ秒） */
  interval: number;
  load: (signal: AbortSignal) => Promise<Omit<LayerSet, 'receivedAt'>>;
}

/** 決まった間隔で一覧を取得し、時間軸のために60分間残す。 */
export class SetFeed implements Feed {
  readonly #interval: number;
  readonly #task: Task;
  #sets: LayerSet[] = [];
  #since: number | null = null;
  #startedAt = 0;

  constructor(changed: () => void, { interval, load }: Source) {
    this.#interval = interval;
    this.#task = new Task(async (signal) => {
      const set = await load(signal);
      const receivedAt = Date.now();
      this.#sets = [...this.#sets.filter((each) => each.receivedAt > receivedAt - KEEP), { receivedAt, ...set }];
      this.#since ??= receivedAt;
      return interval;
    }, changed);
  }

  start(): void { this.#startedAt = Date.now(); this.#task.start(); }
  stop(): void { this.#task.stop(); }
  retry(): void { this.#task.retry(); }

  status(now: number): Status {
    const receivedAt = this.#sets.at(-1)?.receivedAt ?? null;
    return {
      phase: phaseOf(this.#task, receivedAt, now, { interval: this.#interval, startedAt: this.#startedAt }),
      receivedAt, since: this.#since, live: false, waiting: this.#task.waiting,
    };
  }

  state(now: number): LayerState {
    return { ...this.status(now), items: this.#sets.at(-1)?.items ?? [], pages: this.#sets };
  }
}
