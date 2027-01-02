import { AREA_LAYERS } from './areas.ts';
import type { Mic } from './feeds/orca.ts';
import type { Orbit } from './feeds/satellite.ts';
import type { SpaceWeather } from './feeds/space.ts';
import type { Article } from './news.ts';

export type Mode = 'earth' | 'humanity';
/** 地球儀の点の形。色だけに頼らず、レイヤーを見分けるため。 */
export type Shape = 'orb' | 'ring' | 'diamond' | 'target' | 'square' | 'speck' | 'arc' | 'triangle' | 'plus' | 'drift' | 'dish' | 'disc' | 'block';
export type LayerId = 'sonde' | 'quake' | 'aurora' | 'space' | 'satellite' | 'radio' | 'signal' | 'orca' | 'buoy' | 'fire' | 'news' | 'wiki' | 'osm' | 'paper' | 'traffic' | 'drop' | 'velo' | 'ship' | 'train' | 'road' | 'walk';

/** レイヤーの取得の状態。late は更新間隔の2倍を過ぎたもの。 */
export type Phase = 'loading' | 'ok' | 'late' | 'error';

export interface Link {
  text: string;
  url: string;
  note?: string;
}

/** 吹き出し1つ分。counts は棒グラフにする論調ごとの件数。 */
export interface Comment {
  /** 同じ記事を見分ける値。無いときは text を使う。 */
  id?: string;
  kicker: string;
  text: string;
  color?: string;
  /** text の前に出す点の色。報道の見出しの論調に使う。 */
  tone?: string;
  counts?: number[];
}

export interface Spot { lat: number; lon: number }

/** 選んだ漂流ブイの、30日間の動き。days は、実際に記録のある日数。 */
export interface Month {
  id: string;
  phase: 'loading' | 'ok' | 'error';
  /** 通った位置。古い順。 */
  trail: Spot[];
  km: number;
  days: number;
}

/** 地球儀の点、または一覧の1行。場所が分からないものは lat と lon が null。 */
export interface Item {
  layer: LayerId;
  id: string;
  title: string;
  summary: string;
  lat: number | null;
  lon: number | null;
  /** 観測・登録の時刻（ミリ秒） */
  at: number;
  timeLabel: string;
  color: string;
  /** 点の半径（度） */
  radius: number;
  /** 画面での半径の最小（ピクセル）。無いときは、形ごとの値を使う。 */
  least?: number;
  /** 地域のレイヤーの一覧に並べる順。大きいほど上。これがある点は、重なっていてもずらさない。 */
  weight?: number;
  altitudeKm?: number;
  depthKm?: number;
  magnitude?: number;
  /** 1つの点にまとめた報道の件数 */
  reports?: number;
  /** 地球儀の点から浮かび上がる文。小さい字の kicker と、本文の text。 */
  comments?: Comment[];
  /** 点の円の中の色の割合。報道の論調の内訳に使う。 */
  shares?: { color: string; count: number }[];
  /** 人工衛星の軌道。位置は表示する時刻から計算する。 */
  orbit?: Orbit;
  /** 電波の送信地点と受信地点 */
  path?: { from: { lat: number; lon: number }; to: { lat: number; lon: number }; km: number };
  /** 地球儀で1つの点にまとめるものを見分ける値。無いときは id を使う。 */
  point?: string;
  /** 受信局から最も高く見えたときの、衛星の位置 */
  above?: { lat: number; lon: number; km: number };
  /** 押したときだけ出す、電波の記録の画像のアドレス */
  picture?: string;
  /** 水中マイク */
  mic?: Mic;
  /** 漂流ブイが3日間に通った位置。古い順。 */
  trail?: Spot[];
  facts: [string, string][];
  links: Link[];
  note?: string;
}

export interface Aurora {
  /** 経度 0〜359 × 緯度 -90〜90 の予測強度 */
  grid: Uint8Array;
  observed: number;
  forecast: number;
  receivedAt: number;
}

/** 1回に受信した一覧。時間軸で過去を表示するときに使う。 */
export interface LayerSet {
  receivedAt: number;
  items: Item[];
  /** 一覧が何のうちの何件かの説明 */
  scope?: string;
  /** いちばん新しい観測の時刻。受信の時刻より大きく遅れるものに使う。 */
  observed?: number;
  /** 一覧の上に出す合計。名前、値、単位。 */
  numbers?: [string, string, string][];
  tally?: LayerState['tally'];
}

