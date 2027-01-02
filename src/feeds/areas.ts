import towns from '../assets/towns.json' with { type: 'json' };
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

export const ROAD_URL = 'https://tie.digitraffic.fi/api/maintenance/v1/tracking/routes/latest';
export const ROAD_COLORS = [{ color: '#8fd3ff', name: '除雪' }, { color: '#ffc861', name: '凍結防止・滑り止め' }, { color: '#c8a8ff', name: 'そのほかの作業' }];
/** 作業の名前と、色の区分。 https://tie.digitraffic.fi/api/maintenance/v1/tracking/tasks */
const TASKS: Record<string, [string, number]> = {
  PLOUGHING_AND_SLUSH_REMOVAL: ['除雪', 0], LOWERING_OF_SNOWBANKS: ['道路脇の雪を低くする作業', 0], TRANSFER_OF_SNOW: ['雪の運び出し', 0],
  PLOUGHING_OF_SLUSH_DITCH: ['解けかけた雪に溝を作る作業', 0], REMOVAL_OF_BULGE_ICE: ['盛り上がった氷の除去', 0],
  SALTING: ['塩の散布', 1], LINE_SANDING: ['砂の散布', 1], SPOT_SANDING: ['砂の散布（一部の場所）', 1],
  LEVELLING_OF_ROAD_SURFACE: ['路面をならす作業', 2], LEVELLING_GRAVEL_ROAD_SURFACE: ['砂利道をならす作業', 2], RESHAPING_GRAVEL_ROAD_SURFACE: ['砂利道の形を直す作業', 2],
  ROAD_STATE_CHECKING: ['路面の状態の点検', 2], ROAD_INSPECTIONS: ['道路の点検', 2], CLIENTS_QUALITY_CONTROL: ['発注者の品質の確認', 2], SERVICE_ROUND: ['巡回', 2],
  ENSURING_TRAFFIC_IN_RASPUTITSA: ['凍結と融解で傷んだ道路の通行の確保', 2], PREVENTING_MELTING_WATER_PROBLEMS: ['雪解け水への対策', 2],
  CLEANSING_OF_TRAFFIC_SIGNS: ['標識の清掃', 2], CLEANSING_OF_BRIDGES: ['橋の清掃', 2], CLEANSING_OF_REST_AREAS: ['休憩所の清掃', 2], GARBAGE_OLLECTION: ['ごみの回収', 2], BRUSHING: ['路面の掃き掃除', 2],
  PATCHING: ['舗装の補修', 2], PAVING: ['舗装', 2], CRACK_FILLING: ['舗装のひび割れの補修', 2], HEATING: ['加熱', 2], MIXING_OR_STABILIZATION: ['路盤の混合・安定処理', 2], COMPACTION_BY_ROLLING: ['締め固め', 2],
  SPREADING_OF_CRUSH: ['砕石の散布', 2], DITCHING: ['側溝の整備', 2], ROAD_MARKINGS: ['路面の線を引く作業', 2],
  FILLING_OF_GRAVEL_ROAD_SHOULDERS: ['砂利道の路肩の補充', 2], FILLING_OF_ROAD_SHOULDERS: ['路肩の補充', 2], LEVELLING_OF_ROAD_SHOULDERS: ['路肩をならす作業', 2], LEVELLING_OF_ROAD_SHOULDERS_UNDER_RAILING: ['ガードレールの下の路肩をならす作業', 2],
  DUST_BINDING_OF_GRAVEL_ROAD_SURFACE: ['砂利道の砂ぼこり対策', 2], DUST_BINDING_OF_PAVED_ROAD_SURFACE: ['舗装道路の砂ぼこり対策', 2],
  MECHANICAL_CUT: ['草刈り', 2], BRUSH_CLEARING: ['低木の刈り取り', 2], SAFETY_EQUIPMENT: ['安全設備の作業', 2],
  SNOW_PLOUGHING_STICKS_AND_SNOW_FENCES: ['除雪用の目印と防雪柵の作業', 2], MAINTENANCE_OF_GUIDE_SIGNS_AND_REFLECTOR_POSTS: ['案内標識と反射材付きの柱の手入れ', 2], RENEWAL_OF_EDGE_COLUMNS: ['反射材付きの柱の交換', 2],
  GROUP_REPLACEMENT_OF_LAMPS: ['照明の交換', 2], OTHER_OPERATIONS_OF_LIGHTING_CONTRACTS: ['照明の作業', 2], UNKNOWN: ['作業の種類の記録なし', 2],
};
const OTHER: [string, number] = ['そのほかの作業', 2];

