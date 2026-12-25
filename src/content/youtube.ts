// Isolated-world content script: injects the button bar, forwards captures to the
// service worker, reflects availability, submits/undoes feedback (toggle), logs
// every action (incl. native YouTube actions), and shows an action-log panel.
import {
  SETTINGS_KEY,
  DEFAULT_SETTINGS,
  type SyfMessage,
  type LookupResult,
  type SyfSettings,
  type HistoryResult,
} from '../common/messages';
import { isVideoId, membersOnlyCss, MEMBER_VIDEO_CAP, type MemberVideoState } from '../common/members-only';
import { isChannelId } from '../common/channel-exceptions';
import { ACTIONLOG_KEY, FEEDBACK_KEY, feedbackOwner, replayToken, type FeedbackOwner } from '../common/feedback';
import { IS_SAFARI, youtubeOrigin } from '../common/platform';
import { HOME_CHIP_SELECTOR, isMobileYouTube, watchMount, playerHost } from '../common/youtube-page';
import { withTimeout } from '../common/async';
import { showToast, showToastWhenVisible } from './toast';
import { PlaylistMemory } from './playlist-memory';
import { mountMobileToolbar } from './mobile-toolbar';

const TAG = '[SYF]';
const BAR_ID = 'syf-bar';
const playlists = new PlaylistMemory();
const HOME_CHIP_RETRY_MS = 12_000;
const HOME_CHIP_RETRY_DELAY_MS = 300;
const HOME_CHIP_CLICK_DEBOUNCE_MS = 1_500;
const HOME_CHIP_READY_GRACE_MS = 2_000;
const HOME_CHIP_POST_SELECT_MONITOR_MS = 4_000;
const HOME_CHIP_REVEAL_DELAY_MS = 120;
const HOME_CHIP_MASK_MAX_MS = 1_200;

const NAH_TIP = 'Send YouTube’s real “Not interested” for this video.';
const HATE_TIP = 'Send YouTube’s real “Don’t recommend channel” for this creator.';
const NAH_UNAVAIL =
  'Not available yet — this video hasn’t been seen as a recommendation card with YouTube’s real feedback action.';
const HATE_UNAVAIL =
  'YouTube hasn’t exposed a real “Don’t recommend channel” action for this creator in this session yet.';

// Shown as a toast when a grayed-out button is clicked.
const NAH_REASON =
  '“Less like this” isn’t available for this video yet. YouTube only exposes a real “Not interested” action on recommendation cards — so we can only send it for videos we’ve seen as a card. Browse Home, Search, or the Up-next sidebar until this video appears there, then come back.';
const HATE_REASON =
  '“Don’t recommend channel” isn’t available yet. We haven’t captured YouTube’s real “Don’t recommend channel” action for this creator this session. Browse a few of their videos as recommendation cards (Home / Search / Up-next), then return here.';

interface BtnDef {
  action: string;
  label: string;
  tip: string;
  ariaLabel?: string;
  icon?: 'thumbnail';
}

const BUTTONS: BtnDef[] = [
  { action: 'nah', label: 'Less like this', tip: NAH_UNAVAIL },
  { action: 'hate-channel', label: 'Don’t recommend channel', tip: HATE_UNAVAIL },
  { action: 'pause-history', label: '⏸ Pause history', tip: 'Open YouTube’s watch-history settings to pause or resume recording.' },
  {
    action: 'wipe',
    label: 'Forget recent',
    tip: IS_SAFARI ? 'Review and delete recent YouTube activity.' : 'Forget the current video, or review and delete recent YouTube activity.',
  },
  { action: 'find-comments', label: 'Find in comments', tip: 'Search all public comments and replies.' },
  {
    action: 'thumbnail',
    label: '',
    tip: 'Show the original thumbnail over the video.',
    ariaLabel: 'Show thumbnail',
    icon: 'thumbnail',
  },
  { action: 'info', label: 'ℹ Info', tip: 'Seth’s YouTube Fixer — settings, feedback log & undo.' },
];

const LABELS: Record<string, string> = { nah: 'Less like this', 'hate-channel': 'Don’t recommend channel' };
const SENT_LABELS: Record<string, string> = { nah: 'Less like this ✓', 'hate-channel': 'Won’t recommend ✓' };

interface ActionState {
  token?: string;
  undoToken?: string;
  activeId?: string;
  activeUndoToken?: string;
}

type FeedbackAction = 'nah' | 'hate-channel';
const buttons: Record<string, HTMLButtonElement> = {};
const state: Record<FeedbackAction, ActionState> = { nah: {}, 'hate-channel': {} };
// Repeated player updates and toolbar replacements must respect a request in flight.
const pendingFeedback = new Map<string, { label: string }>();
let current: { videoId?: string; channelId?: string; channelName?: string; title?: string } = {};
let watchSince = 0; // when this page first showed the current video
let settings: SyfSettings = { ...DEFAULT_SETTINGS };
let historyInfo: { token?: string | null; paused?: boolean | null; found?: boolean } = {};
let commentSearchOpening = false;
let thumbnailOverlay: HTMLElement | null = null;
let thumbnailHost: HTMLElement | null = null;
let thumbnailVideo: HTMLVideoElement | null = null;
let thumbnailWasPlaying = false;
let thumbnailKeyHandler: ((e: KeyboardEvent) => void) | null = null;
const membersOnlyVideos = new Map<string, MemberVideoState>();
let membersOnlyStyle: HTMLStyleElement | undefined;

function renderMembersOnlyFilter(): void {
  document.documentElement.classList.toggle('syf-hide-members-only', !!settings.hideMembersOnly);
  if (!settings.hideMembersOnly) {
    membersOnlyStyle?.remove();
    membersOnlyStyle = undefined;
    return;
  }
  if (!membersOnlyStyle) {
    membersOnlyStyle = document.createElement('style');
    membersOnlyStyle.id = 'syf-members-only-rules';
    document.documentElement.appendChild(membersOnlyStyle);
  }
  const exceptions = Array.isArray(settings.membersOnlyChannelExceptions) ? settings.membersOnlyChannelExceptions : [];
  membersOnlyStyle.textContent = membersOnlyCss(membersOnlyVideos.values(), exceptions.map((item) => item.channelId));
}

function applySettings(s: SyfSettings): void {
  settings = s;
  playlists.enable(s.rememberPlaylists !== false);
  const hideRecommendedPlaylists = !!(s.hideRecommendedPlaylists ?? s.hideHomePlaylists);
  document.documentElement.classList.toggle('syf-hide-shorts', !!s.hideShorts);
  document.documentElement.classList.toggle('syf-hide-recommended-playlists', hideRecommendedPlaylists);
  renderMembersOnlyFilter();
  updateHistoryButton();
  updateFindCommentsButton();
  scheduleHomeChipMemory();
}

// "Find in comments" is a normal (ready) button once an API key exists; it stays
// grayed (the "unavailable" look) only until a key is entered — clicking the gray
// one opens settings to add the key.
function updateFindCommentsButton(): void {
  const b = buttons['find-comments'];
  if (!b) return;
  b.disabled = commentSearchOpening;
  b.textContent = commentSearchOpening ? 'Opening…' : 'Find in comments';
  b.setAttribute('aria-busy', String(commentSearchOpening));
  if (commentSearchOpening) {
    b.dataset.state = 'loading';
    b.title = 'Opening comment search…';
    return;
  }
  const hasKey = !!settings.apiKey;
  b.dataset.state = hasKey ? 'ready' : 'disabled';
  b.title = hasKey
    ? 'Search all public comments and replies on this video.'
    : 'Add a YouTube Data API key (in settings) to search comments.';
}

function updateHistoryButton(): void {
  const b = buttons['pause-history'];
  if (!b || b.dataset.state === 'loading') return; // don't stomp the "Working…" affordance
  const paused = settings.lastHistoryPaused;
  b.textContent = paused ? '▶ Resume history' : '⏸ Pause history';
  b.title = paused
    ? 'Resume YouTube watch history (start recording again).'
    : 'Pause YouTube watch history (stop recording what you watch).';
}

