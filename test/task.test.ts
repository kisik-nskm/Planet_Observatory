import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { HttpError, Task, backoff, parseRetryAfter, request } from '../src/task.ts';

const settle = async (): Promise<void> => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
const advance = async (ms: number): Promise<void> => { mock.timers.tick(ms); await settle(); };

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 }));
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

test('Retry-After は秒数と日時を読み、読めない値は null にする', () => {
  assert.equal(parseRetryAfter('120', 0), 120_000);
  assert.equal(parseRetryAfter('Thu, 01 Jan 1970 00:01:00 GMT', 0), 60_000);
  assert.equal(parseRetryAfter('Thu, 01 Jan 1970 00:00:00 GMT', 5000), 0);
  for (const value of [null, '', 'soon']) assert.equal(parseRetryAfter(value, 0), null);
});

test('待つ時間は失敗のたびに2倍になり、10分の1.5倍を超えない', () => {
  assert.deepEqual([1, 2, 3].map((n) => backoff(n, new Error(), () => 0)), [5000, 10_000, 20_000]);
  assert.equal(backoff(50, new Error(), () => 1), 900_000);
});

test('429 と 503 は Retry-After より早く再試行せず、値が無いときも1分は待つ', () => {
  const url = 'https://example.org/';
  assert.equal(backoff(1, new HttpError(url, 429, 300_000), () => 0), 300_000);
  assert.equal(backoff(1, new HttpError(url, 503, null), () => 0), 60_000);
  assert.equal(backoff(1, new HttpError(url, 500, null), () => 0), 5000);
});

test('request は 200番台以外を HttpError にし、Retry-After を渡す', async () => {
  mock.method(globalThis, 'fetch', async () => new Response('', { status: 429, headers: { 'Retry-After': '30' } }));
  await assert.rejects(request('https://example.org/', new AbortController().signal), (error: HttpError) => error.status === 429 && error.retryAfter === 30_000);
});

test('/ から始まるアドレスでも、429 を HttpError にし、Retry-After より早く再試行しない', async () => {
  mock.method(Math, 'random', () => 0);
  const fetched = mock.method(globalThis, 'fetch', async () => new Response('', { status: 429, headers: { 'Retry-After': '300' } }));
  const task = new Task(async (signal) => { await request('/api/radar/traffic', signal); return 60_000; }, () => {});
  task.start();
  await advance(0);
  assert.ok(task.error instanceof HttpError);
  assert.equal(task.error.message, '/api/radar/traffic が 429 を返しました');
  assert.equal(task.error.retryAfter, 300_000);
  await advance(299_999);
  assert.equal(fetched.mock.callCount(), 1);
  await advance(1);
  assert.equal(fetched.mock.callCount(), 2);
});

test('成功すると、返した間隔で繰り返す', async () => {
  let runs = 0;
  const task = new Task(async () => { runs += 1; return 60_000; }, () => {});
  task.start();
  await advance(0);
  await advance(59_999);
  assert.equal(runs, 1);
  await advance(1);
  assert.equal(runs, 2);
});

test('Infinity を返すと、止めて始め直しても、もう実行しない', async () => {
  let runs = 0;
  const task = new Task(async () => { runs += 1; return Infinity; }, () => {});
  task.start();
  await advance(0);
  task.stop();
  task.start();
  await advance(10_000_000);
  assert.equal(runs, 1);
});

test('503 の後は待ってから自動で再試行し、成功すると失敗の記録を消す', async () => {
  mock.method(Math, 'random', () => 0);
  let runs = 0;
  const task = new Task(async () => {
    runs += 1;
    if (runs === 1) throw new HttpError('https://example.org/', 503, 90_000);
    return 60_000;
  }, () => {});
  task.start();
  await advance(0);
  assert.ok(task.error);
  assert.equal(task.waiting, true);
  task.retry();
  await advance(89_999);
  assert.equal(runs, 1, '提供元が指定した時間は、手動の再試行も送らない');
  await advance(1);
  assert.equal(runs, 2);
  assert.equal(task.error, null);
  assert.equal(task.failures, 0);
});

test('接続の失敗の後は、手動ですぐに再試行できる', async () => {
  let runs = 0;
  const task = new Task(async () => { runs += 1; if (runs === 1) throw new TypeError('fetch failed'); return 60_000; }, () => {});
  task.start();
  await advance(0);
  assert.equal(task.waiting, false);
  task.retry();
  await advance(0);
  assert.equal(runs, 2);
  assert.equal(task.error, null);
});

test('stop は実行中の取得を中止し、始め直すとすぐに実行する', async () => {
  const signals: AbortSignal[] = [];
  const task = new Task((signal) => { signals.push(signal); return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))); }, () => {});
  task.start();
  await advance(0);
  task.stop();
  await settle();
  assert.equal(signals[0].aborted, true);
  assert.equal(task.error, null, '自分で止めたものは失敗に数えない');
  await advance(1_000_000);
  assert.equal(signals.length, 1);
  task.start();
  await advance(0);
  assert.equal(signals.length, 2);
});

test('続けて start しても、同時に2つは走らせない', async () => {
  let runs = 0;
  const task = new Task(() => { runs += 1; return new Promise(() => {}); }, () => {});
  task.start();
  task.start();
  await advance(0);
  task.retry();
  await advance(1_000_000);
  assert.equal(runs, 1);
});
