import { geoContains } from 'd3-geo';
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
