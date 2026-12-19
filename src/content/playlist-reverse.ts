import { REVERSED_PLAYLISTS_KEY, type SyfMessage } from '../common/messages';
import { reversedPlaylists, validIndex, type PlaylistKey } from '../common/playlists';
import { isVideoId } from '../common/members-only';
import { showToast } from './toast';

const PLAYER = '#movie_player, #player, .player-container, #player-container-inner';
const AD = '.ad-showing, .ad-interrupting';
export const LIST_ROWS = 'ytd-playlist-video-renderer, ytm-playlist-video-renderer';
export const PANEL_ROWS = 'ytd-playlist-panel-video-renderer, ytm-playlist-panel-video-renderer';

export function mainVideo(target: EventTarget | null): target is HTMLVideoElement {
  const el = target as Element | null;
  return el?.tagName === 'VIDEO' && !!el.closest(PLAYER) && !el.closest(AD);
}

export function watchLink(link: Element): URLSearchParams | undefined {
  try {
    const url = new URL(link.getAttribute('href')!, location.href);
    if (url.origin === location.origin && url.pathname === '/watch') return url.searchParams;
  } catch { /* ignore malformed links */ }
}

export function playlistUrl(listId: string, videoId: string, index?: number): URL {
  const url = new URL('/watch', location.origin);
  url.searchParams.set('v', videoId);
  url.searchParams.set('list', listId);
  if (index) url.searchParams.set('index', String(index));
  const slot = new URL(location.href).searchParams.get('authuser');
  if (slot && /^\d+$/.test(slot)) url.searchParams.set('authuser', slot);
  return url;
}

interface Item { videoId: string; index: number }
export interface PlaylistWatch {
  videoId: string;
  playlistId?: string;
  playlistIndex?: number;
  playlistPrevious?: Item;
  playlistNext?: Item;
  playlistLast?: Item;
}

function isItem(item: any): item is Item {
  return isVideoId(item?.videoId) && validIndex(item.index);
}

// Keep the list in YouTube's order. Only change which video plays next.
export class PlaylistReverse {
  private keys?: PlaylistKey[];
  private account?: string;
  private listId?: string;
  private videoId?: string;
  private index?: number;
  private lower?: Item;
  private higher?: Item;
  private last?: Item;
  private ready = false;
  private active = false;
  private activeOnArrival?: boolean;
  private navigating = false;
  private button?: HTMLButtonElement;