// "YouTube changed its code" backoff with an optional "don't show again".
const BACKOFF_MESSAGES: Record<string, string> = {
  history:
    'YouTube appears to have changed its code, so pausing watch history from here no longer works. You can still use YouTube’s own “Pause watch history” control. (Reset this from the extension settings → Reset data.)',
};
function showBackoff(key: string): void {
  if (settings.dismissedWarnings?.[key]) return;
  document.getElementById('syf-backoff')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'syf-backoff';
  overlay.className = 'syf-modal';
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
  const panel = document.createElement('div');
  panel.className = 'syf-modal-panel';
  panel.innerHTML = `<div class="syf-modal-head"><strong>Heads up</strong></div>
    <div class="syf-wipe-body">
      <p class="syf-wipe-note">${BACKOFF_MESSAGES[key] || 'This feature isn’t working — YouTube may have changed its code.'}</p>
      <label class="syf-bo-check"><input type="checkbox" id="syf-bo-dont" /> Don’t show this again</label>
      <div class="syf-wipe-actions"><button class="syf-btn" id="syf-bo-ok">OK</button></div>
    </div>`;
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  panel.querySelector('#syf-bo-ok')!.addEventListener('click', () => {
    if ((panel.querySelector('#syf-bo-dont') as HTMLInputElement).checked) {
      chrome.runtime
        ?.sendMessage?.({
          type: 'SYF_PATCH_SETTINGS',
          patch: { dismissedWarnings: { ...(settings.dismissedWarnings || {}), [key]: true } },
        } as SyfMessage)
        .catch(() => {});
    }
    overlay.remove();
  });
}

async function toggleHistory(): Promise<void> {
  const b = buttons['pause-history'];
  if (!b) return;
  const prev = b.textContent;
  b.disabled = true;
  b.dataset.state = 'loading';
  b.textContent = 'Working…';
  let res: DirectHistoryResult | undefined = await toggleHistoryFromActiveTab();
  if (!IS_SAFARI && !res?.ok && !res?.attemptedSubmit) {
    try {
      res = (await chrome.runtime.sendMessage({
        type: 'SYF_HISTORY',
        action: 'toggle',
        authUser: activeAuthUser(),
        pageId: activePageId(),
      } as SyfMessage)) as DirectHistoryResult | undefined;
    } catch {
      res = undefined; // worker gone or extension updated: restore the button below
    }
  }
  b.disabled = false;
  b.dataset.state = 'ready';
  if (res?.ok && typeof res.paused === 'boolean') {
    settings = { ...settings, lastHistoryPaused: res.paused };
    chrome.runtime
      ?.sendMessage?.({ type: 'SYF_PATCH_SETTINGS', patch: { lastHistoryPaused: res.paused } } as SyfMessage)
      .catch(() => {});
    updateHistoryButton();
    showToast(res.paused ? 'Watch history paused.' : 'Watch history resumed.');
  } else if (res?.ok) {
    // Toggle submitted, but we couldn't read the new on/off state (e.g. a
    // non-English layout where the label wasn't parsed). Report honestly rather
    // than guessing a direction; the cached label is left as-is.
    updateHistoryButton();
    showToast('Watch history toggled. Open YouTube’s History settings to confirm the new state.');
  } else if (res?.error === 'no-control') {
    // Genuine: page parsed but the control is gone (YouTube changed its code).
    b.textContent = prev || '⏸ Pause history';
    showBackoff('history');
  } else {
    // Transient (slow load / signed out / submit failed) — don't cry wolf.
    b.textContent = prev || '⏸ Pause history';
    showToast('Couldn’t reach watch history (slow load or signed out?). Try again, or use YouTube’s own settings.');
  }
}
chrome.storage.local.get(SETTINGS_KEY).then((o) => applySettings({ ...DEFAULT_SETTINGS, ...(o[SETTINGS_KEY] ?? {}) }));
chrome.storage.onChanged.addListener((changes, area) => {
  // An undo or reset in Settings or another tab must retire the old controls immediately.
  if (area === 'local' && (changes[ACTIONLOG_KEY] || (changes[FEEDBACK_KEY] && !changes[FEEDBACK_KEY].newValue))) {
    const log = changes[ACTIONLOG_KEY]?.newValue;
    // Reset removes the cache. Account switches replace the action log with an empty list.
    if (!Array.isArray(log) || !log.length) pendingFeedback.clear();
    clearAvailability();
    void refreshAvailability();
  }
  if (area === 'local' && changes[SETTINGS_KEY]) {
    applySettings({ ...DEFAULT_SETTINGS, ...(changes[SETTINGS_KEY].newValue ?? {}) });
  }
});

function getVideoId(): string | null {
  const u = new URL(location.href);
  return u.pathname === '/watch' ? u.searchParams.get('v') : null;
}

