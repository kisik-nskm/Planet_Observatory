import { coord, isPlace, languageName, numberOrNull } from '../format.ts';
import { WIKI_COLOR, type Item, type LayerState } from '../model.ts';
import { Task, request } from '../task.ts';
import { KEEP, phaseOf, type Feed, type Status } from './feed.ts';

const STREAM = 'https://stream.wikimedia.org/v2/stream/recentchange';
const LIVE = 2 * 60_000;
/** 接続がこれより長く続いた後に切れたときは、失敗として数えない。提供元は15分ほどで接続を切る。 */
const STEADY = 60_000;
/** 記録を残す編集の数の上限 */
const LIMIT = 12_000;

/** 座標の照会は並列にせず、2秒以上空けて、1回に同じ言語版の50記事までをまとめる。 */
const LOOKUP_GAP = 2_000;
const LOOKUP_SIZE = 50;
/** 照会の URL が長くなりすぎないようにする、記事名の合計の長さ（エンコード後） */
const LOOKUP_LENGTH = 5_000;
const LOOKUP_WAITING = 3_000;
const CACHE_LIMIT = 30_000;

export interface Edit { lang: string; title: string; at: number; bot: boolean }
type Place = { lat: number; lon: number } | null;

const keyOf = ({ lang, title }: { lang: string; title: string }): string => `${lang}:${title}`;

/** 配信された変更のうち、Wikipedia の通常記事の編集だけを取り出す。編集した人の名前や IP アドレスは読まない。 */
export function parseEdit(data: Record<string, unknown>): Edit | null {
  const lang = /^([a-z][a-z-]*)\.wikipedia\.org$/.exec(String(data.server_name))?.[1];
  const at = numberOrNull(data.timestamp);
  if (!lang || lang === 'test' || data.namespace !== 0 || (data.type !== 'edit' && data.type !== 'new') || typeof data.title !== 'string' || at === null) return null;
  return { lang, title: data.title, at: at * 1000, bot: data.bot === true };
}

/** 座標の照会の応答を、記事名ごとの場所にする。地球以外の天体の座標は使わない。 */
export function parsePlaces(data: { query?: { pages?: { title: string; coordinates?: { lat: number; lon: number; globe?: string }[] }[] } }): Map<string, Place> {
  return new Map((data.query?.pages ?? []).map(({ title, coordinates }) => {
    const found = coordinates?.find(({ lat, lon, globe }) => isPlace(lat, lon) && (globe ?? 'earth') === 'earth');
    return [title, found ? { lat: found.lat, lon: found.lon } : null];
  }));
}

export const lookupUrl = (lang: string, titles: string[]): string => `https://${lang}.wikipedia.org/w/api.php?${new URLSearchParams({
  action: 'query', prop: 'coordinates', coprop: 'globe', colimit: 'max', format: 'json', formatversion: '2', origin: '*', titles: titles.join('|'),
})}`;

/** 照会を待つ記事。記事が多く、長く待っている言語版から順に取り出す。 */
export class LookupQueue {
  readonly #waiting = new Map<string, { since: number; titles: Set<string> }>();

  add({ lang, title }: { lang: string; title: string }, now: number): void {
    const entry = this.#waiting.get(lang) ?? { since: now, titles: new Set() };
    entry.titles.add(title);
    this.#waiting.set(lang, entry);
  }

