import { geoArea, geoCentroid, geoContains } from 'd3-geo';
import type { Polygon } from 'geojson';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';

const names = new Intl.DisplayNames('ja', { type: 'region' });

/** 地図データの番号（392 など）を、国の記号（JP など）に直してから日本語の名前にする。 */
function nameOf(id: string | number | undefined): string | null {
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
/** 国の名前と、代表の位置。west と east は、同じ国に2つの点を出すときに重ならないように、国の広さに合わせて左右へずらしたもの。 */
export interface Country { name: string; center: Place | null; west: Place | null; east: Place | null }

/** 国の記号（JP など）から、日本語の名前と、最も広い陸地の中心を調べる。 */
export function countryIndex(world: Topology): (code: string) => Country {
  const places = new Map<string, { area: number; lat: number; lon: number }>();
  for (const { id, geometry, properties } of feature(world, world.objects.countries as GeometryCollection<{ name?: string }>).features) {
    // 地図データでは、コソボに番号がない。
    const code = id === undefined ? properties?.name === 'Kosovo' ? 'XK' : undefined : new Intl.Locale(`und-${String(id).padStart(3, '0')}`).region;
    if (!code) continue;
    for (const coordinates of geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : []) {
      const shape: Polygon = { type: 'Polygon', coordinates };
      const area = geoArea(shape);
      if (area <= (places.get(code)?.area ?? 0)) continue;
      const [lon, lat] = geoCentroid(shape);
      places.set(code, { area, lat, lon });
    }
  }
  return (code) => {
    const place = places.get(code);
    const at = (side: number): Place | null => place ? { lat: place.lat, lon: place.lon + side * Math.min(Math.sqrt(place.area) * 180 / Math.PI * 0.18, 4) / Math.max(Math.cos(place.lat * Math.PI / 180), 0.3) } : null;
    return { name: names.of(code) ?? code, center: at(0), west: at(-1), east: at(1) };
  };
}
