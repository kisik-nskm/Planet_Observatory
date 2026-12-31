import { coord, isPlace, num, numberOrNull } from '../format.ts';
import type { Item, LayerSet } from '../model.ts';
import { request } from '../task.ts';
import type { Source } from './sets.ts';

type Loaded = Omit<LayerSet, 'receivedAt'>;
const MINUTE = 60_000;

export const VELO_COLORS = [{ color: '#ff7a7a', name: '自転車なし' }, { color: '#ffe08a', name: '自転車が半分未満' }, { color: '#7fe0a0', name: '半分以上' }, { color: '#7aa7ff', name: '空きなし' }];
export const VELO_URL = `https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/velib-disponibilite-en-temps-reel/exports/json?select=stationcode,name,numdocksavailable,mechanical,ebike,duedate,coordonnees_geo&where=${encodeURIComponent('is_installed="OUI"')}`;
interface Station { stationcode: string; name: string; numdocksavailable: number; mechanical: number; ebike: number; duedate: string; coordonnees_geo: { lat: number; lon: number } | null }

export function parseVelo(rows: Station[], now: number): Loaded {
  let [bikes, electric, free] = [0, 0, 0];
  const items = rows.flatMap((row): Item[] => {
    const at = Date.parse(row.duedate);
    const [docks, plain, power] = [row.numdocksavailable, row.mechanical, row.ebike].map(numberOrNull);
    const { lat, lon } = row.coordonnees_geo ?? {};
    // 1日より古い値は、止まっている場所のもの。
    if (!Number.isFinite(at) || now - at > 1440 * MINUTE || docks === null || plain === null || power === null || lat === undefined || lon === undefined || !isPlace(lat, lon)) return [];
    const all = plain + power;
    [bikes, electric, free] = [bikes + all, electric + power, free + docks];
    const group = all === 0 ? 0 : docks === 0 ? 3 : all < docks ? 1 : 2;
    const text = `自転車 ${all}台　空き ${docks}台分`;
    return [{
      layer: 'velo', id: row.stationcode, title: row.name, summary: text, lat, lon, at, timeLabel: '観測時刻', color: VELO_COLORS[group].color, radius: 0.0009, least: 2.6, weight: all,
      comments: [{ kicker: row.name, text }],
      facts: [['自転車', `${all}台（電動 ${power}台）`], ['空き', `${docks}台分`], ['位置', coord(lat, lon)]], links: [],
    }];
  }).sort((a, b) => b.weight! - a.weight!);
  return {
    items, observed: items.length === 0 ? undefined : Math.max(...items.map(({ at }) => at)),
    numbers: items.length === 0 ? undefined : [['自転車', `${num(bikes, 0)}`, '台'], ['うち電動', `${num(electric, 0)}`, '台'], ['空き', `${num(free, 0)}`, '台分']],
  };
}

export const veloSource = (): Source => ({ interval: 10 * MINUTE, load: async (signal) => parseVelo(await (await request(VELO_URL, signal)).json(), Date.now()) });

export const AIS_URL = 'https://meri.digitraffic.fi/api/ais/v1';
export const SHIP_COLORS = [{ color: '#6fb7ff', name: '貨物船' }, { color: '#ff9d6b', name: 'タンカー' }, { color: '#c9f27a', name: '客船' }, { color: '#c8a8ff', name: '作業船など' }];
export const TRAIN_COLOR = '#ff8fb0';
const DIRECTIONS = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];

/** AIS の船の種類の番号から、色の区分を決める。null は出さない。 */
export function shipGroup(type: number | undefined): number | null {
  if (type === undefined) return null;
  const ten = Math.floor(type / 10);
  if (ten === 7) return 0;
  if (ten === 8) return 1;
  if (ten === 6) return 2;
  return ten === 4 || ten === 5 || ten === 9 || (type >= 31 && type <= 35) ? 3 : null;
}

interface Locations { features: { mmsi: number; geometry: { coordinates: [number, number] } | null; properties: { sog: number; cog: number; timestampExternal: number } }[] }

