import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { parseAurora } from '../src/feeds/aurora.ts';
import { changesetUrl, osmItem, parseChangesets, parseSequence } from '../src/feeds/osm.ts';
import { mergeQuakes, parseQuakes } from '../src/feeds/quake.ts';
import { extendTrack, sondeItem } from '../src/feeds/sonde.ts';
import { LookupQueue, lookupUrl, parseEdit, parsePlaces } from '../src/feeds/wiki.ts';
import { gkgUrl, mend, parseGkg } from '../src/gdelt.ts';
import { PacketReader, packet, readPublish } from '../src/mqtt.ts';
import { byKeyword, newsItems } from '../src/news.ts';
import { placeName } from '../src/regions.ts';
import { gunzip, unzipSingle } from '../src/unpack.ts';

// 下の値はすべて、試験のために作ったもの。実際の観測や記事ではない。

const buffer = (bytes: Uint8Array): ArrayBuffer => new Uint8Array(bytes).buffer;

test('gzip と、ファイルが1つの ZIP を展開する', async () => {
  const text = '地球\t1\n'.repeat(500);
  assert.equal(await gunzip(buffer(gzipSync(text))), text);
  const name = Buffer.from('a.csv');
  const body = deflateRawSync(text);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(body.length, 20);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(local.length + name.length + body.length, 16);
  assert.equal(await unzipSingle(buffer(Buffer.concat([local, name, body, central, end]))), text);
  await assert.rejects(unzipSingle(new ArrayBuffer(10)), /ZIP/);
});

test('MQTT のパケットが分かれて届いても、つながって届いても取り出す', () => {
  const topic = Buffer.from('sondes/A');
  const body = Buffer.from(JSON.stringify({ note: '長い本文'.repeat(40) }));
  const publish = packet(0x30, new Uint8Array([0, topic.length]), topic, body);
  assert.ok(publish.length > 130, '長さが2バイトになる大きさで試す');
  const all = Buffer.concat([packet(0x20, new Uint8Array([0, 0])), publish, publish]);
  for (const size of [1, 7, all.length]) {
    const reader = new PacketReader();
    const packets = [];
    for (let at = 0; at < all.length; at += size) packets.push(...reader.push(all.subarray(at, at + size)).map(({ type, payload }) => ({ type, payload: payload.slice() })));
    assert.deepEqual(packets.map(({ type }) => type), [2, 3, 3]);
    assert.deepEqual(readPublish(packets[2].payload), { topic: 'sondes/A', body: body.toString() });
  }
});

const frame = { serial: 'T1', datetime: '2026-12-24T00:00:00Z', lat: 35, lon: 139, alt: 12345, vel_v: -4.2, temp: -50.4, uploader_callsign: 'someone', uploader_position: '1,2' };

