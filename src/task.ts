export class HttpError extends Error {
  readonly status: number;
  /** 提供元が Retry-After で指定した、待つ時間（ミリ秒） */
  readonly retryAfter: number | null;

  constructor(url: string, status: number, retryAfter: number | null) {
    // / から始まるアドレスは new URL で読めないので、そのまま出す。
    super(`${URL.canParse(url) ? new URL(url).host : url} が ${status} を返しました`);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** until（ミリ秒）まで取得してはいけない。自動では再試行しない。 */
export class Held extends Error {
  readonly until: number;
  constructor(until: number) {
    super('提供元の規約により、取得を止めています');
    this.until = until;
  }
}

/** Retry-After の値（秒数、または日時）をミリ秒にする。読めないときは null。 */
export function parseRetryAfter(value: string | null, now: number): number | null {
  if (value === null || value.trim() === '') return null;
  const seconds = Number(value);
  const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(wait) ? Math.max(wait, 0) : null;
}

/** 取得して、200番台のときだけ応答を返す。signal で中止でき、timeout を過ぎると失敗にする。 */
export async function request(url: string, signal: AbortSignal, timeout = 30_000): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]), cache: 'no-cache', credentials: 'omit' });
  if (!response.ok) throw new HttpError(url, response.status, parseRetryAfter(response.headers.get('retry-after'), Date.now()));
  return response;
}

const FIRST_WAIT = 5_000;
const LONGEST_WAIT = 600_000;
/** 429 と 503 で Retry-After を読めないときに、少なくとも待つ時間 */
const BUSY_WAIT = 60_000;

/** 提供元が混雑を伝えているか。 */
const busy = (error: unknown): boolean => error instanceof HttpError && (error.status === 429 || error.status === 503);

/** 失敗した後に待つ時間。続けて失敗するたびに2倍にし、同時の再接続を避けるためにばらつかせる。 */
export function backoff(failures: number, error: unknown, random: () => number = Math.random): number {
  const wait = Math.min(FIRST_WAIT * 2 ** (failures - 1), LONGEST_WAIT) * (1 + random() * 0.5);
  return busy(error) ? Math.max(wait, (error as HttpError).retryAfter ?? BUSY_WAIT) : wait;
}

/**
 * 1つの取得（または接続）を、決まった間隔で繰り返す。同時に2つは走らせない。
 * run は、次に実行するまでの時間（ミリ秒）を返す。Infinity を返すと、もう実行しない。
 */
export class Task {
  readonly #run: (signal: AbortSignal) => Promise<number>;
  readonly #onChange: () => void;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #controller: AbortController | null = null;
  #active = false;
  #due = 0;
  #failures = 0;
  #error: unknown = null;
  #blockedUntil = 0;

  constructor(run: (signal: AbortSignal) => Promise<number>, onChange: () => void) {
    this.#run = run;
    this.#onChange = onChange;
  }

  get active(): boolean { return this.#active; }
  get failures(): number { return this.#failures; }
  get error(): unknown { return this.#error; }
  get running(): boolean { return this.#controller !== null; }
  /** 取得してはいけない時間の終わり（ミリ秒） */
  get blockedUntil(): number { return this.#blockedUntil; }
  /** 実行中か、提供元が指定した時間を待っている。手動の再試行を受け付けない。 */
  get waiting(): boolean { return this.running || Date.now() < this.#blockedUntil; }

  /** 止めていた間に次の時刻を過ぎていれば、すぐに実行する。 */
  start(): void {
    if (this.#active) return;
    this.#active = true;
    this.#plan();
  }

  stop(): void {
    this.#active = false;
    clearTimeout(this.#timer);
    this.#controller?.abort();
    this.#controller = null;
  }

  retry(): void {
    if (!this.#active || this.waiting) return;
    this.#due = 0;
    this.#plan();
  }

  #plan(): void {
    clearTimeout(this.#timer);
    if (this.#due !== Infinity) this.#timer = setTimeout(() => void this.#execute(), Math.max(this.#due - Date.now(), 0));
  }

  async #execute(): Promise<void> {
    const controller = new AbortController();
    this.#controller = controller;
    this.#onChange();
    try {
      const next = await this.#run(controller.signal);
      if (controller.signal.aborted) return;
      this.#failures = 0;
      this.#error = null;
      this.#due = Date.now() + next;
    } catch (error) {
      if (controller.signal.aborted) return;
      this.#failures += 1;
      this.#error = error;
      this.#due = error instanceof Held ? Infinity : Date.now() + backoff(this.#failures, error);
      this.#blockedUntil = error instanceof Held ? error.until : busy(error) ? this.#due : 0;
    }
    this.#controller = null;
    this.#onChange();
    this.#plan();
  }
}
