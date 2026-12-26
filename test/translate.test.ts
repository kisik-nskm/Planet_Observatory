import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { ANSWER, Headlines, PATIENCE, type TranslatorApi } from '../src/translate.ts';

// 翻訳はすべて模擬。「訳:」を付けて返す。

type State = Awaited<ReturnType<TranslatorApi['availability']>>;
function setup(state: State, { create, fail = () => false, gate }: { create?: () => void; fail?: (text: string) => boolean; gate?: Promise<void> } = {}) {
  const order: string[] = [];
  const events: boolean[] = [];
  const monitors: EventTarget[] = [];
  const box = { now: 0, destroyed: 0 };
  const api: TranslatorApi = {
    availability: async () => state,
    create: async ({ monitor }) => {
      const target = new EventTarget();
      monitors.push(target);
      monitor(target);
      create?.();
      await gate;
      return {
        translate: async (text) => {
          order.push(text);
          await settle();
          if (fail(text)) throw new Error('失敗');
          return `訳:${text}`;
        },
        destroy: () => { box.destroyed += 1; },
      };
    },
  };
  return { headlines: new Headlines((titles) => events.push(titles), () => api, () => box.now), order, events, monitors, box };
}
const wait = async (): Promise<void> => { for (let i = 0; i < 40; i += 1) await settle(); };
const refuse = (name: string) => (): void => { throw Object.assign(new Error(name), { name }); };

test('翻訳の機能が無いブラウザーと、使えない端末では、使えないと示す', async () => {
  const none = new Headlines(() => {}, undefined);
  await none.open();
  assert.equal(none.phase, 'unsupported');
  const { headlines } = setup('unavailable');
  await headlines.open();
  assert.equal(headlines.phase, 'unsupported');
  assert.equal(headlines.ready('A'), true, '吹き出しは待たずに英語で出す');
  assert.equal(headlines.get('A'), undefined);
});

test('使えるかの答えが5秒無ければ使えないと示し、後から答えが来たら従う', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { promise, resolve } = Promise.withResolvers<State>();
  const headlines = new Headlines(() => {}, () => ({ availability: () => promise, create: () => Promise.reject(new Error('呼ばない')) }));
  const opening = headlines.open();
  assert.equal(headlines.phase, 'checking');
  t.mock.timers.tick(ANSWER);
  assert.equal(headlines.phase, 'unsupported');
  resolve('downloadable');
  await opening;
  assert.equal(headlines.phase, 'off');
});

test('受信が要らなければONで始まり、要るならOFFで始まる', async () => {
  const ready = setup('available').headlines;
  await ready.open();
  assert.equal(ready.phase, 'on');
  const { headlines, monitors } = setup('downloadable');
  await headlines.open();
  assert.deepEqual([headlines.phase, headlines.download, monitors.length], ['off', true, 0]);
  await headlines.turnOn();
  assert.deepEqual([headlines.phase, headlines.download], ['on', false]);
});

test('「受信は要らない」と答えたのに操作を求められたら、OFFで待つ', async () => {
  const { headlines } = setup('available', { create: refuse('NotAllowedError') });
  await headlines.open();
  assert.deepEqual([headlines.phase, headlines.download], ['off', true]);
});

test('受信の進み具合を示し、途中でOFFにすると訳さない', async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const { headlines, monitors, order, box } = setup('downloadable', { gate: promise });
  await headlines.open();
  headlines.show(['A']);
  const turning = headlines.turnOn();
  monitors[0].dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded: 0.45 }));
  assert.deepEqual([headlines.phase, headlines.progress], ['loading', 0.45]);
  assert.equal(headlines.ready('A'), true, '受信中は英語のまま出す');
  headlines.turnOff();
  resolve();
  await turning;
  await wait();
  assert.deepEqual([headlines.phase, order.length, box.destroyed], ['off', 0, 1]);
});

test('受信に失敗したら示し、再試行できる', async () => {
  let broken = true;
  const { headlines } = setup('downloadable', { create: () => { if (broken) refuse('NetworkError')(); } });
  await headlines.open();
  await headlines.turnOn();
  assert.equal(headlines.phase, 'error');
  broken = false;
  await headlines.turnOn();
  assert.equal(headlines.phase, 'on');
});

test('一覧を上から訳し、吹き出しを先にし、同じ見出しは訳し直さない', async () => {
  const { headlines, order, events } = setup('available');
  await headlines.open();
  headlines.show(['A', 'B', 'C']);
  assert.equal(headlines.ready('X'), false);
  await wait();
  assert.deepEqual(order, ['A', 'X', 'B', 'C']);
  assert.equal(events.filter(Boolean).length, 3, '一覧に無い X では、画面を作り直さない');
  assert.deepEqual([headlines.get('B'), headlines.ready('X'), headlines.get('X')], ['訳:B', true, '訳:X']);
  headlines.show(['B', 'A']);
  await wait();
  assert.equal(order.length, 4);
  headlines.turnOff();
  assert.equal(headlines.get('B'), undefined);
  await headlines.turnOn();
  assert.equal(headlines.get('B'), '訳:B');
});

test('別の一覧に替えたら、前の一覧の残りは訳さない', async () => {
  const { headlines, order } = setup('available');
  await headlines.open();
  headlines.show(['A', 'B', 'C']);
  headlines.show(['D']);
  await wait();
  assert.deepEqual(order, ['A', 'D']);
});

test('吹き出しは、訳を2秒まで待つ', async () => {
  const { headlines, box } = setup('available');
  await headlines.open();
  assert.equal(headlines.ready('X'), false);
  box.now = PATIENCE;
  assert.equal(headlines.ready('X'), false);
  box.now = PATIENCE + 1;
  assert.equal(headlines.ready('X'), true);
});

test('1件だけの失敗は英語のまま進み、3件続くと失敗と示す', async () => {
  const one = setup('available', { fail: (text) => text === 'B' });
  await one.headlines.open();
  one.headlines.show(['A', 'B', 'C']);
  await wait();
  assert.deepEqual([one.headlines.phase, one.headlines.get('B'), one.headlines.get('C'), one.headlines.ready('B')], ['on', undefined, '訳:C', true]);
  const all = setup('available', { fail: () => true });
  await all.headlines.open();
  all.headlines.show(['A', 'B', 'C', 'D']);
  await wait();
  assert.deepEqual([all.headlines.phase, all.order], ['error', ['A', 'B', 'C']]);
});
