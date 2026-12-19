// Use native horizontal scrolling so iOS handles momentum and distinguishes a
// swipe from an action tap. Overlay the arrows so appearing at an edge never
// changes the scroll viewport or shifts a button under the user's finger.
export function mountMobileToolbar(bar: HTMLElement): () => void {
  bar.dir = 'ltr';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'YouTube Fixer actions');

  const scroll = document.createElement('div');
  scroll.className = 'syf-action-scroll';
  scroll.id = 'syf-action-scroll';
  const actions = document.createElement('div');
  actions.className = 'syf-actions';
  actions.append(...Array.from(bar.children));
  scroll.append(actions);

  function arrow(direction: 'left' | 'right'): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'syf-scroll-arrow';
    button.dataset.direction = direction;
    button.title = 'Show more actions to the ' + direction;
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-controls', scroll.id);
    button.addEventListener('click', () => advance(direction === 'right'));
    return button;
  }
  const left = arrow('left');
  const right = arrow('right');
  bar.append(left, scroll, right);

  function setHidden(button: HTMLButtonElement, hidden: boolean): void {
    if (button.hidden !== hidden) button.hidden = button.disabled = hidden;
  }

  function update(): void {
    const width = scroll.clientWidth;
    const max = scroll.scrollWidth - width;
    // WebKit reports fractional offsets and can bounce outside either edge.
    const x = Math.min(max, Math.max(0, scroll.scrollLeft));
    setHidden(left, !width || x <= 1);
    setHidden(right, !width || max - x <= 1);
  }

  function advance(forward: boolean): void {
    // Bring the first clipped action fully into view, including buttons partly
    // covered by an arrow. Real label widths vary with history, feedback and zoom.
    const view = scroll.getBoundingClientRect();
    const x = scroll.scrollLeft;
    const max = scroll.scrollWidth - scroll.clientWidth;
    const inset = (forward ? right : left).offsetWidth;
    const items = Array.from(actions.children);
    if (!forward) items.reverse();
    let target = forward ? max : 0;
    for (const item of items) {
      const box = item.getBoundingClientRect();
      if (forward ? box.right <= view.right - inset + 1 : box.left >= view.left + inset - 1) continue;
      target = forward ? x + box.left - view.left - inset : x + box.right - view.right + inset;
      // At high zoom an action can be wider than the visible area. Keep moving.
      if (forward ? target <= x + 1 : target >= x - 1) {
        target = x + (forward ? 1 : -1) * Math.max(1, scroll.clientWidth - 2 * inset);
      }
      break;
    }
    scroll.scrollTo({
      left: Math.max(0, Math.min(max, target)),
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }

  scroll.addEventListener('scroll', update, { passive: true });
  // Observe both sizes: rotation changes the viewport, while toggles and
  // playlist navigation can change the content without resizing the bar.
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : undefined;
  observer?.observe(scroll);
  observer?.observe(actions);
  update();
  return () => observer?.disconnect();
}