function thumbnailUrls(videoId: string): string[] {
  const id = encodeURIComponent(videoId);
  return [
    `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
    `https://i.ytimg.com/vi/${id}/sddefault.jpg`,
    `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
  ];
}

function findPlayerHost(): HTMLElement | null {
  return playerHost();
}

function updateThumbnailButton(): void {
  const btn = buttons.thumbnail;
  if (!btn) return;
  btn.dataset.state = thumbnailOverlay ? 'active' : 'ready';
  btn.title = thumbnailOverlay ? 'Hide thumbnail.' : 'Show the original thumbnail over the video.';
  btn.setAttribute('aria-label', thumbnailOverlay ? 'Hide thumbnail' : 'Show thumbnail');
}

function closeThumbnailOverlay(resumePlayback = true): void {
  thumbnailOverlay?.remove();
  thumbnailOverlay = null;
  thumbnailHost?.classList.remove('syf-thumbnail-host');
  thumbnailHost = null;
  if (thumbnailKeyHandler) {
    document.removeEventListener('keydown', thumbnailKeyHandler, true);
    thumbnailKeyHandler = null;
  }
  if (resumePlayback && thumbnailWasPlaying && thumbnailVideo?.isConnected) {
    thumbnailVideo.play().catch(() => {});
  }
  thumbnailVideo = null;
  thumbnailWasPlaying = false;
  updateThumbnailButton();
}

function showThumbnailUnavailable(overlay: HTMLElement): void {
  overlay.querySelector<HTMLImageElement>('.syf-thumbnail-img')?.remove();
  if (overlay.querySelector('.syf-thumbnail-fallback')) return;
  const fallback = document.createElement('div');
  fallback.className = 'syf-thumbnail-fallback';
  fallback.textContent = 'Thumbnail unavailable';
  overlay.appendChild(fallback);
}

function showThumbnailOverlay(): void {
  const videoId = current.videoId || getVideoId();
  if (!videoId) {
    showToast('No current YouTube video found.');
    return;
  }
  const host = findPlayerHost();
  if (!host) {
    showToast('The video player is not ready yet.');
    return;
  }

  closeThumbnailOverlay(false);
  thumbnailHost = host;
  thumbnailHost.classList.add('syf-thumbnail-host');

  const overlay = document.createElement('div');
  overlay.id = 'syf-thumbnail-overlay';
  overlay.className = 'syf-thumbnail-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Video thumbnail');
  overlay.tabIndex = -1;

  const img = document.createElement('img');
  img.className = 'syf-thumbnail-img';
  img.alt = current.title ? `Thumbnail for ${current.title}` : 'Video thumbnail';
  const urls = thumbnailUrls(videoId);
  let urlIndex = 0;
  const useNextUrl = () => {
    urlIndex += 1;
    if (urlIndex < urls.length) {
      img.src = urls[urlIndex];
    } else {
      showThumbnailUnavailable(overlay);
    }
  };
  img.addEventListener('error', useNextUrl);
  img.addEventListener('load', () => {
    // Missing max-res thumbnails can come back as tiny placeholder art. Prefer
    // the next real size instead of showing the placeholder as "the thumbnail."
    if (urlIndex < 2 && img.naturalWidth <= 160 && img.naturalHeight <= 120) useNextUrl();
  });
  img.src = urls[urlIndex];

  const close = document.createElement('button');
  close.className = 'syf-thumbnail-close';
  close.type = 'button';
  close.title = 'Close thumbnail';
  close.setAttribute('aria-label', 'Close thumbnail');
  close.textContent = '✕';
  close.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeThumbnailOverlay();
  });

  overlay.append(img, close);
  host.appendChild(overlay);
  thumbnailOverlay = overlay;

  thumbnailVideo = host.querySelector<HTMLVideoElement>('video') || document.querySelector<HTMLVideoElement>('video.html5-main-video');
  thumbnailWasPlaying = !!thumbnailVideo && !thumbnailVideo.paused && !thumbnailVideo.ended;
  if (thumbnailWasPlaying) thumbnailVideo?.pause();

  thumbnailKeyHandler = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !thumbnailOverlay) return;
    e.preventDefault();
    e.stopPropagation();
    closeThumbnailOverlay();
  };
  document.addEventListener('keydown', thumbnailKeyHandler, true);
  updateThumbnailButton();
  requestAnimationFrame(() => close.focus());
}

function toggleThumbnailOverlay(): void {
  if (thumbnailOverlay) closeThumbnailOverlay();
  else showThumbnailOverlay();
}

// --- YouTube Home topic-chip memory -----------------------------------------
// YouTube's Home topic chips are currently single-select and reset to "All" on a
// refresh. We remember the last non-All chip the user clicked, then replay that
// UI click on the next Home load. This deliberately uses YouTube's own DOM/UI
// action instead of fabricating internal browse requests.
let autoSelectingHomeChip = false;
let homeChipTimer: ReturnType<typeof setTimeout> | null = null;
let homeChipRetryUntil = 0;
let homeChipRetryStartedAt = 0;
let lastHomeChipAutoKey = '';
let lastHomeChipAutoAt = 0;
let homeChipRevealTimer: ReturnType<typeof setTimeout> | null = null;
let homeChipMaskTimer: ReturnType<typeof setTimeout> | null = null;

function isHomePage(): boolean {
  return location.pathname === '/';
}

function normalizeChipLabel(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function homeChips(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(HOME_CHIP_SELECTOR)).filter((c) =>
    normalizeChipLabel(c.textContent) && c.getAttribute('chip-style') !== 'STYLE_EXPLORE_LAUNCHER_CHIP' && !c.classList.contains('more-drawer'));
}

function chipLabel(chip: HTMLElement): string {
  return normalizeChipLabel(chip.textContent);
}

function isChipSelected(chip: HTMLElement): boolean {
  const button = chip.querySelector<HTMLElement>('button[aria-selected], button[aria-pressed]');
  return (
    chip.hasAttribute('selected') ||
    chip.classList.contains('iron-selected') ||
    chip.classList.contains('selected') ||
    chip.getAttribute('aria-pressed') === 'true' ||
    chip.getAttribute('aria-selected') === 'true' ||
    button?.getAttribute('aria-selected') === 'true' ||
    button?.getAttribute('aria-pressed') === 'true'
  );
}

function isAllChip(chip: HTMLElement, chips = homeChips()): boolean {
  return chip.classList.contains('all-chip-renderer') || chipLabel(chip).toLowerCase() === 'all' || chips[0] === chip;
}

function chipClickTarget(chip: HTMLElement): HTMLElement {
  return chip.querySelector<HTMLElement>('chip-shape button, button, a') || chip;
}

function chipHasData(chip: HTMLElement): boolean {
  const data = (chip as any).data;
  return !!data && (typeof data !== 'object' || Object.keys(data).length > 0);
}

function isVisibleChip(chip: HTMLElement): boolean {
  const rect = chip.getBoundingClientRect();
  return chip.isConnected && rect.width > 4 && rect.height > 4;
}

function isHomeChipReady(chip: HTMLElement, chips: HTMLElement[]): boolean {
  if (!isVisibleChip(chip)) return false;
  const clickTarget = chipClickTarget(chip);
  if ((clickTarget as HTMLButtonElement).disabled || clickTarget.getAttribute('aria-disabled') === 'true') return false;
  if (isAllChip(chip, chips)) return true;

  // On current YouTube the Polymer data lands shortly after the chip node. Wait
  // briefly so the replay click hits a hydrated chip, then fall back to the DOM
  // click path for compatibility if YouTube stops exposing that expando.
  return chipHasData(chip) || Date.now() - homeChipRetryStartedAt >= HOME_CHIP_READY_GRACE_MS;
}

function homeGridHasVisibleItems(): boolean {
  const contents = document.querySelector<HTMLElement>("ytd-browse[page-subtype='home'] ytd-rich-grid-renderer #contents");
  if (!contents) return false;
  return Array.from(contents.children).some((child) => {
    const el = child as HTMLElement;
    const rect = el.getBoundingClientRect();
    return rect.width > 20 && rect.height > 20;
  });
}

function rememberedHomeChipMatchesAccount(): boolean {
  const saved = settings.rememberedHomeChip;
  if (!saved) return false;
  if (saved.accountId && ytConfig?.accountId && saved.accountId !== ytConfig.accountId) return false;
  if (saved.authUser && ytConfig?.authUser && saved.authUser !== String(ytConfig.authUser)) return false;
  if (saved.pageId && activePageId() && normalizePageId(saved.pageId) !== activePageId()) return false;
  return true;
}

function setHomeChipApplying(on: boolean, revealDelay = 0): void {
  if (homeChipRevealTimer) {
    clearTimeout(homeChipRevealTimer);
    homeChipRevealTimer = null;
  }
  if (!on) {
    if (homeChipMaskTimer) {
      clearTimeout(homeChipMaskTimer);
      homeChipMaskTimer = null;
    }
    if (!document.documentElement.classList.contains('syf-home-chip-applying')) return;
    homeChipRevealTimer = setTimeout(() => {
      homeChipRevealTimer = null;
      document.documentElement.classList.remove('syf-home-chip-applying');
    }, revealDelay);
    return;
  }
  if (document.documentElement.classList.contains('syf-home-chip-applying')) return;
  document.documentElement.classList.add('syf-home-chip-applying');
  homeChipMaskTimer = setTimeout(() => {
    homeChipMaskTimer = null;
    setHomeChipApplying(false);
  }, HOME_CHIP_MASK_MAX_MS);
}

function scheduleHomeChipMemory(delay = 0, extendWindow = true): void {
  if (!isHomePage()) {
    homeChipRetryUntil = 0;
    homeChipRetryStartedAt = 0;
    setHomeChipApplying(false);
    if (homeChipTimer) {
      clearTimeout(homeChipTimer);
      homeChipTimer = null;
    }
    return;
  }
  if (extendWindow) {
    const now = Date.now();
    if (!homeChipRetryStartedAt || now > homeChipRetryUntil) homeChipRetryStartedAt = now;
    homeChipRetryUntil = Math.max(homeChipRetryUntil, now + HOME_CHIP_RETRY_MS);
  }
  if (homeChipTimer) return;
  homeChipTimer = setTimeout(() => {
    homeChipTimer = null;
    const done = ensureHomeChipMemory();
    if (!done && Date.now() < homeChipRetryUntil) scheduleHomeChipMemory(HOME_CHIP_RETRY_DELAY_MS, false);
  }, delay);
}

function ensureHomeChipMemory(): boolean {
  if (!isHomePage()) return true;
  const now = Date.now();
  const saved = settings.rememberedHomeChip;
  const wanted = normalizeChipLabel(saved?.label);
  if (settings.rememberHomeChip === false || !wanted || !rememberedHomeChipMatchesAccount()) {
    homeChipRetryStartedAt = 0;
    setHomeChipApplying(false);
    return true;
  }

  const chips = homeChips();
  if (!chips.length) {
    setHomeChipApplying(false);
    return false;
  }
  const selected = chips.find(isChipSelected);
  const selectedLabel = selected ? chipLabel(selected) : '';
  const key = `${wanted}\n${saved?.updatedAt ?? 0}\n${location.href}`;
  if (selectedLabel === wanted) {
    setHomeChipApplying(false, HOME_CHIP_REVEAL_DELAY_MS);
    const justClickedThisChip = lastHomeChipAutoKey === key && now - lastHomeChipAutoAt < HOME_CHIP_POST_SELECT_MONITOR_MS;
    if (!justClickedThisChip) homeChipRetryStartedAt = 0;
    return !justClickedThisChip;
  }

  // Respect any non-All chip that YouTube or the user has already selected. The
  // common refresh/default case is "All", which is the only state we override.
  if (selected && !isAllChip(selected, chips)) {
    homeChipRetryStartedAt = 0;
    setHomeChipApplying(false);
    return true;
  }

  const target = chips.find((chip) => chipLabel(chip) === wanted);
  if (!target) {
    if (now >= homeChipRetryUntil) {
      homeChipRetryStartedAt = 0;
      setHomeChipApplying(false);
    }
    return false;
  }

  if (!isHomeChipReady(target, chips)) {
    setHomeChipApplying(false);
    return false;
  }

  if (lastHomeChipAutoKey === key && now - lastHomeChipAutoAt < HOME_CHIP_CLICK_DEBOUNCE_MS) return false;
  lastHomeChipAutoKey = key;
  lastHomeChipAutoAt = now;

  const clickTarget = chipClickTarget(target);
  autoSelectingHomeChip = true;
  if (homeGridHasVisibleItems()) setHomeChipApplying(true);
  // A DOM click also works offscreen. scrollIntoView can scroll overflow-hidden
  // ancestors independently of YouTube's carousel/arrow state, clipping earlier
  // chips with no way back. Let YouTube own the strip position and navigation.
  clickTarget.click();
  setTimeout(() => {
    autoSelectingHomeChip = false;
  }, 0);
  return false;
}

function showHomeChipToast(message: string, chip: HTMLElement): void {
  document.getElementById('syf-home-chip-toast')?.remove();
  const t = document.createElement('div');
  t.id = 'syf-home-chip-toast';
  t.className = 'syf-home-chip-toast';
  t.textContent = message;
  t.addEventListener('click', () => t.remove());
  document.body.appendChild(t);

  const chipRect = chip.getBoundingClientRect();
  const barRect = chip.closest('ytd-feed-filter-chip-bar-renderer')?.getBoundingClientRect();
  const rect = chipRect.width > 0 && chipRect.height > 0 ? chipRect : barRect;
  if (rect) {
    const left = Math.min(Math.max(rect.left + rect.width / 2, 140), window.innerWidth - 140);
    const top = Math.min(Math.max(rect.bottom + 8, 72), window.innerHeight - 80);
    t.style.left = `${left}px`;
    t.style.top = `${top}px`;
  }

  requestAnimationFrame(() => t.classList.add('syf-home-chip-toast-show'));
  setTimeout(() => {
    t.classList.remove('syf-home-chip-toast-show');
    setTimeout(() => t.remove(), 200);
  }, 2250);
}

function clickAllHomeChip(chips = homeChips()): void {
  const allChip = chips.find((chip) => isAllChip(chip, chips));
  if (!allChip || isChipSelected(allChip)) return;
  const clickTarget = chipClickTarget(allChip);
  autoSelectingHomeChip = true;
  clickTarget.click();
  setTimeout(() => {
    autoSelectingHomeChip = false;
  }, 0);
}

function clearRememberedHomeChip(chip: HTMLElement, selectAll = false, showToast = true): void {
  homeChipRetryUntil = 0;
  homeChipRetryStartedAt = 0;
  setHomeChipApplying(false);
  if (homeChipTimer) {
    clearTimeout(homeChipTimer);
    homeChipTimer = null;
  }
  const chips = homeChips();
  settings = { ...settings, rememberedHomeChip: null };
  chrome.runtime
    ?.sendMessage?.({ type: 'SYF_PATCH_SETTINGS', patch: { rememberedHomeChip: null } } as SyfMessage)
    .catch(() => {});
  if (selectAll) setTimeout(() => clickAllHomeChip(chips), 0);
  if (showToast) showHomeChipToast("Seth's YouTube Fixer forgot this Home chip.", chip);
}

function onHomeChipUserClick(e: MouseEvent): void {
  if (!e.isTrusted || autoSelectingHomeChip || settings.rememberHomeChip === false || !isHomePage()) return;
  const chip = (e.target as Element | null)?.closest?.(HOME_CHIP_SELECTOR) as HTMLElement | null;
  if (!chip) return;
  const chips = homeChips();
  const label = chipLabel(chip);
  if (!label) return;

  if (isAllChip(chip, chips)) {
    if (settings.rememberedHomeChip) {
      clearRememberedHomeChip(chip, false, false);
    }
    return;
  }

  if (isChipSelected(chip)) {
    clearRememberedHomeChip(chip, true);
    return;
  }

  const rememberedHomeChip: NonNullable<SyfSettings['rememberedHomeChip']> = {
    label,
    updatedAt: Date.now(),
  };
  if (ytConfig?.accountId) rememberedHomeChip.accountId = String(ytConfig.accountId);
  const authUser = activeAuthUser();
  if (authUser) rememberedHomeChip.authUser = authUser;
  const pageId = activePageId();
  if (pageId) rememberedHomeChip.pageId = pageId;
  settings = { ...settings, rememberedHomeChip };
  chrome.runtime
    ?.sendMessage?.({ type: 'SYF_PATCH_SETTINGS', patch: { rememberedHomeChip } } as SyfMessage)
    .catch(() => {});
  showHomeChipToast(`Seth's YouTube Fixer will remember that: "${label}".`, chip);
}

// --- authenticated feedback submission (POST /youtubei/v1/feedback) ---
// This used to live in the MAIN-world page bridge, where it was reachable (and forgeable)
// by any script on the page. It now runs HERE, in the isolated world: we read SAPISID from
// document.cookie (the same value the page sees — it isn't HttpOnly) and build the
// SAPISIDHASH ourselves. The page's PUBLIC innertube config (api key + client context)
// arrives via a YT_CONFIG message from the bridge. A page-world script has no way to
// trigger this, which closes the forgeable-REPLAY write primitive.
const YT_ORIGIN = youtubeOrigin(location.href);
let ytConfig: {
  apiKey?: string;
  context?: unknown;
  clientName?: unknown;
  clientVersion?: unknown;
  accountId?: string;
  authUser?: string;
  pageId?: string;
} | null = null;

function getCookie(name: string): string {
  const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : '';
}
async function sha1Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function sapisidHash(): Promise<string> {
  const sap = getCookie('SAPISID') || getCookie('__Secure-3PAPISID') || getCookie('__Secure-1PAPISID');
  if (!sap) throw new Error('Sign in to YouTube in this browser before sending feedback.');
  const ts = Math.floor(Date.now() / 1000);
  return `SAPISIDHASH ${ts}_${await sha1Hex(`${ts} ${sap} ${YT_ORIGIN}`)}`;
}

// The bridge loads before us but ytcfg may not be populated yet, so poll for the config
// until it arrives (then stop). ytConfig persists across SPA navigations.
function requestConfig(): void {
  window.postMessage({ __syf: true, dir: 'to-page', type: 'REQUEST_CONFIG' }, location.origin);
}
let cfgTries = 0;
const cfgTimer = setInterval(() => {
  if (ytConfig || cfgTries++ > 20) clearInterval(cfgTimer);
  else requestConfig();
}, 500);
requestConfig();

// Tell the SW which account is active so it can clear stale per-account tokens on a switch
// and route helper tabs (My Activity / History) to the active account slot.
// Deduped per page so re-posted config (every SPA nav) doesn't spam the SW; an empty id (e.g.
// signed-out, or ytcfg field absent) is ignored so we behave exactly as before.
let lastReportedAccount: string | null = null;
function normalizePageId(v: unknown): string {
  const s = String(v ?? '').trim();
  return /^\d+$/.test(s) ? s : '';
}

function reportAccount(accountId?: string, authUser?: string, pageId?: string): void {
  const key = `${accountId || ''}\n${authUser || ''}\n${normalizePageId(pageId)}`;
  if (!accountId || key === lastReportedAccount) return;
  lastReportedAccount = key;
  chrome.runtime?.sendMessage?.({ type: 'SYF_ACCOUNT', accountId, authUser, pageId: normalizePageId(pageId) } as SyfMessage).catch(() => {});
}

const MY_ACTIVITY_URL = 'https://myactivity.google.com/product/youtube';
function activeAuthUser(): string {
  const s = String(ytConfig?.authUser ?? '').trim();
  return /^\d+$/.test(s) ? s : '';
}
function activePageId(): string {
  return normalizePageId(ytConfig?.pageId);
}

function youtubeActivityUrl(): string {
  const pageId = activePageId();
  const u = new URL(pageId ? `https://myactivity.google.com/b/${pageId}/product/youtube` : MY_ACTIVITY_URL);
  const authUser = activeAuthUser();
  if (authUser) u.searchParams.set('authuser', authUser);
  if (pageId) u.searchParams.set('pageId', pageId);
  return u.href;
}

function youtubeActivityLink(): string {
  return `<a class="syf-activity-link" href="${youtubeActivityUrl()}" target="_blank" rel="noopener">YouTube activity</a>`;
}

const accountMismatch = { ok: false, error: 'account-mismatch', attemptedSubmit: false };

function matchesOwner(expected: FeedbackOwner, cfg: Partial<FeedbackOwner> | null | undefined): boolean {
  const actual = feedbackOwner(cfg);
  return !!actual && actual.accountId === expected.accountId && actual.authUser === expected.authUser && actual.pageId === expected.pageId;
}

async function replayLogAction(msg: Extract<SyfMessage, { type: 'SYF_DO_REPLAY' }>): Promise<any> {
  if (!msg.owner || !matchesOwner(msg.owner, ytConfig)) return accountMismatch;
  // Force a fresh page-world config read before using an idle tab's session.
  const previous = ytConfig;
  requestConfig();
  for (let i = 0; i < 10 && ytConfig === previous; i++) await new Promise(r => setTimeout(r, 100));
  if (ytConfig === previous || !matchesOwner(msg.owner, ytConfig)) return accountMismatch;
  const log = (await chrome.storage.local.get(ACTIONLOG_KEY))[ACTIONLOG_KEY];
  const entry = Array.isArray(log) ? log.find(item => item.id === msg.id) : undefined;
  const token = replayToken(entry, msg.kind);
  if (!token || !matchesOwner(msg.owner, entry?.owner)) return { ok: false, error: 'stale-action' };
  return replay(token, msg.kind === 'undo' ? 'undo' : 'apply', msg.owner);
}

async function submitFeedback(token: string, owner?: FeedbackOwner): Promise<any> {
  // Give a just-loaded page a moment to deliver its config before giving up.
  for (let i = 0; i < 25 && !ytConfig?.context; i++) await new Promise((r) => setTimeout(r, 100));
  const cfg = ytConfig;
  if (!cfg?.context) return { ok: false, error: 'no-config' };
  try {
    const authorization = await sapisidHash();
    if (owner && (!matchesOwner(owner, cfg) || !matchesOwner(owner, ytConfig))) return accountMismatch;
    const res = await fetch(`${YT_ORIGIN}/youtubei/v1/feedback?key=${cfg.apiKey}&prettyPrint=false`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Authorization: authorization,
        'X-Origin': YT_ORIGIN,
        // Target the account the user is actually viewing, not a hardcoded slot 0 — otherwise a
        // multi-login user who switched accounts would submit feedback as their primary account.
        'X-Goog-AuthUser': String(cfg.authUser ?? '0'),
        'X-Youtube-Client-Name': String(cfg.clientName ?? 1),
        'X-Youtube-Client-Version': String(cfg.clientVersion ?? ''),
      },
      body: JSON.stringify({
        context: cfg.context,
        feedbackTokens: [token],
        isFeedbackTokenUnencrypted: false,
        shouldMerge: false,
      }),
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json, owner: feedbackOwner(cfg) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

// `mode` is unused now (kept for call-site clarity); a 12s guard keeps the UI from hanging.
function replay(token: string, _mode: 'apply' | 'undo', owner?: FeedbackOwner): Promise<any> {
  return Promise.race([
    submitFeedback(token, owner),
    new Promise<any>((resolve) => setTimeout(() => resolve({ ok: false, error: 'timeout' }), 12000)),
  ]);
}
function replayOk(res: any): boolean {
  return res?.ok === true && res?.json?.feedbackResponses?.[0]?.isProcessed === true;
}

interface DirectHistoryResult extends HistoryResult {
  attemptedSubmit?: boolean;
}

function historyTextOf(t: any): string {
  try {
    if (typeof t === 'string') return t;
    if (t?.runs) return t.runs.map((r: any) => r.text).join('');
    if (t?.simpleText) return t.simpleText;
    if (typeof t?.content === 'string') return t.content;
  } catch {
    /* noop */
  }
  return '';
}

function findHistoryToggleByIcon(data: any): { token: string | null; paused: boolean | null } {
  let token: string | null = null;
  let paused: boolean | null = null;
  const seen = new WeakSet<object>();
  (function walk(o: any, d: number, icon: string) {
    if (token || !o || typeof o !== 'object' || d > 40 || seen.has(o)) return;
    seen.add(o);
    if (Array.isArray(o)) {
      for (const x of o) walk(x, d + 1, icon);
      return;
    }
    const here = String(o.icon?.iconType || o.defaultIcon?.iconType || o.iconType || '').toUpperCase();
    if (here) icon = here;
    const ft =
      o.feedbackEndpoint && typeof o.feedbackEndpoint.feedbackToken === 'string'
        ? o.feedbackEndpoint.feedbackToken
        : typeof o.feedbackToken === 'string'
          ? o.feedbackToken
          : null;
    if (ft) {
      if (/PAUSE/.test(icon)) {
        token = ft;
        paused = false;
        return;
      }
      if (/PLAY|RESUME/.test(icon)) {
        token = ft;
        paused = true;
        return;
      }
    }
    for (const k of Object.keys(o)) walk(o[k], d + 1, icon);
  })(data, 0, '');
  return { token, paused };
}

function findHistoryToggleInData(data: any): { token: string | null; paused: boolean | null } {
  let token: string | null = null;
  let paused: boolean | null = null;
  const seen = new WeakSet<object>();
  (function walk(o: any) {
    if (token || !o || typeof o !== 'object' || seen.has(o)) return;
    seen.add(o);
    if (Array.isArray(o)) {
      for (const x of o) walk(x);
      return;
    }
    const label = (historyTextOf(o.text) || historyTextOf(o.title) || historyTextOf(o.content)).trim();
    if (/^pause watch history$/i.test(label) || /^turn on watch history$/i.test(label)) {
      paused = /^turn on/i.test(label);
      const s2 = new WeakSet<object>();
      (function dig(n: any, d: number) {
        if (token || !n || typeof n !== 'object' || d > 14 || s2.has(n)) return;
        s2.add(n);
        if (typeof n.feedbackToken === 'string') {
          token = n.feedbackToken;
          return;
        }
        for (const k of Object.keys(n)) dig(n[k], d + 1);
      })(o, 0);
    }
    for (const k of Object.keys(o)) walk(o[k]);
  })(data);
  if (!token) ({ token, paused } = findHistoryToggleByIcon(data));
  return { token, paused };
}

function jsonObjectAt(source: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (inString) {
      if (escape) escape = false;
      else if (c === '\\') escape = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

function parseYtInitialData(html: string): any {
  const scripts = Array.from(new DOMParser().parseFromString(html, 'text/html').scripts).map((s) => s.textContent || '');
  scripts.push(html);
  for (const script of scripts) {
    let pos = script.indexOf('ytInitialData');
    while (pos >= 0) {
      const start = script.indexOf('{', pos);
      if (start < 0) break;
      const raw = jsonObjectAt(script, start);
      if (raw) {
        try {
          return JSON.parse(raw);
        } catch {
          /* keep searching */
        }
      }
      pos = script.indexOf('ytInitialData', pos + 13);
    }
  }
  return null;
}

function activeHistoryUrl(): string {
  const u = new URL('/feed/history', YT_ORIGIN);
  const authUser = activeAuthUser();
  if (authUser) u.searchParams.set('authuser', authUser);
  return u.href;
}

async function toggleHistoryFromActiveTab(): Promise<DirectHistoryResult> {
  let info: { token: string | null; paused: boolean | null };
  try {
    const res = await fetch(activeHistoryUrl(), { credentials: 'include' });
    if (!res.ok) return { ok: false, error: `history-fetch-${res.status}` };
    const data = parseYtInitialData(await res.text());
    if (!data) return { ok: false, error: 'no-history-data' };
    info = findHistoryToggleInData(data);
  } catch (e) {
    return { ok: false, error: String(e) };
  }
  if (!info.token) return { ok: false, found: false, error: 'no-control' };

  const res = await replay(info.token, 'apply');
  const ok = replayOk(res);
  const known = typeof info.paused === 'boolean' ? info.paused : undefined;
  return {
    ok,
    found: true,
    attemptedSubmit: res?.error !== 'no-config',
    paused: ok ? (known === undefined ? undefined : !known) : known,
    error: ok ? undefined : res?.error || 'submit-failed',
  };
}

// --- button rendering ---
function renderButton(action: FeedbackAction): void {
  const btn = buttons[action];
  const s = state[action];
  if (!btn) return;
  const pending = pendingFeedback.get(`${current.videoId}:${action}`);
  if (pending) {
    btn.disabled = true;
    btn.dataset.state = 'loading';
    btn.textContent = pending.label;
  } else if (s.activeId) {
    btn.disabled = false;
    btn.dataset.state = 'sent';
    btn.textContent = SENT_LABELS[action];
    btn.title = s.activeUndoToken ? 'Click to undo.' : 'YouTube didn’t provide an undo option for this action.';
  } else if (s.token) {
    btn.disabled = false;
    btn.dataset.state = 'ready';
    btn.textContent = LABELS[action];
    btn.title = action === 'nah' ? NAH_TIP : HATE_TIP;
  } else {
    // Stay clickable so a click can explain WHY it's unavailable (toast).
    btn.disabled = false;
    btn.dataset.state = 'disabled';
    btn.textContent = LABELS[action];
    btn.title = action === 'nah' ? NAH_UNAVAIL : HATE_UNAVAIL;
  }
}

function showError(action: FeedbackAction, status?: number): void {
  const btn = buttons[action];
  btn.dataset.state = 'error';
  btn.textContent = 'Failed';
  btn.title = `YouTube didn’t confirm this action (status ${status ?? '?'}).`;
  setTimeout(() => renderButton(action), 3500);
}

async function onToggle(action: FeedbackAction): Promise<void> {
  // The URL can change before YouTube sends its navigation event or we render a frame.
  const target = current;
  if (!target.videoId || target.videoId !== getVideoId()) return;
  const key = `${target.videoId}:${action}`;
  if (pendingFeedback.has(key)) return;
  const s = state[action];
  const token = s.activeId ? s.activeUndoToken : s.token;
  if (!token) {
    if (s.activeId) showToast('YouTube didn’t provide an undo option for this action.');
    return;
  }
  const request = { label: s.activeId ? 'Undoing…' : 'Sending…' };
  pendingFeedback.set(key, request);
  renderButton(action);
  try {
    const res = await replay(token, s.activeId ? 'undo' : 'apply');
    if (pendingFeedback.get(key) !== request) return; // Reset or account switch while waiting.
    if (!replayOk(res)) {
      if (getVideoId() === target.videoId) showError(action, res?.status);
      return;
    }
    // Playback may have advanced during submission. Keep the original metadata and token together.
    const change: SyfMessage = s.activeId
      ? { type: 'SYF_MARK_UNDONE', id: s.activeId }
      : { type: 'SYF_LOG_ACTION', entry: {
          ...target,
          owner: res.owner,
          type: action === 'nah' ? 'notInterested' : 'dontRecommendChannel',
          source: 'app',
          actionToken: token,
          undoToken: s.undoToken,
        } };
    const result = await chrome.runtime.sendMessage(change);
    if (!result?.ok) throw new Error('Could not update feedback log');
  } catch {
    if (!notifyIfContextLost()) showToast('Couldn’t update the local feedback log. Check YouTube before trying again.');
  } finally {
    if (pendingFeedback.get(key) === request) pendingFeedback.delete(key);
  }
  await refreshAvailability();
}

// ytcfg belongs to the loaded document, and an account slot can be reused after a
// sign-out in another tab. Ask YouTube who this session is now.
async function isStillSignedInAs(owner: FeedbackOwner): Promise<boolean> {
  try {
    const res = await fetch(youtubeHomeUrl(), { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return false;
    const html = await res.text();
    return html.match(/"DATASYNC_ID":"([^"]+)"/)?.[1] === owner.accountId &&
      html.match(/"SESSION_INDEX":"?(\d+)/)?.[1] === owner.authUser;
  } catch {
    return false;
  }
}

function youtubeHomeUrl(): string {
  const home = new URL('/', YT_ORIGIN);
  const slot = new URL(location.href).searchParams.get('authuser');
  if (slot && /^\d+$/.test(slot)) home.searchParams.set('authuser', slot);
  return home.href;
}

async function forgetThisVideo(videoId: string): Promise<void> {
  // The dialog can stay open while autoplay moves on. Never forget a different video.
  const changed = () => {
    if (videoId === getVideoId()) return false;
    showToast('The video changed. Open Forget recent again to forget this one.');
    return true;
  };
  if (changed()) return;
  // There is no review step, so require a known account rather than guessing slot 0.
  const owner = feedbackOwner(ytConfig);
  if (!owner) {
    showToast('Couldn’t tell which YouTube account is active. Check that you’re signed in, reload the page and try again.');
    return;
  }
  showToast('Forgetting this video…');
  if (!await isStillSignedInAs(owner)) {
    showToast('Nothing was deleted: couldn’t confirm which account is signed in. Reload the page and try again.');
    return;
  }
  if (changed()) return;
  try {
    const result = await chrome.runtime.sendMessage({
      type: 'SYF_FORGET_VIDEO', videoId, since: watchSince, authUser: owner.authUser, pageId: owner.pageId,
    } satisfies SyfMessage);
    if (!result?.ok) throw new Error('not started');
  } catch {
    if (!notifyIfContextLost()) showToast('Couldn’t start forgetting this video. Please try again.');
    return;
  }
  playerHost()?.querySelector('video')?.pause();
  // A full load, not an SPA hop, so playback ends instead of moving to the miniplayer.
  location.assign(youtubeHomeUrl());
}

function openWipePresets(): void {
  document.getElementById('syf-wipe')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'syf-wipe';
  overlay.className = 'syf-modal';
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
  const panel = document.createElement('div');
  panel.className = 'syf-modal-panel';
  const presets = settings.wipePresetsMin?.length ? settings.wipePresetsMin : [15, 30, 60, 120];
  panel.innerHTML = `<div class="syf-modal-head"><strong>Forget recent ${youtubeActivityLink()}</strong><button class="syf-modal-close" title="Close">✕</button></div>
    <div class="syf-wipe-body">
      <div class="syf-forget-video" hidden>
        <button class="syf-btn" id="syf-forget-video">Forget I watched this video</button>
        <p class="syf-wipe-note"></p>
      </div>
      <p class="syf-wipe-note">Pick how far back to forget. The next step opens in a new tab and scans ${youtubeActivityLink()}. You’ll review the exact list before anything is deleted.</p>
      <div class="syf-wipe-presets">
        ${presets.map((m) => `<button class="syf-btn syf-wipe-preset" data-min="${m}">Last ${m} min</button>`).join('')}
        <span class="syf-wipe-custom"><input id="syf-wipe-cmin" type="number" min="1" max="1440" placeholder="custom" /> min
          <button class="syf-btn" id="syf-wipe-go">Go</button></span>
      </div>
    </div>`;
  panel.querySelector('.syf-modal-close')!.addEventListener('click', () => overlay.remove());
  const videoId = getVideoId();
  // Safari can't run the background My Activity tab this needs.
  if (videoId && !IS_SAFARI) {
    const section = panel.querySelector<HTMLElement>('.syf-forget-video')!;
    const title = current.videoId === videoId ? current.title : undefined;
    section.querySelector('p')!.textContent =
      `Goes to YouTube Home and deletes ${title ? `“${title}”` : 'this video'} from your recent YouTube activity right away, with no review step. This can’t be undone.`;
    section.querySelector('button')!.addEventListener('click', () => {
      overlay.remove();
      void forgetThisVideo(videoId);
    });
    section.hidden = false;
  }
  const open = (m: number) => {
    overlay.remove();
    try {
      chrome.runtime
        ?.sendMessage?.({
          type: 'SYF_OPEN_PAGE',
          page: 'wipe',
          minutes: m,
          authUser: activeAuthUser(),
          pageId: activePageId(),
        } as SyfMessage)
        .then((result) => { if (result?.ok === false) showToast('Could not open My Activity. Check website permissions and try again.'); })
        .catch(() => notifyIfContextLost());
    } catch {
      notifyIfContextLost();
    }
  };
  panel.querySelectorAll('.syf-wipe-preset').forEach((b) =>
    b.addEventListener('click', () => open(Number((b as HTMLElement).dataset.min)))
  );
  const cmin = panel.querySelector('#syf-wipe-cmin') as HTMLInputElement;
  const go = () => {
    const v = Number(cmin.value);
    if (cmin.reportValidity() && v > 0) open(v);
  };
  panel.querySelector('#syf-wipe-go')!.addEventListener('click', go);
  cmin.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      go();
    }
  });
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
}

function openSettingsDialog(section?: 'comments'): void {
  if (IS_SAFARI || isMobileYouTube()) {
    void chrome.runtime.sendMessage({ type: 'SYF_OPEN_OPTIONS', section } satisfies SyfMessage).catch(() => notifyIfContextLost());
    return;
  }
  document.getElementById('syf-settings')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'syf-settings';
  overlay.className = 'syf-modal';
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
  const panel = document.createElement('div');
  panel.className = 'syf-modal-panel syf-settings-panel';
  panel.innerHTML = `<div class="syf-modal-head"><strong>Settings</strong><button class="syf-modal-close" title="Close">✕</button></div>
    <iframe class="syf-settings-iframe" title="Seth’s YouTube Fixer settings" src="${chrome.runtime.getURL('options/options.html')}${section ? '#comments' : ''}"></iframe>`;
  panel.querySelector('.syf-modal-close')!.addEventListener('click', () => overlay.remove());
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
}

async function openCommentSearchFromBar(): Promise<void> {
  if (commentSearchOpening) return;
  try {
    if (notifyIfContextLost()) return;
    if (!settings.apiKey?.trim()) {
      showToast('A YouTube Data API key is needed to search comments — opening settings…');
      openSettingsDialog('comments');
      return;
    }
    const videoId = getVideoId();
    if (!videoId) { showToast('Open a YouTube video to search its comments.'); return; }
    commentSearchOpening = true;
    updateFindCommentsButton();
    const response = await withTimeout(
      chrome.runtime.sendMessage({ type: 'SYF_OPEN_COMMENT_SEARCH', videoId,
        title: current.videoId === videoId ? current.title : undefined,
        expiresAt: Date.now() + 10_000 } as SyfMessage),
      10_000, 'The extension did not respond. Reload this YouTube page, then try Find in comments again.'
    );
    if (!response?.ok) throw new Error(response?.error || 'Could not open comment search. Please try again.');
  } catch (error) {
    console.warn(TAG, 'comment search open failed', error);
    if (!notifyIfContextLost()) showToast(error instanceof Error ? error.message : 'Could not open comment search. Please try again.');
  } finally {
    commentSearchOpening = false;
    updateFindCommentsButton();
  }
}

function onClick(action: string): void {
  if (action === 'info') {
    openSettingsDialog();
    return;
  }
  if (action === 'nah' || action === 'hate-channel') {
    const s = state[action];
    if (s.activeId || s.token) void onToggle(action);
    else showToast(action === 'nah' ? NAH_REASON : HATE_REASON);
    return;
  }
  if (action === 'wipe') {
    openWipePresets();
    return;
  }
  if (action === 'pause-history') {
    void toggleHistory();
    return;
  }
  if (action === 'find-comments') {
    void openCommentSearchFromBar();
    return;
  }
  if (action === 'thumbnail') {
    toggleThumbnailOverlay();
    return;
  }
  console.log(TAG, 'click:', action, '(not wired yet)');
}

function buildBar(): HTMLElement {
  const bar = document.createElement('div');
  bar.id = BAR_ID;
  bar.className = 'syf-bar';
  if (isMobileYouTube() || IS_SAFARI) bar.classList.add('syf-bar-mobile');

  for (const def of BUTTONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'syf-btn';
    if (def.icon) btn.classList.add(`syf-${def.icon}-btn`);
    btn.dataset.action = def.action;
    if (def.icon === 'thumbnail') {
      const icon = document.createElement('span');
      icon.className = 'syf-thumbnail-button-icon';
      icon.setAttribute('aria-hidden', 'true');
      btn.appendChild(icon);
      btn.setAttribute('aria-label', def.ariaLabel || def.tip);
    } else {
      btn.textContent = def.label;
    }
    btn.title = def.tip;
    btn.disabled = false; // clickable; availability is conveyed via data-state
    btn.dataset.state = ['info', 'wipe', 'pause-history', 'thumbnail'].includes(def.action) ? 'ready' : 'disabled';
    btn.addEventListener('click', () => onClick(def.action));
    bar.appendChild(btn);
    buttons[def.action] = btn;
  }
  updateHistoryButton();
  updateFindCommentsButton();
  updateThumbnailButton();
  return bar;
}

function findMount(): HTMLElement | null {
  return watchMount();
}

// Tracks the videoId we last sent a SYF_LOOKUP for, so ensureBar()'s per-tick
// schedule (MutationObserver / 3s poll / nav events) doesn't re-message the SW on
// every frame while idle/scrolling. Player context and action log updates refresh directly.
let lastRefreshedVideoId: string | null = null;
let lookupVersion = 0;

function syncWatchVideo(videoId: string | null): void {
  if ((current.videoId ?? null) === videoId) return;
  closeThumbnailOverlay(false);
  current = videoId ? { videoId } : {};
  watchSince = Date.now();
  // Never carry an actionable token across a route change, even during a slow lookup.
  clearAvailability();
}

function clearAvailability(): void {
  lastRefreshedVideoId = null;
  lookupVersion++;
  state.nah = {};
  state['hate-channel'] = {};
  renderButton('nah');
  renderButton('hate-channel');
}

async function refreshAvailability(): Promise<void> {
  const videoId = getVideoId();
  syncWatchVideo(videoId);
  if (!videoId || !buttons.nah?.isConnected || !buttons['hate-channel']?.isConnected) return;
  const version = ++lookupVersion;
  lastRefreshedVideoId = videoId;
  try {
    const r = (await chrome.runtime.sendMessage({
      type: 'SYF_LOOKUP',
      videoId,
      channelId: current.channelId,
    } as SyfMessage)) as LookupResult | undefined;
    if (version !== lookupVersion || videoId !== getVideoId()) return;
    if (!r?.ok) throw new Error('Lookup unavailable');
    state.nah = {
      token: r?.nahToken,
      undoToken: r?.nahUndoToken,
      activeId: r?.nahActive?.id,
      activeUndoToken: r?.nahActive?.undoToken,
    };
    state['hate-channel'] = {
      token: r?.hateToken,
      undoToken: r?.hateUndoToken,
      activeId: r?.hateActive?.id,
      activeUndoToken: r?.hateActive?.undoToken,
    };
    renderButton('nah');
    renderButton('hate-channel');
  } catch {
    if (version !== lookupVersion || videoId !== getVideoId()) return;
    clearAvailability(); // Retry a failed lookup on the next scheduled check.
    notifyIfContextLost(); // SW waking is fine; an orphaned context is not
  }
}

// After the extension is updated/reloaded, content scripts in already-open tabs
// are orphaned — chrome.runtime calls throw "context invalidated" and the buttons
// can never light up. Detect that and tell the user to reload (instead of failing
// silently). Common in dev because of frequent reloads.
let contextLostNotified = false;
function notifyIfContextLost(): boolean {
  let valid = true;
  try {
    valid = !!chrome.runtime?.id;
  } catch {
    valid = false;
  }
  if (!valid && !contextLostNotified) {
    contextLostNotified = true;
    showToast('Seth’s YouTube Fixer was updated — reload this page to reconnect. Buttons won’t work until you do.');
  }
  return !valid;
}

let detachMobileToolbar: (() => void) | undefined;

function ensureBar(): void {
  const videoId = getVideoId();
  syncWatchVideo(videoId);
  const existing = document.getElementById(BAR_ID);
  if (!existing || !videoId) {
    detachMobileToolbar?.();
    detachMobileToolbar = undefined;
  }
  if (!videoId) {
    existing?.remove();
    // Off a watch page: keep observing so we re-inject when the user navigates back.
    observeForChanges();
    return;
  }

  if (!existing) {
    const mount = findMount();
    if (!mount) {
      // Mount not in the DOM yet (hydrating) — keep observing until it appears.
      observeForChanges();
      return;
    }
    const bar = buildBar();
    mount.prepend(bar);
    if (bar.classList.contains('syf-bar-mobile')) detachMobileToolbar = mountMobileToolbar(bar);
    lastRefreshedVideoId = null; // YouTube can replace the entire mount without changing videos.
    console.log(TAG, 'bar injected for video', videoId);
    chrome.runtime?.sendMessage?.({ type: 'SYF_INJECTED', videoId } as SyfMessage).catch(() => {});
  }
  // Bar is present for this video. Stop the expensive whole-document observation;
  // the nav-event listeners + the 3s poll re-arm it after a navigation removes the
  // bar (see observeForChanges / schedule). Without this, every scroll-driven DOM
  // mutation kept firing schedule()/SW lookups for the whole session.
  stopObserving();
  // Re-query the SW on a video change or fresh mount, never on every schedule tick.
  if (videoId !== lastRefreshedVideoId) void refreshAvailability();
}

// The action-log panel and Forget recent panel now live in standalone extension
// pages (src/log/ and src/wipe/), opened in their own tabs via SYF_OPEN_PAGE.

// --- messages from the MAIN-world bridge ---
window.addEventListener('message', (e: MessageEvent) => {
  if (e.source !== window) return;
  const d = e.data;
  if (!d || d.__syf !== true || d.dir !== 'from-page') return;
  switch (d.type) {
    case 'MEMBER_VIDEOS': {
      if (!Array.isArray(d.items)) break;
      let changed = false;
      for (const item of d.items.slice(0, MEMBER_VIDEO_CAP * 2)) {
        if (!isVideoId(item?.videoId) || typeof item.membersOnly !== 'boolean') continue;
        const previous = membersOnlyVideos.get(item.videoId);
        if (item.membersOnly) {
          const channelId = isChannelId(item.channelId) ? item.channelId : previous?.channelId;
          if (previous && previous.channelId === channelId) continue;
          membersOnlyVideos.set(item.videoId, { videoId: item.videoId, membersOnly: true, channelId });
        } else {
          if (!previous) continue;
          membersOnlyVideos.delete(item.videoId);
        }
        changed = true;
      }
      while (membersOnlyVideos.size > MEMBER_VIDEO_CAP) membersOnlyVideos.delete(membersOnlyVideos.keys().next().value!);
      if (changed && settings.hideMembersOnly) renderMembersOnlyFilter();
      break;
    }
    case 'CAPTURE':
      chrome.runtime?.sendMessage?.({ type: 'SYF_CAPTURE', items: d.items } as SyfMessage).catch(() => {});
      break;
    case 'PLAYLIST_END':
      playlists.playlistEnd(d);
      break;
    case 'WATCH_CONTEXT':
      if (!d.videoId || d.videoId !== getVideoId()) break;
      playlists.watch(d);
      syncWatchVideo(d.videoId);
      current = { videoId: d.videoId, channelId: d.channelId, channelName: d.channelName, title: d.title };
      void refreshAvailability();
      break;
    case 'YT_CONFIG': {
      ytConfig = {
        apiKey: d.apiKey,
        context: d.context,
        clientName: d.clientName,
        clientVersion: d.clientVersion,
        accountId: d.accountId,
        authUser: d.authUser,
        pageId: d.pageId,
      };
      reportAccount(d.accountId, d.authUser, d.pageId);
      playlists.setAccount(d.accountId || d.pageId || 'slot-' + activeAuthUser());
      scheduleHomeChipMemory();
      break;
    }
    case 'NATIVE_ACTION': {
      const i = d.info || {};
      chrome.runtime
        ?.sendMessage?.({
          type: 'SYF_LOG_ACTION',
          entry: {
            type: i.type,
            source: 'native',
            owner: feedbackOwner(ytConfig),
            videoId: i.videoId,
            channelId: i.channelId,
            title: i.title,
            channelName: i.channelName,
            actionToken: i.actionToken,
            undoToken: i.undoToken,
          },
        } as SyfMessage)
        .catch(() => {});
      console.log(TAG, 'native action captured:', i.type, i.videoId || i.channelId);
      break;
    }
    case 'NATIVE_UNDO': {
      const i = d.info || {};
      chrome.runtime
        ?.sendMessage?.({
          type: 'SYF_MARK_UNDONE',
          match: { type: i.type, videoId: i.videoId, channelId: i.channelId },
        } as SyfMessage)
        .catch(() => {});
      break;
    }
    case 'HISTORY_INFO':
      historyInfo = { token: d.token, paused: d.paused, found: d.found };
      break;
  }
});

// Messages from the SW: relayed feedback submission, and history toggle (this
// runs on /feed/history, where the bridge extracts the pause/resume token).
chrome.runtime.onMessage.addListener((msg: SyfMessage, _sender, sendResponse) => {
  if (msg?.type === 'SYF_DO_REPLAY') {
    replayLogAction(msg).then(sendResponse, () => sendResponse({ ok: false, error: 'relay-failed' }));
    return true; // async
  }
  if (msg?.type === 'SYF_TOAST') {
    showToastWhenVisible(msg.message);
    sendResponse({ ok: true });
    return false;
  }
  if (msg?.type === 'SYF_HISTORY_DO') {
    if (msg.action === 'state') {
      sendResponse({ ok: historyInfo.found !== undefined, paused: historyInfo.paused, found: historyInfo.found });
      return false;
    }
    (async () => {
      // Poll until the bridge has posted HISTORY_INFO (found becomes true/false).
      for (let i = 0; i < 16 && historyInfo.found === undefined; i++) await new Promise((r) => setTimeout(r, 500));
      if (historyInfo.token) {
        const res = await replay(historyInfo.token, 'apply');
        const ok = replayOk(res);
        // Only flip a KNOWN boolean state. If paused is unknown (the non-English
        // icon fallback couldn't tell), keep it undefined so the bar shows an
        // honest "toggled" toast instead of guessing a direction.
        const known = typeof historyInfo.paused === 'boolean' ? historyInfo.paused : undefined;
        sendResponse({
          ok,
          found: true,
          paused: ok ? (known === undefined ? undefined : !known) : known,
          error: ok ? undefined : 'submit-failed',
        });
      } else if (historyInfo.found === false) {
        sendResponse({ ok: false, found: false, error: 'no-control' }); // parsed, control truly absent
      } else {
        sendResponse({ ok: false, error: 'timeout' }); // page never became ready
      }
    })();
    return true; // async
  }
  return false;
});

// When the user clicks a video link, capture THAT exact video immediately (from
// the current page data) so it's cached by the time we land on it — fixes the
// fast-click-from-sidebar race. Capture phase so it runs before YouTube navigates.
document.addEventListener(
  'click',
  onHomeChipUserClick,
  true
);

document.addEventListener(
  'click',
  (e) => {
    const a = (e.target as Element | null)?.closest?.('a[href*="/watch?v="]');
    if (!a) return;
    const m = (a.getAttribute('href') || '').match(/[?&]v=([\w-]{11})/);
    if (m) window.postMessage({ __syf: true, dir: 'to-page', type: 'CAPTURE_VIDEO', videoId: m[1] }, location.origin);
  },
  true
);

// --- SPA-aware scheduling ---
let scheduled = false;
function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    if (lastRoute !== location.href) {
      lastRoute = location.href;
      document.documentElement.classList.toggle('syf-home', isHomePage());
      window.postMessage({ __syf: true, dir: 'to-page', type: 'PAGE_NAVIGATED' }, location.origin);
      lastHomeChipAutoKey = '';
      scheduleHomeChipMemory();
    }
    ensureBar();
    playlists.update();
    ensureHomeChipMemory();
  });
}

// The MutationObserver watches the whole document (subtree) so we notice the bar's
// mount appearing late (hydration) or YouTube removing our bar. That observation is
// expensive on a busy YouTube page, so it runs ONLY while the bar is missing:
// observeForChanges() arms it, and ensureBar() calls stopObserving() once the bar is
// in place. SPA navigations remove the bar and fire the nav events below (or the 3s
// poll), which re-arm it.
const observer = new MutationObserver(() => schedule());
let lastRoute = '';
let observing = false;
function observeForChanges(): void {
  if (observing) return;
  if (!document.documentElement) {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        observeForChanges();
        schedule();
      },
      { once: true }
    );
    return;
  }
  observing = true;
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
function stopObserving(): void {
  if (!observing) return;
  observing = false;
  observer.disconnect();
}
// A navigation tears down our bar; re-arm the observer so we catch the new mount as
// the page re-renders, then ensureBar() disconnects it again once the bar is in place.
function onNav(): void {
  // Visibility and hydration events also call onNav. Keep the paused thumbnail
  // open across those so the user can still close it and resume playback.
  if (thumbnailOverlay && (current.videoId !== getVideoId() || !thumbnailOverlay.isConnected)) closeThumbnailOverlay(false);
  lastHomeChipAutoKey = '';
  scheduleHomeChipMemory();
  observeForChanges();
  schedule();
}
window.addEventListener('yt-navigate-finish', onNav);
document.addEventListener('yt-navigate-finish', onNav);
window.addEventListener('yt-page-data-updated', onNav);
window.addEventListener('popstate', onNav);
window.addEventListener('pageshow', onNav);
document.addEventListener('visibilitychange', () => { if (!document.hidden) onNav(); });
document.addEventListener('webkitbeginfullscreen', () => closeThumbnailOverlay(false), true);
setInterval(schedule, 3000);
observeForChanges();
schedule();
