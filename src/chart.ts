import type { Reading } from './feeds/space.ts';
import { clock } from './time.ts';

const [W, H, LEFT, TOP, BOTTOM] = [312, 92, 30, 6, 16];
const SVG = 'http://www.w3.org/2000/svg';
function s(tag: string, props: Record<string, string | number>, text?: string): SVGElement {
  const element = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(props)) element.setAttribute(key, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}

export interface ChartOptions {
  title: string; readings: Reading[]; from: number; to: number; low: number; high: number;
  log?: boolean; bars?: number; ticks: [number, string][]; line?: [number, string];
  say: (value: number) => string; mark: number; day?: boolean; hint: string;
}

/** 1つの値の時間の変化。マウスを重ねるか、指で触れると、選んだ時刻の値を見出しに出す。 */
export function chart(o: ChartOptions, hinted: (name: string, hint: string, ...children: string[]) => HTMLElement): HTMLElement {
  const scale = (value: number): number => (o.log ? Math.log10(value) : value);
  const x = (at: number): number => LEFT + (at - o.from) / (o.to - o.from) * (W - LEFT - 4);
  const y = (value: number): number => {
    const part = (scale(value) - scale(o.low)) / (scale(o.high) - scale(o.low));
    return H - BOTTOM - Math.min(Math.max(part, 0), 1) * (H - BOTTOM - TOP);
  };
  const shown = o.readings.filter(({ at }) => at >= o.from && at <= o.to);
  const last = shown.findLast(({ at }) => at <= o.mark) ?? shown.at(-1);
  const when = (at: number): string => o.day ? new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: 'numeric' }).format(at) : clock(at);
  const label = (each: Reading | undefined): string => each ? `${when(each.at)}　${o.say(each.value)}` : '値なし';
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${o.title}。${label(last)}。${shown.length > 0 ? `最小 ${o.say(Math.min(...shown.map((r) => r.value)))}、最大 ${o.say(Math.max(...shown.map((r) => r.value)))}` : ''}` });
  for (const [value, text] of o.ticks) {
    svg.append(s('line', { x1: LEFT, x2: W - 4, y1: y(value), y2: y(value), class: 'grid' }), s('text', { x: LEFT - 5, y: y(value) + 3.5, 'text-anchor': 'end' }, text));
  }
  if (o.line) svg.append(s('line', { x1: LEFT, x2: W - 4, y1: y(o.line[0]), y2: y(o.line[0]), class: 'limit' }), s('text', { x: LEFT + 3, y: y(o.line[0]) - 4 }, o.line[1]));
  svg.append(s('text', { x: LEFT, y: H - 3 }, when(o.from)), s('text', { x: W - 4, y: H - 3, 'text-anchor': 'end' }, when(o.to)));
  if (o.bars) {
    const wide = x(o.from + o.bars) - x(o.from) - 2;
    for (const { at, value } of shown) svg.append(s('rect', { x: x(at) + 1, y: y(value), width: wide, height: Math.max(H - BOTTOM - y(value), 1), rx: 1.5, class: 'fill' }));
  } else svg.append(s('path', { d: shown.map(({ at, value }, index) => `${index ? 'L' : 'M'}${x(at).toFixed(1)} ${y(value).toFixed(1)}`).join(''), class: 'trace' }));
  if (last && !o.bars) svg.append(s('circle', { cx: x(last.at), cy: y(last.value), r: 4, class: 'end' }));
  const cross = s('line', { y1: TOP, y2: H - BOTTOM, x1: -9, x2: -9, class: 'cross' });
  svg.append(cross);
  const figure = document.createElement('figure');
  const [caption, value] = ['figcaption', 'b'].map((tag) => document.createElement(tag));
  value.textContent = label(last);
  caption.append(hinted(o.title, o.hint, o.title), value);
  figure.className = 'chart';
  figure.append(caption, svg);
  svg.addEventListener('pointermove', (event) => {
    const box = svg.getBoundingClientRect();
    const at = o.from + ((event.clientX - box.left) / box.width * W - LEFT) / (W - LEFT - 4) * (o.to - o.from) - (o.bars ?? 0) / 2;
    const near = shown.reduce<Reading | undefined>((best, each) => !best || Math.abs(each.at - at) < Math.abs(best.at - at) ? each : best, undefined);
    if (!near) return;
    value.textContent = label(near);
    const place = x(near.at + (o.bars ?? 0) / 2);
    cross.setAttribute('x1', String(place));
    cross.setAttribute('x2', String(place));
  });
  svg.addEventListener('pointerleave', () => { value.textContent = label(last); cross.setAttribute('x1', '-9'); cross.setAttribute('x2', '-9'); });
  return figure;
}
