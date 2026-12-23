import type { Topology } from 'topojson-specification';
import { Comments, type Bounds } from './comments.ts';
import { GlobeView } from './globe.ts';
import { OTHER, TONES, byKeyword, newsItems, siteName, toneCounts, toneIndex, toneText, type Article } from './news.ts';
import {
  DEPTH_COLORS, LAYERS, RECENT_EDITS, OSM_COLOR, SONDE_COLORS, WIKI_COLOR, layerInfo,
  type Aurora, type Item, type LayerId, type LayerInfo, type LayerState, type Mode, type Shape,
} from './model.ts';
import { clock, elapsed, fullClock, stamp } from './time.ts';

type Child = Node | string | null | false;
type Props = Record<string, unknown>;

/** 外部から取得した文字列は、必ず文字として入れる（HTML として解釈しない）。 */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value as EventListener);
    else if (key === 'checked' || key === 'value') Object.assign(element, { [key]: value });
    else element.setAttribute(key, value === true ? '' : String(value));
  }
  element.append(...children.filter((child): child is Node | string => child !== null && child !== false));
  return element;
}

const dot = (color: string, shape: Shape = 'orb'): HTMLElement => h('span', { class: `dot ${shape}`, style: `--dot:${color}`, 'aria-hidden': 'true' });
/** 地球儀の点と同じ形。報道は、論調の割合を円の色で示す。 */
const itemDot = (item: Item): HTMLElement => {
  const element = dot(item.color, layerInfo(item.layer).shape);
  if (item.shares) element.style.setProperty('--shares', conic(item.shares));
  return element;
};
const conic = (shares: { color: string; count: number }[]): string => {
  const total = shares.reduce((sum, share) => sum + share.count, 0);
  let turn = 0;
  return `conic-gradient(${shares.map(({ color, count }) => `${color} ${turn}% ${(turn += count / total * 100)}%`).join(', ')})`;
};
const external = (url: string, text: string): HTMLElement =>
  h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text, h('span', { class: 'sr' }, '（別タブで開きます）'));

const MODES: Record<Mode, { name: string; english: string }> = {
  earth: { name: '自然科学編', english: 'Earth Observatory' },
  humanity: { name: '社会科学編', english: 'Humanity Observatory' },
};
const HOUR = 3_600_000;
/** 点と一覧に出す長さ。書いていないレイヤーは、受信したものをすべて出す。 */
const SPAN: Partial<Record<LayerId, number>> = { quake: HOUR, wiki: RECENT_EDITS, osm: RECENT_EDITS };

/** 変わった部品だけを入れ替える。変わらない部品は、キーボードの選択位置や押している途中の状態を保つ。 */
function patch(parent: Element, fresh: Element[]): void {
  const old = [...parent.children];
  if (old.length !== parent.childNodes.length || old.length !== fresh.length) {
    parent.replaceChildren(...fresh);
    return;
  }
  fresh.forEach((element, index) => {
    const before = old[index];
    if (before.isEqualNode(element)) return;
    const inside = [...element.children];
    const sameFrame = before.cloneNode(false).isEqualNode(element.cloneNode(false)) && inside.length > 0 && inside.length === element.childNodes.length;
    if (sameFrame) patch(before, inside);
    else before.replaceWith(element);
  });
}
const LIST_LIMIT = 50;

export interface Handlers {
  retry: (layer: LayerId) => void;
  toggle: (layer: LayerId, on: boolean) => void;
  mode: (mode: Mode) => void;
  select: (item: Item | null) => void;
  showBots: (on: boolean) => void;
}

export class App {
  readonly #now: () => number;
  readonly #handlers: Handlers;
  readonly #globe: GlobeView;
  readonly #root: HTMLElement;
  readonly #stage: HTMLElement;
  readonly #wide = matchMedia('(min-width: 960px)');
  readonly #layersPanel = h('div', { class: 'panel-body' });
  readonly #detailPanel = h('div', { class: 'panel-body' });
  readonly #clock = h('time', { class: 'clock' });
  readonly #timeLabel = h('output', { class: 'time-label', for: 'time-range' });
  readonly #range = h('input', { id: 'time-range', type: 'range', min: '-60', max: '0', step: '1', value: '0' });
  readonly #toNow = h('button', { type: 'button', class: 'quiet', onclick: () => this.#moveTime(0) }, '現在に戻る');
  readonly #rotate = h('button', { type: 'button', onclick: () => this.#setRotate(!this.#rotating) }, '自動回転');
  readonly #speak = h('button', { type: 'button', onclick: () => this.#setComments(!this.#speaking) }, 'コメント');
  readonly #comments: Comments;
  readonly #about: HTMLDialogElement;
  readonly #states = new Map<LayerId, LayerState>();
  readonly #enabled: Set<LayerId>;
  #mode: Mode = 'earth';
  #tab: LayerId = 'sonde';
  #selected: Item | null = null;
  #offsetMinutes = 0;
  #rotating = false;
  #speaking = false;
  /** 選んでいる報道のキーワード。null はすべて。 */
  #keyword: string | null = null;
  #news: { articles: Article[]; keyword: string | null; until: number; items: Item[] } | null = null;
  #bots = false;
  /** 一覧を押している間や、一覧の上にマウスがある間は、行が動かないように一覧の更新を待たせる。 */
  #holding = false;

