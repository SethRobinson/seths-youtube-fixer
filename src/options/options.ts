import {
  SETTINGS_KEY,
  DEFAULT_SETTINGS,
  DEFAULT_SCAN_CAP,
  MIN_SCAN_CAP,
  MAX_SCAN_CAP,
  DEFAULT_DAILY_QUOTA,
  type SyfSettings,
  type SyfMessage,
  type LogResult,
  type QuotaResult,
} from '../common/messages';
import {
  type ActionLogEntry,
  ACTIONLOG_KEY,
  FEEDBACK_KEY,
  DEFAULT_CACHE_CAP,
  MIN_CACHE_CAP,
  MAX_CACHE_CAP,
  MAX_FEEDBACK_BYTES,
} from '../common/feedback';
import { channelInputUrl, isChannelId } from '../common/channel-exceptions';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const apiKey = $<HTMLInputElement>('apiKey');
const toggleKey = $<HTMLButtonElement>('toggleKey');
const ttlInput = $<HTMLInputElement>('ttlDays');
const maxVideosInput = $<HTMLInputElement>('maxVideos');
const scanCapInput = $<HTMLInputElement>('scanCap');
const hideShorts = $<HTMLInputElement>('hideShorts');
const hideRecommendedPlaylists = $<HTMLInputElement>('hideRecommendedPlaylists');
const hideMembersOnly = $<HTMLInputElement>('hideMembersOnly');
const memberExceptionInput = $<HTMLInputElement>('memberExceptionInput');
const memberExceptionForm = $<HTMLFormElement>('memberExceptionForm');
const addMemberException = $<HTMLButtonElement>('addMemberException');
const memberExceptionsList = $<HTMLUListElement>('memberExceptionsList');
const memberExceptionStatus = $<HTMLParagraphElement>('memberExceptionStatus');
const rememberHomeChip = $<HTMLInputElement>('rememberHomeChip');
const rememberPlaylists = $<HTMLInputElement>('rememberPlaylists');
const rememberedHomeChipText = $<HTMLElement>('rememberedHomeChipText');
const clearHomeChip = $<HTMLButtonElement>('clearHomeChip');
const savedMsg = $<HTMLDivElement>('savedMsg');
const logEl = $<HTMLDivElement>('log');
const logStatus = $<HTMLDivElement>('logStatus');
const cacheSizeEl = $<HTMLElement>('cacheSize');
const cacheBar = $<HTMLElement>('cacheBar');
const dailyQuotaInput = $<HTMLInputElement>('dailyQuota');
const quotaText = $<HTMLElement>('quotaText');
const quotaBar = $<HTMLElement>('quotaBar');
const resetQuotaLink = $<HTMLAnchorElement>('resetQuota');

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

async function loadSettings(): Promise<SyfSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] ?? {}) };
}

async function initSettings() {
  const s = await loadSettings();
  apiKey.value = s.apiKey ?? '';
  ttlInput.value = String(s.feedbackTtlDays ?? 7);
  maxVideosInput.min = String(MIN_CACHE_CAP);
  maxVideosInput.max = String(MAX_CACHE_CAP);
  maxVideosInput.value = String(s.maxCacheVideos ?? DEFAULT_CACHE_CAP);
  scanCapInput.min = String(MIN_SCAN_CAP);
  scanCapInput.max = String(MAX_SCAN_CAP);
  scanCapInput.value = String(s.commentScanCap ?? DEFAULT_SCAN_CAP);
  dailyQuotaInput.value = String(s.apiDailyQuota ?? DEFAULT_DAILY_QUOTA);
  hideShorts.checked = !!s.hideShorts;
  hideRecommendedPlaylists.checked = !!(s.hideRecommendedPlaylists ?? s.hideHomePlaylists);
  hideMembersOnly.checked = !!s.hideMembersOnly;
  renderMemberExceptions(s);
  rememberHomeChip.checked = s.rememberHomeChip !== false;
  rememberPlaylists.checked = s.rememberPlaylists !== false;
  renderRememberedHomeChip(s);
}

