# Planet Observatory

世界で起きている自然現象と人間の活動を、3D の地球儀で観察する非商用の個人サイトです。
地震の注意喚起や予知のサービスではありません。

公開先：<https://planet-observatory.kisik-personal-lab.workers.dev>

| 観測モード | レイヤー |
|---|---|
| 自然科学編（Earth Observatory） | 気象観測用風船、地震、オーロラ予測、太陽風・地磁気・フレア、人工衛星とデブリ、微弱な短波の電波、シャチの声 |
| 社会科学編（Humanity Observatory） | 世界の報道、Wikipedia の編集、OpenStreetMap の編集 |

## しくみ

- Cloudflare Workers の静的アセット配信で、ファイルだけを配信します。Worker のプログラム、データベース、API キーは使いません。
- データは、閲覧者のブラウザーが提供元から直接取得します。表示中の観測モードで ON になっているレイヤーだけを取得し、画面を隠すと20秒後に止めます。
- 受信した記録は、最大60分（地震は2時間）をメモリーに持ちます。画面を閉じると消えます。人工衛星の軌道のデータだけは、提供元の規約に合わせて取得を減らすため、ブラウザーの Cache API に残します。設定や閲覧の記録は保存しません。
- 失敗したときは、間隔を延ばしながら取得し直します（5秒から最大10分。429 と 503 では `Retry-After` に従います）。CelesTrak だけは自動で取得し直さず、次の更新まで（500 と 503 では15分）、画面の「再試行」も受け付けません。
- 人工衛星の位置は、軌道のデータから [satellite.js](https://github.com/shashwatak/satellite-js)（SGP4、MIT）で計算します。
- シャチの声の音は、画面で押したときだけ取得し、レイヤーを OFF にするか、社会科学編へ切り替えるか、画面を隠して20秒が過ぎると止めます。

| 場所 | 内容 |
|---|---|
| `src/feeds/` | レイヤーごとの取得と読み取り |
| `src/task.ts`、`src/hub.ts` | 取得の間隔、再試行、開始と停止 |
| `src/orbits.ts`、`src/orbit.ts` | CelesTrak の規約に合わせた取得と保存、軌道の計算 |
| `src/sound.ts` | 水中マイクの音の再生 |
| `src/app.ts`、`src/comments.ts`、`src/hint.ts`、`src/chart.ts` | 画面の部品、吹き出し、説明のバルーン、グラフ |
| `src/globe.ts`、`src/points.ts`、`src/sky.ts`、`src/arcs.ts`、`src/flow.ts`、`src/pulse.ts`、`src/zoom.ts` | 地球儀、点、太陽と星、電波の弧、太陽風の流れ、オーロラの明るさの変化、拡大縮小 |
| `public/_headers` | 接続できる提供元の一覧（Content-Security-Policy） |

## データの出典

どの提供元も、認証は要りません。2026-12-24 に、ブラウザーからの取得（CORS）と読み取りがすべて成功しました。

| レイヤー | 取得先 | 更新 | 利用条件 | 守ること |
|---|---|---|---|---|
| 気象観測用風船 | [SondeHub](https://sondehub.org/) `api.v2.sondehub.org/sondes?last=1200`、MQTT `sondes-new/#`、`sondes/{serial}` | 開いたときに1回。新しい風船と、選んだ風船は続けて受信 | [CC BY-SA 2.0](https://github.com/projecthorus/sondehub-infra/wiki) | REST を定期取得しない。[MQTT のクライアント ID は接続ごとに変える](https://github.com/projecthorus/sondehub-infra/wiki/MQTT-Websockets) |
| 地震 | [USGS](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php) `all_hour.geojson` | 1分 | 米国政府の公開データ | |
| オーロラ予測 | [NOAA SWPC](https://www.swpc.noaa.gov/products/aurora-30-minute-forecast) `ovation_aurora_latest.json` | 5分 | [パブリックドメイン](https://www.weather.gov/disclaimer) | |
| 太陽風・地磁気・フレア | [NOAA SWPC](https://www.swpc.noaa.gov/products/real-time-solar-wind) `propagated-solar-wind-1-hour.json`、`xrays-6-hour.json`、`noaa-planetary-k-index.json`、`planetary_k_index_1m.json`、`xray-flares-7-day.json` | 5分 | [パブリックドメイン](https://www.weather.gov/disclaimer) | |
| 人工衛星とデブリ | [CelesTrak](https://celestrak.org/) `gp.php?GROUP=…&FORMAT=csv` | 2時間 | [出典を示して利用](https://celestrak.org/usage-policy.php) | 同じデータは、更新1回につき1回だけ取得する。200以外の応答では止める。続けると IP アドレスが遮断される |
| 微弱な短波の電波 | [WSPR Live](https://wspr.live/) `db1.wspr.live` の `wspr.rx` 表 | 10分 | [非商用で、結果を誰でも無料で見られること](https://wspr.live/) | 1分に20回まで。時刻と周波数で範囲を絞る |
| シャチの声 | [Orcasound](https://www.orcasound.net/) `live.orcasound.net/api/json` の `feeds`（1回）と `detections`、音は Amazon S3 の `audio-orcasound-net` | 10分。音は再生中だけ | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)（非商用） | 必要な列だけを求める |
| 世界の報道 | [GDELT](https://www.gdeltproject.org/) `lastupdate.txt` に載る `.gkg.csv.zip` | 15分 | [出典を示せば自由に利用可](https://www.gdeltproject.org/about.html) | 同じファイルを取得し直さない |
| Wikipedia の編集 | [Wikimedia EventStreams](https://wikitech.wikimedia.org/wiki/EventStreams) `recentchange`、MediaWiki API `prop=coordinates` | 続けて受信 | CC BY-SA 4.0 | [座標の照会は並列にしない](https://www.mediawiki.org/wiki/API:Etiquette)。2秒以上空け、1回に50記事まで |
| OpenStreetMap の編集 | [changeset の差分](https://planet.openstreetmap.org/replication/changesets/) `state.yaml`、`.osm.gz` | 1分 | [ODbL 1.0](https://www.openstreetmap.org/copyright) | 新しい sequence だけを取得する |

`planet.openstreetmap.org` のファイルは、[OpenStreetMap が Amazon S3 に置く保存先](https://registry.opendata.aws/osm/)へ転送されます。転送先が変わると `_headers` の `connect-src` の変更が要ります。

編集した人の名前、アカウントの番号、IP アドレス、風船の受信地点と受信者、電波を送受信した人のコールサイン、シャチの声を報告した人の文章と IP アドレスは、読み取りも表示もしません。電波の地点は、提供元のデータベースの中で約2度×1度の升目にまとめ、升目の中心だけを受け取ります。

地図の形は [Natural Earth](https://www.naturalearthdata.com/)（パブリックドメイン）、地表の画像は NASA [Blue Marble](https://visibleearth.nasa.gov/images/73909/december-blue-marble-next-generation-w-topography-and-bathymetry) と [Black Marble](https://visibleearth.nasa.gov/images/144898/earth-at-night-black-marble-2016-color-maps) です。

## 起動、テスト、配備

Node.js 24 が要ります。

```
npm ci
npm run dev             # 開発用サーバー。ファイルを変えるたびに提供元へつなぎ直す
npm test                # 模擬の応答だけを使う。提供元には接続しない
npm run build           # 型検査をして dist/ に書き出す
npm run check:sources   # 9つの提供元に接続し、読み取れるかを調べる（定期実行しない）
```

配備は、PR を `main` に merge した後、手元の Wrangler で行います。作業の前に `wrangler whoami` で、配備先のアカウントを確かめます。

```
npm run build
wrangler deploy
```

`_headers` の動作は、開発用サーバーではなく `wrangler dev` で確かめます。

## 無料プランの使用量

[静的アセットの配信は無料で、回数の上限がありません](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)。プログラムを動かさないので、Workers Free の10万リクエスト/日は、閲覧者が何人でも使いません。配信するファイルは、合わせて約4.3MB です。

閲覧者1人の通信量の目安は次のとおりです（2026-12-24 の計測）。

| 内容 | 通信量 |
|---|---|
| 開いたとき | 約2.4MB |
| 自然科学編 | 1時間に約3MB。スペースデブリを ON にすると、2時間に約0.2MB を加える。シャチの声の音は、再生している間だけ1時間に約64MB。風船を1機選んでいる間は、1時間に約3.5MB を加える |
| 世界の報道 | 1時間に約17〜23MB |
| Wikipedia の編集 | 1時間に約270MB。Wikimedia の配信には全プロジェクトの変更が入り、圧縮されない。スマートフォンの幅で開いたときは、OFF から始まる |
| OpenStreetMap の編集 | 1時間に約0.5MB |

## 運用の確認

- 画面：レイヤーごとに「更新」の時刻、「更新が遅れています」「取得できませんでした」が出ます。
- 提供元：`npm run check:sources`
- 使用量とエラー：Cloudflare のダッシュボードの Workers & Pages にある `planet-observatory`
- 依存関係の脆弱性：`.github/workflows/security-audit.yml` が毎日調べます。

## 追加の候補（未実装）

取得先と条件は [Issue #1](https://github.com/kisik-nskm/Planet_Observatory/issues/1) の「5. 今後の追加データレイヤー候補」にあります。

- 自然科学編：[自然放射線](https://github.com/kisik-nskm/Planet_Observatory/issues/11)、[深海の音](https://github.com/kisik-nskm/Planet_Observatory/issues/12)、[深海の映像](https://github.com/kisik-nskm/Planet_Observatory/issues/14)、[漂流ブイ](https://github.com/kisik-nskm/Planet_Observatory/issues/15)、[雷](https://github.com/kisik-nskm/Planet_Observatory/issues/16)、[火災と熱異常](https://github.com/kisik-nskm/Planet_Observatory/issues/17)、[衛星の電波](https://github.com/kisik-nskm/Planet_Observatory/issues/18)、[宇宙線](https://github.com/kisik-nskm/Planet_Observatory/issues/19)、[雲の画像](https://github.com/kisik-nskm/Planet_Observatory/issues/21)
- 社会科学編：[研究活動](https://github.com/kisik-nskm/Planet_Observatory/issues/22)、[通信量と障害](https://github.com/kisik-nskm/Planet_Observatory/issues/23)、[インターネットの経路](https://github.com/kisik-nskm/Planet_Observatory/issues/24)、[電力需要](https://github.com/kisik-nskm/Planet_Observatory/issues/25)、[英国の電力の周波数](https://github.com/kisik-nskm/Planet_Observatory/issues/26)、[フィンランドの道路維持管理](https://github.com/kisik-nskm/Planet_Observatory/issues/27)、[フィンランドの船舶と鉄道](https://github.com/kisik-nskm/Planet_Observatory/issues/28)、[ダブリンの騒音と空気質](https://github.com/kisik-nskm/Planet_Observatory/issues/29)、[メルボルンの歩行者](https://github.com/kisik-nskm/Planet_Observatory/issues/30)、[パリのレンタサイクル](https://github.com/kisik-nskm/Planet_Observatory/issues/31)
- 今のレイヤーと地球儀：[見出しの通信量](https://github.com/kisik-nskm/Planet_Observatory/issues/3)、[見出しの日本語表示](https://github.com/kisik-nskm/Planet_Observatory/issues/4)、[月ごとの地表の画像](https://github.com/kisik-nskm/Planet_Observatory/issues/5)
