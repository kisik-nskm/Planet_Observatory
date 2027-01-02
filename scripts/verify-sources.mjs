// 15の提供元に1回ずつ接続し、画面と同じ読み取り処理（src/）で読めるかと、データの新しさを調べる。
// 使い方： npm run check:sources
//
// Cloudflare Radar は API トークンが要るため、ここでは調べない。
// 提供元に負担をかけないため、定期実行しない。人の名前や IP アドレスは出力しない。

import { randomUUID } from 'node:crypto';
import { AIS_URL, ROAD_URL, SENSORS_URL, TRAINS_URL, VELO_URL, WALKS_URL, parseRoad, parseShips, parseTrains, parseVelo, parseWalk } from '../src/feeds/areas.ts';
import { parseAurora } from '../src/feeds/aurora.ts';
import { buoySet, parseFixes } from '../src/feeds/buoy.ts';
import { changesetUrl, parseChangesets, parseSequence } from '../src/feeds/osm.ts';
import { parseQuakes } from '../src/feeds/quake.ts';
import { papersUrl, parsePapers, uniquePapers } from '../src/feeds/papers.ts';
import { FAR, RADIO_QUERY, parseRadio } from '../src/feeds/radio.ts';
import { parseCsv, satelliteItem } from '../src/feeds/satellite.ts';
import { parseSignals } from '../src/feeds/signal.ts';
import { sondeItem } from '../src/feeds/sonde.ts';
import { SPACE_PATHS, parseSpace, xrayGrade } from '../src/feeds/space.ts';
import { DETECTIONS_URL, FEEDS_URL, parseMics } from '../src/feeds/orca.ts';
import { lookupUrl, parseEdit, parsePlaces } from '../src/feeds/wiki.ts';
import { gather } from '../src/fires.ts';
import { gkgUrl, parseGkg } from '../src/gdelt.ts';
import { MqttConnection } from '../src/mqtt.ts';
import { locate } from '../src/orbit.ts';
import { extractAac, latestUrl, pieceUrl } from '../src/sound.ts';
import { gunzip, unzipSingle } from '../src/unpack.ts';
import worker, { BUOY_URLS } from '../worker/index.ts';

const HEADERS = { 'User-Agent': 'source-check/1.0', Origin: 'https://app.example.workers.dev' }; // 架空の配信元
const LISTEN = 15_000;

const received = [];
async function get(url, direct = true) {
  const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(60_000) });
  const body = await response.arrayBuffer();
  received.push(`${response.status} ${body.byteLength.toLocaleString('ja-JP')}バイト ${new URL(response.url).host}`);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  if (direct && !['*', HEADERS.Origin].includes(response.headers.get('access-control-allow-origin'))) throw new Error(`ブラウザーから読めない（CORS）： ${url}`);
  return body;
}
const text = async (url) => new TextDecoder().decode(await get(url));
const json = async (url) => JSON.parse(await text(url));
const minutesAgo = (times) => `${Math.max(Math.round((Date.now() - times.reduce((a, b) => Math.max(a, b), 0)) / 60_000), 0)}分前`;
const check = (condition, message) => { if (!condition) throw new Error(message); };

async function sondehub() {
  const frames = Object.values(await json('https://api.v2.sondehub.org/sondes?last=1200'));
  const items = frames.map(sondeItem).filter(Boolean);
  const url = (await text('https://api.v2.sondehub.org/sondes/websocket')).trim().replace(/^"|"$/g, '');
  const { promise, resolve, reject } = Promise.withResolvers();
  const messages = [];
  const chosen = items.toSorted((a, b) => b.at - a.at)[0];
  const topics = ['sondes-new/#', ...(chosen ? [`sondes/${chosen.id}`] : [])];
  const controller = new AbortController();
  const connection = new MqttConnection(url, `source-check-${randomUUID()}`, topics, controller.signal, resolve, (_, body) => messages.push(body));
  connection.closed.catch(reject);
  await promise;
  await new Promise((done) => setTimeout(done, LISTEN));
  controller.abort();
  return { 風船: frames.length, 読めた数: items.length, 新しさ: items.length > 0 ? minutesAgo(items.map(({ at }) => at)) : 'なし', 選んだ1機の受信: `${messages.length}回（15秒）` };
}

async function usgs() {
  const feed = await json('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson');
  return { 配信された数: feed.features.length, 読めた地震: parseQuakes(feed).length, 新しさ: minutesAgo([feed.metadata.generated]) };
}

async function noaa() {
  const { grid, observed, forecast } = parseAurora(await json('https://services.swpc.noaa.gov/json/ovation_aurora_latest.json'), Date.now());
  const strongest = grid.reduce((a, b) => Math.max(a, b), 0);
  check(strongest > 0, 'オーロラの値がすべて0');
  return { 最大の値: strongest, 観測: new Date(observed).toISOString(), 予測: new Date(forecast).toISOString() };
}