function renderRememberedHomeChip(s: SyfSettings): void {
  const label = s.rememberedHomeChip?.label?.trim();
  rememberedHomeChipText.textContent = label || 'None';
  clearHomeChip.disabled = !label;
}

function exceptionStatus(text: string, error = false): void {
  memberExceptionStatus.textContent = text;
  memberExceptionStatus.dataset.error = String(error);
}

function renderMemberExceptions(s: SyfSettings): void {
  memberExceptionsList.replaceChildren();
  const entries = Array.isArray(s.membersOnlyChannelExceptions) ? s.membersOnlyChannelExceptions : [];
  for (const channel of entries) {
    if (!isChannelId(channel.channelId)) continue;
    const row = document.createElement('li');
    row.dataset.channelId = channel.channelId;
    const name = channel.name || channel.channelId;
    const link = document.createElement('a');
    link.href = `https://www.youtube.com/channel/${channel.channelId}`;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary small';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove exception for ${name}`);
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({ type: 'SYF_REMOVE_MEMBER_EXCEPTION', channelId: channel.channelId } as SyfMessage);
        if (!result?.ok) throw new Error(result?.error || 'Couldn’t remove that channel. Try again.');
        renderMemberExceptions(await loadSettings());
        exceptionStatus(`${name} removed from exceptions.`);
        flashSaved();
      } catch (error) {
        remove.disabled = false;
        exceptionStatus(error instanceof Error ? error.message : 'Couldn’t remove that channel. Try again.', true);
      }
    });
    row.append(link, remove);
    memberExceptionsList.append(row);
  }
  const count = memberExceptionsList.childElementCount;
  $('exceptionCount').textContent = count ? ' (' + count + ')' : '';
}

memberExceptionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (addMemberException.disabled) return;
  const input = memberExceptionInput.value.trim();
  try { channelInputUrl(input); }
  catch (error) {
    exceptionStatus(error instanceof Error ? error.message : 'Enter an @handle or a YouTube channel URL.', true);
    memberExceptionInput.focus();
    return;
  }
  addMemberException.disabled = true;
  memberExceptionInput.disabled = true;
  exceptionStatus('Looking up channel…');
  try {
    const result = await chrome.runtime.sendMessage({ type: 'SYF_ADD_MEMBER_EXCEPTION', input } as SyfMessage);
    if (!result?.ok) throw new Error(result?.error || 'Couldn’t add that channel. Try again.');
    memberExceptionInput.value = '';
    renderMemberExceptions(await loadSettings());
    exceptionStatus(result.added ? `${result.channel.name} added. Its members-only videos will stay visible.` : 'That channel is already in the exception list.');
    flashSaved();
  } catch (error) {
    exceptionStatus(error instanceof Error ? error.message : 'Couldn’t add that channel. Try again.', true);
  } finally {
    addMemberException.disabled = false;
    memberExceptionInput.disabled = false;
    memberExceptionInput.focus();
  }
});

function revealKey(revealing: boolean): void {
  apiKey.type = revealing ? 'text' : 'password';
  toggleKey.textContent = revealing ? 'Hide' : 'Show';
  toggleKey.setAttribute('aria-pressed', String(revealing));
}
toggleKey.addEventListener('click', () => revealKey(apiKey.type === 'password'));

// Settings auto-save the moment each field is committed (checkboxes on toggle; number/text
// fields on blur or Enter — the native `change` event), so there's no Save button to miss.
// Clamping happens on commit, not per-keystroke, so editing a number field doesn't fight you
// mid-typing and lowering the cache cap only evicts once. The SW does a serialized partial
// merge (SYF_PATCH_SETTINGS), so saving one field at a time can't clobber concurrent writers.
let savedTimer: ReturnType<typeof setTimeout> | undefined;
function flashSaved(msg = 'Saved', error = false): void {
  savedMsg.textContent = error ? msg : '✓ ' + msg;
  savedMsg.classList.toggle('error', error);
  savedMsg.classList.add('show');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => savedMsg.classList.remove('show'), error ? 4500 : 1400);
}