export interface LayerState {
  phase: Phase;
  /** 最後に取得できた時刻（ミリ秒） */
  receivedAt: number | null;
  /** 画面を開いてから、初めて取得できた時刻（ミリ秒） */
  since: number | null;
  live: boolean;
  /** 取得の途中か、提供元が指定した時間を待っている。「再試行」を受け付けない。 */
  waiting: boolean;
  /** 提供元の規約で、次に取得してよい時刻（ミリ秒） */
  retryAt?: number;
  items: Item[];
  /** 続けて受信した風船の、これまでの位置。古い順。 */
  tracks?: Map<string, Item[]>;
  /** 受信したオーロラ予測。古い順。 */
  auroras?: Aurora[];
  /** 報道の記事。items の代わりに使う。 */
  articles?: Article[];
  space?: SpaceWeather;
  /** 受信した電波の記録。古い順。 */
  sets?: { receivedAt: number; items: Item[] }[];
  /** 選んだ漂流ブイの、30日間の動き */
  month?: Month;
  /** 1回の受信ごとに入れ替わる一覧。古い順。 */
  pages?: LayerSet[];
  /** 点にできないものの件数。見出しと、名前ごとの件数。 */
  tally?: { title: string; rows: [string, number][] };
}

export interface LayerInfo {
  id: LayerId;
  mode: Mode;
  name: string;
  shape: Shape;
  /** タブと吹き出しに出す短い名前 */
  tab: string;
  kind: '観測値' | '予測値' | '計算値' | '機械分類' | '編集の記録' | '登録の記録' | '集計値' | '自動検出';
  source: string;
  sourceUrl: string;
  license: string;
  licenseUrl: string;
  intervalText: string;
  about: string;
  /** 通信量が多いレイヤーの説明。OFF のときも出す。 */
  traffic?: string;
  unit: string;
}

