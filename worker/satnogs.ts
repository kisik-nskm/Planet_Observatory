import { nation } from './nation.ts';

const OBSERVATIONS = 'https://network.satnogs.org/api/observations/';
/** 電波の記録の画像を出してよいサーバー。public/_headers の img-src と同じ。 */
const PICTURES = 'https://s3.eu-central-1.wasabisys.com/';
/** 1回に渡す受信の、終わった時刻の幅（ミリ秒） */
export const SLICE = 30 * 60_000;
/** 1つ前、2つ前…と、いくつ前の区切りまで受け付けるか。時間軸の60分前から、さらに1時間前までに足りる数。 */
export const SLICES = 5;

/** 画面へ渡す、1回の受信。受信局の名前と番号、観測者、設定、細かい位置、軌道の要素は渡さない。 */
export interface Reception {
  id: number;
  from: number;
  to: number;
  /** 受信局のある、緯度経度1度の升目の中心 */
  lat: number;
  lon: number;
  /** 受信局の国の番号（日本は 392） */
  nation: string | null;
  satellite: string;
  number: number;
  signals: { hz: number; mode: string }[];
  /** 受信局から最も高く見えたときの、衛星の真下の地点と高度（km）の計算値 */
  above: { lat: number; lon: number; km: number } | null;
  picture: string | null;
}

/** SatNOGS が「受信できた」と判定し、at を含む30分の間に終わった受信。 */
export const satnogsUrl = (at: number): string => {
  const from = Math.floor(at / SLICE) * SLICE;
  const day = (time: number): string => `${new Date(time).toISOString().slice(0, 19)}Z`;
  return `${OBSERVATIONS}?${new URLSearchParams({ format: 'json', status: 'good', end__gt: day(from), end: day(from + SLICE) })}`;
};

/** Link ヘッダーにある、次のページ。ほかのサーバーのアドレスは使わない。 */
export const nextPage = (link: string | null): string | null => {
  const url = /<([^>]+)>;\s*rel="next"/.exec(link ?? '')?.[1];
  return url?.startsWith(`${OBSERVATIONS}?`) ? url : null;
};

const [EARTH, RADIAN] = [6371, Math.PI / 180];
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * 最も高く見えたときの衛星の位置。受信局から見た向きと高さの角度、1日に回る回数から求める。
 * 軌道の要素から毎回計算する方法（SGP4）は、無料プランの処理時間に近い時間がかかるため使わない。
 */
function above(lat: number, lon: number, { rise_azimuth: rise, set_azimuth: set, max_altitude: highest, tle2 }: any): Reception['above'] {
  const turns = Number(String(tle2 ?? '').slice(52, 63));
  if (![rise, set, highest].every(isNumber) || !(turns > 0)) return null;
  const km = Math.cbrt(398_600.4418 / (turns * 2 * Math.PI / 86_400) ** 2) - EARTH;
  if (!(km > 0)) return null;
  // 現れる向きと沈む向きの中間が、最も高く見える向き。
  const bearing = (rise + (((set - rise + 540) % 360) - 180) / 2) * RADIAN;
  const up = highest * RADIAN;
  const away = Math.acos(EARTH * Math.cos(up) / (EARTH + km)) - up;
  const here = lat * RADIAN;
  const there = Math.asin(Math.sin(here) * Math.cos(away) + Math.cos(here) * Math.sin(away) * Math.cos(bearing));
  const east = Math.atan2(Math.sin(bearing) * Math.sin(away) * Math.cos(here), Math.cos(away) - Math.sin(here) * Math.sin(there));
  return { lat: Number((there / RADIAN).toFixed(1)), lon: Number(((lon + east / RADIAN + 540) % 360 - 180).toFixed(1)), km: Math.round(km) };
}

/** 同じ受信局が同じ衛星を同時に受信した記録は、1つにまとめる。 */
export function readReceptions(pages: any[][]): { receptions: Reception[] } {
  const found = new Map<string, Reception[]>();
  for (const each of pages.flat()) {
    const [from, to] = [Date.parse(each.start), Date.parse(each.end)];
    const [lat, lon] = [each.station_lat, each.station_lng];
    if (!Number.isInteger(each.id) || Number.isNaN(from) || Number.isNaN(to) || !isNumber(lat) || !isNumber(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const signal = isNumber(each.observation_frequency) ? [{ hz: each.observation_frequency, mode: String(each.transmitter_mode ?? '') }] : [];
    const picture = typeof each.waterfall === 'string' && each.waterfall.startsWith(PICTURES) ? each.waterfall : null;
    const key = `${each.ground_station}:${each.norad_cat_id}`;
    const same = found.get(key)?.find((other) => from < other.to && other.from < to);
    if (same) {
      Object.assign(same, { from: Math.min(same.from, from), to: Math.max(same.to, to) });
      if (signal[0] && !same.signals.some(({ hz, mode }) => hz === signal[0].hz && mode === signal[0].mode)) same.signals.push(...signal);
      // 画像と、元の記録へのリンクは、同じ記録のものにする。
      if (same.picture === null && picture !== null) Object.assign(same, { id: each.id, picture });
      continue;
    }
    const reception: Reception = {
      id: each.id, from, to, lat: Math.min(Math.floor(lat), 89) + 0.5, lon: Math.min(Math.floor(lon), 179) + 0.5, nation: nation(lat, lon),
      satellite: String(each.tle0 ?? '').replace(/^0 /, '').trim(), number: Number(each.norad_cat_id), signals: signal, above: above(lat, lon, each), picture,
    };
    found.set(key, [...found.get(key) ?? [], reception]);
  }
  return { receptions: [...found.values()].flat() };
}
