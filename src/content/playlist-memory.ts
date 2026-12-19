import { PLAYLISTS_KEY, type SyfMessage } from '../common/messages';
import { isPlaylistId, playlistPositions, validIndex, type PlaylistPosition } from '../common/playlists';
import { isVideoId } from '../common/members-only';

const ROW = 'ytd-playlist-video-renderer, ytm-playlist-video-renderer, ytd-playlist-panel-video-renderer, ytm-playlist-panel-video-renderer';
const RESUME_ID = 'syf-playlist-resume';
const LIST_ROWS = 'ytd-playlist-video-renderer, ytm-playlist-video-renderer';

function watchLink(link: Element): URLSearchParams | undefined {
  try {
    const url = new URL(link.getAttribute('href')!, location.href);
    if (url.origin === location.origin && url.pathname === '/watch') return url.searchParams;
  } catch { /* ignore malformed links */ }
}

// Some mobile players do not expose the desktop playlist methods. Use an
// explicitly selected panel row only if the link identifies this exact item.
function selectedIndex(listId: string, videoId: string): number | undefined {
  for (const a of document.querySelectorAll(
    'ytd-playlist-panel-video-renderer[selected] a[href*="index="], ytm-playlist-panel-video-renderer[selected] a[href*="index="]'
  )) {
    const q = watchLink(a);
    const n = Number(q?.get('index'));
    if (q?.get('v') === videoId && q.get('list') === listId && validIndex(n)) return n;
  }
}

function resumeUrl(p: PlaylistPosition): URL {
  const url = new URL('/watch', location.origin);
  url.searchParams.set('v', p.videoId);
  url.searchParams.set('list', p.listId);
  if (p.index) url.searchParams.set('index', String(p.index));
  const slot = new URL(location.href).searchParams.get('authuser');
  if (slot && /^\d+$/.test(slot)) url.searchParams.set('authuser', slot);
  return url;
}

// One visit per list/video pair. YouTube changes unrelated parameters during
// playback and emits several context messages per navigation.
export class PlaylistMemory {
  private enabled = false;
  private positions?: PlaylistPosition[];
  private account?: string;
  private route = '';
  private listId?: string;
  private videoId?: string;
  private index?: number;
  private hasContext = false;
  private handled = false;
  private enteredAt = 0;
  private allowAuto = true;
  private clicked?: { list: string; video: string; at: number };
  private historyNav = false;
  private shown?: PlaylistPosition;
  private scrolled = false;