async function patchSettings(patch: Partial<SyfSettings>): Promise<void> {
  const res = await chrome.runtime.sendMessage({ type: 'SYF_PATCH_SETTINGS', patch } as SyfMessage).catch(() => null);
  if (!res?.ok) {
    flashSaved('Couldn’t save settings. Please try again.', true);
    await initSettings().catch(() => {});
    return;
  }
  flashSaved();
}

function commitTtl(): void {
  const ttl = parseFloat(ttlInput.value);
  const v = Number.isFinite(ttl) && ttl > 0 ? ttl : 7;
  ttlInput.value = String(v); // reflect the validated value back to the field
  void patchSettings({ feedbackTtlDays: v });
}

async function commitMaxVideos(): Promise<void> {
  const raw = parseInt(maxVideosInput.value, 10);
  const cap = Number.isFinite(raw) ? Math.min(Math.max(raw, MIN_CACHE_CAP), MAX_CACHE_CAP) : DEFAULT_CACHE_CAP;
  maxVideosInput.value = String(cap); // reflect the clamped value back to the field
  await patchSettings({ maxCacheVideos: cap });
  void renderCacheSize(); // lowering the cap may have evicted entries — refresh the readout
}

function commitScanCap(): void {
  const raw = parseInt(scanCapInput.value, 10);
  const scanCap = Number.isFinite(raw) ? Math.min(Math.max(raw, MIN_SCAN_CAP), MAX_SCAN_CAP) : DEFAULT_SCAN_CAP;
  scanCapInput.value = String(scanCap); // reflect the clamped value back to the field
  void patchSettings({ commentScanCap: scanCap });
}

async function commitDailyQuota(): Promise<void> {
  const raw = parseInt(dailyQuotaInput.value, 10);
  const dailyQuota = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DAILY_QUOTA;
  dailyQuotaInput.value = String(dailyQuota);
  await patchSettings({ apiDailyQuota: dailyQuota });
  void renderQuota(); // the daily-quota limit may have changed — refresh the gauge
}

function commitApiKey(): void {
  void patchSettings({ apiKey: apiKey.value.trim() });
}

hideShorts.addEventListener('change', () => void patchSettings({ hideShorts: hideShorts.checked }));
hideRecommendedPlaylists.addEventListener('change', () => void patchSettings({ hideRecommendedPlaylists: hideRecommendedPlaylists.checked }));
hideMembersOnly.addEventListener('change', () => void patchSettings({ hideMembersOnly: hideMembersOnly.checked }));
rememberHomeChip.addEventListener('change', () => void patchSettings({ rememberHomeChip: rememberHomeChip.checked }));
rememberPlaylists.addEventListener('change', () => void patchSettings({ rememberPlaylists: rememberPlaylists.checked }));
const clearPlaylists = $<HTMLButtonElement>('clearPlaylists');
const confirmPlaylists = $<HTMLDivElement>('confirmPlaylists');
const confirmClearPlaylists = $<HTMLButtonElement>('confirmClearPlaylists');
function showPlaylistConfirmation(visible: boolean): void {
  clearPlaylists.hidden = visible;
  confirmPlaylists.hidden = !visible;
  (visible ? $<HTMLButtonElement>('cancelClearPlaylists') : clearPlaylists).focus();
}
clearPlaylists.addEventListener('click', () => showPlaylistConfirmation(true));
$<HTMLButtonElement>('cancelClearPlaylists').addEventListener('click', () => showPlaylistConfirmation(false));
confirmClearPlaylists.addEventListener('click', async () => {
  confirmClearPlaylists.disabled = true;
  const result = await chrome.runtime.sendMessage({ type: 'SYF_CLEAR_PLAYLISTS' } satisfies SyfMessage).catch(() => null);
  confirmClearPlaylists.disabled = false;
  showPlaylistConfirmation(false);
  if (result?.ok) flashSaved('Playlist positions cleared');
  else flashSaved('Couldn’t clear playlist positions. Please try again.', true);
});
clearHomeChip.addEventListener('click', async () => {
  await patchSettings({ rememberedHomeChip: null });
  renderRememberedHomeChip(await loadSettings());
});
ttlInput.addEventListener('change', commitTtl);
maxVideosInput.addEventListener('change', () => void commitMaxVideos());
scanCapInput.addEventListener('change', commitScanCap);
dailyQuotaInput.addEventListener('change', () => void commitDailyQuota());

