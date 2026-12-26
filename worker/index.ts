interface Env { RADAR_TOKEN: string }
interface Route { paths: string[]; keep: number; read: (...results: any[]) => object }

const RADAR = 'https://api.cloudflare.com/client/v4/radar';
const MINUTE = 60_000;

// Radar の応答は形が決まっていないものとして読み、形が違うときは失敗にする。
const isCode = (code: unknown): code is string => typeof code === 'string' && /^[A-Z]{2}$/.test(code);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const link = (value: unknown): string => (/^https?:\/\//.test(text(value)) && URL.canParse(text(value)) ? text(value) : '');
const time = (value: unknown): number => {
  const at = Date.parse(text(value));
  if (Number.isNaN(at)) throw new Error('時刻を読めません');
  return at;
};

/** 通信の、国・地域ごとの割合。割合以外の値が返ったときは、間違った単位で出さないように失敗にする。 */
export function readTraffic({ meta, top_0: top }: any): object {
  if (meta.normalization !== 'PERCENTAGE') throw new Error('割合ではない値です');
  const [{ startTime, endTime }] = meta.dateRange;
  const shares = top.map((row: any) => ({ code: row.clientCountryAlpha2, percent: Number(row.value) })).filter((row: any) => isCode(row.code) && Number.isFinite(row.percent));
  return { from: time(startTime), to: time(endTime), shares };
}

/** 自動で検出した通信量の急減。公表された障害と対応するものには、原因と説明を加える。画面に出す項目だけを渡す。 */
export function readDrops({ trafficAnomalies }: any, { annotations }: any): object {
  const known = new Map<string, any>(annotations.map((each: any) => [String(each.id), each]));
  return {
    drops: trafficAnomalies.map((each: any) => {
      const outage = each.outageId ? known.get(String(each.outageId)) : undefined;
      const code = each.locationDetails?.code ?? each.asnDetails?.location?.code;
      return {
        id: text(each.uuid), from: time(each.startDate), to: each.endDate ? time(each.endDate) : null, code: isCode(code) ? code : '',
        whole: each.type === 'LOCATION', service: each.type === 'ORIGIN' || outage?.outage?.outageType === 'PLATFORM', name: text(each.asnDetails?.name) || text(each.originDetails?.name),
        status: text(each.status), cause: text(outage?.outage?.outageCause), text: text(outage?.description), url: link(outage?.linkedUrl),
      };
    }),
  };
}

const ROUTES: Record<string, Route> = {
  '/api/radar/traffic': { paths: ['/netflows/top/locations?limit=200&dateRange=1d&format=json'], keep: 20 * MINUTE, read: readTraffic },
  '/api/radar/drops': { paths: ['/traffic_anomalies?limit=500&dateRange=28d&format=json', '/annotations/outages?limit=200&dateRange=28d&format=json'], keep: 5 * MINUTE, read: readDrops },
};
/** 取得した値を少しの間残し、見る人が増えても Radar への要求を増やさない。 */
const kept = new Map<string, { until: number; body: string }>();

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', 'Content-Security-Policy': "default-src 'none'" };
const reply = (body: string, status: number, more: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...more } });

/** NASA FIRMS の、直近24時間の全世界のファイル。ブラウザーから直接は読めないため、代わりに取得する。 */
const FIRMS: Record<string, string> = {
  '/api/firms/noaa20': 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Global_24h.csv',
  '/api/firms/noaa21': 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-21-viirs-c2/csv/J2_VIIRS_C2_Global_24h.csv',
};

/** 1ファイル約3MBで、読み取ると無料プランの CPU 時間を超えるため、中身に触れずに流す。 */
async function passFires(pathname: string): Promise<Response> {
  try {
    const cf = { cacheEverything: true, cacheTtlByStatus: { '200-299': 10 * 60, '300-599': 0 } };
    const response = await fetch(FIRMS[pathname], { signal: AbortSignal.timeout(50_000), cf } as RequestInit);
    if (response.status === 429) return reply('{}', 429, { 'Retry-After': response.headers.get('retry-after') ?? '300' });
    if (!response.ok) throw new Error(`FIRMS が ${response.status} を返しました`);
    // text/csv は Cloudflare が自動で圧縮する種類に入っていないため、text/plain で返す。
    return new Response(response.body, { headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
  } catch (error) {
    console.error(pathname, error instanceof Error ? error.message : '失敗');
    return reply('{}', 502);
  }
}

export default {
  /** 静的ファイルに無いアドレスだけが、ここへ来る。 */
  async fetch(incoming: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(incoming.url);
    const route = Object.hasOwn(ROUTES, pathname) ? ROUTES[pathname] : undefined;
    const fires = Object.hasOwn(FIRMS, pathname);
    if (!route && !fires) return new Response(null, { status: 404, headers: HEADERS });
    if (incoming.method !== 'GET') return reply('{}', 405, { Allow: 'GET' });
    if (!route) return passFires(pathname);
    const saved = kept.get(pathname);
    if (saved && Date.now() < saved.until) return reply(saved.body, 200);
    try {
      const responses = await Promise.all(route.paths.map((path) => fetch(RADAR + path, { headers: { Authorization: `Bearer ${env.RADAR_TOKEN}` }, signal: AbortSignal.timeout(20_000) })));
      const busy = responses.find(({ status }) => status === 429);
      if (busy) return reply('{}', 429, { 'Retry-After': busy.headers.get('retry-after') ?? '300' });
      const failed = responses.find(({ ok }) => !ok);
      if (failed) throw new Error(`Radar が ${failed.status} を返しました`);
      const body = JSON.stringify(route.read(...await Promise.all(responses.map(async (response) => (await response.json() as any).result))));
      kept.set(pathname, { until: Date.now() + route.keep, body });
      return reply(body, 200);
    } catch (error) {
      console.error(pathname, error instanceof Error ? error.message : '失敗');
      return reply('{}', 502);
    }
  },
};
