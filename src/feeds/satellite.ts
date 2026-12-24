import { locate, satrec, shown, type SatRec } from '../orbit.ts';
import type { Item, LayerState } from '../model.ts';
import { ORBIT_LIFE, Orbits, browserStore, type Store } from '../orbits.ts';
import { Held, Task } from '../task.ts';
import { phaseOf, type Feed, type Status } from './feed.ts';

export type SatKind = 'station' | 'gps' | 'weather' | 'comm' | 'debris';
export const SAT_KINDS: { id: SatKind; name: string; color: string; groups: string[]; radius: number }[] = [
  { id: 'station', name: '宇宙ステーションなど', color: '#ffffff', groups: ['stations'], radius: 1.7 },
  { id: 'gps', name: 'GPS 衛星', color: '#199e70', groups: ['gps-ops'], radius: 1.1 },
  { id: 'weather', name: '気象衛星', color: '#3987e5', groups: ['weather'], radius: 0.9 },
  { id: 'comm', name: '静止軌道の衛星と Iridium', color: '#e3d9ff', groups: ['geo', 'iridium-NEXT'], radius: 0.7 },
  { id: 'debris', name: 'スペースデブリ', color: '#d95926', groups: ['cosmos-2251-debris', 'iridium-33-debris', 'fengyun-1c-debris'], radius: 0.3 },
];
const NAMES: Record<string, string> = { 25544: 'ISS（国際宇宙ステーション）', 48274: '天宮（中国の宇宙ステーション）' };
const ORIGIN: Record<string, string> = {
  'cosmos-2251-debris': '2009年2月に通信衛星 Iridium 33 と衝突した、ロシアの衛星 Cosmos 2251 の破片',
  'iridium-33-debris': '2009年2月にロシアの衛星 Cosmos 2251 と衝突した、通信衛星 Iridium 33 の破片',
  'fengyun-1c-debris': '2007年1月に中国がミサイルで壊した、気象衛星 風雲1C の破片',
  'iridium-NEXT': '衛星電話の Iridium の衛星', geo: '赤道の上空 約35,800km を、地球の自転と同じ向きと速さで回る衛星',
};

export interface Orbit { rec: SatRec; kind: SatKind; epoch: number; minutes: number; origin?: string; number: string; launched: string | null; near: string[] }

export function parseCsv(text: string): Record<string, string>[] {
  const [head, ...lines] = text.trim().split(/\r?\n/);
  const names = head.split(',');
  if (!names.includes('MEAN_MOTION')) throw new Error('軌道のデータの形式が想定と違います');
  return lines.map((line) => Object.fromEntries(line.split(',').map((value, index) => [names[index], value])));
}

/** 打ち上げの年。ISS から放出されたものは、番号が ISS と同じ 1998-067 で始まり、打ち上げの年が分からないので null にする。 */
const launchYear = ({ OBJECT_ID: id, NORAD_CAT_ID: number }: Record<string, string>): string | null =>
  (/^\d{4}-/.test(id) && (number === '25544' || !id.startsWith('1998-067')) ? id.slice(0, 4) : null);

export function satelliteItem(row: Record<string, string>, kind: SatKind, group: string, country: (lat: number, lon: number) => string | null): Item {
  const { color, radius } = SAT_KINDS.find((each) => each.id === kind)!;
  const title = NAMES[row.NORAD_CAT_ID] ?? row.OBJECT_NAME.replace(/\s+/g, ' ').trim();
  const epoch = Date.parse(`${row.EPOCH.slice(0, 23)}Z`);
  const orbit: Orbit = {
    rec: satrec(row), kind, epoch, minutes: 1440 / Number(row.MEAN_MOTION), origin: ORIGIN[group],
    number: row.NORAD_CAT_ID, launched: launchYear(row), near: [],
  };
  const main = row.NORAD_CAT_ID in NAMES;
  // デブリと静止軌道は数が多いので、一部だけに吹き出しを出す。
  const speaks = group === 'geo' || kind === 'debris' ? Number(row.NORAD_CAT_ID) % 12 === 0 : true;
  return {
    layer: 'satellite', id: row.NORAD_CAT_ID, title, summary: '', lat: 0, lon: 0, at: epoch, timeLabel: '軌道データの時刻',
    color, radius: main ? 2.4 : radius, orbit,
    // 高度と国名は、吹き出しを出すときにだけ計算する。
    comments: speaks ? [{
      id: row.NORAD_CAT_ID,
      get kicker() { const fix = locate(orbit.rec, Date.now() + shown.shift); return fix ? `高度 ${Math.round(fix.km).toLocaleString('ja-JP')}km` : ''; },
      get text() { const fix = locate(orbit.rec, Date.now() + shown.shift); return fix ? `${title}　${country(fix.lat, fix.lon) ?? '海'}の上空` : title; },
    }] : [],
    facts: [], links: [{ text: 'CelesTrak の登録情報を見る', url: `https://celestrak.org/satcat/table-satcat.php?CATNR=${row.NORAD_CAT_ID}` }],
  };
}