// The API key gets a debounced backstop on `input` in addition to commit-on-`change`, so a
// paste-then-close (closing the Info dialog without ever blurring the field) still persists.
let keyTimer: ReturnType<typeof setTimeout> | undefined;
apiKey.addEventListener('input', () => {
  clearTimeout(keyTimer);
  keyTimer = setTimeout(commitApiKey, 800);
});
apiKey.addEventListener('change', () => {
  clearTimeout(keyTimer);
  commitApiKey();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[ACTIONLOG_KEY]) {
    const entries = changes[ACTIONLOG_KEY].newValue;
    displayLog(Array.isArray(entries) ? entries : []);
  }
  if (area !== 'local' || !changes[SETTINGS_KEY]) return;
  const s = { ...DEFAULT_SETTINGS, ...(changes[SETTINGS_KEY].newValue ?? {}) } as SyfSettings;
  hideMembersOnly.checked = !!s.hideMembersOnly;
  renderMemberExceptions(s);
  rememberHomeChip.checked = s.rememberHomeChip !== false;
  rememberPlaylists.checked = s.rememberPlaylists !== false;
  renderRememberedHomeChip(s);
});

resetQuotaLink.addEventListener('click', async (e) => {
  e.preventDefault();
  await chrome.runtime.sendMessage({ type: 'SYF_RESET_QUOTA' } as SyfMessage);
  void renderQuota();
});

$<HTMLButtonElement>('reset').addEventListener('click', async () => {
  if (!confirm('Clear all local data, including feedback tokens, the action log, playlist positions and settings? This cannot be undone. Your YouTube account is not affected.')) {
    return;
  }
  const result = await chrome.runtime.sendMessage({ type: 'SYF_RESET' } as SyfMessage).catch(() => null);
  if (!result?.ok) { flashSaved('Couldn’t reset extension data. Please try again.', true); return; }
  await initSettings();
  await renderLog();
  await renderCacheSize();
  await renderQuota();
  flashSaved('Reset');
});

// --- action log ---
let log: ActionLogEntry[] = [];
let replaying = false;

function rowHtml(e: ActionLogEntry, i: number): string {
  const typeLabel = e.type === 'notInterested' ? 'Less like this (Not interested)' : 'Don’t recommend channel';
  const when = new Date(e.ts).toLocaleString();
  const videoUrl = e.videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(e.videoId)}` : '';
  const channelUrl = e.channelId ? `https://www.youtube.com/channel/${encodeURIComponent(e.channelId)}` : '';

  // A clickable link when we have a URL to open, otherwise plain text. The title opens the
  // video; the channel name opens the channel (both in a new tab).
  const cell = (text: string, url: string, cls: string) =>
    url
      ? `<div class="${cls}"><a class="loglink" href="${esc(url)}" target="_blank" rel="noopener" title="${esc(text)}">${esc(text)}</a></div>`
      : `<div class="${cls}">${esc(text)}</div>`;

  let rows: string;
  if (e.title || e.videoId) {
    // Normal case (a video action): title line = the video, channel line = the channel.
    rows = cell(e.title || e.videoId!, videoUrl, 'logtitle');
    if (e.channelName || e.channelId) rows += cell(e.channelName || 'View channel', channelUrl, 'logchannel');
  } else {
    // Channel-only action with no video context — promote the channel to the title line.
    rows = cell(e.channelName || '(unknown)', channelUrl, 'logtitle');
  }

  let btn = '';
  if (!e.undone && e.undoToken) btn = `<button class="logbtn" data-undo="${i}">Undo</button>`;
  else if (e.undone && e.actionToken) btn = `<button class="logbtn" data-redo="${i}">Redo</button>`;
  return `<div class="logrow ${e.undone ? 'undone' : ''}">
      <div class="logmeta">
        ${rows}
        <div class="logsub">${typeLabel} · <span class="src src-${e.source}">${esc(e.source)}</span> · ${esc(when)}${e.undone ? ' · undone' : ''}</div>
      </div>${btn}</div>`;
}

