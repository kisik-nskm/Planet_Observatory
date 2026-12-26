import type { GlobeView } from './globe.ts';
import { layerInfo, type Comment, type Item, type LayerId } from './model.ts';
import { TONES, toneText } from './news.ts';

export interface Bounds { left: number; top: number; right: number; bottom: number }
/** 報道の見出しの訳。ready は、訳を待たずに吹き出しに出してよいか。 */
export interface Translations { ready: (title: string) => boolean; get: (title: string) => string | undefined }

interface Bubble {
  item: Item;
  element: HTMLElement;
  born: number;
  /** 消え始める時刻 */
  leaving: number;
  width: number;
  height: number;
  flip: boolean;
  x: number;
  y: number;
}

const LIFE = 7600;
const FADE_IN = 500;
const FADE_OUT = 1100;
const INTERVAL = 1100;
const START = 14;
const RISE = 46;
/** 太陽を隠さないように空ける幅（ピクセル） */
const SUN_ROOM = 34;
/** 同じ内容をもう一度出すまでに空ける時間 */
const REST = 60_000;
/** 見出しの訳ができたかを、次に確かめるまでの時間 */
const GLANCE = 100;
/** 1回に試す候補の数 */
const TRIES = 14;

function shuffle<T>(list: T[]): T[] {
  for (let last = list.length - 1; last > 0; last -= 1) {
    const other = Math.floor(Math.random() * (last + 1));
    [list[last], list[other]] = [list[other], list[last]];
  }
  return list;
}

/**
 * 地球儀の点を光らせ、見出しや記事名を順に浮かび上がらせる。
 * 同じ内容は「一覧と詳細」にあるため、読み上げソフトとキーボードの対象からは外す。
 */
export class Comments {
  readonly #layer = document.createElement('div');
  readonly #globe: GlobeView;
  readonly #bounds: () => Bounds;
  readonly #onPick: (item: Item) => void;
  readonly #translations: Translations;
  /** 点ごと、内容ごとに、最後に出した時刻 */
  readonly #shownAt = new Map<string, number>();
  readonly #bubbles: Bubble[] = [];
  #items: Item[] = [];
  /** 見出しの訳を待っている吹き出し */
  #held: { item: Item; comment: Comment } | null = null;
  #next = 0;
  #frame = 0;