  constructor() {
    chrome.storage.local.get(PLAYLISTS_KEY).then(o => {
      this.positions ??= playlistPositions(o[PLAYLISTS_KEY]);
      this.update();
    }).catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[PLAYLISTS_KEY]) return;
      this.positions = playlistPositions(changes[PLAYLISTS_KEY].newValue);
      this.update();
    });
    // A deliberate selection, including the first row, must win over resume.
    document.addEventListener('click', e => {
      const link = (e.target as Element)?.closest?.('a[href]');
      if (!link || !link.closest(ROW) || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const params = watchLink(link);
      if (params) this.clicked = { list: params.get('list') || '', video: params.get('v') || '', at: Date.now() };
    }, true);
    window.addEventListener('popstate', () => {
      this.historyNav = true;
      this.update();
      this.historyNav = false;
    });
    // A preloaded page, ad or thumbnail preview isn't a watched entry.
    const playback = (e: Event) => {
      if (this.handled || !this.enabled || !this.hasContext || !this.videoId) return;
      const video = e.target as HTMLVideoElement;
      if (video?.tagName !== 'VIDEO' || video.paused || video.ended ||
          !video.closest('#movie_player, #player, .player-container, #player-container-inner') ||
          video.closest('.ad-showing, .ad-interrupting')) return;
      this.update(true);
    };
    document.addEventListener('playing', playback, true);
    document.addEventListener('timeupdate', playback, true);
    for (const type of ['pointerdown', 'wheel', 'touchstart', 'keydown']) {
      document.addEventListener(type, () => { this.scrolled = true; }, { passive: true, capture: true });
    }
  }

  enable(on: boolean): void {
    this.enabled = on;
    this.update();
  }

  setAccount(account: string): void {
    if (account === this.account || typeof account !== 'string') return;
    if (this.videoId && this.account && !this.account.startsWith('slot-')) this.handled = true;
    this.account = account;
    this.update();
  }

  watch(videoId: string, index: unknown): void {
    this.update();
    if (this.videoId !== videoId || !this.listId || this.handled) return;
    this.hasContext = true;
    if (validIndex(index)) this.index = index;
    else this.index ??= selectedIndex(this.listId, videoId);
    this.update();
  }

  update(playing = false): void {
    if (!this.route && !location.search.includes('list=')) return;
    const url = new URL(location.href);
    const q = url.searchParams;
    const list = q.get('list');
    const video = q.get('v');
    const isList = url.pathname === '/playlist';
    const valid = isPlaylistId(list) && (isList || (url.pathname === '/watch' && isVideoId(video))) &&
      !['shuffle', 'start_radio', 'playnext'].some(k => q.has(k));
    const route = valid ? list + '/' + (isList ? '' : video) : '';
    if (route !== this.route) {
      const direct = this.clicked?.list === list && this.clicked.video === video && Date.now() - this.clicked.at < 5000;
      const navigation = window.performance?.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      this.allowAuto = !direct && !this.historyNav && !(this.listId === list && this.videoId) &&
        !(navigation && ['back_forward', 'reload'].includes(navigation.type) && !this.enteredAt) &&
        !['t', 'start', 'time_continue', 'lc'].some(key => q.has(key)) && !url.hash;
      this.clicked = undefined;
      this.enteredAt = Date.now();
      this.route = route;
      this.listId = valid ? list : undefined;
      this.videoId = valid && !isList ? video! : undefined;
      this.index = undefined;
      this.scrolled = this.handled = this.hasContext = false;
      this.shown = undefined;
      document.getElementById(RESUME_ID)?.remove();
    }
    if (!route || !this.enabled || !this.positions || !this.account) {
      if (this.shown) { document.getElementById(RESUME_ID)?.remove(); this.shown = undefined; }
      return;
    }
    if (this.handled) return;
    const saved = this.positions.find(p => p.listId === list && p.account === this.account);
    if (isList) {
      this.showResume(saved);
      return;
    }
    const n = Number(q.get('index'));
    const index = this.index ?? (validIndex(n) ? n : undefined);
    if (this.allowAuto && saved && saved.videoId !== video && index === 1 &&
        (!q.has('index') || n === 1) && Date.now() - this.enteredAt < 8000) {
      this.handled = true;
      location.replace(resumeUrl(saved).href);
      return;
    }
    if (!playing || !this.hasContext || !this.videoId || !this.listId) return;
    // Wait briefly for a missing index on a possible Play all URL. Never
    // guess that an unnumbered link to an arbitrary video means position one.
    if (!index && Date.now() - this.enteredAt < 4500) return;
    this.handled = true;
    if (saved?.videoId === this.videoId && (!index || saved.index === index)) return;
    const position = { account: this.account, listId: this.listId, videoId: this.videoId, index };
    void chrome.runtime?.sendMessage?.({ type: 'SYF_SAVE_PLAYLIST', position } satisfies SyfMessage)
      .then(result => {
        if (!result?.ok) console.warn('[SYF] Could not save playlist position.');
      }).catch(() => {});
  }

  private showResume(saved?: PlaylistPosition): void {
    if (!document.body) return;
    if (saved !== this.shown) {
      this.shown = saved;
      document.getElementById(RESUME_ID)?.remove();
      if (!saved) return;
      const box = document.createElement('div');
      box.id = RESUME_ID;
      const link = document.createElement('a');
      link.href = resumeUrl(saved).href;
      link.textContent = saved.index ? '▶ Resume at video ' + saved.index : '▶ Resume playlist';
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = '×';
      close.setAttribute('aria-label', 'Dismiss playlist reminder');
      close.addEventListener('click', () => { this.handled = true; box.remove(); });
      box.append(link, close);
      document.body.append(box);
    }
    if (!saved || this.scrolled || Date.now() - this.enteredAt > 5000) return;
    // Match by video ID even if the playlist was reordered. Don't force-load
    // hundreds of rows. The resume link also works beyond the rendered page.
    for (const link of document.querySelectorAll('a[href*="v=' + saved.videoId + '"]')) {
      const row = link.closest(LIST_ROWS);
      if (!row || row.closest('[hidden]') || !row.getClientRects().length) continue;
      const params = watchLink(link);
      if (params?.get('list') !== saved.listId || params.get('v') !== saved.videoId) continue;
      const index = Number(params.get('index'));
      const resume = document.querySelector<HTMLAnchorElement>('#' + RESUME_ID + ' a');
      if (resume && validIndex(index) && saved.index !== index) {
        resume.href = resumeUrl({ ...saved, index }).href;
        resume.textContent = '▶ Resume at video ' + index;
      }
      this.scrolled = true;
      if ((index || saved.index) !== 1) row.scrollIntoView({ block: 'center', behavior: 'instant' });
      break;
    }
  }
}