async function renderLog(): Promise<void> {
  const previous = log;
  const res = (await chrome.runtime.sendMessage({ type: 'SYF_GET_LOG' } as SyfMessage)) as LogResult | undefined;
  if (previous === log) displayLog(res?.log ?? []); // A storage event may already have supplied a newer snapshot.
}

function displayLog(entries: ActionLogEntry[]): void {
  log = entries;
  if (!log.length) {
    logEl.innerHTML = `<div class="empty">No actions yet. Use “Less like this” / “Don’t recommend channel” on a video, or YouTube’s own “Not interested” / “Don’t recommend channel”.</div>`;
    return;
  }
  logEl.innerHTML = log.map(rowHtml).join('');
  for (const button of logEl.querySelectorAll<HTMLButtonElement>('.logbtn')) {
    const { undo, redo } = button.dataset;
    const entry = log[Number(undo ?? redo)];
    button.disabled = replaying;
    button.addEventListener('click', () => {
      if (button.isConnected && !replaying) void act(entry, undo !== undefined ? 'undo' : 'redo');
    });
  }
}

function setReplaying(busy: boolean): void {
  replaying = busy;
  for (const button of logEl.querySelectorAll<HTMLButtonElement>('.logbtn')) button.disabled = busy;
}

async function act(entry: ActionLogEntry, kind: 'undo' | 'redo'): Promise<void> {
  setReplaying(true);
  try {
    await replayEntry(entry, kind);
  } catch {
    logStatus.textContent = 'Couldn’t confirm the change. Check YouTube before trying again.';
  } finally {
    setReplaying(false);
  }
}

async function replayEntry(entry: ActionLogEntry, kind: 'undo' | 'redo'): Promise<void> {
  logStatus.textContent = 'Submitting…';
  const res: any = await chrome.runtime.sendMessage({ type: 'SYF_RELAY_REPLAY', id: entry.id, kind } satisfies SyfMessage);
  if (res?.error === 'unknown-account') {
    logStatus.textContent = 'This action has no verified YouTube account. It can’t be undone or redone here.';
    return;
  }
  if (res?.error === 'account-mismatch') {
    logStatus.textContent = 'Open or reload a YouTube tab signed in to the same account and channel as this action.';
    return;
  }
  if (res?.error === 'stale-action') {
    logStatus.textContent = 'This action changed or was cleared. Check the updated log.';
    await renderLog();
    return;
  }
  if (res?.error === 'no-youtube-tab') {
    logStatus.textContent = 'Open a YouTube tab first (the request goes through your YouTube session), then try again.';
    return;
  }
  const ok = res?.ok === true && res?.json?.feedbackResponses?.[0]?.isProcessed === true;
  if (!ok) {
    logStatus.textContent = 'YouTube didn’t confirm the change. Check YouTube before trying again.';
    return;
  }
  // A reset or account switch while the request was running retired this log entry.
  if (!log.some((item) => item.id === entry.id)) {
    logStatus.textContent = '';
    return;
  }
  const change: SyfMessage = kind === 'undo'
    ? { type: 'SYF_MARK_UNDONE', id: entry.id }
    : { type: 'SYF_LOG_ACTION', entry: {
        owner: entry.owner,
        type: entry.type,
        source: 'app',
        videoId: entry.videoId,
        channelId: entry.channelId,
        title: entry.title,
        channelName: entry.channelName,
        actionToken: entry.actionToken,
        undoToken: entry.undoToken,
      } };
  const saved = await chrome.runtime.sendMessage(change);
  logStatus.textContent = saved?.ok ? '' : 'YouTube confirmed the change, but the local log couldn’t be updated.';
  if (saved?.ok && log.includes(entry)) await renderLog(); // Wait for the new state before unlocking the controls.
}