export const LAYERS: LayerInfo[] = [
  {
    id: 'sonde', mode: 'earth', name: '気象観測用風船', shape: 'orb', tab: '風船', kind: '観測値', unit: '機',
    source: 'SondeHub', sourceUrl: 'https://sondehub.org/',
    license: 'CC BY-SA 2.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.0/',
    intervalText: '開いたときに1回、選んだ風船は続けて受信',
    about: '高さは20倍で表示。値は校正されていないことがあります。',
  },
  {
    id: 'quake', mode: 'earth', name: '地震', shape: 'target', tab: '地震', kind: '観測値', unit: '件',
    source: 'USGS', sourceUrl: 'https://earthquake.usgs.gov/earthquakes/feed/',
    license: '米国政府の公開データ', licenseUrl: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php',
    intervalText: '1分ごと',
    about: '過去1時間。円の大きさはマグニチュード、色は震源の深さ。',
  },
  {
    id: 'aurora', mode: 'earth', name: 'オーロラ予測', shape: 'orb', tab: 'オーロラ', kind: '予測値', unit: '',
    source: 'NOAA SWPC', sourceUrl: 'https://www.swpc.noaa.gov/products/aurora-30-minute-forecast',
    license: 'パブリックドメイン', licenseUrl: 'https://www.weather.gov/disclaimer',
    intervalText: '5分ごと',
    about: '予測の強さです。実際に見えているオーロラではありません。明るさの変化は目立たせるための演出で、予測の強さは変わりません。',
  },
  {
    id: 'space', mode: 'earth', name: '太陽風・地磁気・フレア', shape: 'arc', tab: '太陽風', kind: '観測値', unit: '',
    source: 'NOAA SWPC', sourceUrl: 'https://www.swpc.noaa.gov/products/real-time-solar-wind',
    license: 'パブリックドメイン', licenseUrl: 'https://www.weather.gov/disclaimer',
    intervalText: '5分ごと',
    about: '地球の周りの光の筋は、太陽風の流れを示す模式図です。筋の速さと数は、観測した速さと密度に合わせています。',
  },
  {
    id: 'satellite', mode: 'earth', name: '人工衛星とデブリ', shape: 'square', tab: '衛星', kind: '計算値', unit: '機',
    source: 'CelesTrak', sourceUrl: 'https://celestrak.org/',
    license: '出典を示して利用', licenseUrl: 'https://celestrak.org/usage-policy.php',
    intervalText: '2時間ごと（位置は手元で計算）',
    about: '軌道のデータから計算した位置です。遠い軌道ほど高さを縮めて表示しています。',
  },
  {
    id: 'radio', mode: 'earth', name: '微弱な短波の電波', shape: 'arc', tab: '電波', kind: '観測値', unit: '本',
    source: 'WSPR Live', sourceUrl: 'https://wspr.live/',
    license: '非商用で、誰でも無料で見られること', licenseUrl: 'https://wspr.live/',
    intervalText: '10分ごと',
    about: '3,000km 以上届いた電波を、周波数ごとに20本まで無作為に選んでいます。弧は最短の経路で、実際に通った経路ではありません。',
  },
  {
    id: 'signal', mode: 'earth', name: '人工衛星からの電波の受信', shape: 'dish', tab: '衛星の電波', kind: '観測値', unit: '件',
    source: 'SatNOGS', sourceUrl: 'https://network.satnogs.org/',
    license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    intervalText: '30分ごと',
    about: '世界の有志の受信局が、上空を通る人工衛星から受信した電波の記録です。SatNOGS が受信できたと判定したものだけを出しています。受信局の位置は約100km 単位に丸めています。衛星の位置は計算値です。受信局は欧州に多く、点の無い所に電波が届いていないわけではありません。',
  },
  {
    id: 'orca', mode: 'earth', name: 'シャチの声', shape: 'ring', tab: 'シャチ', kind: '観測値', unit: 'か所',
    source: 'Orcasound', sourceUrl: 'https://www.orcasound.net/',
    license: 'CC BY-NC-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    intervalText: '10分ごと（音は再生中だけ）',
    about: '米国ワシントン州の海の水中マイクです。点を選ぶと音を聞けます。ふだんは波と船の音で、鳴き声はまれです。',
    traffic: '通信量は、再生中だけ1時間に約64MB。',
  },
  {
    id: 'buoy', mode: 'earth', name: '漂流ブイ', shape: 'drift', tab: 'ブイ', kind: '観測値', unit: '台',
    source: 'NOAA OSMC', sourceUrl: 'https://osmc.noaa.gov/erddap/info/OSMC_flattened/index.html',
    license: 'CC0 1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    intervalText: '30分ごと',
    about: '海面を漂う観測ブイの、実測の位置と水温です。線はブイが通った位置を結んだもので、海流そのものの観測値ではありません。ブイは海の流れのほか、風や波でも動きます。多くは数時間前の観測です。',
  },
  {
    id: 'fire', mode: 'earth', name: '火災など地表の強い熱', shape: 'triangle', tab: '強い熱', kind: '自動検出', unit: 'か所',
    source: 'NASA FIRMS', sourceUrl: 'https://firms.modaps.eosdis.nasa.gov/',
    license: '自由に利用可（出典と免責事項を示す）', licenseUrl: 'https://www.earthdata.nasa.gov/data/projects/lance/disclaimer',
    intervalText: '30分ごと',
    about: '過去24時間に、人工衛星 NOAA-20 と NOAA-21 が地表の強い熱を自動で検出した場所です。火災とは限りません。火山、工場、ガスを燃やす炎なども含みます。観測から表示まで約3時間かかり、雲の下の熱は検出できません。防災には使えません。',
    traffic: '通信量は1時間に約3MB。',
  },
  {
    id: 'news', mode: 'humanity', name: '世界の報道', shape: 'ring', tab: '報道', kind: '機械分類', unit: '件',
    source: 'GDELT', sourceUrl: 'https://www.gdeltproject.org/',
    license: '出典を示せば自由に利用可', licenseUrl: 'https://www.gdeltproject.org/about.html',
    intervalText: '15分ごと',
    about: '英語の記事の見出しです。円の色の割合が、場所ごとの論調の内訳です。論調とキーワードは機械の読み取りで、誤りを含むことがあります。',
  },
  {
    id: 'wiki', mode: 'humanity', name: 'Wikipedia の編集', shape: 'orb', tab: 'Wikipedia', kind: '編集の記録', unit: '件',
    source: 'Wikimedia', sourceUrl: 'https://stream.wikimedia.org/',
    license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    intervalText: '続けて受信',
    about: '直近10分。記事が扱う場所に表示。編集した人の場所ではありません。',
    traffic: '通信量は1時間に約270MB。',
  },
  {
    id: 'osm', mode: 'humanity', name: 'OpenStreetMap の編集', shape: 'diamond', tab: 'OpenStreetMap', kind: '編集の記録', unit: '件',
    source: 'OpenStreetMap', sourceUrl: 'https://www.openstreetmap.org/copyright',
    license: 'ODbL 1.0', licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
    intervalText: '1分ごと',
    about: '直近10分。世界中の人が共同で作る地図です。編集された範囲の中心に表示。編集した人の場所ではありません。',
  },
  {
    id: 'paper', mode: 'humanity', name: 'Crossref の新着論文', shape: 'plus', tab: '論文', kind: '登録の記録', unit: 'の国・地域',
    source: 'Crossref', sourceUrl: 'https://www.crossref.org/documentation/retrieve-metadata/rest-api/',
    license: '書誌の情報は自由に利用可', licenseUrl: 'https://www.crossref.org/documentation/retrieve-metadata/',
    intervalText: '10分ごと',
    about: '論文の登録先の Crossref に、新しく登録された200件です。同じ論文の重複は除きます。著者の所属先の国に表示します。所属先のない論文は含まないため、国ごとの研究の量を比べるものではありません。登録の時刻は、出版の時刻と違うことがあります。',
  },
  {
    id: 'traffic', mode: 'humanity', name: 'Cloudflare 経由の通信', shape: 'target', tab: '通信の割合', kind: '集計値', unit: 'の国・地域',
    source: 'Cloudflare Radar', sourceUrl: 'https://radar.cloudflare.com/',
    license: 'CC BY-NC 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/',
    intervalText: '30分ごと',
    about: '過去24時間に Cloudflare のネットワークを通った通信の、国・地域ごとの割合です。世界の通信の全体ではありません。',
  },
  {
    id: 'drop', mode: 'humanity', name: 'インターネット通信量の急減', shape: 'triangle', tab: '通信の急減', kind: '自動検出', unit: 'の国・地域',
    source: 'Cloudflare Radar', sourceUrl: 'https://radar.cloudflare.com/outage-center',
    license: 'CC BY-NC 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/',
    intervalText: '10分ごと',
    about: '過去28日間に、国や通信会社の通信量が、いつもより大きく減った記録です。Cloudflare Radar が自動で検出したもので、すべての障害ではありません。',
  },
];

