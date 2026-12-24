import { Held, HttpError, request } from './task.ts';

/** 提供元の更新の間隔（2時間）に、少しの余裕を加えた長さ。同じデータを2回取得しない。 */
export const ORBIT_LIFE = 2 * 3_600_000 + 60_000;
/** 提供元の規約：500 と 503 では15分以上止める。ほかの失敗では、次の更新まで止める。 */
const SHORT_HOLD = 15 * 60_000;

export interface Saved { text: string; at: number }
/** 軌道のデータを、ページを開き直しても使えるように残す場所。 */
export interface Store { read(name: string): Promise<Saved | null>; write(name: string, saved: Saved): Promise<void> }

const CACHE = 'orbits';
const place = (name: string): string => `/orbits/${name}`;
/** ブラウザーの Cache API に残す。使えないブラウザーでは残さない。 */
export const browserStore: Store = {
  async read(name) {
    try {
      const found = await (await caches.open(CACHE)).match(place(name));
      return found ? { text: await found.text(), at: Number(found.headers.get('x-at')) } : null;
    } catch { return null; }
  },
  async write(name, { text, at }) {
    try { await (await caches.open(CACHE)).put(place(name), new Response(text, { headers: { 'x-at': String(at) } })); } catch { /* 残せないときは、開いている間だけ使う */ }
  },
};

const fresh = (saved: Saved | null, now: number): saved is Saved => saved !== null && saved.at <= now && now - saved.at < ORBIT_LIFE;
const HOLD = 'hold';

/**
 * CelesTrak の軌道のデータを、規約に合わせて取得する（https://celestrak.org/usage-policy.php）。
 * - 同じデータは、更新1回（2時間）につき1回だけ取得する。
 * - 失敗したら、決められた時間が過ぎるまで、どのデータも取得しない。ページを開き直しても、別のタブでも同じ。
 */
export class Orbits {
  readonly #store: Store;
  /** ブラウザーに残せないときに使う控え */
  readonly #memory = new Map<string, Saved>();
  #last: Promise<unknown> = Promise.resolve();
  constructor(store: Store) { this.#store = store; }

  async #read(name: string): Promise<Saved | null> { return await this.#store.read(name) ?? this.#memory.get(name) ?? null; }
  async #write(name: string, saved: Saved): Promise<void> { this.#memory.set(name, saved); await this.#store.write(name, saved); }

  /** 1つずつ順に取得する。途中で画面を隠しても、取得を中止しない（中止すると、同じデータをもう一度取得することになる）。 */
  get(group: string): Promise<Saved> {
    const next = this.#last.then(() => this.#alone(() => this.#get(group)));
    this.#last = next.catch(() => {});
    return next;
  }

  /** 2つのタブが、同時に同じデータを取得しないようにする。 */
  #alone<T>(run: () => Promise<T>): Promise<T> {
    return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('orbits', run) as Promise<T> : run();
  }

  async #get(group: string): Promise<Saved> {
    const saved = await this.#read(group);
    if (fresh(saved, Date.now())) return saved;
    const until = Number((await this.#read(HOLD))?.text ?? 0);
    // 時計が大きくずれたときに、止めたままにしない。
    if (until > Date.now() && until - Date.now() <= ORBIT_LIFE) throw new Held(until);
    try {
      const text = await (await request(`https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=csv`, new AbortController().signal)).text();
      if (!text.startsWith('OBJECT_NAME,') || !text.slice(0, 300).includes('MEAN_MOTION')) throw new Error('軌道のデータの形式が想定と違います');
      const result = { text, at: Date.now() };
      await this.#write(group, result);
      return result;
    } catch (error) {
      console.warn(error);
      const brief = error instanceof HttpError && (error.status === 500 || error.status === 503);
      const end = Date.now() + (brief ? Math.min(Math.max(SHORT_HOLD, error.retryAfter ?? 0), ORBIT_LIFE) : ORBIT_LIFE);
      await this.#write(HOLD, { text: String(end), at: Date.now() });
      throw new Held(end);
    }
  }
}
