import nations from './nations.json' with { type: 'json' };

const cells = nations as Record<string, string>;

/**
 * 緯度経度の国の番号（日本は 392）。scripts/make-nations.mjs が作った、0.1度ごとの表を引く。
 * 国境から約10km 以内では、隣の国になることがある。近くに国が無いときは null。
 */
export function nation(lat: number, lon: number): string | null {
  const [south, west] = [Math.floor(lat), Math.floor(lon)];
  const cell = cells[(south + 90) * 360 + west + 180];
  if (cell === undefined) return null;
  const [ids, runs] = cell.split(':');
  if (runs === undefined) return ids;
  let left = Math.floor((lat - south) * 10) * 10 + Math.floor((lon - west) * 10);
  for (const run of runs.split(' ')) {
    const [order, count] = run.split('x').map(Number);
    left -= count;
    if (left < 0) return ids.split(',')[order];
  }
  return null;
}