  get size(): number {
    return [...this.#waiting.values()].reduce((sum, { titles }) => sum + titles.size, 0);
  }

  take(now: number): { lang: string; titles: string[] } | null {
    const weight = ({ since, titles }: { since: number; titles: Set<string> }): number => Math.min(titles.size, LOOKUP_SIZE) * (now - since + 1000);
    const [top] = [...this.#waiting].sort((a, b) => weight(b[1]) - weight(a[1]));
    if (!top) return null;
    const [lang, { titles }] = top;
    const taken: string[] = [];
    let length = 0;
    for (const title of titles) {
      length += encodeURIComponent(title).length + 3;
      if (taken.length === LOOKUP_SIZE || (taken.length > 0 && length > LOOKUP_LENGTH)) break;
      taken.push(title);
    }
    for (const title of taken) titles.delete(title);
    if (titles.size === 0) this.#waiting.delete(lang);
    else top[1].since = now;
    return { lang, titles: taken };
  }
}

function wikiItem({ lang, title, at }: Edit, place: Place): Item {
  const language = `${languageName(lang)}版`;
  return {
    layer: 'wiki', id: `${lang}:${title}`, title, summary: language, lat: place?.lat ?? null, lon: place?.lon ?? null, at,
    timeLabel: '編集時刻', color: WIKI_COLOR, radius: 0.45,
    comments: [{ kicker: `${language}の記事を編集`, text: title }],
    facts: [['言語版', language], ...(place ? [['記事の場所', coord(place.lat, place.lon)] as [string, string]] : [])],
    links: [{ text: '記事を読む', url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}` }],
    note: '記事が扱う場所です。編集した人の場所や国籍ではありません。',
  };
}

export class WikiFeed implements Feed {
  readonly #changed: () => void;
  /** 場所を照会し終えた編集。新しいものほど後ろにある。 */
  readonly #edits = new Map<string, { edit: Edit; item: Item }>();
  /** 照会を待っている編集 */
  readonly #pending = new Map<string, Edit>();
  readonly #places = new Map<string, Place>();
  readonly #queue = new LookupQueue();
  readonly #stream: Task;
  readonly #lookup: Task;
  #bots = false;
  #open = false;
  #heardAt: number | null = null;
  #since: number | null = null;

  constructor(changed: () => void) {
    this.#changed = changed;
    this.#stream = new Task(async (signal) => {
      const openedAt = Date.now();
      try {
        await this.#listen(signal);
      } catch (error) {
        if (Date.now() - openedAt < STEADY) throw error;
      }
      return 1000 + Math.random() * 4000;
    }, changed);
    this.#lookup = new Task((signal) => this.#locate(signal), () => {});
  }

  start(): void { this.#stream.start(); this.#lookup.start(); }
  stop(): void { this.#stream.stop(); this.#lookup.stop(); this.#open = false; }
  retry(): void { this.#stream.retry(); }
  showBots(on: boolean): void { this.#bots = on; this.#changed(); }

  /** 切れたときの再接続は、間隔を空けるために Task で行う。EventSource の自動の再接続は使わない。 */
  #listen(signal: AbortSignal): Promise<void> {
    const source = new EventSource(STREAM);
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    signal.addEventListener('abort', () => resolve(), { once: true });
    source.addEventListener('open', () => { this.#open = true; this.#changed(); });
    source.addEventListener('error', () => reject(new Error('Wikimedia の接続が切れました')));
    source.addEventListener('message', ({ data }: MessageEvent<string>) => {
      this.#heardAt = Date.now();
      this.#since ??= this.#heardAt;
      const edit = parseEdit(JSON.parse(data) as Record<string, unknown>);
      if (edit && (this.#bots || !edit.bot)) this.#take(edit);
    });
    return promise.finally(() => { source.close(); if (!signal.aborted) this.#open = false; });
  }

  #take(edit: Edit): void {
    const key = keyOf(edit);
    const place = this.#places.get(key);
    if (place !== undefined) this.#show(edit, place);
    else if (this.#pending.has(key) || this.#queue.size < LOOKUP_WAITING) {
      if (!this.#pending.has(key)) this.#queue.add(edit, Date.now());
      this.#pending.set(key, edit);
    }
  }

  #show(edit: Edit, place: Place): void {
    const key = keyOf(edit);
    this.#edits.delete(key);
    this.#edits.set(key, { edit, item: wikiItem(edit, place) });
    this.#changed();
  }

  async #locate(signal: AbortSignal): Promise<number> {
    const batch = this.#queue.take(Date.now());
    if (!batch) return LOOKUP_GAP;
    try {
      const places = parsePlaces(await (await request(lookupUrl(batch.lang, batch.titles), signal)).json());
      for (const title of batch.titles) {
        const key = keyOf({ lang: batch.lang, title });
        const edit = this.#pending.get(key);
        const place = places.get(title) ?? null;
        this.#pending.delete(key);
        this.#places.set(key, place);
        if (edit) this.#show(edit, place);
      }
    } catch (error) {
      for (const title of batch.titles) this.#queue.add({ lang: batch.lang, title }, Date.now());
      throw error;
    }
    for (const key of this.#places.keys()) {
      if (this.#places.size <= CACHE_LIMIT) break;
      this.#places.delete(key);
    }
    return LOOKUP_GAP;
  }

  state(now: number): LayerState {
    for (const [key, { edit }] of this.#edits) if (edit.at < now - KEEP || this.#edits.size > LIMIT) this.#edits.delete(key);
    return {
      ...this.status(now),
      items: [...this.#edits.values()].filter(({ edit }) => this.#bots || !edit.bot).map(({ item }) => item).sort((a, b) => b.at - a.at),
    };
  }

  status(now: number): Status {
    return {
      // 受信は終わらずに続くので、つながっている間は、前の失敗の記録が残っていても失敗と示さない。
      phase: this.#open && this.#since !== null ? 'ok' : phaseOf(this.#stream, this.#since, now),
      receivedAt: this.#heardAt, since: this.#since, waiting: this.#stream.waiting,
      live: this.#open && this.#heardAt !== null && now - this.#heardAt < LIVE,
    };
  }
}
