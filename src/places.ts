import { geoArea, geoCentroid, geoContains } from 'd3-geo';
import type { Polygon } from 'geojson';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import capitals from './assets/capitals.json' with { type: 'json' };

const names = new Intl.DisplayNames('ja', { type: 'region' });

/** 地図データの番号（392 など）を、国の記号（JP など）に直してから日本語の名前にする。 */
export function nameOf(id: string | number | undefined): string | null {
  if (id === undefined) return null;
  const { region } = new Intl.Locale(`und-${String(id).padStart(3, '0')}`);
  return region ? names.of(region) ?? null : null;
}

/** 緯度経度から国や地域の名前を調べる。海の上など、分からないときは null。 */
export function countryFinder(world: Topology): (lat: number, lon: number) => string | null {
  // 形の内側かを調べる計算は重いため、島や本土ごとの四角い範囲で先に絞る。
  const areas = feature(world, world.objects.countries as GeometryCollection).features.flatMap(({ id, geometry }) => {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
    return polygons.map((coordinates) => {
      // 南極大陸は、海岸線が2つ目の輪に入っているため、すべての輪から範囲を求める。
      const lons = coordinates.flat().map(([lon]) => lon);
      const lats = coordinates.flat().map(([, lat]) => lat);
      return {
        id, west: Math.min(...lons), east: Math.max(...lons), south: Math.min(...lats), north: Math.max(...lats),
        shape: { type: 'Polygon', coordinates } satisfies Polygon,
      };
    });
  });
  return (lat, lon) => nameOf(areas.find(({ west, east, south, north, shape }) =>
    lon >= west && lon <= east && lat >= south && lat <= north && geoContains(shape, [lon, lat]))?.id);
}

interface Place { lat: number; lon: number }
/** 国・地域の名前と、点を出す位置。地図に形が無いときは null。 */
export interface Country { name: string; place: Place | null }

/** 国の記号（JP など）から、日本語の名前と、首都の位置を調べる。首都の無い地域は最大の都市、都市データに都市の無い地域は最も広い陸地の中心にする。 */
export function countryIndex(world: Topology): (code: string) => Country {
  const places = new Map<string, Place>(Object.entries(capitals).map(([code, [lat, lon]]) => [code, { lat, lon }]));
  const largest = new Map<string, number>();
  for (const { id, geometry } of feature(world, world.objects.countries as GeometryCollection).features) {
    const code = id === undefined ? undefined : new Intl.Locale(`und-${String(id).padStart(3, '0')}`).region;
    if (!code || code in capitals) continue;
    for (const coordinates of geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : []) {
      const shape: Polygon = { type: 'Polygon', coordinates };
      const area = geoArea(shape);
      if (area <= (largest.get(code) ?? 0)) continue;
      largest.set(code, area);
      const [lon, lat] = geoCentroid(shape);
      places.set(code, { lat, lon });
    }
  }
  return (code) => ({ name: names.of(code) ?? code, place: places.get(code) ?? null });
}