  constructor(private refresh: () => void) {
    chrome.storage.local.get(REVERSED_PLAYLISTS_KEY).then(o => {
      this.keys ??= reversedPlaylists(o[REVERSED_PLAYLISTS_KEY]);
      this.refresh();
    }).catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[REVERSED_PLAYLISTS_KEY]) return;
      this.keys = reversedPlaylists(changes[REVERSED_PLAYLISTS_KEY].newValue);
      this.refresh();
    });
    window.addEventListener('pageshow', () => { this.navigating = false; });
    // Capture before the player's own ended listener advances in forward order.
    document.addEventListener('ended', e => {
      if (this.active && mainVideo(e.target) && e.target.ended && !e.target.loop) this.step(e, -1);
    }, true);
    document.addEventListener('click', e => {
      if (!this.active || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.button > 0) return;
      const control = (e.target as Element)?.closest?.('.ytp-next-button, .ytp-prev-button');
      if (control?.closest(PLAYER) && !control.closest(AD)) this.step(e, control.matches('.ytp-next-button') ? -1 : 1);
    }, true);
    document.addEventListener('keydown', e => {
      if (!this.active || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.isComposing ||
          (e.target as Element)?.closest?.('input, textarea, select, [contenteditable], [role="textbox"]')) return;
      const key = e.key?.toLowerCase();
      if (key === 'n' || key === 'p') this.step(e, key === 'n' ? -1 : 1);
    }, true);
  }

  sync(account?: string, listId?: string, videoId?: string, index?: number): void {
    if (listId !== this.listId || videoId !== this.videoId || (this.account && this.account !== account)) {
      this.last = this.lower = this.higher = undefined;
      this.activeOnArrival = undefined;
      this.ready = this.navigating = false;
      this.button?.remove();
      this.button = undefined;
    }
    if (videoId && this.index !== index) this.last = this.lower = this.higher = undefined;
    this.account = account;
    this.listId = listId;
    this.videoId = videoId;
    this.index = index;
    this.active = !!this.keys?.some(k => k.account === account && k.listId === listId);
    if (!account || !listId || !this.keys) return;
    this.activeOnArrival ??= this.active;
    if (!this.button?.isConnected) this.button = this.mount();
    const button = this.button;
    if (!button || button.getAttribute('aria-pressed') === String(this.active)) return;
    button.setAttribute('aria-pressed', String(this.active));
    button.dataset.state = this.active ? 'active' : 'ready';
    button.textContent = (videoId ? 'Reverse' : 'Play in reverse') + (this.active ? ' ✓' : '');
    button.title = this.active ? 'Return to normal playlist order' : 'Play this playlist toward video 1';
  }

  watch(data: PlaylistWatch): void {
    if (data.videoId !== this.videoId || !this.listId) return;
    this.ready = true;
    if (data.playlistId !== this.listId || !validIndex(data.playlistIndex)) return;
    this.index = data.playlistIndex;
    const { playlistPrevious, playlistNext, playlistLast } = data;
    this.lower = isItem(playlistPrevious) && playlistPrevious.index === this.index - 1 ? playlistPrevious : undefined;
    this.higher = isItem(playlistNext) && playlistNext.index === this.index + 1 ? playlistNext : undefined;
    this.last = isItem(playlistLast) && playlistLast.index >= this.index ? playlistLast : undefined;
  }

  // A later preference change in another tab must not move this tab.
  get startItem(): Item | undefined {
    if (this.activeOnArrival && this.active && this.last && this.last.index > 1) return this.last;
  }

  playlistEnd(data: Item & { listId: string }): void {
    if (!this.videoId && this.listId && data.listId === this.listId && isItem(data)) {
      this.last = { index: data.index, videoId: data.videoId };
    }
  }

  private mount(): HTMLButtonElement | undefined {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = 'reverse';
    button.addEventListener('click', () => void this.toggle(button));
    if (this.videoId) {
      const bar = document.querySelector('#syf-bar .syf-more-actions') ?? document.getElementById('syf-bar');
      if (!bar) return;
      button.className = 'syf-btn';
      bar.insertBefore(button, bar.querySelector('[data-action="thumbnail"]'));
    } else {
      const row = Array.from(document.querySelectorAll(LIST_ROWS)).find(el =>
        !el.closest('[hidden]') && Array.from(el.querySelectorAll('a[href*="list="]')).some(a =>
          watchLink(a)?.get('list') === this.listId));
      if (!row) return;
      button.id = 'syf-playlist-reverse';
      const list = row.closest('ytd-playlist-video-list-renderer, ytm-playlist-video-list-renderer');
      (list ?? row).before(button);
    }
    return button;
  }

  private async toggle(button: HTMLButtonElement): Promise<void> {
    this.refresh();
    const { listId, account, keys } = this;
    if (!listId || !account || !keys || button !== this.button || button.disabled) return;
    const reverse = !this.active;
    button.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'SYF_SET_PLAYLIST_REVERSE', account, listId, reverse,
      } satisfies SyfMessage);
      if (!result?.ok) throw new Error();
      // The storage event can arrive on either side of the worker's reply.
      if (this.keys === keys) this.keys = reverse ? [{ account, listId }, ...keys] :
        keys.filter(k => k.account !== account || k.listId !== listId);
      this.refresh();
      if (button !== this.button || this.active !== reverse) return;
      if (!reverse) return showToast('Normal playlist order restored.');
      if (!this.videoId || this.index === 1) {
        if (this.last && this.last.index > 1) return this.go(this.last);
        return showToast('Reverse is on. Pick a video to start from.');
      }
      showToast('Reverse is on. This playlist will play toward video 1.');
    } catch {
      showToast('Could not save the playlist direction. Please try again.');
    } finally {
      button.disabled = false;
    }
  }

  private step(e: Event, direction: -1 | 1): void {
    this.refresh();
    if (!this.active || !this.ready || !this.videoId ||
        document.querySelector(':is(' + PLAYER + '):is(' + AD + '), .ytp-shuffle-button[aria-pressed="true"]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (this.navigating) return;
    if (!this.index) return showToast('Could not find your position. Pick a video in the playlist to continue.');
    const target = this.index + direction;
    if (target < 1) return showToast('Reached the first video in this playlist.');
    const item = direction < 0 ? this.lower : this.higher;
    // Prefer the real row to keep the player alive across SPA transitions.
    // On mobile the rendered panel can also be the only source of a neighbor.
    for (const row of document.querySelectorAll(PANEL_ROWS)) {
      if (row.closest('[hidden]')) continue;
      const link = row.querySelector<HTMLAnchorElement>('a[href*="index="]');
      if (!link) continue;
      const q = watchLink(link);
      const videoId = q?.get('v');
      if (!q || q.get('list') !== this.listId || Number(q.get('index')) !== target || !isVideoId(videoId) ||
          (item && videoId !== item.videoId)) continue;
      const slot = new URL(location.href).searchParams.get('authuser');
      if (target > 1 && !link.target && !link.hasAttribute('download') && slot === q.get('authuser') &&
          !['shuffle', 'start_radio', 'playnext'].some(k => q.has(k))) {
        this.navigating = true;
        link.click();
        return;
      }
      return this.go({ index: target, videoId });
    }
    if (item?.index === target) return this.go(item);
    showToast('That video is unavailable. Pick another video in the playlist.');
  }

  private go(item: Item): void {
    if (!this.listId || this.navigating) return;
    const url = playlistUrl(this.listId, item.videoId, item.index);
    // An intentional step to #1 must survive a full reload without resuming #2.
    if (item.index === 1) url.searchParams.set('t', '0s');
    this.navigating = true;
    location.assign(url.href);
  }
}
