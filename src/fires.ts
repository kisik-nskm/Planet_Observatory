/** 緯度経度1度の升目にまとめた検出。lat と lon は検出した場所の平均、power は熱の強さの最大（MW）。 */
export interface Cell { id: string; lat: number; lon: number; count: number; power: number; first: number; last: number }

/** FIRMS の CSV を読み、from より後の検出を升目ごとにまとめる。信頼度が low の検出は除く。 */
export function gather(files: string[], from: number): Cell[] {
  const cells = new Map<string, Cell>();
  for (const file of files) {
    const [head, ...rows] = file.trim().split(/\r?\n/);
    const names = head.split(',');
    const [LAT, LON, DAY, TIME, TRUST, POWER] = ['latitude', 'longitude', 'acq_date', 'acq_time', 'confidence', 'frp'].map((name) => {
      const at = names.indexOf(name);
      if (at < 0) throw new Error(`FIRMS の列 ${name} がありません`);
      return at;
    });
    const days = new Map<string, number>();
    for (const row of rows) {
      const parts = row.split(',');
      if (parts[TRUST] === 'low') continue;
      const [lat, lon, power, clock] = [Number(parts[LAT]), Number(parts[LON]), Number(parts[POWER]), Number(parts[TIME])];
      let day = days.get(parts[DAY]);
      if (day === undefined) days.set(parts[DAY], day = Date.parse(`${parts[DAY]}T00:00:00Z`));
      const at = day + (Math.floor(clock / 100) * 60 + clock % 100) * 60_000;
      if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || !(at > from)) continue;
      const id = `${Math.floor(lat)},${Math.floor(lon)}`;
      const cell = cells.get(id);
      if (!cell) { cells.set(id, { id, lat, lon, count: 1, power: power || 0, first: at, last: at }); continue; }
      cell.count += 1;
      cell.lat += (lat - cell.lat) / cell.count;
      cell.lon += (lon - cell.lon) / cell.count;
      cell.power = Math.max(cell.power, power || 0);
      cell.first = Math.min(cell.first, at);
      cell.last = Math.max(cell.last, at);
    }
  }
  return [...cells.values()].sort((a, b) => b.count - a.count);
}