/** いちばん近い町と、そこまでの距離。 */
export function nearTown(lat: number, lon: number): string {
  const rad = Math.PI / 180;
  const [name, km] = (towns as unknown as [string, number, number][]).map(([town, y, x]): [string, number] => [town, Math.hypot(y - lat, (x - lon) * Math.cos(lat * rad)) * 111.2]).reduce((a, b) => (b[1] < a[1] ? b : a));
  return km < 5 ? `${name}付近` : `${name}から約${num(km, 0)}km`;
}

interface Tracking { features: { properties: { id: number; time: string; tasks: string[]; direction: number | null }; geometry: { type: string; coordinates: number[] | number[][] } | null }[] }
export function parseRoad(body: Tracking, now: number): Loaded {
  return { items: body.features.flatMap(({ properties, geometry }): Item[] => {
    const at = Date.parse(properties.time);
    // 線で届いたときは、最後の位置を使う。
    const [lon, lat] = (geometry?.type === 'LineString' ? (geometry.coordinates as number[][]).at(-1) : geometry?.type === 'Point' ? geometry.coordinates as number[] : undefined) ?? [];
    if (!Number.isFinite(at) || now - at > 65 * MINUTE || lat === undefined || lon === undefined || !isPlace(lat, lon)) return [];
    const tasks = properties.tasks.map((task) => TASKS[task] ?? OTHER).sort((a, b) => a[1] - b[1]);
    const [, group] = tasks[0] ?? OTHER;
    const title = [...new Set((tasks.length > 0 ? tasks : [OTHER]).map(([name]) => name))].join('、');
    const near = nearTown(lat, lon);
    const course = numberOrNull(properties.direction);
    return [{
      layer: 'road', id: String(properties.id), title, summary: near, lat, lon, at, timeLabel: '最後の記録', color: ROAD_COLORS[group].color, radius: 0.03, least: 3.2, weight: at,
      comments: [{ kicker: near, text: title }],
      facts: [['場所', near], ...course === null ? [] : [['進む向き', DIRECTIONS[Math.round(course / 45) % 8]] as [string, string]], ['位置', coord(lat, lon)]], links: [],
    }];
  }).sort((a, b) => b.at - a.at) };
}
export const roadSource = (): Source => ({ interval: 2 * MINUTE, load: async (signal) => parseRoad(await (await request(ROAD_URL, signal)).json(), Date.now()) });

const MELBOURNE = 'https://data.melbourne.vic.gov.au/api/explore/v2.1/catalog/datasets';
export const WALK_COLORS = [{ color: '#ff7d5c', name: '200人以上' }, { color: '#ffd166', name: '50〜199人' }, { color: '#7fc4e8', name: '50人未満' }, { color: '#8b979d', name: '記録なし' }];
export const SENSORS_URL = `${MELBOURNE}/pedestrian-counting-system-sensor-locations/exports/json?select=location_id,sensor_description,direction_1,direction_2,latitude,longitude`;
/** 更新が止まっても最後の値を出せるように、時刻ではなく件数で区切る。3,000件は、混む時間で約70分ぶん。 */
export const WALKS_URL = `${MELBOURNE}/pedestrian-counting-system-past-hour-counts-per-minute/exports/json?select=location_id,sensing_datetime,direction_1,direction_2,total_of_directions&order_by=sensing_datetime%20desc&limit=3000`;
const WAYS: Record<string, string> = { North: '北向き', South: '南向き', East: '東向き', West: '西向き' };
const melbourneClock = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Australia/Melbourne', hour: '2-digit', minute: '2-digit' });