/** 船の名前、呼出符号、行き先は読み取らない。番号は通し番号に置き換える。 */
export function parseShips(body: Locations, types: Map<number, number>, number: (mmsi: number) => number, now: number): Loaded {
  return { items: body.features.flatMap(({ mmsi, geometry, properties }): Item[] => {
    const group = shipGroup(types.get(mmsi));
    const [lon, lat] = geometry?.coordinates ?? [];
    const at = numberOrNull(properties.timestampExternal);
    if (group === null || at === null || now - at > 30 * MINUTE || lat === undefined || lon === undefined || !isPlace(lat, lon)) return [];
    // 60ノットを超える値は、船の速さとして不自然なので「値なし」にする。
    const knots = properties.sog >= 0 && properties.sog <= 60 ? properties.sog : null;
    const course = properties.cog >= 0 && properties.cog < 360 ? DIRECTIONS[Math.round(properties.cog / 45) % 8] : null;
    const moving = knots !== null && knots >= 0.5;
    const { name, color } = SHIP_COLORS[group];
    const speed = knots === null ? '速さの値なし' : moving ? `時速${num(knots * 1.852, 0)}km` : '止まっている';
    const going = moving && course ? `${speed}　${course}へ` : speed;
    return [{
      layer: 'ship', id: String(number(mmsi)), title: name, summary: going, lat, lon, at, timeLabel: '受信時刻', color, radius: 0.02, least: moving ? 3.2 : 2, weight: knots ?? 0,
      comments: moving ? [{ kicker: name, text: going }] : undefined,
      facts: [['速さ', speed], ...moving && course ? [['進む向き', course] as [string, string]] : [], ['位置', coord(lat, lon)]], links: [],
    }];
  }).sort((a, b) => b.weight! - a.weight!) };
}

export function shipSource(): Source {
  let types = new Map<number, number>();
  let typesAt = -Infinity;
  const numbers = new Map<number, number>();
  const number = (mmsi: number): number => numbers.get(mmsi) ?? (numbers.set(mmsi, numbers.size + 1), numbers.size);
  return {
    interval: 2 * MINUTE,
    load: async (signal) => {
      const [locations, vessels] = await Promise.all([
        request(`${AIS_URL}/locations?from=${Date.now() - 30 * MINUTE}`, signal).then((response) => response.json() as Promise<Locations>),
        // 種類は変わらないので、1時間に1回だけ取得する。
        Date.now() - typesAt < 60 * MINUTE ? null : request(`${AIS_URL}/vessels`, signal).then((response) => response.json() as Promise<{ mmsi: number; shipType: number }[]>),
      ]);
      if (vessels) [types, typesAt] = [new Map(vessels.map(({ mmsi, shipType }) => [mmsi, shipType])), Date.now()];
      return parseShips(locations, types, number, Date.now());
    },
  };
}

export const TRAINS_URL = 'https://rata.digitraffic.fi/api/v1/train-locations/latest/';
interface TrainRow { trainNumber: number; departureDate: string; timestamp: string; speed: number; location: { coordinates: [number, number] } }
export function parseTrains(rows: TrainRow[], now: number): Loaded {
  return { items: rows.flatMap(({ trainNumber, departureDate, timestamp, speed: raw, location }): Item[] => {
    const at = Date.parse(timestamp);
    const [lon, lat] = location?.coordinates ?? [];
    if (!Number.isFinite(at) || now - at > 15 * MINUTE || lat === undefined || lon === undefined || !isPlace(lat, lon)) return [];
    const speed = numberOrNull(raw);
    const text = speed === null ? '速さの値なし' : speed > 0 ? `時速${num(speed, 0)}km` : '止まっている';
    return [{
      layer: 'train', id: `${departureDate}-${trainNumber}`, title: `列車 ${trainNumber}`, summary: text, lat, lon, at, timeLabel: '受信時刻', color: TRAIN_COLOR, radius: 0.02, least: 2.8, weight: speed ?? 0,
      comments: speed ? [{ kicker: `列車 ${trainNumber}`, text }] : undefined,
      facts: [['速さ', text], ['位置', coord(lat, lon)]], links: [],
    }];
  }).sort((a, b) => b.weight! - a.weight!) };
}
export const trainSource = (): Source => ({ interval: MINUTE, load: async (signal) => parseTrains(await (await request(TRAINS_URL, signal)).json(), Date.now()) });
