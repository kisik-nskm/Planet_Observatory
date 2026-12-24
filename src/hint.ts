/** 説明のバルーン。[data-hint] にマウスを重ねるか、「?」を押すか、キーボードで「?」を選ぶと出す。 */
export function watchHints(root: HTMLElement): void {
  const balloon = document.createElement('div');
  balloon.className = 'balloon';
  balloon.popover = 'manual';
  document.body.append(balloon);
  let shown: HTMLElement | null = null;
  /** 押して出したもの。マウスを離しても消さない。 */
  let pinned = false;
  let leaving: ReturnType<typeof setTimeout> | undefined;

  const hide = (): void => {
    clearTimeout(leaving);
    shown = null;
    pinned = false;
    if (balloon.matches(':popover-open')) balloon.hidePopover();
  };
  const show = (target: HTMLElement, pin = false): void => {
    clearTimeout(leaving);
    pinned = pin || (pinned && shown === target);
    if (shown === target) return;
    shown = target;
    balloon.textContent = target.dataset.hint!;
    if (!balloon.matches(':popover-open')) balloon.showPopover();
    const mark = (target.querySelector('.hint') ?? target).getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = balloon;
    const below = mark.bottom + 6;
    balloon.style.left = `${Math.max(Math.min(mark.left - 12, innerWidth - width - 8), 8)}px`;
    balloon.style.top = `${below + height < innerHeight - 8 ? below : Math.max(mark.top - height - 6, 8)}px`;
  };
  const find = (target: EventTarget | null): HTMLElement | null => (target instanceof Element ? target.closest<HTMLElement>('[data-hint]') : null);
  const later = (): void => { clearTimeout(leaving); if (!pinned) leaving = setTimeout(hide, 200); };

  root.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'mouse') return;
    const target = find(event.target);
    if (target) { if (!pinned || shown === target) show(target); } else if (shown) later();
  });
  root.addEventListener('pointerleave', later);
  balloon.addEventListener('pointerenter', () => clearTimeout(leaving));
  balloon.addEventListener('pointerleave', later);
  root.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('.hint')) return;
    const target = find(event.target)!;
    if (shown === target && pinned) hide();
    else show(target, true);
  });
  root.addEventListener('focusin', (event) => {
    if (event.target instanceof Element && event.target.matches('.hint:focus-visible')) show(find(event.target)!);
  });
  root.addEventListener('focusout', (event) => { if (event.target instanceof Element && event.target.matches('.hint') && !pinned) hide(); });
  document.addEventListener('pointerdown', (event) => {
    if (shown && !(event.target instanceof Element && (event.target.closest('.hint') || balloon.contains(event.target)))) hide();
  });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hide(); });
  addEventListener('scroll', hide, true);
  addEventListener('resize', hide);
}
