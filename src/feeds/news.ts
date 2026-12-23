import { gkgUrl } from '../gdelt.ts';
import type { LayerState } from '../model.ts';
import type { Article } from '../news.ts';
import { Task, request } from '../task.ts';
import { KEEP, phaseOf, type Feed, type Status } from './feed.ts';

const URL_LIST = 'https://data.gdeltproject.org/gdeltv2/lastupdate.txt';
const INTERVAL = 15 * 60_000;
/** 新しいファイルがまだ出ていないときに、次に一覧を確かめるまでの時間 */
const SOON = 3 * 60_000;

/** 別のスレッドで展開と解析をする。使い終わったら閉じて、メモリーを返す。 */
function parseInWorker(bytes: ArrayBuffer, signal: AbortSignal): Promise<Article[]> {
  const worker = new Worker(new URL('../gdelt.worker.ts', import.meta.url), { type: 'module' });
  const { promise, resolve, reject } = Promise.withResolvers<Article[]>();
  worker.addEventListener('message', ({ data }: MessageEvent<{ articles?: Article[]; error?: string }>) => {
    if (data.articles) resolve(data.articles);
    else reject(new Error(data.error));
  });
  worker.addEventListener('error', () => reject(new Error('GDELT のファイルを解析できません')));
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  worker.postMessage(bytes, [bytes]);
  return promise.finally(() => worker.terminate());
}

export class NewsFeed implements Feed {
  #articles: Article[] = [];
  #lastUrl: string | null = null;
  #receivedAt: number | null = null;
  #since: number | null = null;
  #startedAt = 0;
  readonly #task: Task;

  constructor(changed: () => void) {
    this.#task = new Task(async (signal) => {
      const url = gkgUrl(await (await request(URL_LIST, signal)).text());
      if (url === this.#lastUrl) return SOON;
      const fresh = await parseInWorker(await (await request(url, signal, 120_000)).arrayBuffer(), signal);
      const now = Date.now();
      const titles = new Set(fresh.map((article) => article.title));
      this.#articles = [...fresh, ...this.#articles.filter((article) => article.at > now - KEEP && !titles.has(article.title))];
      this.#lastUrl = url;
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
    return { ...this.status(now), items: [], articles: this.#articles };
  }
}
