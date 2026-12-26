import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import type { Topology } from 'topojson-specification';
import world from 'world-atlas/countries-50m.json' with { type: 'json' };
import { countryOf, paperSet, paperSource, parsePapers, plainTitle, uniquePapers, type Paper } from '../src/feeds/papers.ts';
import { SetFeed } from '../src/feeds/sets.ts';
import { countryIndex } from '../src/places.ts';

// 下の値はすべて、試験のために作ったもの。提供元には接続しない。

const NOW = Date.parse('2026-12-25T03:00:00Z');
const MINUTE = 60_000;
const country = countryIndex(world as unknown as Topology);
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done)); };
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW }));
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

test('所属先の終わりにある国の名前だけを読み、米国の州や大学の名前から推測しない', () => {
  const cases: [string, string | null][] = [
    ['Example University, Kyoto, Japan; a@example.com', 'JP'], ['Example Institute Seoul Republic of Korea', 'KR'], ["Example University, Democratic People's Republic of Korea", 'KP'],
    ['Example University, Belfast, Northern Ireland', 'GB'], ['Example College, Dublin, Ireland', 'IE'], ['Example University, Lagos, Nigeria.', 'NG'], ['Hatay, Türkiye', 'TR'],
    ['Port Moresby, Papua New Guinea', 'PG'], ['Kinshasa, Democratic Republic of the Congo', 'CD'], ['Example University, Mexico', 'MX'], ['Example University, Tbilisi, Georgia', 'GE'],
    ['Example University, Atlanta, Georgia', null], ['Example University, Princeton, New Jersey', null], ['Example University, Albuquerque, New Mexico', null],
    ['Example Kenya University', null], ['Roman', null], ['', null],
  ];
  for (const [text, code] of cases) assert.equal(countryOf(text), code, text);
});

test('論文の題名から、タグと改行を除く。不等号は残す', () => {
  assert.equal(plainTitle('CO\n   <sub>2</sub>\n   capture &amp; use'), 'CO2 capture & use');
  assert.equal(plainTitle('&lt;b&gt;Title: &lt;/b&gt; &lt;b&gt;part&lt;/b&gt;'), 'Title: part');
  assert.equal(plainTitle('if a < b and c > d, p &lt; 0.05'), 'if a < b and c > d, p < 0.05');
});

const work = (doi: string, title: string, minutes: number, ...affiliations: string[]) => ({
  DOI: doi, title: [title], created: { timestamp: NOW - minutes * MINUTE },
  author: affiliations.map((name) => ({ given: 'GIVEN', family: 'FAMILY', ORCID: 'https://orcid.org/0000-0000-0000-0000', affiliation: [{ name }] })),
});

test('論文は、著者の名前と識別子を残さず、読めないものを除く', () => {
  const papers = parsePapers({ message: { items: [work('10.1/a', 'One', 1, 'X, Japan', 'Y, Japan', 'Z, France'), work('10.1/b', '', 1), work('bad', 'Two', 1), { ...work('10.1/c', 'Three', 2), created: undefined }] } });
  assert.deepEqual(papers, [{ doi: '10.1/a', title: 'One', at: NOW - MINUTE, countries: ['JP', 'FR'] }]);
  assert.ok(!/GIVEN|FAMILY|orcid/i.test(JSON.stringify(paperSet(papers, country, NOW))));
  assert.throws(() => parsePapers({}), /Crossref/);
});

const paper = (doi: string, title: string, minutes: number, ...countries: string[]): Paper => ({ doi, title, at: NOW - minutes * MINUTE, countries });

test('同じ論文の別の版は新しい1件だけを残し、短い題名は残す', () => {
  const title = 'A long title that is the same in two editions';
  const kept = uniquePapers([paper('10.1/old', title, 5, 'JP', 'CN'), paper('10.1/new', title, 1, 'CN', 'JP'), paper('10.1/other', title, 3, 'FR'), paper('10.1/e1', 'Editorial', 2), paper('10.1/e2', 'Editorial', 4)]);
  assert.deepEqual(kept.map(({ doi }) => doi), ['10.1/new', '10.1/e1', '10.1/other', '10.1/e2']);
});

test('論文を国ごとに数え、国の分からないものと、地図に無い国は件数だけにする', () => {
  const set = paperSet([paper('10.1/a#<1>', 'A', 1, 'JP', 'FR'), paper('10.1/b', 'B', 30, 'JP'), paper('10.1/c', 'C', 60), paper('10.1/d', 'D', 40, 'GF')], country, NOW);
  assert.deepEqual(set.items.map(({ title }) => title), ['日本　2件', 'フランス　1件']);
  assert.equal(set.items[0].links[0].url, 'https://doi.org/10.1/a%23%3C1%3E');
  assert.equal(set.items[0].links[0].note, '著者の所属先：日本、フランス');
  assert.equal(set.scope, '11:00〜11:59 に登録された4件のうち、国が分かる3件');
  assert.deepEqual(set.tally!.rows, [['所属先の国を読み取れなかったもの', 1], ['仏領ギアナ', 1]]);
  assert.equal(paperSet([], country, NOW).items.length, 0);
});

test('論文は10分ごとに取得し、時間軸のために60分の一覧を残す。失敗しても前の一覧を残す', async () => {
  let status = 200;
  const urls: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string) => { urls.push(url); return status === 200 ? Response.json({ message: { items: [work('10.1/a', 'One', 1, 'X, Japan')] } }) : new Response('', { status }); });
  const feed = new SetFeed(() => {}, paperSource(country));
  assert.equal(feed.state(Date.now()).phase, 'loading');
  feed.start();
  mock.timers.tick(0);
  await settle();
  assert.equal(feed.state(Date.now()).phase, 'ok');
  assert.match(urls[0], /from-created-date:2026-12-24,/);
  for (let i = 0; i < 7; i += 1) { mock.timers.tick(10 * MINUTE); await settle(); }
  assert.equal(urls.length, 8);
  assert.equal(feed.state(Date.now()).pages!.length, 6);
  status = 500;
  mock.timers.tick(10 * MINUTE);
  await settle();
  const state = feed.state(Date.now());
  assert.equal(state.phase, 'error');
  assert.equal(state.items.length, 1);
  feed.stop();
  mock.timers.tick(60 * MINUTE);
  await settle();
  assert.equal(urls.length, 9);
});