/** Wikipedia と OpenStreetMap の編集を、点と一覧に出す長さ */
export const RECENT_EDITS = 10 * 60_000;

export const layerInfo = (id: LayerId): LayerInfo => (LAYERS.find((layer) => layer.id === id) ?? AREA_LAYERS.find((layer) => layer.id === id))!;

export const DEPTH_COLORS = { shallow: '#ffd166', middle: '#f0824a', deep: '#b79cf2' };
export const depthColor = (km: number): string =>
  km < 70 ? DEPTH_COLORS.shallow : km < 300 ? DEPTH_COLORS.middle : DEPTH_COLORS.deep;

/** 漂流ブイの水温の区分。below は、この温度より低いもの（℃）。 */
export const BUOY_COLORS = [
  { color: '#5b9bff', name: '5℃ 未満', below: 5 }, { color: '#3fd0c0', name: '5〜15℃', below: 15 }, { color: '#ffd54a', name: '15〜25℃', below: 25 }, { color: '#ff6b57', name: '25℃ 以上', below: Infinity },
];
export const BUOY_UNKNOWN = '#9aa7b0';
export const buoyColor = (temperature: number | null): string =>
  temperature === null ? BUOY_UNKNOWN : BUOY_COLORS.find(({ below }) => temperature < below)!.color;

export const WIKI_COLOR = '#f2e38b';
export const OSM_COLOR = '#8fe08f';
export const FIRE_COLOR = '#ff6a2b';
export const SIGNAL_COLOR = '#b9e34a';
export const PAPER_COLOR = '#c9b2ff';
export const TRAFFIC_COLOR = '#6fbdf5';
export const DROP_COLORS = { open: '#ff7d5c', ended: '#c7a49a' };
export const SONDE_COLORS = ['#5fb0d3', '#9ad3e8', '#e9f8ff'];
export const sondeColor = (km: number): string => SONDE_COLORS[km < 10 ? 0 : km < 20 ? 1 : 2];
export const SONDE_EXAGGERATION = 20;
