// Safari opens search matches on the real, top-level YouTube watch page. The desktop
// layout honors lc for replies, but on a phone the comments can be several screens
// below the lazy-load threshold. Only extension-created result links opt into this.
import { showToast } from './toast';

function revealSearchResult(): void {
  const original = new URL(location.href);
  const videoId = original.searchParams.get('v');
  const commentId = original.searchParams.get('lc');
  if (window.top !== window.self || original.pathname !== '/watch' || !videoId || !commentId ||
      original.searchParams.get('syf_comment') !== '1') return;

  const parentId = commentId.includes('.') ? commentId.split('.')[0] : null;
  const deadline = performance.now() + 20_000;
  let requestedSection: HTMLElement | undefined;
  let openedReplies = false;
  const userEvents = ['pointerdown', 'touchstart', 'wheel', 'keydown'];

  function stop(): void {
    clearInterval(timer);
    window.removeEventListener('pagehide', stop);
    for (const event of userEvents) window.removeEventListener(event, onInput, true);
  }
  function onInput(event: Event): void {
    if (event.isTrusted) stop();
  }

  function tick(): void {
    const current = new URL(location.href);
    if (current.pathname !== '/watch' || current.searchParams.get('v') !== videoId ||
        current.searchParams.get('lc') !== commentId) {
      stop();
      return;
    }
    if (performance.now() >= deadline) {
      stop();
      if (document.body) showToast('YouTube couldn’t show the selected comment. It may be unavailable.');
      return;
    }

    const sections = document.querySelectorAll<HTMLElement>('#comments');
    let parent: HTMLElement | null = null;
    // A linked reply and its parent may be rendered together. A pinned comment and
    // a hidden copy of the highlight can also come first. Check the row's own
    // timestamp permalink, never an arbitrary link in the comment text.
    for (const section of sections) {
      if (section.getBoundingClientRect().width === 0) continue;
      for (const a of section.querySelectorAll<HTMLAnchorElement>('#published-time-text a[href], a#published-time-text[href]')) {
        const row = a.closest<HTMLElement>('ytd-comment-view-model, ytd-comment-renderer');
        if (!row || !rendered(row)) continue;
        const id = new URL(a.getAttribute('href')!, current).searchParams.get('lc');
        if (id === commentId) {
          stop();
          row.scrollIntoView({ block: 'center', inline: 'nearest' });
          return;
        }
        if (parentId && id === parentId) parent = row;
      }
      if (!requestedSection?.isConnected) {
        section.scrollIntoView({ block: 'start', inline: 'nearest' });
        requestedSection = section;
      }
    }
    if (parent && !openedReplies) {
      const thread = parent.closest('ytd-comment-thread-renderer');
      const more = thread?.querySelector<HTMLElement>('ytd-comment-replies-renderer #more-replies button');
      if (more && rendered(more) && more.getAttribute('aria-expanded') !== 'true') {
        openedReplies = true;
        more.click();
      }
    }
  }

  const timer = setInterval(tick, 350);
  window.addEventListener('pagehide', stop);
  for (const event of userEvents) window.addEventListener(event, onInput, { capture: true, passive: true });
  tick();
}

function rendered(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

revealSearchResult();
