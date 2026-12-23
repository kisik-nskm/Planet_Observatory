import { coord, isPlace, num } from '../format.ts';
import { OSM_COLOR, RECENT_EDITS, type Item, type LayerState } from '../model.ts';
import { Task, request } from '../task.ts';
import { gunzip } from '../unpack.ts';
import { KEEP, phaseOf, type Feed, type Status } from './feed.ts';

/** ファイルは、Amazon S3 にある OpenStreetMap の保存先へ転送される。転送先は public/_headers の connect-src にも書く。 */
const BASE = 'https://planet.openstreetmap.org/replication/changesets';
const INTERVAL = 60_000;
/** 止めていた間の差分を、さかのぼって取得する数の上限 */
const CATCH_UP = 5;
const WIDE = 50;

export interface Changeset { id: string; at: number; changes: number; lat: number; lon: number; km: number }

export function parseSequence(yaml: string): number {
  const sequence = /^sequence:\s*(\d+)/m.exec(yaml)?.[1];
  if (!sequence) throw new Error('OpenStreetMap の sequence を読めません');
  return Number(sequence);
}

export const changesetUrl = (sequence: number): string =>
  `${BASE}/${String(sequence).padStart(9, '0').replace(/(\d{3})(\d{3})(\d{3})/, '$1/$2/$3')}.osm.gz`;

/** 差分の XML から、範囲の分かる編集を取り出す。名前やアカウントの番号は読まない。 */
export function parseChangesets(xml: string): Changeset[] {
  return [...xml.matchAll(/<changeset\s([^>]*)>/g)].flatMap(([, attributes]): Changeset[] => {
    const read = (name: string): string | undefined => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1];
    const [south, west, north, east, changes] = ['min_lat', 'min_lon', 'max_lat', 'max_lon', 'num_changes'].map((name) => Number(read(name) ?? NaN));
    const id = read('id');
    const at = Date.parse(read('closed_at') ?? read('created_at') ?? '');
    if (!id || !isPlace(south, west) || !isPlace(north, east) || Number.isNaN(at) || Number.isNaN(south + west + north + east)) return [];
    const lat = (south + north) / 2;
    const km = Math.hypot((north - south) * 111.2, (east - west) * 111.2 * Math.cos(lat * Math.PI / 180));
    return [{ id, at, changes: Number.isNaN(changes) ? 0 : changes, lat, lon: (west + east) / 2, km }];
  });
}

export function osmItem({ id, at, changes, lat, lon, km }: Changeset, country: string | null): Item {
  const place = country ?? '場所の名前なし';
  return {
    layer: 'osm', id, title: `${place}　変更 ${num(changes, 0)}か所`, summary: coord(lat, lon), lat, lon, at,
    timeLabel: '編集時刻', color: OSM_COLOR, radius: 0.4,
    comments: [{ kicker: '地図を編集', text: `${place}　${num(changes, 0)}か所を変更` }],
    facts: [['変更の数', `${num(changes, 0)}か所`], ['範囲の広さ', km < 1 ? '対角 1km 未満' : `対角 ${num(km, 0)}km`], ['範囲の中心', coord(lat, lon)]],
    links: [{ text: 'OpenStreetMap で変更を見る', url: `https://www.openstreetmap.org/changeset/${encodeURIComponent(id)}` }],
    note: '編集された範囲の中心です。編集した人の場所ではありません。',
  };
}

export class OsmFeed implements Feed {
  /** 点にする編集。広い範囲の編集は、時刻だけを残して件数にする。 */
  readonly #items = new Map<string, Item>();
  readonly #wide = new Map<string, number>();
  #sorted: Item[] = [];
  #sequence: number | null = null;
  #receivedAt: number | null = null;
  #since: number | null = null;
  #startedAt = 0;
  readonly #task: Task;

  constructor(changed: () => void, countryAt: (lat: number, lon: number) => string | null) {
    this.#task = new Task(async (signal) => {
      const latest = parseSequence(await (await request(`${BASE}/state.yaml`, signal)).text());
      const first = this.#sequence === null ? latest : Math.max(this.#sequence + 1, latest - CATCH_UP + 1);
      for (let sequence = first; sequence <= latest; sequence += 1) {
        const xml = await gunzip(await (await request(changesetUrl(sequence), signal)).arrayBuffer());
        for (const changeset of parseChangesets(xml)) {
          this.#items.delete(changeset.id);
          if (changeset.km >= WIDE) this.#wide.set(changeset.id, changeset.at);
          else this.#items.set(changeset.id, osmItem(changeset, countryAt(changeset.lat, changeset.lon)));
        }
        this.#sequence = sequence;
        this.#receivedAt = Date.now();
        this.#since ??= this.#receivedAt;
      }
      const oldest = Date.now() - KEEP;
      for (const [id, item] of this.#items) if (item.at < oldest) this.#items.delete(id);
      for (const [id, at] of this.#wide) if (at < oldest) this.#wide.delete(id);
      this.#sorted = [...this.#items.values()].sort((a, b) => b.at - a.at);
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
    const wide = [...this.#wide.values()].filter((at) => at > now - RECENT_EDITS).length;
    return {
      ...this.status(now), items: this.#sorted,
      tally: { title: '点にしていない編集', rows: wide > 0 ? [['対角50km以上の広い範囲', wide]] : [] },
    };
  }
}
