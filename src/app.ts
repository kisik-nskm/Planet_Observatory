import type { Topology } from 'topojson-specification';
import { AREAS, AREA_LAYERS, type Area } from './areas.ts';
import { ROAD_COLORS, SHIP_COLORS, TRAIN_COLOR, VELO_COLORS, WALK_COLORS } from './feeds/areas.ts';
import type { View } from './flight.ts';
import { NEAR } from './zoom.ts';
import { Comments, type Bounds } from './comments.ts';
import { chart } from './chart.ts';
import { ORCA_COLOR } from './feeds/orca.ts';
import { RADIO_COLORS } from './feeds/radio.ts';
import { SAT_KINDS, type SatKind } from './feeds/satellite.ts';
import { xrayGrade, type Reading, type SpaceWeather } from './feeds/space.ts';
import { coord, num } from './format.ts';
import { watchHints } from './hint.ts';
import { GlobeView } from './globe.ts';
import { locate } from './orbit.ts';
import { SeaSound } from './sound.ts';
import { OTHER, TONES, byKeyword, newsItems, siteName, toneCounts, toneIndex, toneText, type Article } from './news.ts';
import {
  BUOY_COLORS, BUOY_UNKNOWN, DEPTH_COLORS, LAYERS, DROP_COLORS, FIRE_COLOR, PAPER_COLOR, RECENT_EDITS, OSM_COLOR, SIGNAL_COLOR, SONDE_COLORS, TRAFFIC_COLOR, WIKI_COLOR, layerInfo,
  type Aurora, type Item, type LayerId, type LayerInfo, type LayerSet, type LayerState, type Mode, type Month, type Shape, type Spot,
} from './model.ts';
import { clock, elapsed, fullClock, monthOf, stamp } from './time.ts';
import { Headlines } from './translate.ts';
import { zoomOfKey, type Zoom } from './zoom.ts';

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
const external = (url: string, ...text: Child[]): HTMLElement =>
  h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, ...text, h('span', { class: 'sr' }, '（別タブで開きます）'));

/** 説明のバルーンを出す「?」。文は、囲む部品の data-hint に入れる。 */
const mark = (name: string, hint: string): HTMLElement =>
  h('button', { type: 'button', class: 'hint', 'aria-label': `${name}の説明`, 'aria-description': hint, 'data-focus': `hint-${name}` }, '?');
/** 見出しなどと「?」。マウスは、見出しに重ねてもバルーンが出る。 */
const hinted = (name: string, hint: string, ...children: Child[]): HTMLElement =>
  h('span', { class: 'hinted', 'data-hint': hint }, ...children, mark(name, hint));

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
const NO_TRAIL: Spot[] = [];
/** 1回の受信ごとに一覧が入れ替わるレイヤー */
const SETS = new Set<LayerId>(['fire', 'paper', 'traffic', 'drop', 'velo', 'ship', 'train', 'road', 'walk']);
/** 押し続けたときに、続けて変え始めるまでの時間と、1段階ごとの間隔（ミリ秒） */
const [HOLD, REPEAT] = [400, 200];

export interface Handlers {
  retry: (layer: LayerId) => void;
  toggle: (layer: LayerId, on: boolean) => void;
  mode: (mode: Mode) => void;
  area: (ids: LayerId[]) => void;
  select: (item: Item | null) => void;
  showBots: (on: boolean) => void;
  showKind: (kind: SatKind, on: boolean) => void;
}