interface Sensor { location_id: number; sensor_description: string; direction_1: string | null; direction_2: string | null; latitude: number | null; longitude: number | null }
interface Walk { location_id: number; sensing_datetime: string; direction_1: number | null; direction_2: number | null; total_of_directions: number | null }
export function parseWalk(sensors: Sensor[], rows: Walk[], now: number): Loaded {
  const fresh = rows.map((row) => ({ ...row, at: Date.parse(row.sensing_datetime) })).filter(({ at }) => now - at <= 1440 * MINUTE);
  if (fresh.length === 0) return { items: [] };
  const last = Math.max(...fresh.map(({ at }) => at));
  // 1分ごとに記録するセンサーと、5分ごとにまとめて記録するセンサーがある。15分で区切れば、どちらも15分ぶんになる。
  const counts = new Map<number, [number, number, number] | null>();
  for (const { location_id: id, at, direction_1, direction_2, total_of_directions } of fresh) {
    const before = counts.get(id) ?? null;
    counts.set(id, at > last - 15 * MINUTE ? [(before?.[0] ?? 0) + (numberOrNull(direction_1) ?? 0), (before?.[1] ?? 0) + (numberOrNull(direction_2) ?? 0), (before?.[2] ?? 0) + (numberOrNull(total_of_directions) ?? 0)] : before);
  }
  let all = 0;
  const items = sensors.flatMap(({ location_id: id, sensor_description: title, direction_1, direction_2, latitude: lat, longitude: lon }): Item[] => {
    const count = counts.get(id);
    if (count === undefined || lat === null || lon === null || !isPlace(lat, lon)) return [];
    const people = count === null ? null : count[2];
    all += people ?? 0;
    const text = people === null ? '15分間の記録なし' : `15分間に ${num(people, 0)}人`;
    const ways = [direction_1, direction_2].map((way) => WAYS[way ?? '']);
    return [{
      layer: 'walk', id: String(id), title, summary: text, lat, lon, at: last, timeLabel: '観測時刻', color: WALK_COLORS[people === null ? 3 : people >= 200 ? 0 : people >= 50 ? 1 : 2].color,
      radius: 0.0001 + 0.0005 * Math.sqrt(Math.min(people ?? 0, 800) / 800), least: 3, weight: people ?? -1,
      comments: people ? [{ kicker: title, text }] : undefined,
      facts: [['現地の時刻', melbourneClock.format(last)], ['15分間の人数', people === null ? '記録なし' : `${num(people, 0)}人`],
        ...count && ways[0] && ways[1] ? ways.map((way, index): [string, string] => [way, `${num(count[index], 0)}人`]) : [], ['位置', coord(lat, lon)]], links: [],
    }];
  }).sort((a, b) => b.weight! - a.weight!);
  return { items, observed: last, numbers: [['15分間の人数（延べ）', num(all, 0), '人'], ['現地の時刻', melbourneClock.format(last), '']] };
}

export function walkSource(): Source {
  let sensors: Sensor[] | null = null;
  return {
    interval: 15 * MINUTE,
    load: async (signal) => {
      const [places, rows] = await Promise.all([
        // 場所はほとんど変わらないので、画面を開いている間に1回だけ取得する。
        sensors ?? request(SENSORS_URL, signal).then((response) => response.json() as Promise<Sensor[]>),
        request(WALKS_URL, signal).then((response) => response.json() as Promise<Walk[]>),
      ]);
      return parseWalk(sensors = places, rows, Date.now());
    },
  };
}