export class SatelliteFeed implements Feed {
  readonly #groups = new Map<string, { at: number; items: Item[] }>();
  readonly #kinds = new Set<SatKind>(['station', 'gps', 'weather', 'comm']);
  readonly #changed: () => void;
  readonly #task: Task;
  #items: Item[] = [];
  #since: number | null = null;
  #startedAt = 0;

  constructor(changed: () => void, country: (lat: number, lon: number) => string | null, store: Store = browserStore) {
    this.#changed = changed;
    const orbits = new Orbits(store);
    this.#task = new Task(async (signal) => {
      // 取得している間に種類が増えることがあるので、足りないものが無くなるまで続ける。
      for (let next = this.#missing(); next; next = this.#missing()) {
        const { kind, group } = next;
        const { text, at } = await orbits.get(group);
        if (signal.aborted) break;
        this.#groups.set(group, { at, items: parseCsv(text).map((row) => satelliteItem(row, kind, group, country)) });
        this.#collect();
        this.#since ??= Date.now();
        this.#changed();
      }
      const oldest = this.#oldest();
      return oldest === null ? ORBIT_LIFE : Math.max(oldest + ORBIT_LIFE - Date.now(), 0);
    }, changed);
  }
  #needed(): { kind: SatKind; group: string }[] {
    return SAT_KINDS.flatMap(({ id, groups }) => this.#kinds.has(id) ? groups.map((group) => ({ kind: id, group })) : []);
  }
  /** まだ取得していないか、取得から2時間を過ぎたもの。 */
  #missing(): { kind: SatKind; group: string } | undefined {
    return this.#needed().find(({ group }) => Date.now() - (this.#groups.get(group)?.at ?? -Infinity) >= ORBIT_LIFE);
  }
  /** 出している種類のうち、最も古い取得の時刻。 */
  #oldest(): number | null {
    const times = this.#needed().flatMap(({ group }) => this.#groups.get(group)?.at ?? []);
    return times.length > 0 ? Math.min(...times) : null;
  }
  /** 宇宙ステーションにドッキングしている宇宙船とモジュールは、点を分けずに、宇宙ステーションの詳細に名前を出す。 */
  #dock(items: Item[]): Item[] {
    const now = Date.now();
    const place = (item: Item) => locate(item.orbit!.rec, now);
    const mains = items.filter(({ id }) => id in NAMES);
    for (const main of mains) main.orbit!.near = [];
    return items.filter((item) => {
      if (item.id in NAMES || item.orbit!.kind !== 'station') return true;
      const here = place(item);
      const host = here && mains.find((main) => {
        const there = place(main);
        return there && Math.hypot(here.x - there.x, here.y - there.y, here.z - there.z) * 6800 < 60 && Math.abs(here.km - there.km) < 20;
      });
      if (host) host.orbit!.near.push(item.title);
      return !host;
    });
  }

  /** 同じ衛星が2つの種類に入っているときは、先の種類だけに入れる。 */
  #collect(): void {
    const seen = new Set<string>();
    this.#items = this.#dock(SAT_KINDS.flatMap(({ id, groups }) => this.#kinds.has(id) ? groups.flatMap((group) => this.#groups.get(group)?.items ?? []) : [])
      .filter(({ id }) => !seen.has(id) && seen.add(id)));
  }
  show(kind: SatKind, on: boolean): void {
    if (on) this.#kinds.add(kind); else this.#kinds.delete(kind);
    this.#collect();
    this.#changed();
    if (on) this.#task.retry();
  }
  start(): void {
    this.#startedAt = Date.now();
    this.#task.start();
    // 止めている間に種類が増えたとき。失敗の後は、利用者が「再試行」を押すまで取得しない。
    if (this.#task.error === null && this.#missing()) this.#task.retry();
  }
  stop(): void { this.#task.stop(); }
  retry(): void { this.#task.retry(); }
  status(now: number): Status {
    const receivedAt = this.#oldest();
    const { error, blockedUntil, waiting } = this.#task;
    return {
      phase: phaseOf(this.#task, receivedAt, now, { interval: ORBIT_LIFE, startedAt: this.#startedAt }),
      receivedAt, since: this.#since, live: false, waiting, ...error instanceof Held ? { retryAt: blockedUntil } : {},
    };
  }
  state(now: number): LayerState { return { ...this.status(now), items: this.#items }; }
}