async function gdelt() {
  const url = gkgUrl(await text('https://data.gdeltproject.org/gdeltv2/lastupdate.txt'));
  const articles = parseGkg(await unzipSingle(await get(url)));
  check(articles.length > 0, '記事を読めない');
  return { 記事: articles.length, 座標のある記事: articles.filter(({ lat }) => lat !== null).length, 新しさ: minutesAgo(articles.map(({ at }) => at)) };
}

async function wikimedia() {
  const edits = [];
  let events = 0;
  let rest = '';
  const response = await fetch('https://stream.wikimedia.org/v2/stream/recentchange', { headers: { ...HEADERS, Accept: 'text/event-stream' } });
  check(response.ok, `${response.status} stream.wikimedia.org`);
  const end = Date.now() + LISTEN;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    for (const line of lines.filter((each) => each.startsWith('data: '))) {
      events += 1;
      const edit = parseEdit(JSON.parse(line.slice(6)));
      if (edit && !edit.bot) edits.push(edit);
    }
    if (Date.now() > end) break; // 読むのをやめると、接続も閉じる
  }
  const [[lang, list]] = Object.entries(Object.groupBy(edits, (edit) => edit.lang)).sort((a, b) => b[1].length - a[1].length);
  const places = parsePlaces(await json(lookupUrl(lang, [...new Set(list.map(({ title }) => title))].slice(0, 50))));
  return { 受信: `${events}回（15秒）`, 'Bot を除く記事の編集': edits.length, 座標の照会: `${lang} ${places.size}記事のうち ${[...places.values()].filter(Boolean).length}記事に座標` };
}

async function osm() {
  const sequence = parseSequence(await text('https://planet.openstreetmap.org/replication/changesets/state.yaml'));
  const changesets = parseChangesets(await gunzip(await get(changesetUrl(sequence))));
  check(changesets.length > 0, '編集を読めない');
  return { sequence, 範囲のある編集: changesets.length, 新しさ: minutesAgo(changesets.map(({ at }) => at)) };
}

async function space() {
  const host = 'https://services.swpc.noaa.gov';
  const { speed, xray, kpNow, flares } = parseSpace(...await Promise.all(SPACE_PATHS.map((path) => json(host + path))));
  check(speed.length > 0 && xray.length > 0 && kpNow.length > 0, '太陽風、X線、Kp のどれかを読めない');
  return { 太陽風: `${speed.at(-1).value}km/秒`, X線: xrayGrade(xray.at(-1).value), Kp: kpNow.at(-1).value, フレア: flares.length, 新しさ: minutesAgo(xray.map(({ at }) => at)) };
}

/** 画面が使う種類は、2時間に1回しか取得できない（CelesTrak の規約）。画面の取得と重ならないように、ISS だけを取得する。 */
async function celestrak() {
  const [row] = parseCsv(await text('https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=csv'));
  const { orbit, at } = satelliteItem(row, 'station', 'stations', () => null);
  const { km, speed } = locate(orbit.rec, Date.now());
  return { ISS: `高度${Math.round(km)}km、毎秒${speed.toFixed(1)}km`, 軌道データの新しさ: minutesAgo([at]) };
}

async function wspr() {
  const { data } = await json(`https://db1.wspr.live/?query=${encodeURIComponent(RADIO_QUERY)}`);
  const { items } = parseRadio(data, () => null);
  check(items.length > 0 && items.every(({ path }) => path.km >= FAR), '電波の記録を読めない');
  return { 電波: items.length, 新しさ: minutesAgo(items.map(({ at }) => at)) };
}

async function orcasound() {
  const [feeds, detections] = await Promise.all([json(FEEDS_URL), json(DETECTIONS_URL)]);
  const items = parseMics(feeds.data, detections.data, Date.now());
  check(items.length > 0, '水中マイクの一覧を読めない');
  let sound = 'なし';
  for (const { id } of items) {
    try {
      const playlist = Number(await text(latestUrl(id)));
      const frames = extractAac(new Uint8Array(await get(pieceUrl(id, playlist, Math.floor((Date.now() / 1000 - playlist) / 10) - 6))));
      sound = `${id}（${frames.length}フレーム）`;
      break;
    } catch { /* 止まっている地点は飛ばす */ }
  }
  return { 地点: items.length, '24時間の報告': items.reduce((sum, { mic }) => sum + mic.total, 0), 読めた音: sound };
}

