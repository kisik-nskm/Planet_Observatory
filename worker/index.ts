import { SLICE, SLICES, nextPage, readReceptions, satnogsUrl } from './satnogs.ts';

/** Workers KV。どこで動いた Worker からも読める。 */
interface Store {
  getWithMetadata(key: string): Promise<{ value: string | null; metadata: unknown }>;
  put(key: string, value: string, options: { expirationTtl: number; metadata: { until: number } }): Promise<void>;
}
interface Env { RADAR_TOKEN: string; KEPT?: Store }
interface Context { waitUntil(promise: Promise<unknown>): void }
/** urls は順に1つずつ、または同時に取得する。next は、応答に続きのページがあれば、そのアドレスを返す。key は、残した値を見分ける名前（無いときは要求のパス）。shared は、残した値をほかの場所で動いた Worker とも共有する。read は、応答を画面へ渡す文字にする。 */
interface Route { urls: string[]; token?: boolean; inTurn?: boolean; next?: (response: Response) => string | null; key?: string; shared?: boolean; keep: number; type: string; read: (responses: Response[]) => Promise<string> }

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

const radar = (paths: string[], keep: number, read: (...results: any[]) => object): Route => ({
  urls: paths.map((path) => RADAR + path), token: true, keep, type: 'application/json',
  read: async (responses) => JSON.stringify(read(...await Promise.all(responses.map(async (response) => (await response.json() as any).result)))),
});

const COLUMNS = 'platform_code,time,latitude,longitude,sst';
const OSMC = `https://osmc.noaa.gov/erddap/tabledap/OSMC_flattened.csv?${COLUMNS}`;
const KINDS = ['DRIFTING BUOYS', 'DRIFTING BUOYS (GENERIC)'];
/** 条件の値は、必ず文字列として渡す。 */
const is = (column: string, value: string): string => `&${column}=${encodeURIComponent(`"${value}"`)}`;
const order = (rule: string): string => `&${rule.replaceAll('"', '%22')}`;
/**
 * NOAA の漂流ブイの CSV。無料プランの処理時間（1回10ミリ秒）に収めるため、列の名前だけを調べて、中身は読まずに渡す。
 * 提供元の案内に合わせて、同時に1つだけ問い合わせる。
 * Cloudflare は text/csv を圧縮しないので、text/plain で渡す。
 */
const buoys = (urls: string[]): Route => ({
  urls, inTurn: true, keep: 20 * MINUTE, type: 'text/plain',
  read: async (responses) => {
    const parts = await Promise.all(responses.map((response) => response.text()));
    if (parts.some((part) => !part.startsWith(`${COLUMNS}\n`))) throw new Error('漂流ブイの表の形式が違います');
    return parts.join('\n');
  },
});

/** scripts/verify-sources.mjs も、同じ問い合わせを使う。 */
export const BUOY_URLS = KINDS.flatMap((kind) => [
  OSMC + is('platform_type', kind) + '&time%3E=now-24hours' + order('orderByMax("platform_code,time")'),
  OSMC + is('platform_type', kind) + '&time%3E=now-72hours' + order('orderByClosest("platform_code,time/6hours")'),
]);

