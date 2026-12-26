/** ブラウザー内蔵の翻訳（Translator API）のうち、使う部分。https://developer.chrome.com/docs/ai/translator-api */
export interface TranslatorLike { translate(text: string): Promise<string>; destroy(): void }
interface Languages { sourceLanguage: string; targetLanguage: string }
export interface TranslatorApi {
  availability(languages: Languages): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
  create(options: Languages & { signal: AbortSignal; monitor: (monitor: EventTarget) => void }): Promise<TranslatorLike>;
}

/** checking は使えるかを調べている間。loading は翻訳の準備と、翻訳のデータの受信の間。 */
export type Phase = 'checking' | 'unsupported' | 'off' | 'loading' | 'on' | 'error';

const LANGUAGES: Languages = { sourceLanguage: 'en', targetLanguage: 'ja' };
/** 残しておく訳の数。1時間に届く見出しより多くする。 */
const KEPT = 4000;
/** 続けてこの回数だけ失敗したら、翻訳できないとみなす。 */
const FAILURES = 3;
/** 使えるかの答えを待つ時間（ミリ秒）。機能だけがあって、答えを返さないブラウザーがある。 */
export const ANSWER = 5000;
/** 吹き出しが訳を待つ時間（ミリ秒）。過ぎたら英語のまま出す。 */
export const PATIENCE = 2000;

const browserApi = (): TranslatorApi | undefined => (globalThis as { Translator?: TranslatorApi }).Translator;

/**
 * 英語の見出しを、ブラウザーの中で日本語に訳す。見出しは外部へ送られない。
 * 内蔵の翻訳は1件ずつ順番に進むため、画面に出す見出しだけを、吹き出し、一覧の順に訳す。
 */
export class Headlines {
  phase: Phase = 'checking';
  /** 翻訳のデータの受信が要るか */
  download = false;
  /** 受信の進み具合（0〜1） */
  progress = 0;
  readonly #changed: (titles: boolean) => void;
  readonly #find: () => TranslatorApi | undefined;
  #api: TranslatorApi | undefined;
  readonly #now: () => number;
  readonly #done = new Map<string, string>();
  readonly #failed = new Set<string>();
  /** 吹き出しに出す見出しと、頼んだ時刻 */
  readonly #asked = new Map<string, number>();
  #list: string[] = [];
  #translator: TranslatorLike | null = null;
  #abort: AbortController | null = null;
  #opened = false;
  #running = false;

  /** changed は、状態が変わると false、一覧に出ている見出しの訳ができると true で呼ぶ。 */
  constructor(changed: (titles: boolean) => void, find = browserApi, now: () => number = () => performance.now()) {
    this.#changed = changed;
    this.#find = find;
    this.#now = now;
  }

  /** 使えるかを調べ、受信が要らなければ翻訳を始める。2回目からは何もしない。 */
  async open(): Promise<void> {
    if (this.#opened) return;
    this.#opened = true;
    this.#api = this.#find();
    const silent = setTimeout(() => this.#set('unsupported'), ANSWER);
    const state = await this.#api?.availability(LANGUAGES).catch(() => 'unavailable' as const) ?? 'unavailable';
    clearTimeout(silent);
    this.download = state !== 'available';
    if (state === 'available') return this.turnOn();
    this.#set(state === 'unavailable' ? 'unsupported' : 'off');
  }

  /** 受信が要るときは、利用者の操作の中から呼ぶ。 */
  async turnOn(): Promise<void> {
    if (!this.#api) return;
    this.#stop();
    const abort = this.#abort = new AbortController();
    this.progress = 0;
    this.#failed.clear();
    this.#set('loading');
    try {
      const translator = await this.#api.create({
        ...LANGUAGES, signal: abort.signal,
        monitor: (monitor) => monitor.addEventListener('downloadprogress', (event) => {
          if (abort.signal.aborted) return;
          this.progress = (event as ProgressEvent).loaded;
          this.#changed(false);
        }),
      });
      if (abort.signal.aborted) return translator.destroy();
      this.#translator = translator;
      this.download = false;
      this.#set('on');
      void this.#run();
    } catch (error) {
      if (abort.signal.aborted) return;
      // 「受信は要らない」と答えたのに操作を求められたときは、利用者がONにするのを待つ。
      if (!this.download && (error as Error).name === 'NotAllowedError') {
        this.download = true;
        this.#set('off');
      } else this.#set('error');
    }
  }

  turnOff(): void {
    this.#stop();
    this.#set('off');
  }

  /** 訳。まだ無いときと、翻訳がOFFのときは undefined。 */
  get(title: string): string | undefined {
    return this.phase === 'on' ? this.#done.get(title) : undefined;
  }

  /** 一覧と詳細に出ている見出しを、上から順に訳す。前に頼んだ一覧の残りは訳さない。 */
  show(titles: string[]): void {
    this.#list = titles;
    void this.#run();
  }

  /** 吹き出しに出してよいか。訳がまだ無ければ、訳し始めて false を返す。 */
  ready(title: string): boolean {
    if (this.phase !== 'on' || this.#done.has(title) || this.#failed.has(title)) return true;
    const asked = this.#asked.get(title);
    if (asked !== undefined) return this.#now() - asked > PATIENCE;
    this.#asked.set(title, this.#now());
    void this.#run();
    return false;
  }

  #set(phase: Phase): void {
    this.phase = phase;
    this.#changed(false);
  }

  #stop(): void {
    this.#abort?.abort();
    this.#translator?.destroy();
    this.#translator = null;
    this.#asked.clear();
  }

  #next(): string | undefined {
    const waiting = (title: string): boolean => !this.#done.has(title) && !this.#failed.has(title);
    return [...this.#asked.keys()].find(waiting) ?? this.#list.find(waiting);
  }

  async #run(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    let failures = 0;
    for (let title = this.#next(); this.#translator && title !== undefined; title = this.#next()) {
      const translator = this.#translator;
      try {
        const text = await translator.translate(title);
        this.#done.set(title, text);
        if (this.#done.size > KEPT) this.#done.delete(this.#done.keys().next().value!);
        failures = 0;
      } catch {
        // 途中でOFFにした場合は、失敗に数えない。
        if (translator !== this.#translator) continue;
        this.#failed.add(title);
        failures += 1;
        if (failures === FAILURES) {
          this.#stop();
          this.#set('error');
        }
      }
      this.#asked.delete(title);
      if (this.#list.includes(title)) this.#changed(true);
    }
    this.#running = false;
  }
}