  constructor(root: HTMLElement, world: Topology, now: () => number, handlers: Handlers, off: LayerId[]) {
    this.#enabled = new Set(LAYERS.map((layer) => layer.id).filter((id) => !off.includes(id)));
    this.#root = root;
    this.#now = now;
    this.#handlers = handlers;
    this.#about = this.#aboutDialog();
    const stage = h('div', { class: 'stage', 'aria-label': '地球儀。点は「一覧と詳細」からも選べます。', role: 'img' });

    root.append(
      h('header', { class: 'top' },
        h('h1', {}, 'Planet Observatory'),
        this.#modeSwitch(),
        this.#clock),
      stage,
      h('section', { class: 'panel layers', id: 'layers', 'aria-label': 'レイヤー' },
        this.#panelHead('レイヤー', 'layers'),
        this.#layersPanel,
        h('div', { class: 'panel-foot' },
          h('p', {}, '表示中のレイヤーの提供元へ直接つながり、お使いの IP アドレスが提供元に伝わります。'),
          h('button', { type: 'button', class: 'quiet', onclick: () => this.#about.showModal() }, '出典とデータの扱い'))),
      h('div', { class: 'controls', role: 'group', 'aria-label': '地球儀の操作' },
        this.#rotate,
        h('button', { type: 'button', onclick: () => { this.#setRotate(false); this.#globe.goTokyo(); } }, '東京付近へ'),
        h('button', { type: 'button', onclick: () => this.#goWhole() }, '地球全体'),
        h('button', { type: 'button', onclick: () => this.#goSunrise() }, '日の出を見る'),
        this.#speak),
      h('section', { class: 'panel detail', id: 'detail', 'aria-label': '一覧と詳細' },
        this.#panelHead('一覧と詳細', 'detail'),
        this.#detailPanel),
      h('div', { class: 'timeline' },
        h('label', { for: 'time-range' }, '時間軸'),
        h('span', { class: 'edge' }, '60分前'), this.#range, h('span', { class: 'edge' }, '現在'),
        this.#timeLabel, this.#toNow),
      h('nav', { class: 'sheets', 'aria-label': '画面の切り替え' },
        this.#sheetButton('layers', 'レイヤー'), this.#sheetButton('detail', '一覧と詳細')),
      this.#about,
    );
    this.#range.addEventListener('input', () => this.#moveTime(Number(this.#range.value)));
    const hold = (event: PointerEvent): void => { this.#holding = event.target instanceof Element && event.target.closest('.rows') !== null; };
    this.#detailPanel.addEventListener('pointerover', hold);
    this.#detailPanel.addEventListener('pointerdown', hold);
    this.#detailPanel.addEventListener('pointerleave', () => { this.#holding = false; });

    this.#globe = new GlobeView(stage, world, (item) => this.select(item, false));
    this.#stage = stage;
    this.#comments = new Comments(stage, this.#globe, () => this.#open(), (item) => this.select(item, false));
    this.#setComments(!this.#globe.prefersStill);
    // 地球を出せる幅が無いまま位置を決めると、カメラの位置が数値でなくなり、後で広げても戻らない。
    let whole = false;
    new ResizeObserver(() => {
      this.#place();
      const { left, right } = this.#open();
      if (whole || right <= left) return;
      this.#goWhole(true);
      whole = true;
    }).observe(stage);
    this.#setRotate(!this.#globe.prefersStill);
    this.render();
  }

  // ---- 外から呼ぶもの ----

  setLayer(id: LayerId, state: LayerState): void {
    this.#states.set(id, state);
    // 一覧に出ていないレイヤーの更新では、一覧を作り直さない。
    const shown = this.#selected?.layer ?? this.#tab;
    if (layerInfo(id).mode === this.#mode) this.render(id !== shown || (this.#holding && !this.#selected));
  }

  select(item: Item | null, move = true): void {
    this.#selected = item;
    if (item) {
      this.#tab = item.layer;
      this.#setRotate(false);
      this.#openSheet('detail');
      // 地球の上で選んだときは、選んだ点が画面の部品に隠れる場合だけ地球を動かす。
      if (move || !this.#sees(item)) this.#globe.focus(item);
    }
    this.#handlers.select(item);
    this.render();
    if (!item) return;
    this.#detailPanel.scrollTop = 0;
    this.#detailPanel.querySelector<HTMLElement>('.back')?.focus({ preventScroll: true });
  }

  /** 一覧に戻り、選んでいた行へキーボードの選択位置を戻す。 */
  #back(): void {
    const item = this.#selected;
    this.select(null);
    const row = item && this.#detailPanel.querySelector<HTMLElement>(`[data-focus="${CSS.escape(`row-${item.layer}-${item.id}`)}"]`);
    (row ?? this.#detailPanel.querySelector<HTMLElement>('[role=tab][aria-selected=true]'))?.focus();
  }

  /** 時刻の表示だけを更新する。一覧は作り直さず、キーボードの選択位置を保つ。 */
  tick(): void {
    const now = this.#now();
    this.#clock.textContent = `${fullClock(now)} 日本時間`;
    this.#fillTimes(this.#root);
    this.#globe.setSun(this.#shownAt());
  }

  #fillTimes(root: Element): void {
    const now = this.#now();
    for (const element of root.querySelectorAll<HTMLElement>('[data-at]')) {
      const at = Number(element.dataset.at);
      const text = element.dataset.short === undefined ? stamp(at, now, element.dataset.future !== undefined) : elapsed(at, now);
      if (element.textContent !== text) element.textContent = text;
    }
  }

  /** 一覧を作り直しても、キーボードの選択位置を同じ部品に戻す。行が無くなったときは、選んでいるタブに戻す。 */
  render(keepList = false): void {
    const active = document.activeElement as HTMLElement | null;
    const key = active?.dataset.focus;
    this.#draw(keepList);
    if (key && active && !active.isConnected) {
      (this.#root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(key)}"]`) ?? this.#detailPanel.querySelector<HTMLElement>('[role=tab][aria-selected=true]'))
        ?.focus({ preventScroll: true });
    }
  }

  #draw(keepList: boolean): void {
    const infos = this.#layersOfMode();
    this.#root.dataset.mode = this.#mode;
    this.#follow();
    const fill = (panel: Element, fresh: Element[]): void => {
      for (const element of fresh) this.#fillTimes(element);
      patch(panel, fresh);
    };
    fill(this.#layersPanel, infos.map((info) => this.#card(info)));
    if (!keepList) fill(this.#detailPanel, this.#selected ? this.#detail(this.#selected) : this.#lists(infos));
    const shown = infos.filter((info) => this.#enabled.has(info.id));
    const items = shown.flatMap((info) => this.#visible(info.id));
    this.#globe.setItems(items, this.#selected);
    this.#globe.setTrack(this.#selected?.layer === 'sonde' ? this.#track(this.#selected.id) : []);
    this.#comments.setItems(items);
    this.#globe.setAurora(shown.some((info) => info.id === 'aurora') ? this.#aurora() : null);

    const past = this.#offsetMinutes < 0;
    this.#timeLabel.textContent = `${clock(this.#shownAt())} を表示${past ? `（${-this.#offsetMinutes}分前）` : ''}`;
    this.#toNow.hidden = !past;
    this.#range.setAttribute('aria-valuetext', this.#timeLabel.textContent);
    this.tick();
  }

  // ---- 内部 ----

  #layersOfMode(): LayerInfo[] {
    return LAYERS.filter((layer) => layer.mode === this.#mode);
  }

  #shownAt(): number {
    return this.#now() + this.#offsetMinutes * 60_000;
  }

  /** 表示する時刻に記録があるか。地震は提供元から過去1時間分を取得できる。 */
  #hasRecord(id: LayerId): boolean {
    const state = this.#states.get(id);
    if (!state || state.phase === 'loading') return false;
    return this.#offsetMinutes === 0 || id === 'quake' || (state.since !== null && state.since <= this.#shownAt())
      || (state.articles ?? state.items).some((item) => item.at <= this.#shownAt() && id !== 'sonde');
  }

  #visible(id: LayerId): Item[] {
    const state = this.#states.get(id);
    if (!state || !this.#hasRecord(id)) return [];
    if (state.articles) return this.#newsItems();
    const until = this.#shownAt();
    if (id === 'sonde' && this.#offsetMinutes < 0) {
      return state.items.flatMap((item) => state.tracks?.get(item.id)?.findLast((each) => each.at <= until) ?? (item.at <= until ? item : []));
    }
    return state.items.filter((item) => (this.#offsetMinutes === 0 || item.at <= until)
      && item.at > until - (SPAN[id] ?? Infinity));
  }

  /** 選んだ風船の、表示する時刻までの軌跡。 */
  #track(id: string): Item[] {
    const until = this.#shownAt();
    return (this.#states.get('sonde')?.tracks?.get(id) ?? []).filter((item) => this.#offsetMinutes === 0 || item.at <= until);
  }

  /** 表示する時刻までに受信した、最後の予測。 */
  #aurora(): Aurora | null {
    const until = this.#shownAt();
    return this.#hasRecord('aurora') ? this.#states.get('aurora')?.auroras?.findLast((each) => this.#offsetMinutes === 0 || each.receivedAt <= until) ?? null : null;
  }

  /** 選んでいる点の、新しく受信した値を使う。記録から外れた点は、最後の値のまま示す。 */
  #follow(): void {
    const chosen = this.#selected;
    if (chosen) this.#selected = this.#visible(chosen.layer).find((item) => item.id === chosen.id) ?? chosen;
  }

  /** 表示する時刻までに登録された記事。キーワードを選んでいるときは、選んだキーワードの記事だけ。 */
  #articles(all = false): Article[] {
    const articles = this.#states.get('news')?.articles ?? [];
    const shown = articles.filter((article) => this.#offsetMinutes === 0 || article.at <= this.#shownAt());
    return all || this.#keyword === null ? shown : byKeyword(shown).get(this.#keyword) ?? [];
  }

  #newsItems(): Item[] {
    const articles = this.#states.get('news')!.articles!;
    const until = this.#offsetMinutes;
    if (this.#news?.articles !== articles || this.#news.keyword !== this.#keyword || this.#news.until !== until) {
      this.#news = { articles, keyword: this.#keyword, until, items: newsItems(this.#articles(), this.#keyword) };
    }
    return this.#news.items;
  }

  #setKeyword(keyword: string | null): void {
    const before = this.#keyword;
    this.#keyword = keyword;
    this.#tab = 'news';
    this.#selected = null;
    this.#handlers.select(null);
    const [top] = keyword === null || keyword === OTHER ? [] : this.#newsItems();
    if (top) {
      this.#setRotate(false);
      this.#globe.focus(top);
    }
    this.render();
    this.#detailPanel.scrollTop = 0;
    this.#detailPanel.querySelector<HTMLElement>(keyword === null ? `[data-focus="${CSS.escape(`keyword-${before}`)}"]` : '[data-focus=keywords]')
      ?.focus({ preventScroll: keyword !== null });
  }

  #moveTime(minutes: number): void {
    this.#offsetMinutes = minutes;
    this.#range.value = String(minutes);
    this.render();
  }

  #setRotate(on: boolean): void {
    this.#rotating = on;
    this.#rotate.setAttribute('aria-pressed', String(on));
    this.#globe.setAutoRotate(on);
  }

  #setComments(on: boolean): void {
    this.#speaking = on;
    this.#speak.setAttribute('aria-pressed', String(on));
    this.#comments.setOn(on);
  }

  #setMode(mode: Mode): void {
    this.#mode = mode;
    this.#keyword = null;
    this.#tab = LAYERS.find((layer) => layer.mode === mode)!.id;
    this.#selected = null;
    this.#handlers.select(null);
    this.#handlers.mode(mode);
    this.render();
  }

  #modeSwitch(): HTMLElement {
    return h('fieldset', { class: 'modes' }, h('legend', { class: 'sr' }, '観測モード'),
      ...(Object.keys(MODES) as Mode[]).map((mode) => h('label', {},
        h('input', {
          type: 'radio', name: 'mode', value: mode, checked: mode === this.#mode, onchange: () => this.#setMode(mode),
        }),
        h('span', {}, h('b', {}, MODES[mode].name), h('small', { lang: 'en' }, MODES[mode].english)))));
  }

  #panelHead(title: string, id: string): HTMLElement {
    return h('div', { class: 'panel-head' }, h('h2', {}, title),
      h('button', { type: 'button', class: 'quiet close', onclick: () => this.#openSheet(null, id) }, '閉じる'));
  }

  #sheetButton(id: string, text: string): HTMLElement {
    return h('button', {
      type: 'button', 'aria-controls': id, 'aria-expanded': 'false',
      onclick: () => this.#openSheet(this.#root.dataset.sheet === id ? null : id),
    }, text);
  }

  /** 画面の部品に隠れない範囲の中央に地球を出す。 */
  #place(): void {
    if (this.#wide.matches) {
      this.#globe.offset(-20, -4);
      return;
    }
    const stage = this.#stage.getBoundingClientRect();
    const top = this.#root.querySelector('.top')!.getBoundingClientRect().bottom;
    const sheet = this.#root.dataset.sheet;
    const below = this.#root.querySelector(sheet ? `#${sheet}` : '.controls')!.getBoundingClientRect().top;
    this.#globe.offset(0, (top + below) / 2 - (stage.top + stage.bottom) / 2);
  }

  #goWhole(first = false): void {
    const { left, right } = this.#open();
    this.#globe.goWhole(right - left, first);
  }

  #goSunrise(): void {
    const { left, right, top, bottom } = this.#open();
    this.#setRotate(!this.#globe.prefersStill);
    this.#globe.goSunrise(this.#shownAt(), { width: right - left, height: bottom - top });
  }

  /** 画面の部品に隠れない範囲（コメントを出してよい範囲）。 */
  #open(): Bounds {
    const stage = this.#stage.getBoundingClientRect();
    const box = (selector: string): DOMRect => this.#root.querySelector(selector)!.getBoundingClientRect();
    const sheet = this.#root.dataset.sheet;
    const wide = this.#wide.matches;
    const bottom = box(!wide && sheet ? `#${sheet}` : '.controls').top;
    return {
      left: (wide ? box('.layers').right : stage.left) + 8 - stage.left,
      right: (wide ? box('.detail').left : stage.right) - 8 - stage.left,
      top: box('.top').bottom - stage.top,
      bottom: bottom - 8 - stage.top,
    };
  }

  #sees(item: Item): boolean {
    const point = this.#globe.screenPoint(item);
    const { left, right, top, bottom } = this.#open();
    return point !== null && point.x > left && point.x < right && point.y > top && point.y < bottom;
  }

  #openSheet(id: string | null, focusButton?: string): void {
    if (id) this.#root.dataset.sheet = id;
    else delete this.#root.dataset.sheet;
    for (const button of this.#root.querySelectorAll<HTMLElement>('.sheets button')) {
      button.setAttribute('aria-expanded', String(button.getAttribute('aria-controls') === id));
      if (button.getAttribute('aria-controls') === focusButton) button.focus();
    }
    this.#place();
  }

  #time(at: number, short = false, future = false): HTMLElement {
    return h('time', { 'data-at': at, 'data-short': short, 'data-future': future, datetime: new Date(at).toISOString() });
  }

  // ---- レイヤー ----

  #card(info: LayerInfo): HTMLElement {
    const on = this.#enabled.has(info.id);
    return h('section', { class: 'card', 'data-on': String(on) },
      h('label', { class: 'switch' },
        h('input', {
          type: 'checkbox', role: 'switch', checked: on, 'data-focus': `switch-${info.id}`,
          onchange: (event: Event) => {
            const checked = (event.target as HTMLInputElement).checked;
            if (checked) this.#enabled.add(info.id);
            else this.#enabled.delete(info.id);
            if (!checked && this.#selected?.layer === info.id) {
              this.#selected = null;
              this.#handlers.select(null);
            }
            this.#handlers.toggle(info.id, checked);
            this.render();
          },
        }),
        h('span', { class: 'name' }, info.name),
        h('span', { class: 'kind' }, info.kind)),
      on && this.#status(info),
      on && this.#legend(info.id),
      on && info.id === 'news' && this.#keyword !== null && h('p', { class: 'status' }, h('span', {}, `「${this.#keyword}」だけを表示`),
        h('button', { type: 'button', 'data-focus': 'keyword-all', onclick: () => this.#setKeyword(null) }, 'すべて表示')),
      (on || info.traffic !== undefined) && h('p', { class: 'about' }, on ? info.about : '', info.traffic ?? ''),
      on && info.id === 'wiki' && h('label', { class: 'option' },
        h('input', {
          type: 'checkbox', checked: this.#bots, 'data-focus': 'bots',
          onchange: (event: Event) => { this.#bots = (event.target as HTMLInputElement).checked; this.#handlers.showBots(this.#bots); },
        }),
        'Bot の編集も表示'));
  }

  #status(info: LayerInfo): HTMLElement {
    const state = this.#states.get(info.id);
    if (!state || state.phase === 'loading') return h('p', { class: 'status' }, '取得しています');
    if (!this.#hasRecord(info.id)) return h('p', { class: 'status' }, 'この時刻の記録はありません');
    const updated = state.receivedAt === null ? null : h('span', {}, '更新 ', this.#time(state.receivedAt));
    if (state.phase === 'error') {
      return h('p', { class: 'status bad', role: 'status' }, h('b', {}, '取得できませんでした'),
        h('button', { type: 'button', 'data-focus': `retry-${info.id}`, 'aria-disabled': state.waiting ? 'true' : undefined, onclick: () => this.#handlers.retry(info.id) }, '再試行'),
        state.receivedAt !== null && h('span', {}, '表示は ', this.#time(state.receivedAt), ' の値'));
    }
    if (state.phase === 'late') return h('p', { class: 'status warn', role: 'status' }, h('b', {}, '更新が遅れています'),
        state.receivedAt !== null && h('span', {}, '最後の更新 ', this.#time(state.receivedAt)));
    const count = this.#total(info.id);
    if (info.id !== 'aurora' && count === 0) {
      return h('p', { class: 'status' }, h('b', {}, '該当するデータはありません'), updated);
    }
    const aurora = info.id === 'aurora' && this.#aurora();
    if (aurora) {
      return h('p', { class: 'status two' },
        h('span', {}, '観測 ', this.#time(aurora.observed)), h('span', {}, '予測 ', this.#time(aurora.forecast, false, true)));
    }
    return h('p', { class: 'status' }, state.live && this.#offsetMinutes === 0 && h('span', { class: 'live' }, 'LIVE'),
      h('b', {}, `${this.#total(info.id).toLocaleString('ja-JP')}${info.unit}`), updated);
  }

  /** 報道は1地点に複数の記事があるため、地点の数ではなく記事の件数を数える。 */
  #total(id: LayerId): number {
    return id === 'news' ? this.#articles(true).length : this.#visible(id).length;
  }

  #legend(id: LayerId): HTMLElement {
    const rows = (list: [string, string][]): HTMLElement =>
      h('ul', { class: 'legend' }, ...list.map(([color, text]) => h('li', {}, dot(color, id === 'news' ? 'orb' : layerInfo(id).shape), text)));
    switch (id) {
      case 'sonde': return rows([[SONDE_COLORS[0], '10km 未満'], [SONDE_COLORS[1], '10〜20km'], [SONDE_COLORS[2], '20km 以上']]);
      case 'quake': return rows([[DEPTH_COLORS.shallow, '70km 未満'], [DEPTH_COLORS.middle, '70〜300km'], [DEPTH_COLORS.deep, '300km 以上']]);
      case 'aurora': return h('div', { class: 'scale' }, h('span', {}, '弱い'), h('i', { 'aria-hidden': 'true' }), h('span', {}, '強い'));
      case 'news': return rows(TONES.map(({ color, name }) => [color, name]));
      case 'wiki': return rows([[WIKI_COLOR, '編集された記事の場所']]);
      case 'osm': return rows([[OSM_COLOR, '編集された範囲の中心']]);
    }
  }

  // ---- 一覧と詳細 ----

  #lists(infos: LayerInfo[]): HTMLElement[] {
    const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'レイヤーごとの一覧' },
      ...infos.map((info, index) => h('button', {
        type: 'button', role: 'tab', id: `tab-${info.id}`, 'data-focus': `tab-${info.id}`, 'aria-selected': String(info.id === this.#tab),
        'aria-controls': 'list', tabindex: info.id === this.#tab ? '0' : '-1',
        onclick: () => this.#openTab(info.id),
        onkeydown: (event: KeyboardEvent) => {
          const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
          if (step) this.#openTab(infos[(index + step + infos.length) % infos.length].id);
        },
      }, info.tab)));
    return [tabs, h('div', { id: 'list', role: 'tabpanel', 'aria-labelledby': `tab-${this.#tab}` }, ...this.#list(this.#tab))];
  }

  #openTab(id: LayerId): void {
    this.#tab = id;
    this.render();
    this.#detailPanel.querySelector<HTMLElement>(`#tab-${id}`)?.focus();
  }

  #list(id: LayerId): HTMLElement[] {
    const info = layerInfo(id);
    if (!this.#enabled.has(id)) return [h('p', { class: 'message' }, `レイヤーの「${info.name}」をONにすると表示します。`)];
    const status = this.#status(info);
    const state = this.#states.get(id);
    if (id === 'aurora') {
      return [status, h('p', { class: 'message' }, info.about),
        h('p', { class: 'message' }, '北極と南極の周りに、予測の強さを色で重ねています。')];
    }
    if (id === 'news') return [status, ...this.#newsList()];
    const items = this.#visible(id);
    const placed = items.filter((item) => item.lat !== null);
    const unplaced = items.filter((item) => item.lat === null);
    const section = (title: string, list: Item[]): HTMLElement[] => list.length === 0 ? [] : [
      h('h3', {}, title, h('small', {}, list.length > LIST_LIMIT ? `${list.length}件のうち${LIST_LIMIT}件` : `${list.length}${info.unit}`)),
      h('ul', { class: 'rows' }, ...list.slice(0, LIST_LIMIT).map((item) => h('li', {}, this.#row(item)))),
    ];
    const tally = this.#offsetMinutes === 0 && state?.tally && state.tally.rows.length > 0 ? [
      h('h3', {}, state.tally.title),
      h('ul', { class: 'tally' }, ...state.tally.rows.map(([name, count]) => h('li', {}, h('span', {}, name), h('b', {}, `${count}件`)))),
    ] : [];
    const placedTitle = { sonde: '高い順', quake: '新しい順', wiki: '場所のある記事', osm: '新しい順' }[id];
    return [status, ...section(placedTitle, placed), ...tally, ...section('場所のない記事', unplaced)];
  }

  /** キーワードごとの件数と論調、または選んだキーワードの見出し。 */
  #newsList(): HTMLElement[] {
    const articles = this.#articles();
    const tones = (list: Article[]): HTMLElement[] => {
      const counts = toneCounts(list);
      return [h('span', { class: 'bar', 'aria-hidden': 'true' }, ...counts.map((count, index) => h('i', { style: `--dot:${TONES[index].color};flex-grow:${count}` }))),
        h('span', { class: 'row-sub' }, toneText(counts))];
    };
    if (this.#keyword === null) {
      if (articles.length === 0) return [];
      return [h('h3', {}, 'キーワードごとの報道', h('small', {}, '選ぶと見出しを表示')),
        h('ul', { class: 'rows' }, ...[...byKeyword(articles)].map(([keyword, list]) => h('li', {},
          h('button', { type: 'button', class: 'row keyword', 'data-focus': `keyword-${keyword}`, onclick: () => this.#setKeyword(keyword) },
            h('span', { class: 'row-title' }, keyword), h('b', {}, `${list.length}件`), ...tones(list))))),
        h('p', { class: 'message' }, '1つの記事を、複数のキーワードで数えることがあります。')];
    }
    return [
      h('button', { type: 'button', class: 'quiet back', 'data-focus': 'keywords', onclick: () => this.#setKeyword(null) }, 'キーワードの一覧に戻る'),
      h('h3', {}, this.#keyword === OTHER ? 'そのほかの報道' : `「${this.#keyword}」についての報道`,
        h('small', {}, articles.length > LIST_LIMIT ? `${articles.length}件のうち${LIST_LIMIT}件` : `${articles.length}件`)),
      h('div', { class: 'keyword' }, ...tones(articles)),
      h('ul', { class: 'rows' }, ...articles.slice(0, LIST_LIMIT).map((article) => h('li', {},
        h('a', { class: 'row headline', href: article.url, target: '_blank', rel: 'noopener noreferrer' }, dot(TONES[toneIndex(article.tone)].color),
          h('span', { class: 'row-title' }, article.title),
          h('span', { class: 'row-sub' }, [article.place ?? '場所は不明', TONES[toneIndex(article.tone)].name, siteName(article.url)].join('　')),
          h('span', { class: 'sr' }, '（別タブで開きます）'))))),
    ];
  }

  #row(item: Item): HTMLElement {
    const body = [itemDot(item), h('span', { class: 'row-title' }, item.title), h('span', { class: 'row-sub' }, item.summary)];
    if (item.lat === null) {
      return h('a', { class: 'row', 'data-focus': `row-${item.layer}-${item.id}`, href: item.links[0]?.url, target: '_blank', rel: 'noopener noreferrer' }, ...body,
        this.#time(item.at, true), h('span', { class: 'sr' }, '（別タブで開きます）'));
    }
    return h('button', { type: 'button', class: 'row', 'data-focus': `row-${item.layer}-${item.id}`, onclick: () => this.select(item) }, ...body, this.#time(item.at, true));
  }

  #detail(item: Item): HTMLElement[] {
    const info = layerInfo(item.layer);
    const state = this.#states.get(item.layer);
    const fact = (name: string, value: Child): HTMLElement => h('div', {}, h('dt', {}, name), h('dd', {}, value));
    return [
      h('button', { type: 'button', class: 'quiet back', 'data-focus': 'back', onclick: () => this.#back() }, '一覧に戻る'),
      h('article', { class: 'item' },
        h('p', { class: 'item-kind' }, itemDot(item), info.name, h('span', { class: 'kind' }, info.kind),
          state?.live === true && item.layer !== 'news' && item.layer !== 'osm' && h('span', { class: 'live' }, 'LIVE')),
        h('h3', {}, item.title),
        item.depthKm !== undefined && this.#depthGauge(item),
        h('dl', {},
          fact(item.timeLabel, this.#time(item.at)),
          ...item.facts.map(([name, value]) => fact(name, value)),
          fact('出典', external(info.sourceUrl, info.source))),
        item.note !== undefined && h('p', { class: 'about' }, item.note),
        item.links.length > 0 && h('ul', { class: 'links' }, ...item.links.slice(0, LIST_LIMIT).map((link) =>
          h('li', {}, external(link.url, link.text), link.note !== undefined && h('small', {}, link.note))))),
    ];
  }

  /** 地表から震源までの深さを、700km までの目盛りで示す。 */
  #depthGauge(item: Item): HTMLElement {
    const depth = Math.max(item.depthKm ?? 0, 0);
    return h('div', { class: 'gauge', role: 'img', 'aria-label': `震源の深さ ${depth.toFixed(0)}km`, style: `--depth:${Math.min(depth / 700, 1) * 100}%;--dot:${item.color}` },
      h('span', { class: 'surface' }, '地表'), h('i', {}), h('span', { class: 'bottom' }, '700km'));
  }

  #aboutDialog(): HTMLDialogElement {
    const dialog = h('dialog', { class: 'about-dialog', 'aria-labelledby': 'about-title' },
      h('h2', { id: 'about-title' }, '出典とデータの扱い'),
      h('p', {}, '世界の自然現象と人間の活動を観察する、非商用の個人サイトです。地震の注意喚起や予知のサービスではありません。'),
      h('h3', {}, '通信と保存'),
      h('p', {}, '表示するデータは、お使いのブラウザーが下の提供元から直接取得します。そのため、お使いの IP アドレスが提供元に伝わります。レイヤーをOFFにすると、その提供元への通信を止めます。'),
      h('p', {}, 'OpenStreetMap のファイルは Amazon のサーバーから届くため、お使いの IP アドレスは Amazon にも伝わります。'),
      h('p', {}, '設定や閲覧の記録は保存しません。受信したデータは、画面を閉じると消えます。'),
      h('h3', {}, 'データの出典'),
      h('div', { class: 'table' }, h('table', {},
        h('thead', {}, h('tr', {}, ...['レイヤー', '出典', '利用条件', '更新'].map((text) => h('th', { scope: 'col' }, text)))),
        h('tbody', {}, ...LAYERS.map((info) => h('tr', {},
          h('th', { scope: 'row' }, info.name),
          h('td', {}, external(info.sourceUrl, info.source)),
          h('td', {}, external(info.licenseUrl, info.license)),
          h('td', {}, info.intervalText)))))),
      h('p', {}, '地図の形は ', external('https://www.naturalearthdata.com/', 'Natural Earth'), '（パブリックドメイン）。国境の線は、特定の立場を示すものではありません。'),
      h('p', {}, '昼の地表は ', external('https://visibleearth.nasa.gov/images/73909/december-blue-marble-next-generation-w-topography-and-bathymetry', 'NASA Blue Marble'),
        '（2004年12月）、夜の街の明かりは ', external('https://visibleearth.nasa.gov/images/144898/earth-at-night-black-marble-2016-color-maps', 'NASA Black Marble'),
        '（2016年）の画像です。いまの雲・雪・停電は映りません。太陽の方向と昼夜の境は、表示している時刻から計算しています。'),
      h('form', { method: 'dialog' }, h('button', {}, '閉じる')));
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    return dialog;
  }
}