async function renderCacheSize(): Promise<void> {
  try {
    const [fbBytes, totalBytes, store, settingsStore] = await Promise.all([
      chrome.storage.local.getBytesInUse(FEEDBACK_KEY).catch(() => 0),
      chrome.storage.local.getBytesInUse(null).catch(() => 0),
      chrome.storage.local.get(FEEDBACK_KEY),
      chrome.storage.local.get(SETTINGS_KEY),
    ]);
    const fb: any = store[FEEDBACK_KEY];
    const cap = (settingsStore[SETTINGS_KEY] as SyfSettings | undefined)?.maxCacheVideos ?? DEFAULT_CACHE_CAP;
    const videos = Object.keys(fb?.videos || {}).length;
    const channels = Object.keys(fb?.channels || {}).length;
    const mb = (n: number) => (n / 1048576).toLocaleString(undefined, { maximumFractionDigits: 1 });
    cacheSizeEl.textContent = `${videos.toLocaleString()} videos · ${channels.toLocaleString()} channels · ${mb(fbBytes)} MB of ${mb(MAX_FEEDBACK_BYTES)} MB (total ${mb(totalBytes)} MB; cap ${cap.toLocaleString()} videos / ${cap.toLocaleString()} channels).`;
    cacheBar.style.width = Math.min(100, Math.max(videos / cap, channels / cap, fbBytes / MAX_FEEDBACK_BYTES) * 100) + '%';
  } catch {
    cacheSizeEl.textContent = '';
  }
}

async function renderQuota(): Promise<void> {
  try {
    const r = (await chrome.runtime.sendMessage({ type: 'SYF_GET_QUOTA' } as SyfMessage)) as QuotaResult | undefined;
    if (!r?.ok) {
      quotaText.textContent = '';
      return;
    }
    const used = r.used;
    const limit = Math.max(1, r.limit);
    const remaining = Math.max(0, limit - used);
    const pct = Math.min(100, (used / limit) * 100);
    quotaBar.style.width = pct + '%';
    quotaBar.style.background = pct >= 90 ? '#cc0000' : pct >= 70 ? '#e8a000' : 'var(--accent)';
    quotaText.textContent = `≈ ${used.toLocaleString()} of ${limit.toLocaleString()} units used today · about ${remaining.toLocaleString()} left (estimate of this extension’s calls).`;
  } catch {
    quotaText.textContent = '';
  }
}

function initTabs(): void {
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const fromHash = () => tabs.find(tab => tab.id === 'tab-' + globalThis.location?.hash?.slice(1)) ?? tabs[0];
  function select(active: HTMLButtonElement, user = false): void {
    for (const tab of tabs) {
      const selected = tab === active;
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute('aria-selected', String(selected));
      $(tab.getAttribute('aria-controls')!).hidden = !selected;
    }
    if (active.id !== 'tab-comments') revealKey(false);
    if (active.id !== 'tab-feed') {
      confirmPlaylists.hidden = true;
      clearPlaylists.hidden = false;
    }
    if (user) {
      // Allow reloading a standalone settings page without filling the watch
      // tab's Back history with iframe navigations.
      globalThis.history?.replaceState(null, '', '#' + active.id.slice(4));
      active.focus({ preventScroll: true });
    }
    globalThis.scrollTo?.(0, 0);
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => select(tab, true));
    tab.addEventListener('keydown', e => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      let next: number;
      switch (e.key) {
        case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
        case 'ArrowRight': next = (index + 1) % tabs.length; break;
        case 'Home': next = 0; break;
        case 'End': next = tabs.length - 1; break;
        default: return;
      }
      e.preventDefault();
      select(tabs[next], true);
    });
  });
  globalThis.addEventListener?.('hashchange', () => select(fromHash()));
  select(fromHash());
}

const manifest = chrome.runtime.getManifest?.();
if (manifest) $('version').textContent = 'v' + (manifest.version_name || manifest.version);
initTabs();
void initSettings();
void renderLog();
void renderCacheSize();
void renderQuota();
