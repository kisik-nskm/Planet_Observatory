# Planet Observatory

世界で起きている自然現象と人間の活動を、3D の地球儀で観察する非商用の個人サイトです。
地震の注意喚起や予知のサービスではありません。

公開先：<https://planet-observatory.kisik-personal-lab.workers.dev>

| 観測モード | レイヤー |
|---|---|
| 自然科学編（Earth Observatory） | 気象観測用風船、地震、オーロラ予測、太陽風・地磁気・フレア、人工衛星とデブリ、微弱な短波の電波、人工衛星からの電波の受信、シャチの声、漂流ブイ、火災など地表の強い熱 |
| 社会科学編（Humanity Observatory） | 世界の報道、Wikipedia の編集、OpenStreetMap の編集、Crossref の新着論文、Cloudflare 経由の通信、インターネット通信量の急減 |
| 社会科学編の「地域のレイヤー」（1つだけ選ぶ） | パリのレンタサイクル、フィンランド周辺の船と列車、フィンランドの除雪・道路維持管理、メルボルンの歩行者 |

## しくみ

- Cloudflare Workers の静的アセット配信で、ファイルを配信します。データベースは使いません。
- データは、閲覧者のブラウザーが提供元から直接取得します。Cloudflare Radar は API トークンが要るため、漂流ブイ、NASA FIRMS、SatNOGS は提供元がブラウザーからの直接の取得を許可していないため、Worker のプログラム（`worker/index.ts`）が代わりに取得します。同じ値は、通信の割合、漂流ブイ、SatNOGS で20分、通信量の急減で5分の間、取得し直しません。漂流ブイと NASA FIRMS の表は、無料プランの処理時間（1回10ミリ秒）に収めるため、Worker では中身を読まずに渡し、ブラウザーが読み取ります。SatNOGS だけは Worker で読み取り、受信局の名前・番号・観測者・設定・細かい位置と、軌道の要素を除いてから渡します。受信局の位置は、緯度経度1度の升目の中心にします。
- 表示中の観測モードで ON になっているレイヤーだけを取得し、画面を隠すと20秒後に止めます。
- 地域のレイヤーは、選んでいる間だけ取得します。選ぶとその地域へズームし、道・川・地名の地図を重ねます。地図は、このサイトから配信するファイル（`public/map/`）を、画面とは別のスレッドで画像にして、地球儀の表面に貼ります。
- 受信した記録は、最大60分（地震は2時間）をメモリーに持ちます。画面を閉じると消えます。人工衛星の軌道のデータだけは、提供元の規約に合わせて取得を減らすため、ブラウザーの Cache API に残します。設定や閲覧の記録は保存しません。
- 失敗したときは、間隔を延ばしながら取得し直します（5秒から最大10分。429 と 503 では `Retry-After` に従います）。CelesTrak だけは自動で取得し直さず、次の更新まで（500 と 503 では15分）、画面の「再試行」も受け付けません。
- 人工衛星の位置は、軌道のデータから [satellite.js](https://github.com/shashwatak/satellite-js)（SGP4、MIT）で計算します。
- 「世界の報道」の英語の見出しは、[ブラウザー内蔵の翻訳](https://developer.chrome.com/docs/ai/translator-api)で日本語にします。訳すのは、吹き出し、選んだキーワードの一覧、選んだ点の詳細に出す見出しだけです。見出しは外部へ送りません。PC の Chrome 138以降と Edge 148以降が対応し、Android の Chrome は161から対応する予定です。Safari、Firefox、iPhone では英語のまま表示します（2026-12-26 に [MDN の互換表](https://github.com/mdn/browser-compat-data)と[開発者向けの告知](https://groups.google.com/a/chromium.org/g/blink-dev/c/0h0ewrz-Kh0)で確認）。
- シャチの声の音は、画面で押したときだけ取得し、レイヤーを OFF にするか、社会科学編へ切り替えるか、画面を隠して20秒が過ぎると止めます。

| 場所 | 内容 |
|---|---|
| `src/feeds/` | レイヤーごとの取得と読み取り |
| `worker/index.ts` | Cloudflare Radar、NOAA の漂流ブイ、NASA FIRMS、SatNOGS の取得。`/api/radar/traffic`、`/api/radar/drops`、`/api/buoys`、`/api/buoys/{ブイの番号}`、`/api/firms/noaa20`、`/api/firms/noaa21`、`/api/satnogs/0`〜`/api/satnogs/4` だけに答える |
| `worker/satnogs.ts`、`worker/nation.ts`、`worker/nations.json` | SatNOGS の記録の読み取り、衛星の位置の計算、緯度経度から国を引く表 |
| `src/fires.ts`、`src/fires.worker.ts` | NASA FIRMS のファイルの読み取りと、緯度経度1度ごとの集計。画面とは別のスレッドで動かす |
| `src/task.ts`、`src/hub.ts` | 取得の間隔、再試行、開始と停止 |
| `src/orbits.ts`、`src/orbit.ts` | CelesTrak の規約に合わせた取得と保存、軌道の計算 |
| `src/translate.ts` | 見出しの翻訳。使えるかの確認、翻訳のデータの受信、訳す順番 |
| `src/sound.ts` | 水中マイクの音の再生 |
| `src/app.ts`、`src/comments.ts`、`src/hint.ts`、`src/chart.ts` | 画面の部品、吹き出し、説明のバルーン、グラフ |
| `src/globe.ts`、`src/points.ts`、`src/sky.ts`、`src/arcs.ts`、`src/trails.ts`、`src/flow.ts`、`src/pulse.ts`、`src/zoom.ts`、`src/touch.ts` | 地球儀、点、太陽と星、電波の弧、漂流ブイの通った線、太陽風の流れ、オーロラの明るさの変化、拡大縮小、触った操作の判定 |
| `src/surface.ts`、`src/tiles.ts`、`src/lines.ts` | 地表の画像の月ごとの切り替えと、拡大したときの細かい画像、海岸線と国境の線 |
| `src/areas.ts`、`src/feeds/areas.ts`、`src/flight.ts` | 地域のレイヤーの一覧、取得と読み取り、ズームの動き |
| `src/streets.ts`、`src/streets.worker.ts`、`src/mercator.ts`、`src/assets/maps.json` | 地域を選んだときの地図の取得と描画、地図の番号と緯度経度の対応、地域ごとの段階と範囲 |
| `public/map/` | 地域の地図。地域と段階ごとのフォルダに、Mapbox Vector Tile を gzip で圧縮したもの |
| `public/surface/` | 地表の画像。月ごと（`01`〜`12`）と夜（`night`）に、4096×2048 の1枚と、細かい画像128枚 |
| `public/_headers` | 接続できる提供元の一覧（Content-Security-Policy） |

## データの出典

Cloudflare Radar のほかは、認証は要りません。2026-12-24（Crossref は 2026-12-25）に、ブラウザーからの取得（CORS）と読み取りが成功しました。Cloudflare Radar は、2026-12-25 に Worker を通した取得と読み取りが成功しました。漂流ブイ、NASA FIRMS、SatNOGS は、2026-12-26 に手元で動かした Worker を通して成功しました。

| レイヤー | 取得先 | 更新 | 利用条件 | 守ること |
|---|---|---|---|---|
| 気象観測用風船 | [SondeHub](https://sondehub.org/) `api.v2.sondehub.org/sondes?last=1200`、MQTT `sondes-new/#`、`sondes/{serial}` | 開いたときに1回。新しい風船と、選んだ風船は続けて受信 | [CC BY-SA 2.0](https://github.com/projecthorus/sondehub-infra/wiki) | REST を定期取得しない。[MQTT のクライアント ID は接続ごとに変える](https://github.com/projecthorus/sondehub-infra/wiki/MQTT-Websockets) |
| 地震 | [USGS](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php) `all_hour.geojson` | 1分 | 米国政府の公開データ | |
| オーロラ予測 | [NOAA SWPC](https://www.swpc.noaa.gov/products/aurora-30-minute-forecast) `ovation_aurora_latest.json` | 5分 | [パブリックドメイン](https://www.weather.gov/disclaimer) | |
| 太陽風・地磁気・フレア | [NOAA SWPC](https://www.swpc.noaa.gov/products/real-time-solar-wind) `propagated-solar-wind-1-hour.json`、`xrays-6-hour.json`、`noaa-planetary-k-index.json`、`planetary_k_index_1m.json`、`xray-flares-7-day.json` | 5分 | [パブリックドメイン](https://www.weather.gov/disclaimer) | |
| 人工衛星とデブリ | [CelesTrak](https://celestrak.org/) `gp.php?GROUP=…&FORMAT=csv` | 2時間 | [出典を示して利用](https://celestrak.org/usage-policy.php) | 同じデータは、更新1回につき1回だけ取得する。200以外の応答では止める。続けると IP アドレスが遮断される |
| 微弱な短波の電波 | [WSPR Live](https://wspr.live/) `db1.wspr.live` の `wspr.rx` 表 | 10分 | [非商用で、結果を誰でも無料で見られること](https://wspr.live/) | 1分に20回まで。時刻と周波数で範囲を絞る |
| 人工衛星からの電波の受信 | [SatNOGS Network](https://network.satnogs.org/about) `network.satnogs.org/api/observations/`（`status=good`。終わった時刻の30分ごとに5つ）。画像は、押したときだけ Wasabi の `s3.eu-central-1.wasabisys.com` | 30分 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | 認証なしの一覧の取得は[1時間に60回まで](https://gitlab.com/librespacefoundation/satnogs/satnogs-network/-/blob/master/network/settings.py)（公開ソースの既定値）。軌道の要素は、閲覧者へ渡してよいかが分からないので渡さない。画面へ渡す値だけを Workers KV に20分残し、どこで動いた Worker からも使う |
| シャチの声 | [Orcasound](https://www.orcasound.net/) `live.orcasound.net/api/json` の `feeds`（1回）と `detections`、音は Amazon S3 の `audio-orcasound-net` | 10分。音は再生中だけ | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)（非商用） | 必要な列だけを求める |
| 漂流ブイ | [NOAA OSMC](https://osmc.noaa.gov/erddap/info/OSMC_flattened/index.html) `osmc.noaa.gov/erddap/tabledap/OSMC_flattened`（`platform_type` が `DRIFTING BUOYS` と `DRIFTING BUOYS (GENERIC)` のもの、過去3日間。選んだブイは30日間） | 30分 | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | [同時に問い合わせるのは1つだけ](https://osmc.noaa.gov/erddap/tabledap/documentation.html) |
| 火災など地表の強い熱 | [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/active_fire/) `J1_VIIRS_C2_Global_24h.csv`、`J2_VIIRS_C2_Global_24h.csv`（NOAA-20 と NOAA-21、直近24時間） | 30分 | [広く開いて共有するデータ](https://nrt3.modaps.eosdis.nasa.gov/archive/FIRMS/README.pdf) | 出典を示し、[免責事項](https://www.earthdata.nasa.gov/data/projects/lance/disclaimer)を写すかリンクする |
| 世界の報道 | [GDELT](https://www.gdeltproject.org/) `lastupdate.txt` に載る `.gkg.csv.zip` | 15分 | [出典を示せば自由に利用可](https://www.gdeltproject.org/about.html) | 同じファイルを取得し直さない |
| Wikipedia の編集 | [Wikimedia EventStreams](https://wikitech.wikimedia.org/wiki/EventStreams) `recentchange`、MediaWiki API `prop=coordinates` | 続けて受信 | CC BY-SA 4.0 | [座標の照会は並列にしない](https://www.mediawiki.org/wiki/API:Etiquette)。2秒以上空け、1回に50記事まで |
| OpenStreetMap の編集 | [changeset の差分](https://planet.openstreetmap.org/replication/changesets/) `state.yaml`、`.osm.gz` | 1分 | [ODbL 1.0](https://www.openstreetmap.org/copyright) | 新しい sequence だけを取得する |
| Crossref の新着論文 | [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) `api.crossref.org/works`（所属先のある学術誌の論文、新しく登録された200件） | 10分 | [書誌の情報は制限なく再利用できる。要旨は著作権の対象](https://www.crossref.org/documentation/retrieve-metadata/) | [検索は同時に1つ、1秒に1回まで](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/)。要旨は取得しない |
| Cloudflare 経由の通信 | [Cloudflare Radar](https://radar.cloudflare.com/) `netflows/top/locations`（過去24時間） | 30分 | [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)（非商用） | 1回に200か国・地域まで。[5分に1,200回まで](https://developers.cloudflare.com/fundamentals/api/reference/limits/) |
| インターネット通信量の急減 | [Cloudflare Radar](https://radar.cloudflare.com/outage-center) `traffic_anomalies`、`annotations/outages`（過去28日間） | 10分 | [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)（非商用） | 同上 |
| パリのレンタサイクル | [Paris Data](https://opendata.paris.fr/explore/dataset/velib-disponibilite-en-temps-reel/) `velib-disponibilite-en-temps-reel`（設置済みの場所の、必要な列だけ） | 10分 | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) | 観測の時刻は、受信より大きく遅れることがあるので、画面に出す |
| フィンランド周辺の船と列車 | [Digitraffic](https://www.digitraffic.fi/en/) `meri.digitraffic.fi/api/ais/v1` の `locations`（過去30分）と `vessels`（1時間に1回）、`rata.digitraffic.fi/api/v1/train-locations/latest/` | 船2分、列車1分 | [CC BY 4.0](https://www.digitraffic.fi/en/terms-of-service/) | IP アドレスごとに1分60回まで。圧縮した応答を求める（ブラウザーが行う） |
| フィンランドの除雪・道路維持管理 | [Digitraffic](https://www.digitraffic.fi/en/road-traffic/) `tie.digitraffic.fi/api/maintenance/v1/tracking/routes/latest`（国の道路、過去1時間） | 2分 | [CC BY 4.0](https://www.digitraffic.fi/en/terms-of-service/) | IP アドレスごとに1分60回まで。圧縮した応答を求める |
| メルボルンの歩行者 | [City of Melbourne](https://data.melbourne.vic.gov.au/explore/dataset/pedestrian-counting-system-past-hour-counts-per-minute/) `pedestrian-counting-system-past-hour-counts-per-minute`（新しい順に3,000件）、`pedestrian-counting-system-sensor-locations`（画面を開いている間に1回） | 15分 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 応答の `X-RateLimit-Limit` では1日10,000回まで |

`planet.openstreetmap.org` のファイルは、[OpenStreetMap が Amazon S3 に置く保存先](https://registry.opendata.aws/osm/)へ転送されます。転送先が変わると `_headers` の `connect-src` の変更が要ります。

編集した人の名前、アカウントの番号、IP アドレス、風船の受信地点と受信者、電波を送受信した人のコールサイン、シャチの声を報告した人の文章と IP アドレス、論文の著者の名前と識別子は、読み取りも表示もしません。電波の地点は、提供元のデータベースの中で約2度×1度の升目にまとめ、升目の中心だけを受け取ります。

船の名前、識別番号、呼出符号、行き先は表示しません。識別番号は、受信した後に画面の中だけの通し番号に置き換えます。漁船は提供元が配信していません。プレジャーボートと、種類の分からない船は出しません。60ノットを超える速さは「速さの値なし」にします。

メルボルンの歩行者は、15分間の合計を出します。1分ごとに記録するセンサーと、5分ごとにまとめて記録するセンサーが混ざっているためです。誰も通らないと記録が作られず、遅れて届くセンサーもあるので、記録の無いときは「0人」ではなく「記録なし」にします。

フィンランドの道路の作業に添える近い町は、地域の地図にある町の名前と位置（`src/assets/towns.json`）から、直線の距離で選びます。

漂流ブイは、3日間の移動が1km未満のもの（陸の上や、固定の観測局を含む）と、毎秒3mを超える動きのあるもの（船で運ばれているか、位置の誤り）を点にせず、台数だけを出します。水温が -2〜35℃ の外の値は「値なし」にします。

論文の国は、著者の所属先の文字が英語の国名で終わるときだけ読み取ります。大学の名前からは推測しません。米国の Georgia、New Jersey、New Mexico は、同じ名前の国と取り違えないように除きます。

火災など地表の強い熱は、人工衛星が自動で検出したもので、火災とは限りません。信頼度が「low」の検出を除き、緯度経度1度ごとにまとめ、検出した場所の平均の位置に点を出します。2機の衛星が同じ熱源を何回も検出するため、回数は熱源の数ではありません。

地図の形と、国・地域の点を出す首都の位置は [Natural Earth](https://www.naturalearthdata.com/)（パブリックドメイン）、地表の画像は NASA [Blue Marble](https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry)（2004年1月〜12月）と [Black Marble](https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps)（2016年）です。昼の画像は、表示している時刻の日本時間の月に合わせて替わります。拡大すると、見えている範囲だけを 16384×8192 に近い細かさの画像に替えます。届かないときは、4096×2048 の画像を出し続けます。NASA の素材は、[出典を示せば一般に自由に使えます](https://www.nasa.gov/nasa-brand-center/images-and-media/)。

地域を選んだときの地図は、[OpenStreetMap](https://www.openstreetmap.org/copyright) のデータ（ODbL 1.0）を [Protomaps](https://docs.protomaps.com/basemaps/downloads) が配布するファイル（2026-12-29 のもの）から、必要な範囲と属性だけを取り出したものです。地図を出している間は「© OpenStreetMap」を画面に出します。自動では新しくなりません。

## 起動、テスト、配備

Node.js 24 が要ります。

```
npm ci
npm run dev             # 開発用サーバー。ファイルを変えるたびに提供元へつなぎ直す
npm test                # 模擬の応答だけを使う。提供元には接続しない
npm run build           # 型検査をして dist/ に書き出す
node scripts/make-capitals.mjs   # 首都の位置の src/assets/capitals.json を作り直す（ふだんは使わない）
node scripts/make-nations.mjs    # 緯度経度から国を引く worker/nations.json を作り直す（ふだんは使わない）
node scripts/make-surface.mjs <元の画像のフォルダ>   # public/surface/ の地表の画像を作り直す（ふだんは使わない）
node scripts/make-map.mjs <配布ファイルの日付> <地域の id>   # public/map/ の地域の地図を作り直す（ふだんは使わない）
node scripts/make-towns.mjs      # フィンランドの町の位置の src/assets/towns.json を、地域の地図から作り直す（ふだんは使わない）
npm run check:sources   # 16の提供元に接続し、読み取れるかを調べる（定期実行しない）
```

配備は、PR を `main` に merge した後、手元の Wrangler で行います。作業の前に `wrangler whoami` で、配備先のアカウントを確かめます。

```
npm run build
wrangler deploy
```

Worker には、権限が *Account* > *Radar* > *Read* だけの API トークンを、`RADAR_TOKEN` という名前で渡します。無いときは、Cloudflare Radar の2つのレイヤーだけが「取得できませんでした」になります。

### 地域を加える手順

1. `src/areas.ts` の `AREAS` に地域（ズームする範囲と、一覧の見出しを含む）を、`AREA_LAYERS` に出典と利用条件を加える。`src/model.ts` の `LayerId` と `src/hub.ts` の `PACE` にも、レイヤーの id を加える。
2. `src/feeds/areas.ts` に取得と読み取りを書き、`src/main.ts` で `SetFeed` に渡す。取得先を `public/_headers` の `connect-src` に加える。
3. `src/assets/maps.json` に、地図の段階と範囲を `[段階, 西, 南, 東, 北]` で書く。街なら段階8〜14、国なら4〜8が目安。いちばん広い段階は、画面の端まで入る範囲にする。
4. `node scripts/make-map.mjs <日付> <地域の id>` で地図を作る。日付は、Protomaps の [配布ファイルの一覧](https://maps.protomaps.com/builds/)にあるもの。
   すでにある地図を使うときは、手順3と4の代わりに、`AREAS` の `map` にその地図の id を書く。
5. `src/app.ts` の凡例（`#legend`）に加える。
6. `test/areas.test.ts` に読み取りのテストを加え、`scripts/verify-sources.mjs` に取得先を加える。

`_headers` と Worker の動作は、開発用サーバーではなく `wrangler dev` で確かめます。

## 無料プランの使用量

[静的アセットの配信は無料で、回数の上限がありません](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)。Worker のプログラムは、静的ファイルに無いアドレスでだけ動きます。Workers Free で動かせるのは、1日に10万回までです。社会科学編を1時間開くと、Cloudflare Radar の2つのレイヤーの更新で8回動きます（30分ごとの更新で2回、10分ごとの更新で6回）。自然科学編を1時間開くと、漂流ブイの更新で2回動き、漂流ブイを1台選ぶたびに1回加わります。火災など地表の強い熱の2つのファイルの更新で、さらに4回動きます。人工衛星からの電波の受信の更新で、さらに10回動きます。自然科学編だけなら、1日に約6,000人が1時間ずつ開くと上限に達します。社会科学編だけなら、1日に約12,500人が1時間ずつ開くと上限に達します。存在しないアドレスへの要求も、1回に数えます。Workers KV は、人工衛星からの電波の受信だけに使います。[無料プランで書き込めるのは1日1,000回まで](https://developers.cloudflare.com/kv/platform/pricing/)で、ずっと誰かが見ているときの見込みは約360回です。KV に残せないときは、SatNOGS から直接取得します。Worker の回数の上限を超えると、この5つのレイヤーだけが更新できなくなり、ほかのレイヤーは表示できます。配信するファイルは、合わせて2,660個、約118MB です（うち地表の画像が1,677個、約80MB、地域の地図が976個、約35MB）。[Workers Free で配信できるのは、20,000個まで、1個25MiB まで](https://developers.cloudflare.com/workers/platform/limits/#static-assets)です。

閲覧者1人の通信量の目安は次のとおりです（2026-12-24 の計測。「開いたとき」と「地球儀の拡大」は 2026-12-26）。

| 内容 | 通信量 |
|---|---|
| 開いたとき | 約2.0MB（うち地表の画像が約1.0MB） |
| 地球儀の拡大 | 新しい場所を拡大するたびに加わる。いちばん拡大したときは多くの場所で約0.1MB。「東京付近へ」の距離では多くの場所で約0.8MB、昼と夜の境にかかる陸地で最大約3MB。スマートフォンの幅では、その半分ほど |
| 地域を選んだとき | 地図の分は、近づく場所と画面の大きさで変わる（1枚は最大で約0.3MB）。データは、パリが1時間に約0.5MB、フィンランドの船と列車が1時間に約1MB、フィンランドの道路が1時間に約0.2MB、メルボルンが1時間に約0.1MB（1回の大きさと間隔からの見込み） |
| 自然科学編 | 1時間に約6.4MB（漂流ブイの約0.4MB と、火災など地表の強い熱の約3MB を含む。約3MB は、ファイルを gzip で圧縮した大きさからの見込み）。スペースデブリを ON にすると、2時間に約0.2MB を加える。シャチの声の音は、再生している間だけ1時間に約64MB。人工衛星からの電波の受信は、1時間に約0.02MB で、電波の記録の画像を1枚開くたびに約1.7MB を加える。風船を1機選んでいる間は、1時間に約3.5MB を加える |
| 世界の報道 | 1時間に約17〜23MB。見出しの翻訳を初めて使うときは、ブラウザーが翻訳のデータ約76MBを受信する（2026-12-26、Chrome 159 で計測） |
| Wikipedia の編集 | 1時間に約270MB。Wikimedia の配信には全プロジェクトの変更が入り、圧縮されない。スマートフォンの幅で開いたときは、OFF から始まる |
| OpenStreetMap の編集 | 1時間に約0.5MB |
| Crossref の新着論文 | 1時間に約0.3MB |
| Cloudflare 経由の通信、インターネット通信量の急減 | 1時間に約0.05MB |

## 運用の確認

- 画面：レイヤーごとに「更新」の時刻、「更新が遅れています」「取得できませんでした」が出ます。
- 提供元：`npm run check:sources`
- 使用量とエラー：Cloudflare のダッシュボードの Workers & Pages にある `planet-observatory`
- 依存関係の脆弱性：`.github/workflows/security-audit.yml` が毎日調べます。

## 追加の候補（未実装）

取得先と条件は [Issue #1](https://github.com/kisik-nskm/Planet_Observatory/issues/1) の「5. 今後の追加データレイヤー候補」にあります。

- 自然科学編：[深海の音](https://github.com/kisik-nskm/Planet_Observatory/issues/12)、[深海の映像](https://github.com/kisik-nskm/Planet_Observatory/issues/14)、[雷](https://github.com/kisik-nskm/Planet_Observatory/issues/16)、[雲の画像](https://github.com/kisik-nskm/Planet_Observatory/issues/21)
- 社会科学編：[インターネットの経路](https://github.com/kisik-nskm/Planet_Observatory/issues/24)、[電力需要](https://github.com/kisik-nskm/Planet_Observatory/issues/25)、[英国の電力の周波数](https://github.com/kisik-nskm/Planet_Observatory/issues/26)、[ダブリンの騒音と空気質](https://github.com/kisik-nskm/Planet_Observatory/issues/29)
- 今のレイヤーと地球儀：[見出しの通信量](https://github.com/kisik-nskm/Planet_Observatory/issues/3)