const ROUTES: Record<string, Route> = {
  '/api/radar/traffic': radar(['/netflows/top/locations?limit=200&dateRange=1d&format=json'], 20 * MINUTE, readTraffic),
  '/api/radar/drops': radar(['/traffic_anomalies?limit=500&dateRange=28d&format=json', '/annotations/outages?limit=200&dateRange=28d&format=json'], 5 * MINUTE, readDrops),
  // 種別ごとに、最新の観測と、3日間の約6時間ごとの観測。
  '/api/buoys': buoys(BUOY_URLS),
};
/** 1つの区切りで続けて取得するページの数の上限。1ページは25件で、ふだんは1〜2ページ。 */
const PAGES = 6;
/** SatNOGS の受信の記録。30分ごとの区切りで、0 がいまを含む区切り、1 がその1つ前。 */
function satnogs(back: number): Route {
  const url = satnogsUrl(Date.now() - back * SLICE);
  return {
    urls: [url], next: (response) => nextPage(response.headers.get('link')), key: url, shared: true, keep: 20 * MINUTE, type: 'application/json',
    read: async (responses) => {
      if (nextPage(responses.at(-1)!.headers.get('link'))) throw new Error('受信の記録が多すぎます');
      return JSON.stringify(readReceptions(await Promise.all(responses.map((response) => response.json() as Promise<any[]>))));
    },
  };
}
/** 選んだブイの、30日間の約6時間ごとの観測。番号は数字だけを受け付ける。 */
function routeOf(pathname: string): Route | undefined {
  if (Object.hasOwn(ROUTES, pathname)) return ROUTES[pathname];
  const back = /^\/api\/satnogs\/(\d)$/.exec(pathname)?.[1];
  if (back !== undefined) return Number(back) < SLICES ? satnogs(Number(back)) : undefined;
  const id = /^\/api\/buoys\/(\d{5,7})$/.exec(pathname)?.[1];
  return id === undefined ? undefined : buoys([OSMC + is('platform_code', id) + `&platform_type=~${encodeURIComponent('"DRIFTING BUOYS.*"')}` + '&time%3E=now-30days' + order('orderByClosest("platform_code,time/6hours")')]);
}
async function ask(route: Route, token: string): Promise<Response[]> {
  const get = (url: string): Promise<Response> => fetch(url, { headers: route.token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(20_000) });
  if (!route.inTurn && !route.next) return Promise.all(route.urls.map(get));
  const responses: Response[] = [];
  const urls = [...route.urls];
  for (let url = urls.shift(); url !== undefined; url = urls.shift()) {
    const response = await get(url);
    responses.push(response);
    if (!response.ok) break;
    const more = route.next?.(response);
    if (more && responses.length < PAGES) urls.push(more);
  }
  return responses;
}
/** 取得した値を少しの間残し、見る人が増えても提供元への要求を増やさない。 */
const kept = new Map<string, { until: number; body: string }>();
function keep(name: string, until: number, body: string): void {
  for (const [key, each] of kept) if (each.until <= Date.now()) kept.delete(key);
  kept.set(name, { until, body });
}
const fault = (name: string, error: unknown): void => console.error(name, error instanceof Error ? error.message : '失敗');
/** メモリーの値は、別に動いた Worker からは見えない。共有する値は、画面へ渡す文字だけを KV にも残す。KV を使えないときは、提供元から取得する。 */
async function recall(store: Store, name: string): Promise<string | null> {
  try {
    const { value, metadata } = await store.getWithMetadata(name);
    const until = (metadata as { until?: number } | null)?.until ?? 0;
    if (value === null || until <= Date.now()) return null;
    keep(name, until, value);
    return value;
  } catch (error) {
    fault('KV の読み取り', error);
    return null;
  }
}

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', 'Content-Security-Policy': "default-src 'none'" };
const reply = (body: string, status: number, type = 'application/json', more: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { ...HEADERS, 'Content-Type': `${type}; charset=utf-8`, ...more } });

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
    if (response.status === 429) return reply('{}', 429, undefined, { 'Retry-After': response.headers.get('retry-after') ?? '300' });
    if (!response.ok) throw new Error(`FIRMS が ${response.status} を返しました`);
    // text/csv は Cloudflare が自動で圧縮する種類に入っていないため、text/plain で返す。
    return new Response(response.body, { headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
  } catch (error) {
    fault(pathname, error);
    return reply('{}', 502);
  }
}

export default {
  /** 静的ファイルに無いアドレスだけが、ここへ来る。 */
  async fetch(incoming: Request, env: Env, context?: Context): Promise<Response> {
    const { pathname } = new URL(incoming.url);
    const route = routeOf(pathname);
    const fires = Object.hasOwn(FIRMS, pathname);
    if (!route && !fires) return new Response(null, { status: 404, headers: HEADERS });
    if (incoming.method !== 'GET') return reply('{}', 405, undefined, { Allow: 'GET' });
    if (!route) return passFires(pathname);
    const name = route.key ?? pathname;
    const saved = kept.get(name);
    if (saved && Date.now() < saved.until) return reply(saved.body, 200, route.type);
    const store = route.shared ? env.KEPT : undefined;
    const shared = store ? await recall(store, name) : null;
    if (shared !== null) return reply(shared, 200, route.type);
    try {
      const responses = await ask(route, env.RADAR_TOKEN);
      const busy = responses.find(({ status }) => status === 429);
      if (busy) return reply('{}', 429, undefined, { 'Retry-After': busy.headers.get('retry-after') ?? '300' });
      const failed = responses.find(({ ok }) => !ok);
      if (failed) throw new Error(`提供元が ${failed.status} を返しました`);
      const body = await route.read(responses);
      const until = Date.now() + route.keep;
      keep(name, until, body);
      if (store) context?.waitUntil(store.put(name, body, { expirationTtl: route.keep / 1000, metadata: { until } }).catch((error) => fault('KV への書き込み', error)));
      return reply(body, 200, route.type);
    } catch (error) {
      fault(pathname, error);
      return reply('{}', 502);
    }
  },
};