export class App {
  readonly #now: () => number;
  readonly #handlers: Handlers;
  readonly #globe: GlobeView;
  readonly #root: HTMLElement;
  readonly #stage: HTMLElement;
  readonly #wide = matchMedia('(min-width: 960px)');
  readonly #layersPanel = h('div');
  readonly #detailPanel = h('div', { class: 'panel-body' });
  readonly #player = h('div', { class: 'player', hidden: true });
  readonly #sound = new SeaSound(() => { this.#drawPlayer(); this.render(); });
  readonly #kinds = new Set<SatKind>(['station', 'gps', 'weather', 'comm']);
  readonly #clock = h('time', { class: 'clock' });
  readonly #timeLabel = h('output', { class: 'time-label', for: 'time-range' });
  readonly #range = h('input', { id: 'time-range', type: 'range', min: '-60', max: '0', step: '1', value: '0' });
  readonly #toNow = h('button', { type: 'button', class: 'quiet', onclick: () => this.#moveTime(0) }, '現在に戻る');
  readonly #rotate = h('button', { type: 'button', onclick: () => this.#setRotate(!this.#rotating) }, '自動回転');
  readonly #speak = h('button', { type: 'button', onclick: () => this.#setComments(!this.#speaking) }, 'コメント');
  readonly #zoomOut = this.#zoomButton(-1, '−', '縮小', '-', '-');
  readonly #zoomIn = this.#zoomButton(1, '＋', '拡大', '+', 'Plus');
  readonly #comments: Comments;
  readonly #about: HTMLDialogElement;
  readonly #states = new Map<LayerId, LayerState>();
  readonly #enabled: Set<LayerId>;
  /** 選んでいる地域と、選ぶ前の見え方・自動回転・タブ。 */
  #area: Area | null = null;
  #before: { view: View; rotating: boolean; tab: LayerId } | null = null;
  #areaTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #areaSelect = h('select', { id: 'area-select', onchange: () => { clearTimeout(this.#areaTimer); this.#areaTimer = setTimeout(() => this.#setArea(AREAS.find(({ id }) => id === this.#areaSelect.value) ?? null, true), 250); } });
  readonly #areaBody = h('div', { class: 'area-body' });
  readonly #areaBox = h('div', { class: 'area' },
    h('div', { class: 'area-pick' }, h('label', { for: 'area-select' }, '地域のレイヤー'),
      mark('地域のレイヤー', '1つの国や街に限られるデータです。1つ選ぶと、その場所へズームします。ONにしている世界のレイヤーも表示したままです。'), this.#areaSelect),
    this.#areaBody);
  readonly #areaBar = h('div', { class: 'area-bar', hidden: true });
  readonly #mapCredit = h('p', { class: 'map-credit', hidden: true });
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
  /** 開いている電波の記録の画像。 */
  #picture: { id: string; phase: 'loading' | 'ok' | 'error' } | null = null;
  readonly #headlines = new Headlines((titles) => this.#translated(titles));
  #redraw: ReturnType<typeof setTimeout> | undefined;
  /** 一覧を押している間や、一覧の上にマウスがある間は、行が動かないように一覧の更新を待たせる。 */
  #holding = false;
  /** 「出典とデータの扱い」に出す、昼の画像の月。 */
  readonly #surfaceMonth = h('span');

  constructor(root: HTMLElement, world: Topology, now: () => number, handlers: Handlers, off: LayerId[]) {
    this.#enabled = new Set(LAYERS.map((layer) => layer.id).filter((id) => !off.includes(id)));
    this.#root = root;
    this.#now = now;
    this.#handlers = handlers;
    this.#surfaceMonth.textContent = String(Number(monthOf(now())));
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
        h('div', { class: 'panel-body' }, this.#areaBox, this.#layersPanel),
        h('div', { class: 'panel-foot' },
          hinted('通信', '表示中のレイヤーの提供元へ直接つながり、お使いの IP アドレスが提供元に伝わります。Cloudflare Radar、漂流ブイ、NASA FIRMS、SatNOGS だけは、このサイトのサーバーが代わりに取得します。',
            h('button', { type: 'button', class: 'quiet', onclick: () => this.#about.showModal() }, '出典とデータの扱い')))),
      this.#mapCredit,
      h('div', { class: 'controls', role: 'group', 'aria-label': '地球儀の操作' },
        this.#areaBar,
        this.#rotate,
        h('button', { type: 'button', onclick: () => { this.#setRotate(false); this.#globe.goTokyo(); } }, '東京付近へ'),
        h('button', { type: 'button', onclick: () => this.#goWhole() }, '地球全体'),
        h('span', { class: 'zoom' }, this.#zoomOut, this.#zoomIn),
        h('button', { type: 'button', onclick: () => this.#goSunrise() }, '日の出を見る'),
        this.#speak),
      h('section', { class: 'panel detail', id: 'detail', 'aria-label': '一覧と詳細' },
        this.#panelHead('一覧と詳細', 'detail'),
        this.#player,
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

    watchHints(root);
    this.#globe = new GlobeView(stage, world, (item) => this.select(item, false));
    this.#globe.onMonth = (month) => { this.#surfaceMonth.textContent = String(Number(month)); };
    this.#globe.onMap = (state) => {
      this.#mapCredit.hidden = state === '';
      this.#mapCredit.replaceChildren(...state === 'failed' ? ['詳しい地図を取得できませんでした。1分後に取得し直します。'] : [external('https://www.openstreetmap.org/copyright', '© OpenStreetMap')]);
    };
    this.#stage = stage;
    this.#globe.onLimit = (limit) => {
      this.#zoomIn.setAttribute('aria-disabled', String(limit === 1));
      this.#zoomOut.setAttribute('aria-disabled', String(limit === -1));
    };
    this.#globe.onTouch = () => this.#setRotate(false);
    this.#listenZoomKeys();
    this.#comments = new Comments(stage, this.#globe, () => this.#open(), (item) => this.select(item, false), {
      ready: (title) => this.#headlines.ready(title), get: (title) => this.#headlines.get(title),
    });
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
    this.#fillAreas();
    this.render();
    // 選んだ衛星の高さと位置は、時間とともに変わる。
    setInterval(() => { if (this.#selected?.orbit && !this.#holding) this.render(); }, 5000);
  }

  // ---- 外から呼ぶもの ----

  /** 画面を隠して、取得を止めたとき。 */
  quiet(): void { this.#sound.stop(); }

  setLayer(id: LayerId, state: LayerState): void {
    this.#states.set(id, state);
    // 一覧に出ていないレイヤーの更新では、一覧を作り直さない。
    const shown = this.#tabOf(this.#selected?.layer ?? this.#tab);
    if (this.#area?.layers.includes(id)) this.render(this.#tabOf(id) !== shown || (this.#holding && !this.#selected));
    else if (LAYERS.some((layer) => layer.id === id) && layerInfo(id).mode === this.#mode) this.render(id !== shown || (this.#holding && !this.#selected));
  }

  select(item: Item | null, move = true): void {
    if (item?.id !== this.#picture?.id) this.#picture = null;
    this.#selected = item;
    if (item) {
      this.#tab = this.#tabOf(item.layer);
      this.#setRotate(false);
      this.#openSheet('detail');
      // 地球の上で選んだときは、選んだ点が画面の部品に隠れる場合だけ地球を動かす。
      if (move || !this.#sees(item)) this.#globe.focus(item, this.#area?.layers.includes(item.layer) ? this.#areaView(this.#area).altitude : undefined);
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
    fill(this.#areaBody, this.#areaCard());
    fill(this.#areaBar, this.#areaNote());
    if (!keepList) fill(this.#detailPanel, this.#selected ? this.#detail(this.#selected) : this.#lists(infos));
    const shown = infos.filter((info) => this.#enabled.has(info.id));
    this.#headlines.show(shown.some((info) => info.id === 'news') ? this.#shownTitles() : []);
    const items = [...shown.map(({ id }) => id), ...this.#area?.layers ?? []].flatMap((id) => this.#visible(id));
    this.#globe.setItems(items, this.#selected);
    this.#globe.setTrack(this.#selected?.layer === 'sonde' ? this.#track(this.#selected.id) : []);
    this.#globe.setMonth(this.#month()?.trail ?? NO_TRAIL);
    this.#comments.setItems(items);
    const space = shown.some((info) => info.id === 'space') ? this.#states.get('space')?.space : undefined;
    const [speed, density] = [this.#reading(space?.speed), this.#reading(space?.density)];
    this.#globe.setWind(speed && density ? { speed: speed.value, density: density.value } : null);
    this.#globe.setAurora(shown.some((info) => info.id === 'aurora') ? this.#aurora() : null);

    const past = this.#offsetMinutes < 0;
    this.#timeLabel.textContent = `${clock(this.#shownAt())} を表示${past ? `（${-this.#offsetMinutes}分前）` : ''}`;
    this.#toNow.hidden = !past;
    this.#range.setAttribute('aria-valuetext', this.#timeLabel.textContent);
    this.tick();
  }

  // ---- 地域のレイヤー ----

  /** 一覧のタブは、地域ごとに1つ。 */
  #tabOf(id: LayerId): LayerId {
    return AREAS.find(({ layers }) => layers.includes(id))?.layers[0] ?? id;
  }

  #fillAreas(): void {
    const list = AREAS.filter(({ mode }) => mode === this.#mode);
    this.#areaBox.hidden = list.length === 0;
    this.#areaSelect.replaceChildren(h('option', { value: '' }, '選んでいません'), ...list.map(({ id, name }) => h('option', { value: id }, name)));
    this.#areaSelect.value = this.#area?.id ?? '';
  }

  #areaView(area: Area): View {
    const { left, right, top, bottom } = this.#open();
    return this.#globe.viewOf(area.box, { width: Math.max(right - left, 80), height: Math.max(bottom - top, 80) });
  }

  /** 選んだ地域へズームする。null は、選択をやめて元の位置へ戻る。 */
  #setArea(area: Area | null, move: boolean): void {
    clearTimeout(this.#areaTimer);
    this.#areaSelect.value = area?.id ?? '';
    if (area === this.#area) return;
    const inBar = this.#areaBar.contains(document.activeElement);
    const before = this.#before;
    if (area && !this.#area && !(before && this.#globe.flying)) this.#before = { view: this.#globe.view, rotating: this.#rotating, tab: this.#tab };
    if (this.#selected && this.#area?.layers.includes(this.#selected.layer) || area) { this.#selected = null; this.#handlers.select(null); }
    this.#area = area;
    this.#handlers.area(area?.layers ?? []);
    if (area) {
      this.#tab = area.layers[0];
      this.#setRotate(false);
    } else if (LAYERS.every(({ id }) => id !== this.#tab)) this.#tab = before?.tab ?? this.#layersOfMode()[0].id;
    this.render();
    this.#detailPanel.scrollTop = 0;
    if (!this.#wide.matches && area) {
      this.#openSheet(null);
      this.#areaBar.querySelector('button')?.focus({ preventScroll: true });
    }
    this.#place();
    if (inBar && !area) this.#root.querySelector<HTMLElement>('.sheets button')?.focus();
    if (area) this.#toArea(area);
    else if (move && before) {
      this.#globe.fly(before.view, NEAR, null);
      this.#setRotate(before.rotating);
    }
  }

  #toArea(area: Area): void {
    const view = this.#areaView(area);
    this.#setRotate(false);
    // 拡大できるのは、地域の全体が入る距離の5分の1まで。
    this.#globe.fly(view, 100 * (1 + Math.max(view.altitude * 0.2, 0.0006)), area.map ?? area.id);
  }

  #areaButtons(): HTMLElement {
    return h('div', { class: 'area-buttons' },
      h('button', { type: 'button', 'data-focus': 'area-stop', onclick: () => { this.#setArea(null, true); if (this.#wide.matches) this.#areaSelect.focus(); } }, '選択をやめる'));
  }

  #areaCard(): HTMLElement[] {
    const area = this.#area;
    if (!area) return [];
    return [
      ...area.layers.map((id) => {
        const info = layerInfo(id);
        return h('div', { class: 'area-layer' }, h('p', { class: 'area-name' }, h('b', {}, area.what ?? info.name), mark(info.name, info.about), h('span', { class: 'kind' }, info.kind)), this.#status(info), this.#scope(id), this.#legend(id));
      }),
      this.#areaButtons(),
    ];
  }

  /** スマートフォンの幅で、地球儀の下に出す。 */
  #areaNote(): HTMLElement[] {
    const area = this.#area;
    this.#areaBar.hidden = area === null;
    if (!area) return [];
    const phases = area.layers.map((id) => this.#states.get(id)?.phase ?? 'loading');
    const bad = area.layers.find((id) => this.#states.get(id)?.phase === 'error');
    const text = bad ? '取得できませんでした' : phases.includes('loading') ? '取得しています' : area.layers.every((id) => this.#visible(id).length === 0) ? this.#offsetMinutes < 0 ? 'この時刻の記録はありません' : '該当するデータはありません' : area.layers.map((id) => `${area.layers.length > 1 ? layerInfo(id).name : ''}${this.#total(id).toLocaleString('ja-JP')}${layerInfo(id).unit}`).join('　');
    return [
      h('p', { role: 'status' }, h('b', {}, area.name), h('span', { class: bad ? 'bad' : '' }, text)),
      h('div', { class: 'area-buttons' },
        bad ? h('button', { type: 'button', 'data-focus': 'bar-retry', onclick: () => { for (const id of area.layers) this.#handlers.retry(id); } }, '再試行') : false,
        h('button', { type: 'button', 'data-focus': 'bar-stop', onclick: () => this.#setArea(null, true) }, '選択をやめる')),
    ];
  }

  // ---- 内部 ----

  /** 訳は1件ずつ届くため、少しまとめて画面に出す。一覧の上にマウスがあっても、待たせずに出す。 */
  #translated(titles: boolean): void {
    if (titles && this.#redraw !== undefined) return;
    clearTimeout(this.#redraw);
    this.#redraw = setTimeout(() => {
      this.#redraw = undefined;
      this.render();
    }, titles ? 300 : 0);
  }

  /** 一覧または詳細に出ている、報道の見出し。 */
  #shownTitles(): string[] {
    if (this.#selected) return this.#selected.layer === 'news' ? this.#selected.links.slice(0, LIST_LIMIT).map((link) => link.text) : [];
    return this.#tab === 'news' && this.#keyword !== null ? this.#articles().slice(0, LIST_LIMIT).map((article) => article.title) : [];
  }

  /** 訳があれば、訳の下に原文を小さく出す。 */
  #headline(title: string): Child[] {
    const text = this.#headlines.get(title);
    return text === undefined ? [title] : [text, h('span', { class: 'original', lang: 'en' }, title)];
  }

  #machineNote(): HTMLElement | false {
    return this.#headlines.phase === 'on' && h('p', { class: 'about' }, '見出しは機械翻訳です。誤りを含むことがあります。');
  }

  /** 見出しの翻訳の切り替えと、その状態。 */
  #translation(): Child[] {
    void this.#headlines.open();
    const { phase, download, progress } = this.#headlines;
    if (phase === 'checking') return [];
    if (phase === 'unsupported') return [h('p', { class: 'about' }, 'このブラウザーでは見出しを翻訳できません')];
    return [
      h('label', { class: 'option', 'data-on': String(phase !== 'off') },
        h('input', {
          type: 'checkbox', checked: phase !== 'off', 'data-focus': 'translate',
          onchange: (event: Event) => {
            if ((event.target as HTMLInputElement).checked) void this.#headlines.turnOn();
            else this.#headlines.turnOff();
          },
        }),
        '見出しを日本語に翻訳'),
      phase === 'off' && download && h('p', { class: 'about' }, '初回は翻訳のデータを受信します'),
      phase === 'loading' && download && h('p', { class: 'status' }, `翻訳のデータを受信しています ${Math.floor(progress * 100)}%`),
      phase === 'error' && h('p', { class: 'status bad' }, h('b', {}, '翻訳できませんでした'),
        h('button', { type: 'button', 'data-focus': 'translate-retry', onclick: () => void this.#headlines.turnOn() }, '再試行')),
    ];
  }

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
    return this.#offsetMinutes === 0 || id === 'quake' || id === 'space' || id === 'satellite' || id === 'signal' || id === 'orca' || id === 'buoy' || (state.since !== null && state.since <= this.#shownAt())
      || !SETS.has(id) && (state.articles ?? state.items).some((item) => item.at <= this.#shownAt() && id !== 'sonde');
  }

  #visible(id: LayerId): Item[] {
    const state = this.#states.get(id);
    if (!state || !this.#hasRecord(id)) return [];
    if (state.articles) return this.#newsItems();
    const until = this.#shownAt();
    // 漂流ブイの最新の観測は数時間前なので、60分前までの間では変えない。
    if (id === 'satellite' || id === 'orca' || id === 'buoy') return state.items;
    if (SETS.has(id)) return this.#set(id)?.items ?? [];
    // 受信の途中のものは、終わってから出す。
    if (id === 'signal') return state.items.filter(({ at }) => at <= until && at > until - HOUR);
    if (id === 'radio' && this.#offsetMinutes < 0) return state.sets?.findLast((set) => set.receivedAt <= until)?.items ?? [];
    if (id === 'sonde' && this.#offsetMinutes < 0) {
      return state.items.flatMap((item) => state.tracks?.get(item.id)?.findLast((each) => each.at <= until) ?? (item.at <= until ? item : []));
    }
    return state.items.filter((item) => (this.#offsetMinutes === 0 || item.at <= until)
      && item.at > until - (SPAN[id] ?? Infinity));
  }

  /** 表示する時刻までに受信した、最後の一覧。 */
  #set(id: LayerId): LayerSet | undefined {
    return this.#states.get(id)?.pages?.findLast((set) => this.#offsetMinutes === 0 || set.receivedAt <= this.#shownAt());
  }

  /** 選んでいる漂流ブイの、30日間の動き。 */
  #month(): Month | undefined {
    const month = this.#states.get('buoy')?.month;
    return this.#selected?.layer === 'buoy' && month?.id === this.#selected.id ? month : undefined;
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
    this.#sound.stop();
    this.#setArea(null, true);
    this.#mode = mode;
    this.#fillAreas();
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

  /** 拡大か縮小のボタン。端まで来ても選択位置が外れないように、disabled ではなく aria-disabled にする。 */
  #zoomButton(zoom: Zoom, sign: string, name: string, key: string, shortcut: string): HTMLButtonElement {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let held = false;
    const stop = (): void => clearTimeout(timer);
    const step = (): void => {
      held = true;
      this.#globe.zoom(zoom);
      timer = setTimeout(step, REPEAT);
    };
    addEventListener('blur', stop);
    return h('button', {
      type: 'button', 'aria-label': name, 'aria-keyshortcuts': shortcut, 'aria-disabled': 'false', 'data-hint': `${name}（${key} キー）`,
      onpointerdown: (event: PointerEvent) => {
        stop();
        held = false;
        if (event.button === 0) timer = setTimeout(step, HOLD);
      },
      onpointerup: stop,
      onpointerleave: stop,
      onpointercancel: stop,
      oncontextmenu: (event: Event) => event.preventDefault(),
      // 押し続けて変えた後に指を離したときの click では、変えない。キーボードで押したときは detail が 0 になる。
      onclick: (event: MouseEvent) => { if (event.detail === 0 || !held) this.#globe.zoom(zoom); },
    }, sign);
  }

  #listenZoomKeys(): void {
    let last = -Infinity;
    document.addEventListener('keydown', (event) => {
      const zoom = zoomOfKey(event);
      const typing = event.target instanceof Element && event.target.closest('textarea, select, [contenteditable], input:not([type=range], [type=radio], [type=checkbox])');
      if (zoom === null || typing || this.#about.open || (event.repeat && event.timeStamp - last < REPEAT)) return;
      last = event.timeStamp;
      this.#globe.zoom(zoom);
    });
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
    const hint = [info.about, info.traffic].filter(Boolean).join('\n');
    return h('section', { class: 'card', 'data-on': String(on) },
      h('div', { class: 'card-head', 'data-hint': hint }, h('label', { class: 'switch' },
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
            if (!checked && info.id === 'orca') this.#sound.stop();
            this.#handlers.toggle(info.id, checked);
            this.render();
          },
        }),
        h('span', { class: 'name' }, info.name)), mark(info.name, hint), h('span', { class: 'kind' }, info.kind)),
      on && this.#status(info),
      on && info.id === 'space' && this.#spaceNumbers(),
      on && this.#scope(info.id),
      on && this.#legend(info.id),
      on && info.id === 'news' && this.#keyword !== null && h('p', { class: 'status' }, h('span', {}, `「${this.#keyword}」だけを表示`),
        h('button', { type: 'button', 'data-focus': 'keyword-all', onclick: () => this.#setKeyword(null) }, 'すべて表示')),
      ...on && info.id === 'news' ? this.#translation() : [],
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
      return h('p', { class: 'status bad', role: 'status' }, h('b', {}, '取得できませんでした'), state.retryAt !== undefined && state.waiting && h('span', {}, `再試行は ${clock(state.retryAt)} から`),
        h('button', { type: 'button', 'data-focus': `retry-${info.id}`, 'aria-disabled': state.waiting ? 'true' : undefined, onclick: () => this.#handlers.retry(info.id) }, '再試行'),
        state.receivedAt !== null && h('span', {}, '表示は ', this.#time(state.receivedAt), ' の値'));
    }
    if (state.phase === 'late') return h('p', { class: 'status warn', role: 'status' }, h('b', {}, '更新が遅れています'),
        state.receivedAt !== null && h('span', {}, '最後の更新 ', this.#time(state.receivedAt)));
    const observed = this.#set(info.id)?.observed;
    if (observed !== undefined && this.#now() - observed > 2 * HOUR) return h('p', { class: 'status warn', role: 'status' }, h('b', {}, '更新が遅れています'), h('span', {}, '最後の観測 ', this.#time(observed)));
    const count = this.#total(info.id);
    if (info.id === 'space') return h('p', { class: 'status' }, updated);
    if (info.id !== 'aurora' && count === 0 && this.#visible(info.id).length === 0) {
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

  /** 一覧が何のうちの何件か。 */
  #scope(id: LayerId): HTMLElement | false {
    const { scope, observed } = this.#set(id) ?? {};
    if (observed !== undefined) return h('p', { class: 'status' }, h('span', {}, 'いちばん新しい観測 ', this.#time(observed)));
    return scope !== undefined && h('p', { class: 'status' }, scope);
  }

  /** 報道は1地点に複数の記事があるため、地点の数ではなく記事の件数を数える。 */
  #total(id: LayerId): number {
    if (id === 'news') return this.#articles(true).length;
    const items = this.#visible(id);
    return SETS.has(id) ? items.filter((item) => item.lat !== null).length : items.length;
  }

  #legend(id: LayerId): HTMLElement {
    const rows = (list: [string, string][]): HTMLElement =>
      h('ul', { class: 'legend' }, ...list.map(([color, text]) => h('li', {}, dot(color, id === 'news' ? 'orb' : layerInfo(id).shape), text)));
    switch (id) {
      case 'sonde': return rows([[SONDE_COLORS[0], '10km 未満'], [SONDE_COLORS[1], '10〜20km'], [SONDE_COLORS[2], '20km 以上']]);
      case 'quake': return rows([[DEPTH_COLORS.shallow, '70km 未満'], [DEPTH_COLORS.middle, '70〜300km'], [DEPTH_COLORS.deep, '300km 以上']]);
      case 'aurora': return h('div', { class: 'scale' }, h('span', {}, '弱い'), h('i', { 'aria-hidden': 'true' }), h('span', {}, '強い'));
      case 'space': return h('ul', { class: 'legend' }, h('li', {}, h('span', { class: 'dot stream', 'aria-hidden': 'true' }), '太陽風の流れ（模式図）'));
      case 'satellite': return h('div', { class: 'kinds', role: 'group', 'aria-label': '表示する種類' }, ...SAT_KINDS.map((kind) => h('label', { class: 'option' },
        h('input', {
          type: 'checkbox', checked: this.#kinds.has(kind.id), 'data-focus': `kind-${kind.id}`,
          onchange: (event: Event) => {
            const { checked } = event.target as HTMLInputElement;
            if (checked) this.#kinds.add(kind.id); else this.#kinds.delete(kind.id);
            if (!checked && this.#selected?.orbit?.kind === kind.id) this.#selected = null;
            this.#handlers.showKind(kind.id, checked);
          },
        }), dot(kind.color, kind.id === 'debris' ? 'speck' : 'square'), h('span', {}, kind.name),
        this.#kinds.has(kind.id) && h('small', {}, `${this.#visible('satellite').filter((item) => item.orbit!.kind === kind.id).length.toLocaleString('ja-JP')}${kind.id === 'debris' ? '個' : '機'}`))));
      case 'radio': return rows(RADIO_COLORS.map(({ color, name }) => [color, name]));
      case 'signal': return rows([[SIGNAL_COLOR, '受信局（線の先は、受信した衛星）']]);
      case 'orca': return rows([[ORCA_COLOR, '水中マイクの場所']]);
      case 'buoy': return rows([...BUOY_COLORS.map(({ color, name }): [string, string] => [color, name]), [BUOY_UNKNOWN, '水温なし']]);
      case 'fire': return rows([[FIRE_COLOR, '強い熱（火災とは限らない。大きさは回数）']]);
      case 'news': return rows(TONES.map(({ color, name }) => [color, name]));
      case 'wiki': return rows([[WIKI_COLOR, '編集された記事の場所']]);
      case 'osm': return rows([[OSM_COLOR, '編集された範囲の中心']]);
      case 'paper': return rows([[PAPER_COLOR, '著者の所属先の国（大きさは論文の数）']]);
      case 'traffic': return rows([[TRAFFIC_COLOR, '国・地域（大きさは割合）']]);
      case 'velo': return rows(VELO_COLORS.map(({ color, name }) => [color, name]));
      case 'ship': return rows(SHIP_COLORS.map(({ color, name }) => [color, name]));
      case 'train': return rows([[TRAIN_COLOR, '列車']]);
      case 'road': return rows(ROAD_COLORS.map(({ color, name }) => [color, name]));
      case 'walk': return rows(WALK_COLORS.map(({ color, name }) => [color, name]));
      case 'drop': return rows([[DROP_COLORS.open, '終わりの記録なし'], [DROP_COLORS.ended, '終わった急減']]);
    }
  }

  // ---- 一覧と詳細 ----

  #lists(worldwide: LayerInfo[]): HTMLElement[] {
    const area = this.#area;
    const infos = area ? [{ ...layerInfo(area.layers[0]), tab: area.tab }, ...worldwide] : worldwide;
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
    if (this.#area?.layers.includes(id)) return this.#areaList(this.#area);
    const info = layerInfo(id);
    if (!this.#enabled.has(id)) return [h('p', { class: 'message' }, `レイヤーの「${info.name}」をONにすると表示します。`)];
    const status = this.#status(info);
    const state = this.#states.get(id);
    if (id === 'aurora') {
      return [status, h('h3', {}, hinted('予測の強さ', `北極と南極の周りに、予測の強さを色で重ねています。\n${info.about}`, '予測の強さ')), this.#legend('aurora')];
    }
    if (id === 'news') return [status, ...this.#newsList()];
    if (id === 'space') return [status, ...this.#spaceList()];
    if (id === 'satellite') return [status, ...this.#satelliteList()];
    const items = this.#visible(id);
    const placed = items.filter((item) => item.lat !== null);
    const unplaced = items.filter((item) => item.lat === null);
    // 電波の受信は、多いときでも100件ほどなので、すべて出す。
    const limit = id === 'signal' ? Infinity : LIST_LIMIT;
    const section = (title: string, list: Item[], unit = info.unit): HTMLElement[] => list.length === 0 ? [] : [
      h('h3', {}, title, h('small', {}, list.length > limit ? SETS.has(id) ? `${list.length}${unit}のうち${LIST_LIMIT}` : `${list.length}件のうち${LIST_LIMIT}件` : `${list.length}${unit}`)),
      h('ul', { class: 'rows' }, ...list.slice(0, limit).map((item) => h('li', {}, this.#row(item)))),
    ];
    const left = this.#set(id)?.tally ?? (this.#offsetMinutes === 0 || id === 'buoy' ? state?.tally : undefined);
    const tally = left && left.rows.length > 0 ? [
      h('h3', {}, left.title),
      h('ul', { class: 'tally' }, ...left.rows.map(([name, count]) => h('li', {}, h('span', {}, name), h('b', {}, `${count}件`)))),
    ] : [];
    const placedTitle = { sonde: '高い順', quake: '新しい順', wiki: '場所のある記事', osm: '新しい順', radio: '遠い順', signal: '新しい順', orca: '報告の多い順', buoy: '3日間の移動が大きい順', fire: '検出の多い順', paper: '論文の多い順', traffic: '割合の大きい順', drop: '新しい順', velo: '', ship: '', train: '', road: '', walk: '' }[id];
    const scope = this.#scope(id);
    return [status, ...scope ? [scope] : [], ...section(placedTitle, placed), ...tally, ...id === 'drop' ? section('地図に出していないもの', unplaced, '件') : section('場所のない記事', unplaced)];
  }

  #areaList(area: Area): HTMLElement[] {
    return area.layers.flatMap((id) => {
      const info = layerInfo(id);
      const items = this.#visible(id);
      const numbers = this.#set(id)?.numbers;
      const most = area.layers.length > 1 ? 15 : LIST_LIMIT;
      return [
        ...area.layers.length > 1 ? [h('h3', {}, info.name)] : [],
        this.#status(info), ...[this.#scope(id)].filter((each) => each !== false),
        ...numbers ? [h('dl', { class: 'numbers' }, ...numbers.map(([name, value, unit]) => h('div', {}, h('dt', {}, name), h('dd', {}, h('b', {}, value), unit))))] : [],
        ...items.length === 0 ? [] : [h('h3', {}, area.order, h('small', {}, items.length > most ? `${items.length.toLocaleString('ja-JP')}${info.unit}のうち${most}` : `${items.length}${info.unit}`))],
        h('ul', { class: 'rows' }, ...items.slice(0, most).map((item) => h('li', {}, this.#row(item)))),
      ];
    });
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
      return [h('h3', {}, hinted('キーワードごとの報道', '1つの記事を、複数のキーワードで数えることがあります。', 'キーワードごとの報道'), h('small', {}, '選ぶと見出しを表示')),
        h('ul', { class: 'rows' }, ...[...byKeyword(articles)].map(([keyword, list]) => h('li', {},
          h('button', { type: 'button', class: 'row keyword', 'data-focus': `keyword-${keyword}`, onclick: () => this.#setKeyword(keyword) },
            h('span', { class: 'row-title' }, keyword), h('b', {}, `${list.length}件`), ...tones(list)))))];
    }
    return [
      h('button', { type: 'button', class: 'quiet back', 'data-focus': 'keywords', onclick: () => this.#setKeyword(null) }, 'キーワードの一覧に戻る'),
      h('h3', {}, this.#keyword === OTHER ? 'そのほかの報道' : `「${this.#keyword}」についての報道`,
        h('small', {}, articles.length > LIST_LIMIT ? `${articles.length}件のうち${LIST_LIMIT}件` : `${articles.length}件`)),
      h('div', { class: 'keyword' }, ...tones(articles)),
      ...[this.#machineNote()].filter((note) => note !== false),
      h('ul', { class: 'rows' }, ...articles.slice(0, LIST_LIMIT).map((article) => h('li', {},
        h('a', { class: 'row headline', href: article.url, target: '_blank', rel: 'noopener noreferrer' }, dot(TONES[toneIndex(article.tone)].color),
          h('span', { class: 'row-title' }, ...this.#headline(article.title)),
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
    return h('button', { type: 'button', class: 'row', 'data-focus': `row-${item.layer}-${item.id}`, onclick: () => this.select(item) }, ...body, item.mic?.total !== 0 && this.#time(item.at, true));
  }

  #detail(item: Item): HTMLElement[] {
    const info = layerInfo(item.layer);
    const state = this.#states.get(item.layer);
    const hint = [item.orbit && '白い線は、これから1周の間に通る場所です。位置・高度・速さは、軌道のデータから計算した値です。', item.note].filter(Boolean).join('\n');
    const fact = (name: string, value: Child): HTMLElement => h('div', {}, h('dt', {}, name), h('dd', {}, value));
    return [
      h('button', { type: 'button', class: 'quiet back', 'data-focus': 'back', onclick: () => this.#back() }, '一覧に戻る'),
      h('article', { class: 'item' },
        h('p', { class: 'item-kind' }, itemDot(item), hint === '' ? info.name : hinted(info.name, hint, info.name), h('span', { class: 'kind' }, info.kind),
          state?.live === true && item.layer !== 'news' && item.layer !== 'osm' && h('span', { class: 'live' }, 'LIVE')),
        h('h3', {}, item.title),
        item.depthKm !== undefined && this.#depthGauge(item),
        h('dl', {},
          ...item.mic && item.mic.total === 0 ? [] : [fact(item.timeLabel, this.#time(item.at))],
          ...[...item.facts, ...this.#orbitFacts(item), ...this.#monthFacts(item)].map(([name, value]) => fact(name, value)),
          fact('出典', external(info.sourceUrl, info.source))),
        item.layer === 'buoy' && this.#month()?.phase === 'loading' && h('p', { class: 'status', role: 'status' }, '30日間の動きを取得しています'),
        item.layer === 'buoy' && this.#month()?.phase === 'error' && h('p', { class: 'status bad', role: 'status' }, '30日間の動きを取得できませんでした'),
        ...item.mic ? this.#hearing(item) : [],
        ...item.picture === undefined ? [] : this.#spectrum(item.id, item.picture),
        item.layer === 'news' && this.#machineNote(),
        item.links.length > 0 && h('ul', { class: 'links' }, ...item.links.slice(0, LIST_LIMIT).map((link) =>
          h('li', {}, external(link.url, ...item.layer === 'news' ? this.#headline(link.text) : [link.text]), link.note !== undefined && h('small', {}, link.note))))),
    ];
  }

  /** 表示する時刻までの、最後の値。 */
  #reading(list: Reading[] | undefined): Reading | undefined {
    return list?.findLast(({ at }) => at <= this.#shownAt());
  }

  #spaceNow(): { space: SpaceWeather; speed?: Reading; north?: Reading; kp?: Reading; xray?: Reading } | null {
    const space = this.#states.get('space')?.space;
    return space ? { space, speed: this.#reading(space.speed), north: this.#reading(space.north), kp: this.#reading(space.kpNow), xray: this.#reading(space.xray) } : null;
  }

  #spaceNumbers(): HTMLElement | false {
    const now = this.#spaceNow();
    if (!now) return false;
    const cell = (name: string, value: string | undefined, unit: string): HTMLElement => h('div', {}, h('dt', {}, name), h('dd', {}, h('b', {}, value ?? '値なし'), value === undefined ? '' : unit));
    return h('dl', { class: 'numbers' },
      cell('太陽風の速さ', now.speed && num(now.speed.value, 0), 'km/秒'),
      cell('Kp（推定値）', now.kp && num(now.kp.value), ''),
      cell('X線の等級', now.xray && xrayGrade(now.xray.value), ''));
  }

  #spaceList(): HTMLElement[] {
    const now = this.#spaceNow();
    if (!now) return [];
    const { space } = now;
    const flares = space.flares.filter((flare) => flare.peak <= this.#shownAt());
    const [at, mark] = [this.#now(), this.#shownAt()];
    const hour = 3_600_000;
    return [
      chart({ title: '太陽風の速さ', readings: space.speed, from: at - hour, to: at, low: 200, high: 900, ticks: [[300, '300'], [600, '600'], [900, '900']], say: (v) => `${num(v, 0)}km/秒`, mark, hint: '地球から太陽の側へ約150万km離れた人工衛星の観測値です。' }, hinted),
      chart({ title: '太陽の X線', readings: space.xray, from: at - 6 * hour, to: at, low: 1e-8, high: 1e-3, log: true, ticks: [[1e-7, 'B'], [1e-6, 'C'], [1e-5, 'M'], [1e-4, 'X']], say: xrayGrade, mark, hint: 'A・B・C・M・X の順に、1つ上がるごとに10倍強くなります。急に強くなるのが太陽フレアです。' }, hinted),
      chart({ title: '地磁気の乱れ（Kp、推定値）', readings: space.kp, from: Math.floor(at / (3 * hour)) * 3 * hour - 69 * hour, to: Math.floor(at / (3 * hour)) * 3 * hour + 3 * hour, low: 0, high: 9, bars: 3 * hour, ticks: [[0, '0'], [3, '3'], [9, '9']], line: [5, '5以上は磁気嵐'], say: (v) => `Kp ${num(v)}`, mark, day: true, hint: '3時間ごとの推定値です。0〜9の10段階で、5以上が磁気嵐です。磁気嵐のときは、オーロラがいつもより低い緯度まで広がることがあります。' }, hinted),
      h('h3', {}, '最近の太陽フレア', h('small', {}, `7日間に${flares.length}回`)),
      h('ul', { class: 'tally' }, ...flares.slice(0, 10).map((flare) => h('li', {}, h('span', {}, this.#time(flare.peak)), h('b', {}, flare.grade)))),
    ];
  }

  #satelliteList(): HTMLElement[] {
    const items = this.#visible('satellite');
    return SAT_KINDS.filter((kind) => this.#kinds.has(kind.id)).map((kind) => {
      const list = items.filter((item) => item.orbit!.kind === kind.id);
      return h('details', { class: 'group', open: kind.id === 'station', 'data-kind': kind.id },
        h('summary', {}, dot(kind.color, kind.id === 'debris' ? 'speck' : 'square'), kind.name, h('small', {}, list.length > LIST_LIMIT ? `${list.length.toLocaleString('ja-JP')}件のうち${LIST_LIMIT}件` : `${list.length}件`)),
        h('ul', { class: 'rows' }, ...list.slice(0, LIST_LIMIT).map((item) => h('li', {}, h('button', { type: 'button', class: 'row', 'data-focus': `row-satellite-${item.id}`, onclick: () => this.select(item) },
          dot(kind.color, 'square'), h('span', { class: 'row-title' }, item.title), h('span', { class: 'row-sub' }, `${item.orbit!.launched === null ? '' : `${item.orbit!.launched}年打ち上げ　`}1周 ${num(item.orbit!.minutes, 0)}分`))))));
    });
  }

  #orbitFacts(item: Item): [string, string][] {
    if (!item.orbit) return [];
    const fix = locate(item.orbit.rec, this.#shownAt());
    const { minutes, origin, number, launched, kind } = item.orbit;
    return [
      ...fix ? [['高度', `${num(fix.km, 0)}km`], ['速さ', `毎秒 ${num(fix.speed)}km`], ['真下の地点', coord(fix.lat, fix.lon)]] as [string, string][] : [],
      ['1周の時間', minutes < 120 ? `${num(minutes, 0)}分` : `${num(minutes / 60)}時間`], ...launched === null ? [] : [[kind === 'debris' ? '元の打ち上げ' : '打ち上げ', `${launched}年`] as [string, string]],
      ...item.orbit.near.length > 0 ? [['ドッキング中', item.orbit.near.join('、')] as [string, string]] : [],
      ...origin ? [['説明', origin] as [string, string]] : [], ['カタログ番号', number],
    ];
  }

  #monthFacts(item: Item): [string, string][] {
    if (item.layer !== 'buoy') return [];
    const month = this.#month();
    const number: [string, string] = ['ブイの番号', item.id];
    if (month?.phase !== 'ok') return [number];
    return [[month.days >= 29 ? '30日間の移動' : `記録のある${month.days}日間の移動`, `約${num(month.km, 0)}km（白い線）`], number];
  }

  /** 電波の記録の画像。押したときだけ取得する。 */
  #spectrum(id: string, url: string): HTMLElement[] {
    const phase = this.#picture?.id === id ? this.#picture.phase : null;
    const turn = (next: 'loading' | 'ok' | 'error' | null): void => {
      if (next !== 'loading' && next !== null && this.#picture?.id !== id || this.#picture?.phase === next) return;
      this.#picture = next && { id, phase: next };
      this.render();
    };
    const open = phase === 'loading' || phase === 'ok';
    return [
      h('button', { type: 'button', class: 'listen', 'data-focus': 'spectrum', 'aria-expanded': String(open), onclick: () => turn(open ? null : 'loading') },
        open ? '電波の記録の画像を閉じる' : '電波の記録の画像を見る（約1.7MB）'),
      ...phase === 'error' ? [h('p', { class: 'status bad', role: 'status' }, '画像を取得できませんでした')] : [],
      ...open ? [h('figure', { class: 'spectrum' },
        h('p', { class: 'status', role: 'status' }, phase === 'loading' ? '画像を取得しています' : ''),
        h('img', { src: url, alt: '受信した電波の強さを、周波数と時間ごとに色で示した図', onload: () => turn('ok'), onerror: () => turn('error') }),
        h('figcaption', {}, '横は周波数、縦は時間（下が始まり）です。明るい所ほど強い電波です。画像：SatNOGS'))] : [],
    ];
  }

  /** 水中マイクの詳細。音は、押したときだけ再生する。 */
  #hearing(item: Item): HTMLElement[] {
    const { node, heard, total } = item.mic!;
    const now = this.#sound.now;
    const live = now?.node === node && now.live && now.phase !== 'ended' && now.phase !== 'error';
    const kinds = (human: number, machine: number): string => [human > 0 && `人 ${human}件`, machine > 0 && `機械 ${machine}件`].filter(Boolean).join('　');
    return [
      hinted('いまの海の音', '数十秒前の音です。鳴き声が無いときは、波や船の音だけが聞こえます。通信量は1分に約1MBです。', h('button', { type: 'button', class: 'listen', 'data-focus': 'listen', onclick: () => (live ? this.#sound.stop() : this.#sound.playLive(node, item.title)) }, live ? '音を止める' : 'いまの海の音を聞く')),
      h('h4', {}, hinted('報告', '報告は、聞いていた人の投稿と、機械の判定です。シャチ以外のクジラや、誤りを含むことがあります。', 'クジラ・シャチの鳴き声の報告'), h('small', {}, `過去24時間に${total}件`)),
      heard.length === 0 ? h('p', { class: 'about' }, 'この地点の報告はありません。')
        : h('ul', { class: 'heard' }, ...heard.slice(0, 12).map((each) => h('li', {}, h('span', {}, this.#time(each.from), h('small', {}, kinds(each.human, each.machine))),
          h('button', { type: 'button', 'data-focus': `heard-${each.from}`, onclick: () => this.#sound.playPast(node, item.title, `${clock(each.from)} の音`, each.playlist, each.from) }, 'このときの音')))),
    ];
  }

  /** 再生中だけ出す。音の高さ（縦）と強さ（明るさ）を、右から左へ流す。 */
  #drawPlayer(): void {
    const { now } = this.#sound;
    this.#player.hidden = now === null;
    if (!now) { this.#player.replaceChildren(); return; }
    const text = { loading: '読み込んでいます', playing: now.label, error: '再生できませんでした', ended: `${now.label}（終わり）` }[now.phase];
    const canvas = this.#player.querySelector('canvas') ?? h('canvas', { width: '312', height: '64', role: 'img', 'aria-label': '音の高さと強さの変化' });
    this.#player.replaceChildren(h('p', {}, h('b', {}, now.name), h('span', { role: 'status' }, text),
      h('button', { type: 'button', onclick: () => this.#sound.stop() }, now.phase === 'playing' || now.phase === 'loading' ? '止める' : '閉じる')), canvas,
    h('p', { class: 'scale-note' }, h('span', {}, '上ほど高い音（約10kHzまで）'), h('span', {}, '音：Orcasound')));
    if (now.phase === 'playing') this.#paintSound(canvas, now);
  }

  #paintSound(canvas: HTMLCanvasElement, playing: object): void {
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    let before = performance.now();
    const step = (): void => {
      const { analyser, now } = this.#sound;
      if (!analyser || now !== playing || now.phase !== 'playing') return;
      // 図の幅が12秒分。描画の間隔が開いても、時間の目盛りが変わらないようにする。
      const wide = Math.floor((performance.now() - before) / 12_000 * canvas.width);
      if (wide < 1) { requestAnimationFrame(step); return; }
      before += wide / canvas.width * 12_000;
      const bins = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(bins);
      const top = Math.min(10_000 / (analyser.context.sampleRate / 2), 1) * bins.length;
      context.drawImage(canvas, -wide, 0);
      for (let y = 0; y < canvas.height; y += 1) {
        const value = bins[Math.floor((1 - y / canvas.height) * (top - 1))] / 255;
        context.fillStyle = `rgb(${Math.round(255 * Math.min(value * 1.7, 1))} ${Math.round(255 * value ** 1.8)} ${Math.round(60 + 140 * value ** 2)})`;
        context.fillRect(canvas.width - wide, y, wide, 1);
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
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
      h('p', {}, 'OpenStreetMap のファイルと Orcasound の音は Amazon のサーバーから届くため、お使いの IP アドレスは Amazon にも伝わります。'),
      h('p', {}, '「Cloudflare 経由の通信」と「インターネット通信量の急減」は、このサイトのサーバーが Cloudflare Radar から代わりに取得して、お使いのブラウザーへ渡します。'),
      h('p', {}, '「漂流ブイ」は、このサイトのサーバーが NOAA OSMC から代わりに取得して、お使いのブラウザーへ渡します。'),
      h('p', {}, '「火災など地表の強い熱」は、このサイトのサーバーが NASA FIRMS から代わりに取得して、お使いのブラウザーへ渡します。'),
      h('p', {}, '「人工衛星からの電波の受信」は、このサイトのサーバーが SatNOGS から代わりに取得し、受信局の位置を丸め、表示に使う項目だけを選んで、お使いのブラウザーへ渡します。電波の記録の画像は、ボタンを押したときだけ Wasabi のサーバーから届くため、お使いの IP アドレスは Wasabi にも伝わります。'),
      h('p', {}, '「世界の報道」の見出しの翻訳は、お使いの端末の中で行い、見出しを外部へ送りません。翻訳のデータは、お使いのブラウザーが受信して残します。'),
      h('p', {}, '設定や閲覧の記録は保存しません。受信したデータは、画面を閉じると消えます。人工衛星の軌道のデータだけは、提供元への通信を減らすため、お使いのブラウザーに残します。'),
      h('h3', {}, 'データの出典'),
      h('div', { class: 'table' }, h('table', {},
        h('thead', {}, h('tr', {}, ...['レイヤー', '出典', '利用条件', '更新'].map((text) => h('th', { scope: 'col' }, text)))),
        h('tbody', {}, ...[...LAYERS, ...AREA_LAYERS].map((info) => h('tr', {},
          h('th', { scope: 'row' }, info.name),
          h('td', {}, external(info.sourceUrl, info.source)),
          h('td', {}, external(info.licenseUrl, info.license)),
          h('td', {}, info.intervalText)))))),
      h('p', {}, '地図の形は ', external('https://www.naturalearthdata.com/', 'Natural Earth'), '（パブリックドメイン）。国境の線は、特定の立場を示すものではありません。'),
      h('p', {}, '地域を選んだときの道・川・地名の地図は ', external('https://www.openstreetmap.org/copyright', 'OpenStreetMap'), ' のデータ（ODbL 1.0）を、', external('https://protomaps.com/', 'Protomaps'), ' の配布ファイルから必要な範囲だけ取り出したものです。このサイトから届き、ほかのサーバーへは接続しません。'),
      h('p', {}, '昼の地表は ', external('https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry', 'NASA Blue Marble'),
        '（2004年', this.#surfaceMonth, '月）の画像で、表示している月に合わせて替わります。夜の街の明かりは ', external('https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps', 'NASA Black Marble'),
        '（2016年）の画像です。いまの雲・雪・停電は映りません。太陽の方向と昼夜の境は、表示している時刻から計算しています。'),
      h('form', { method: 'dialog' }, h('button', {}, '閉じる')));
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    return dialog;
  }
}
