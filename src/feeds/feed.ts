import type { LayerState, Phase } from '../model.ts';
import type { Task } from '../task.ts';

/** 状態の表示だけに使う部分。受信のたびに調べるので、軽い処理だけで作る。 */
export type Status = Pick<LayerState, 'phase' | 'receivedAt' | 'since' | 'live' | 'waiting' | 'retryAt'>;

/** 1つのレイヤーのデータの取得。使うときだけ start し、使わないときは stop する。 */
export interface Feed {
  start(): void;
  stop(): void;
  retry(): void;
  status(now: number): Status;
  state(now: number): LayerState;
}

/** 時間軸のために記録を残す長さ */
export const KEEP = 60 * 60_000;
/** 更新間隔の2倍に加える、通信にかかる時間の余裕 */
const SLACK = 15_000;

/** 取得の状態。late は、使い始めてからも、最後に取得してからも、更新間隔の2倍を過ぎたとき。 */
export function phaseOf(task: Task, receivedAt: number | null, now: number, late?: { interval: number; startedAt: number }): Phase {
  if (task.error !== null && (receivedAt !== null || !task.running)) return 'error';
  if (receivedAt === null) return 'loading';
  return late && now - Math.max(receivedAt, late.startedAt) > late.interval * 2 + SLACK ? 'late' : 'ok';
}