test('風船は、欠けた値を「値なし」にし、受信者の値を含めない', () => {
  const item = sondeItem(frame)!;
  assert.deepEqual(item.facts.slice(0, 5), [['高度', '12.3km'], ['昇降', '下降 毎秒 4.2m'], ['気温', '-50.4℃'], ['湿度', '値なし'], ['気圧', '値なし']]);
  assert.doesNotMatch(JSON.stringify(item), /someone|1,2"/);
});

test('風船は、位置・高度・時刻の読めないものを使わない', () => {
  for (const change of [{ lat: null }, { lat: 91 }, { lat: 0, lon: 0 }, { alt: '' }, { datetime: 'x' }, { serial: undefined }]) assert.equal(sondeItem({ ...frame, ...change }), null);
});

test('軌跡は5秒より細かい位置を間引き、1時間より古い位置を外す', () => {
  const at = (seconds: number) => sondeItem({ ...frame, datetime: new Date(1.8e12 + seconds * 1000).toISOString() })!;
  let track = [at(0)];
  for (let second = 1; second <= 12; second += 1) track = extendTrack(track, at(second));
  assert.deepEqual(track.map((item) => (item.at - 1.8e12) / 1000), [0, 5, 10, 12]);
  assert.deepEqual(extendTrack(track, at(3605)).map((item) => (item.at - 1.8e12) / 1000), [10, 3605]);
});

const quake = (id: string, time: number, type = 'earthquake', depth: number | null = 10) => ({
  id, properties: { mag: null, place: null, time, url: 'https://earthquake.usgs.gov/', type }, geometry: { coordinates: [139, 35, depth] as [number, number, number | null] },
});

test('地震は、発破と深さの無いものを除き、マグニチュードの欠測を0と書かない', () => {
  const items = parseQuakes({ metadata: { generated: 0 }, features: [quake('a', 1), quake('b', 1, 'quarry blast'), quake('c', 1, 'earthquake', null)] });
  assert.deepEqual(items.map(({ id }) => id), ['a']);
  assert.match(items[0].title, /^M 不明/);
  assert.deepEqual(items[0].facts[0], ['マグニチュード', '値なし']);
});

test('地震は、取り消されたものを消し、一覧の対象より古いものを2時間まで残す', () => {
  const hour = 3_600_000;
  const now = 10 * hour;
  const items = (...list: [string, number][]) => parseQuakes({ metadata: { generated: now }, features: list.map(([id, at]) => quake(id, at)) });
  const merged = mergeQuakes(items(['取消', now - 1000], ['前の1時間', now - 1.5 * hour], ['古い', now - 2.5 * hour]), items(['新しい', now - 10]), now);
  assert.deepEqual(merged.map(({ id }) => id), ['新しい', '前の1時間']);
});

test('オーロラは経度と緯度の位置に値を入れ、時刻が無ければ失敗にする', () => {
  const data = { 'Observation Time': '2026-12-24T00:00:00Z', 'Forecast Time': '2026-12-24T01:00:00Z', coordinates: [[0, -90, 1], [359, 90, 250], [10, 65, 42]] as [number, number, number][] };
  const { grid, observed, forecast } = parseAurora(data, 5);
  assert.deepEqual([grid[0], grid[180 * 360 + 359], grid[155 * 360 + 10]], [1, 100, 42]);
  assert.equal(forecast - observed, 3_600_000);
  assert.throws(() => parseAurora({ ...data, 'Forecast Time': '' }, 5));
});

test('OpenStreetMap は、sequence からファイルの URL を作る', () => {
  assert.equal(parseSequence('---\nlast_run: 2026-12-24 00:00:00 +00:00\nsequence: 7320495\n'), 7_320_495);
  assert.match(changesetUrl(7_320_495), /\/007\/320\/495\.osm\.gz$/);
  assert.throws(() => parseSequence('<html>'));
});

test('OpenStreetMap は、範囲の無い編集を除き、名前を含めない', () => {
  const xml = `<osm><changeset id="1" created_at="2026-12-24T00:00:00Z" num_changes="3" user="someone" uid="778899" min_lat="35" max_lat="35.01" min_lon="139" max_lon="139.01"><tag k="comment" v="x"/></changeset>
    <changeset id="2" created_at="2026-12-24T00:00:00Z" num_changes="0" user="someone" uid="778899"/>
    <changeset id="3" created_at="2026-12-24T00:00:00Z" closed_at="2026-12-24T00:01:00Z" num_changes="9" min_lat="0" max_lat="1" min_lon="0" max_lon="1"/></osm>`;
  const found = parseChangesets(xml);
  assert.deepEqual(found.map(({ id, changes, km }) => [id, changes, km < 50]), [['1', 3, true], ['3', 9, false]]);
  assert.equal(found[1].at, Date.parse('2026-12-24T00:01:00Z'));
  assert.doesNotMatch(JSON.stringify([found, osmItem(found[0], null)]), /someone|778899/);
});

const change = { server_name: 'ja.wikipedia.org', namespace: 0, type: 'edit', title: '富士山', timestamp: 1_800_000_000, bot: false, user: '192.0.2.1' };

test('Wikipedia は、通常記事の編集だけを使い、編集した人の値を含めない', () => {
  assert.deepEqual(parseEdit(change), { lang: 'ja', title: '富士山', at: 1.8e12, bot: false });
  for (const other of [{ server_name: 'www.wikidata.org' }, { server_name: 'canary' }, { namespace: 1 }, { type: 'log' }, { type: 'categorize' }]) assert.equal(parseEdit({ ...change, ...other }), null);
});

test('Wikipedia の場所は、月や火星の座標を地球の場所にしない', () => {
  const places = parsePlaces({ query: { pages: [
    { title: 'A', coordinates: [{ lat: 1, lon: 2, globe: 'earth' }] }, { title: '月の海', coordinates: [{ lat: 1, lon: 2, globe: 'moon' }] }, { title: '数学' },
  ] } });
  assert.deepEqual([...places], [['A', { lat: 1, lon: 2 }], ['月の海', null], ['数学', null]]);
});

test('座標の照会は、同じ記事をまとめ、50件と URL の長さで区切る', () => {
  const queue = new LookupQueue();
  for (let i = 0; i < 120; i += 1) queue.add({ lang: 'en', title: `T${i % 60}` }, 0);
  queue.add({ lang: 'th', title: 'กรุงเทพ' }, 0);
  assert.equal(queue.size, 61);
  assert.equal(queue.take(1000)!.titles.length, 50);
  assert.deepEqual([queue.take(60_000)!.lang, queue.take(60_000)!.lang].sort(), ['en', 'th']);
  assert.equal(queue.take(60_000), null);
  for (let i = 0; i < 50; i += 1) queue.add({ lang: 'th', title: `${'ก'.repeat(60)}${i}` }, 0);
  const { lang, titles } = queue.take(0)!;
  assert.ok(titles.length < 50 && lookupUrl(lang, titles).length < 6000);
});

test('座標の照会は、記事の少ない言語版も待たせ続けない', () => {
  const queue = new LookupQueue();
  queue.add({ lang: 'is', title: 'A' }, 0);
  let turns = 0;
  for (let now = 0; ; now += 2000) {
    turns += 1;
    for (let i = 0; i < 20; i += 1) queue.add({ lang: 'en', title: `${now}-${i}` }, now);
    if (queue.take(now)!.lang === 'is') break;
    assert.ok(turns < 60);
  }
});

const gkg = (title: string, { url = `https://news.example/${title.length}`, tone = '-3.5,1,2', people = '', places = '4#Tehran, Tehran, Iran#IR#IR26#0#35.75#51.51#-3375#9' } = {}): string => {
  const row: string[] = Array.from({ length: 27 }, () => '');
  row[1] = '20261224000000';
  row[4] = url;
  row[10] = places;
  row[12] = people;
  row[15] = tone;
  row[26] = `<PAGE_TITLE>${title}</PAGE_TITLE>`;
  return row.join('\t');
};

test('GDELT は、一覧から .gkg.csv.zip を https で選ぶ', () => {
  assert.equal(gkgUrl('1 a http://data.example/1.export.CSV.zip\n2 b http://data.example/1.gkg.csv.zip\r\n'), 'https://data.example/1.gkg.csv.zip');
  assert.throws(() => gkgUrl('<html>'));
});

test('GDELT の記事から、見出し・論調・場所・キーワードを読む', () => {
  const [article] = parseGkg(gkg('Talks in Tehran &amp; beyond, says Jane Example', { people: 'Jane Example,40;John Unseen,900' }));
  assert.deepEqual(article, {
    title: 'Talks in Tehran & beyond, says Jane Example', url: article.url, tone: -3.5, at: Date.parse('2026-12-24T00:00:00Z'),
    keywords: ['Jane Example', 'Tehran'], place: 'Tehran（イラン）', lat: 35.75, lon: 51.51,
  });
});

test('GDELT は、記事の後ろで触れただけの都市に点を出さず、硫黄島の座標を直す', () => {
  const at = (...offsets: number[]): string => offsets.map((offset) => `4#Iwo Jima, Japan (General), Japan#JA#JA00#34760#30.8#130.3#-230589#${offset}`).join(';');
  const found = parseGkg([gkg('Actor dies', { places: at(3514, 3656) }), gkg('Often', { places: at(900, 1200, 1500) }),
    gkg('In the lead', { places: at(399) }), gkg('Ceremony on Iwo Jima', { places: at(900) })].join('\n'));
  assert.deepEqual(found.map(({ lat, lon }) => [lat, lon]), [[null, null], [24.78, 141.32], [24.78, 141.32], [24.78, 141.32]]);
  assert.deepEqual([found[0].place, found[0].keywords], [null, []]);
});

test('GDELT は、同じ見出しと壊れた行を除き、国までしか分からない記事に座標を付けない', () => {
  const country = gkg('National budget', { places: '1#Iranian#IR#IR##32#53#IR#3' });
  const found = parseGkg([gkg('Same'), gkg('Same'), 'broken\tline', gkg('Bad address', { url: 'https://' }), gkg('No tone', { tone: '' }), country].join('\n'));
  assert.deepEqual(found.map(({ title }) => title), ['Same', 'National budget']);
  assert.deepEqual([found[1].place, found[1].lat, found[1].lon], ['イラン', null, null]);
});

test('化けた見出しを元に戻し、正しい見出しは変えない', () => {
  assert.equal(mend('GardaÃ\u00ad at Scene'), 'Gardaí at Scene');
  assert.equal(mend('ðŸŽ¥Iran'), '🎥Iran');
  assert.equal(mend('ðŸ"¥ Aaron'), 'Aaron');
  for (const title of ['São Paulo', '10° – “Élan”', '東京']) assert.equal(mend(title), title);
});

test('報道は、キーワードごとに数え、同じ場所の記事を1つの点にまとめる', () => {
  const articles = parseGkg(['Tehran one', 'Tehran two', 'Tehran three'].map((title, index) => gkg(title, { tone: ['-5', '0', '5'][index] })).join('\n'));
  assert.equal(byKeyword(articles).get('Tehran')?.length, 3);
  const [item, ...rest] = newsItems(articles, null);
  assert.equal(rest.length, 0);
  assert.deepEqual([item.reports, item.summary], [3, '否定的 1　中立 1　肯定的 1']);
  assert.deepEqual(item.comments![0].counts, [1, 1, 1]);
});

test('国名を日本語にする', () => {
  assert.equal(placeName('Tokyo, Tokyo, Japan'), 'Tokyo（日本）');
  assert.equal(placeName('Turkey'), 'トルコ');
});
