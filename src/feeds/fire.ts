import type { Cell } from '../fires.ts';
import { coord, num } from '../format.ts';
import { FIRE_COLOR, type Item, type LayerSet } from '../model.ts';
import { request } from '../task.ts';
import { moment } from '../time.ts';
import type { Source } from './sets.ts';

const DAY = 24 * 3_600_000;
/** 吹き出しを出す、検出の多い場所の数 */
const SPEAKERS = 40;

export function fireSet(cells: Cell[], country: (lat: number, lon: number) => string | null, now: number): Omit<LayerSet, 'receivedAt'> {
  const items = cells.map((cell, index): Item => {
    // 国の判定は重いため、名前を出すときに初めて調べる。
    let known: string | undefined;
    const name = (): string => known ??= country(cell.lat, cell.lon) ?? '海の上か沿岸';
    const count = `${cell.count.toLocaleString('ja-JP')}回`;
    return {
      layer: 'fire', id: cell.id, get title() { return `${name()}　${count}`; }, summary: coord(cell.lat, cell.lon), lat: cell.lat, lon: cell.lon, at: cell.last, timeLabel: '最後の検出', color: FIRE_COLOR,
      radius: 0.11 + 0.11 * Math.log10(cell.count), least: 1.1,
      comments: index < SPEAKERS ? [{ kicker: name(), text: `24時間に${count}、強い熱を検出` }] : undefined,
      facts: [['熱の原因', '不明（火災とは限りません）'], ['検出の回数', count], ['熱の強さ（最大）', `${num(cell.power)}MW`], ['最初の検出', moment(cell.first, now)]], links: [],
      note: '火災とは限りません。火山、工場、ガスを燃やす炎なども含みます。点は、緯度経度1度の範囲（赤道で約110km四方）の検出をまとめたもので、同じ熱源を何回も数えることがあります。',
    };
  });
  const latest = cells.reduce((last, cell) => Math.max(last, cell.last), 0);
  return { items, ...latest > 0 ? { scope: `検出 ${cells.reduce((sum, { count }) => sum + count, 0).toLocaleString('ja-JP')}回　最新の観測 ${moment(latest, now)}` } : {} };
}

function run(files: string[], from: number, signal: AbortSignal): Promise<Cell[]> {
  const worker = new Worker(new URL('../fires.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Cell[]>((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    worker.onerror = () => reject(new Error('集計できませんでした'));
    worker.onmessage = ({ data }) => (data.cells ? resolve(data.cells) : reject(new Error(data.error)));
    worker.postMessage({ files, from });
  }).finally(() => worker.terminate());
}

export const fireSource = (country: (lat: number, lon: number) => string | null): Source => ({
  interval: 30 * 60_000,
  load: async (signal) => {
    const files = await Promise.all(['noaa20', 'noaa21'].map(async (name) => (await request(new URL(`/api/firms/${name}`, location.href).href, signal, 60_000)).text()));
    const now = Date.now();
    return fireSet(await run(files, now - DAY, signal), country, now);
  },
});
