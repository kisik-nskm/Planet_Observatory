import type { Feed } from './feeds/feed.ts';
import { AREA_LAYERS } from './areas.ts';
import { LAYERS, type LayerId, type LayerState, type Mode } from './model.ts';

/** 画面を作り直す間隔（ミリ秒）。受信のたびに作り直さないようにする。 */
const PACE: Record<LayerId, number> = { sonde: 1000, quake: 0, aurora: 0, space: 0, satellite: 0, radio: 0, signal: 0, orca: 0, buoy: 0, fire: 0, news: 0, wiki: 3000, osm: 0, paper: 0, traffic: 0, drop: 0, velo: 0, ship: 0, train: 0, road: 0, walk: 0 };
/** 画面を隠してから取得を止めるまでの時間。少しだけ隠したときに、つなぎ直さないようにする。 */
const HIDE_WAIT = 20_000;
/** 「更新が遅れています」と「LIVE」を見直す間隔 */
const REVIEW = 5_000;

/** 表示中の観測モードで、ONになっているレイヤーだけを取得する。画面を隠している間は止める。 */
export class Hub {
  readonly #feeds: Record<LayerId, Feed>;
  readonly #show: (id: LayerId, state: LayerState) => void;
  readonly #off = new Set<LayerId>();
  readonly #shown = new Map<LayerId, { at: number; look: string }>();
  readonly #timers = new Map<LayerId, ReturnType<typeof setTimeout>>();
  readonly #hidden: () => void;
  #mode: Mode = 'earth';
  #visible = true;

  constructor(create: (changed: (id: LayerId) => () => void) => Record<LayerId, Feed>, show: (id: LayerId, state: LayerState) => void, hidden: () => void) {
    this.#show = show;
    this.#hidden = hidden;
    this.#feeds = create((id) => () => this.#queue(id));
  }

  run(): void {
    let hiding: ReturnType<typeof setTimeout> | undefined;
    const watch = (): void => {
      clearTimeout(hiding);
      if (document.visibilityState === 'hidden') hiding = setTimeout(() => this.#setVisible(false), HIDE_WAIT);
      else this.#setVisible(true);
    };
    document.addEventListener('visibilitychange', watch);
    setInterval(() => { for (const id of this.#running()) if (this.#look(id) !== this.#shown.get(id)?.look) this.#flush(id); }, REVIEW);
    watch();
    this.#sync();
  }

  setMode(mode: Mode): void { this.#mode = mode; this.#sync(); }
  setOn(id: LayerId, on: boolean): void {
    if (on) this.#off.delete(id);
    else this.#off.add(id);
    this.#sync();
  }
  /** 選んでいる地域のレイヤー。選んでいる間だけ取得する。 */
  #area: LayerId[] = [];
  setArea(ids: LayerId[]): void { this.#area = ids; this.#sync(); }
  retry(id: LayerId): void { this.#feeds[id].retry(); }

  #setVisible(visible: boolean): void {
    if (visible === this.#visible) return;
    this.#visible = visible;
    if (!visible) this.#hidden();
    this.#sync();
  }

  #running(): LayerId[] {
    return this.#visible ? LAYERS.filter(({ id, mode }) => mode === this.#mode && !this.#off.has(id)).map(({ id }) => id).concat(this.#area) : [];
  }

  #sync(): void {
    const running = this.#running();
    for (const { id } of [...LAYERS, ...AREA_LAYERS]) {
      if (running.includes(id)) this.#feeds[id].start();
      else this.#feeds[id].stop();
    }
    for (const id of running) this.#flush(id);
  }

  /** 状態の表示に関わる部分。変わったときは、間隔を待たずに画面へ出す。 */
  #look(id: LayerId): string {
    const { phase, live, waiting } = this.#feeds[id].status(Date.now());
    return `${phase} ${live} ${phase === 'error' && waiting}`;
  }

  #queue(id: LayerId): void {
    const shown = this.#shown.get(id);
    const same = shown !== undefined && this.#look(id) === shown.look;
    if (same && this.#timers.has(id)) return;
    const wait = same ? Math.max(shown.at + PACE[id] - Date.now(), 0) : 0;
    clearTimeout(this.#timers.get(id));
    this.#timers.set(id, setTimeout(() => this.#flush(id), wait));
  }

  #flush(id: LayerId): void {
    clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
    const state = this.#feeds[id].state(Date.now());
    this.#shown.set(id, { at: Date.now(), look: this.#look(id) });
    this.#show(id, state);
  }
}