  constructor(stage: HTMLElement, globe: GlobeView, bounds: () => Bounds, onPick: (item: Item) => void, translations: Translations) {
    this.#globe = globe;
    this.#bounds = bounds;
    this.#onPick = onPick;
    this.#translations = translations;
    this.#layer.className = 'comments';
    this.#layer.setAttribute('aria-hidden', 'true');
    stage.after(this.#layer);
  }

  setItems(items: Item[]): void {
    this.#items = items.filter((item) => item.lat !== null && item.comments && item.comments.length > 0);
    const layers = new Set(this.#items.map((item) => item.layer));
    const names = new Map(this.#items.map((item) => [`${item.layer}:${item.id}`, item]));
    for (const bubble of [...this.#bubbles]) {
      const item = names.get(`${bubble.item.layer}:${bubble.item.id}`);
      if (item) bubble.item = item;
      else if (!layers.has(bubble.item.layer)) this.#remove(bubble);
      // 点が無くなったら、吹き出しも消し始める。
      else bubble.leaving = Math.min(bubble.leaving, performance.now());
    }
  }

  setOn(on: boolean): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    if (on) this.#frame = requestAnimationFrame(this.#step);
    else for (const bubble of [...this.#bubbles]) this.#remove(bubble);
  }

  #remove(bubble: Bubble): void {
    bubble.element.remove();
    this.#globe.glow(bubble.item, 0);
    this.#bubbles.splice(this.#bubbles.indexOf(bubble), 1);
  }

  readonly #step = (now: number): void => {
    this.#frame = requestAnimationFrame(this.#step);
    const bounds = this.#bounds();
    this.#layer.style.clipPath = `rect(${bounds.top}px ${bounds.right}px ${bounds.bottom}px ${bounds.left}px)`;
    for (const bubble of [...this.#bubbles]) {
      const point = this.#globe.screenPoint(bubble.item);
      if (point) Object.assign(bubble, point);
      if (!point || !this.#inside(bubble, bounds)) bubble.leaving = Math.min(bubble.leaving, now);
      if (now > bubble.leaving + FADE_OUT) this.#remove(bubble);
      else this.#paint(bubble, now);
    }
    if (now < this.#next) return;
    this.#next = now + INTERVAL;
    const room = (bounds.right - bounds.left) * (bounds.bottom - bounds.top);
    if (this.#bubbles.length < Math.min(Math.max(Math.floor(room / 75_000), 2), 7)) this.#add(now, bounds);
    if (this.#held) this.#next = now + GLANCE;
  };

  #rise(bubble: Bubble, now: number): number {
    return this.#globe.prefersStill ? START : START + RISE * (1 - (1 - Math.min((now - bubble.born) / (LIFE + FADE_OUT), 1)) ** 2);
  }

  #paint(bubble: Bubble, now: number): void {
    const shown = Math.min((now - bubble.born) / FADE_IN, 1) * Math.min(Math.max(1 - (now - bubble.leaving) / FADE_OUT, 0), 1);
    const { style } = bubble.element;
    style.opacity = shown.toFixed(3);
    style.setProperty('--rise', `${this.#rise(bubble, now).toFixed(1)}px`);
    // 点は、吹き出しと一緒にふわっと大きくなり、その後はゆっくり明るさが揺れる。
    const age = (now - bubble.born) / 1000;
    const swell = Math.min(age / 0.9, 1) ** 2 * (3 - 2 * Math.min(age / 0.9, 1));
    this.#globe.glow(bubble.item, shown * (this.#globe.prefersStill ? 0.7 : swell * (0.78 + 0.22 * Math.cos((age - 0.9) * 2.4))));
    style.transform = `translate(${bubble.x.toFixed(1)}px, ${bubble.y.toFixed(1)}px)`;
  }

  #box({ x, y, width, height, flip }: Bubble): Bounds {
    const left = flip ? x - width : x;
    return { left, right: left + width, top: y - START - RISE - height, bottom: y };
  }

  #inside(bubble: Bubble, bounds: Bounds): boolean {
    const box = this.#box(bubble);
    return box.left >= bounds.left && box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom;
  }

  /** 吹き出しが少ないレイヤーから順に見て（同じ数ならランダム）、出せるものを1つ出す。 */
  #add(now: number, bounds: Bounds): void {
    const shown = (layer: LayerId): number => this.#bubbles.filter((bubble) => bubble.item.layer === layer).length;
    const held = this.#held;
    this.#held = null;
    if (held && this.#addFrom(held.item.layer, now, bounds, held)) return;
    const layers = shuffle([...new Set(this.#items.map((item) => item.layer))]).sort((a, b) => shown(a) - shown(b));
    for (const layer of layers) if (this.#addFrom(layer, now, bounds)) return;
  }

  /**
   * 見えている点からランダムに1つ選ぶ。記事の多い都市に偏らないように、先に点を選び、次に点の中の記事を選ぶ。
   * まだ出していない点を優先し、同じ内容は REST の間は出さない。
   * 見出しの訳がまだ無いときは #held に残し、次の回にもう一度試す。
   */
  #addFrom(layer: LayerId, now: number, bounds: Bounds, held?: { item: Item; comment: Comment }): boolean {
    const shownAt = (key: string): number => this.#shownAt.get(key) ?? -Infinity;
    const rested = (key: string): boolean => now - shownAt(key) > REST;
    const name = (item: Item): string => `${item.layer}:${item.id}`;
    const content = (item: Item, comment: Comment): string => `${item.layer}:${comment.id ?? `${item.id}:${comment.text}`}`;
    const candidates = shuffle(this.#items.filter((item) => item.layer === layer && !this.#bubbles.some((bubble) => name(bubble.item) === name(item))
      && item.comments!.some((comment) => rested(content(item, comment)))))
      .sort((a, b) => Number(shownAt(name(a)) > 0) - Number(shownAt(name(b)) > 0))
      .filter((item) => !held || name(item) === name(held.item));
    const sun = this.#globe.sunPoint();
    let tries = 0;
    for (const item of candidates) {
      const point = this.#globe.screenPoint(item);
      // 文字の幅を測る前に、小さめの大きさで入るかを見て、入らない点を飛ばす。
      if (!point || ![false, true].some((flip) => this.#inside({ item, ...point, flip, width: 120, height: 40 } as Bubble, bounds))) continue;
      tries += 1;
      if (tries > TRIES) return false;
      const rest = shuffle(item.comments!.filter((each) => rested(content(item, each))));
      const comment = rest.find((each) => each.text === held?.comment.text) ?? rest[0];
      const element = this.#build(item, comment);
      const body = element.querySelector('button')!;
      const bubble: Bubble = { item, element, born: now, leaving: now + LIFE, width: body.offsetWidth, height: body.offsetHeight, flip: false, ...point };
      if (!this.#inside(bubble, bounds)) bubble.flip = true;
      const box = this.#box(bubble);
      const hidesSun = sun !== null && box.left - SUN_ROOM < sun.x && box.right + SUN_ROOM > sun.x && box.top - SUN_ROOM < sun.y && box.bottom + SUN_ROOM > sun.y;
      const free = !hidesSun && this.#inside(bubble, bounds) && this.#bubbles.every((other) => {
        const taken = this.#box(other);
        return box.right + 8 < taken.left || box.left - 8 > taken.right || box.bottom + 4 < taken.top || box.top - 4 > taken.bottom;
      });
      if (free && layer === 'news' && !this.#translations.ready(comment.text)) {
        element.remove();
        this.#held = { item, comment };
        return true;
      }
      if (free) {
        element.classList.toggle('flip', bubble.flip);
        this.#shownAt.set(name(item), now);
        this.#shownAt.set(content(item, comment), now);
        this.#bubbles.push(bubble);
        this.#paint(bubble, now);
        return true;
      }
      element.remove();
    }
    return false;
  }

  #build(item: Item, comment: Comment): HTMLElement {
    const make = (tag: string, className: string, ...children: (Node | string)[]): HTMLElement => {
      const element = document.createElement(tag);
      element.className = className;
      element.append(...children);
      return element;
    };
    const body = make('button', '', make('small', '', make('b', '', layerInfo(item.layer).tab), comment.kicker));
    body.setAttribute('type', 'button');
    body.tabIndex = -1;
    if (comment.counts) {
      body.append(make('div', 'bar', ...comment.counts.map((count, index) => {
        const part = make('i', '');
        part.style.setProperty('--dot', TONES[index].color);
        part.style.flexGrow = String(count);
        part.hidden = count === 0;
        return part;
      })), make('small', 'counts', toneText(comment.counts)));
    }
    const translated = item.layer === 'news' ? this.#translations.get(comment.text) : undefined;
    const text = make('span', '', translated ?? comment.text);
    if (comment.tone) {
      const dot = make('i', 'dot');
      dot.style.setProperty('--dot', comment.tone);
      text.prepend(dot);
    }
    body.append(text);
    if (translated !== undefined) body.append(make('small', 'machine', '機械翻訳'));
    body.addEventListener('click', () => this.#onPick(item));
    const element = make('div', 'comment', body);
    element.style.setProperty('--dot', comment.color ?? item.color);
    element.style.opacity = '0';
    this.#layer.append(element);
    return element;
  }
}
