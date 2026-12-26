/** これより大きく動いたら、押しただけではなくドラッグとみなす（ピクセル）。 */
export const DRAG = 6;

type Press = Pick<PointerEvent, 'pointerId' | 'pointerType' | 'isPrimary' | 'clientX' | 'clientY' | 'button' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;
type Move = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>;

/**
 * 地球の向きを変える操作が始まったかを判定する。down と move は、始まったときに一度だけ true を返す。
 * 地球の上では押した時点、地球の外ではドラッグで動き始めた時点、2本指では2本目が触れた時点。
 */
export class Touch {
  readonly #pressed = new Map<number, { x: number; y: number; begun: boolean }>();

  down(event: Press, onEarth: boolean): boolean {
    // 離したことが伝わらなかった指が残らないように、最初の指が触れたら数え直す。
    if (event.isPrimary) this.#pressed.clear();
    // OrbitControls が地球の向きを変えるのは、左のボタンだけで押したとき。中央のボタンは拡大縮小になる。
    if (event.pointerType !== 'touch' && (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey)) return false;
    const begun = onEarth || this.#pressed.size > 0;
    this.#pressed.set(event.pointerId, { x: event.clientX, y: event.clientY, begun });
    return begun;
  }

  move({ pointerId, clientX, clientY }: Move): boolean {
    const press = this.#pressed.get(pointerId);
    if (!press || press.begun || Math.hypot(clientX - press.x, clientY - press.y) <= DRAG) return false;
    press.begun = true;
    return true;
  }

  up({ pointerId }: Pick<PointerEvent, 'pointerId'>): void {
    this.#pressed.delete(pointerId);
  }
}