/** 画面では Worker が代わりに取得するので、CORS は調べない。提供元の案内に合わせて、1つずつ問い合わせる。 */
async function osmc() {
  const fixes = [];
  for (const url of BUOY_URLS) fixes.push(...parseFixes(new TextDecoder().decode(await get(url, false))));
  const { items, tally } = buoySet(fixes, Date.now());
  check(items.length > 0, '漂流ブイを読めない');
  return { ブイ: items.length, 水温あり: items.filter(({ title }) => title.endsWith('℃')).length, 点にしていないブイ: tally.rows.map(([, count]) => count).join('と'), 新しさ: minutesAgo(items.map(({ at }) => at)) };
}

async function crossref() {
  const papers = uniquePapers(parsePapers(await json(papersUrl(Date.now()))));
  const known = papers.filter(({ countries }) => countries.length > 0);
  check(known.length > 0, '国の分かる論文を読めない');
  return { 論文: papers.length, 国の分かる論文: known.length, 国の数: new Set(known.flatMap(({ countries }) => countries)).size, 新しさ: minutesAgo(papers.map(({ at }) => at)) };
}

/** ブラウザーから直接は読めないため、Worker のプログラムを通して調べる。 */
async function firms() {
  const files = await Promise.all(['noaa20', 'noaa21'].map(async (name) => {
    const response = await worker.fetch(new Request(`https://app.example.workers.dev/api/firms/${name}`), { RADAR_TOKEN: '' });
    const file = await response.text();
    received.push(`${response.status} ${file.length.toLocaleString('ja-JP')}バイト firms.modaps.eosdis.nasa.gov`);
    check(response.ok, `${response.status} ${name}`);
    return file;
  }));
  const cells = gather(files, Date.now() - 24 * 3_600_000);
  check(cells.length > 0, '24時間以内の検出を読めない');
  return { 場所: cells.length, 検出: cells.reduce((sum, { count }) => sum + count, 0), 新しさ: minutesAgo(cells.map(({ last }) => last)) };
}

/** ブラウザーから直接は読めないため、Worker のプログラムを通して、直前の30分に終わった受信を調べる。 */
async function satnogs() {
  const response = await worker.fetch(new Request('https://app.example.workers.dev/api/satnogs/1'), { RADAR_TOKEN: '' });
  const body = await response.text();
  received.push(`${response.status} ${body.length.toLocaleString('ja-JP')}バイト（まとめた後） network.satnogs.org`);
  check(response.ok, `${response.status} satnogs`);
  const items = parseSignals(JSON.parse(body).receptions, () => null);
  check(items.length > 0, '受信の記録を読めない');
  return { 受信: items.length, 衛星の位置あり: items.filter(({ above }) => above).length, 画像あり: items.filter(({ picture }) => picture).length, 新しさ: minutesAgo(items.map(({ at }) => at)) };
}

async function paris() {
  const { items, observed } = parseVelo(await json(VELO_URL), Date.now());
  check(items.length > 0, '貸し出し場所を読めない');
  return { 貸し出し場所: items.length, 新しさ: minutesAgo([observed]) };
}

async function digitraffic() {
  const [locations, vessels, rows, works] = await Promise.all([`${AIS_URL}/locations?from=${Date.now() - 30 * 60_000}`, `${AIS_URL}/vessels`, TRAINS_URL, ROAD_URL].map(json));
  const ships = parseShips(locations, new Map(vessels.map(({ mmsi, shipType }) => [mmsi, shipType])), () => 0, Date.now()).items;
  const trains = parseTrains(rows, Date.now()).items;
  check(ships.length > 0 && trains.length > 0, '船か列車を読めない');
  check(Array.isArray(works.features), '道路の作業を読めない');
  return { 船: ships.length, 列車: trains.length, 道路の作業: parseRoad(works, Date.now()).items.length, 新しさ: minutesAgo([...ships, ...trains].map(({ at }) => at)) };
}

async function melbourne() {
  const { items, observed } = parseWalk(...await Promise.all([SENSORS_URL, WALKS_URL].map(json)), Date.now());
  check(items.length > 0, '歩行者のセンサーを読めない');
  return { センサー: items.length, 新しさ: minutesAgo([observed]) };
}

const sources = { sondehub, usgs, noaa, space, celestrak, wspr, orcasound, osmc, gdelt, wikimedia, osm, crossref, firms, satnogs, paris, digitraffic, melbourne };
const results = await Promise.allSettled(Object.values(sources).map((run) => run()));
Object.keys(sources).forEach((name, index) => {
  const { status, value, reason } = results[index];
  console.log(`${status === 'fulfilled' ? '正常' : '失敗'}： ${name}`, value ?? reason.message);
});
console.log(`\n応答\n${received.sort().join('\n')}`);
process.exit(results.every(({ status }) => status === 'fulfilled') ? 0 : 1);
