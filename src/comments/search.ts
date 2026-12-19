// Standalone "Find in comments" window. Top pane: matching comments (searched via
// the YouTube Data API through the service worker). Bottom pane: the REAL YouTube
// watch page, framed and scrolled to the clicked comment (header-stripped by our
// declarativeNetRequest rule), so Like/Reply happen natively. Draggable divider.
import { SETTINGS_KEY, DEFAULT_SCAN_CAP, MIN_SCAN_CAP, MAX_SCAN_CAP } from '../common/messages';
import { COMMENT_TABS } from '../common/platform';
import { createCommentMatcher } from './matching';
import { withTimeout } from '../common/async';
import type { SyfMessage, SyfSettings, CommentsPageResult, RepliesPageResult, CsComment, CsThread, QuotaResult } from '../common/messages';

const params = new URLSearchParams(location.search);
const videoId = params.get('v') || '';
const videoTitle = params.get('title') || '';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const listEl = $('cs-list');
const statusEl = $('cs-status');
const frame = $<HTMLIFrameElement>('cs-frame');
const placeholder = $('cs-placeholder');
const qInput = $<HTMLInputElement>('cs-q');
const orderSel = $<HTMLSelectElement>('cs-order');
const repliesChk = $<HTMLInputElement>('cs-replies');
const wholeWordsChk = $<HTMLInputElement>('cs-whole-words');
const goBtn = $<HTMLButtonElement>('cs-go');
const stopBtn = $<HTMLButtonElement>('cs-stop');
const quotaEl = $('cs-quota');
if (COMMENT_TABS) {
  document.body.classList.add('cs-tabs');
  listEl.firstElementChild!.textContent = 'Search the public comments on this video. Tap a match to open it in a YouTube tab, where you can Like or Reply. Return to this tab for your search results.';
}

// Compact "API quota used today" readout (a local estimate — see the options page). Refreshed
// on open and after each search, since that's when our call count changes.
async function updateQuota(): Promise<void> {
  try {
    const r = (await chrome.runtime.sendMessage({ type: 'SYF_GET_QUOTA' } as SyfMessage)) as QuotaResult | undefined;
    if (!r?.ok) return;
    const remaining = Math.max(0, r.limit - r.used);
    quotaEl.textContent = `Google API quota today: ~${r.used.toLocaleString()} / ${r.limit.toLocaleString()} units used · ~${remaining.toLocaleString()} left (estimate)`;
  } catch {
    /* ignore */
  }
}

$('cs-title').textContent = videoTitle || videoId || 'Comments';
const thumbEl = $<HTMLImageElement>('cs-thumb');
if (videoId) {
  thumbEl.src = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
  thumbEl.title = COMMENT_TABS ? 'Open this video in a tab' : 'Open this video in a new window';
  thumbEl.addEventListener('click', () => void openExternal(`https://www.youtube.com/watch?v=${videoId}`));
}
document.title = videoTitle ? `Find in comments — ${videoTitle}` : 'Find in comments';

// Open a video/channel link in a reused auxiliary window, kept separate from this
// search window so it doesn't clutter it (and reused so repeat clicks don't pile
// up windows). Falls back to a fresh window if that one was closed.
let auxWin: number | null = null;
let auxTab: number | null = null;
async function openExternal(url: string): Promise<void> {
  if (COMMENT_TABS) {
    if (auxTab != null) {
      try { await chrome.tabs.update(auxTab, { url, active: true }); return; }
      catch { auxTab = null; }
    }
    const tab = await chrome.tabs.create({ url, active: true });
    auxTab = tab.id ?? null;
    return;
  }
  try {
    if (auxWin != null) {
      try {
        await chrome.tabs.create({ windowId: auxWin, url, active: true });
        await chrome.windows.update(auxWin, { focused: true });
        return;
      } catch {
        auxWin = null; // window was closed
      }
    }
    const win = await chrome.windows.create({ url, focused: true });
    auxWin = win?.id ?? null;
  } catch {
    window.open(url, '_blank'); // last-ditch
  }
}

// --- text helpers ---
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
function highlight(text: string): string {
  let out = '';
  let i = 0;
  for (const { start, end } of matcher.ranges(text)) {
    out += esc(text.slice(i, start)) + '<mark class="cs-hl">' + esc(text.slice(start, end)) + '</mark>';
    i = end;
  }
  return out + esc(text.slice(i));
}
function ago(iso: string): string {
  const t = Date.parse(iso);
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  const units: [string, number][] = [
    ['year', 31536000],
    ['month', 2592000],
    ['week', 604800],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [n, sec] of units) {
    const v = Math.floor(s / sec);
    if (v >= 1) return `${v} ${n}${v > 1 ? 's' : ''} ago`;
  }
  return 'just now';
}
function num(n: number): string {
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(n);
}
function deepLink(commentId: string): string {
  const link = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&lc=${encodeURIComponent(commentId)}`;
  // Mobile YouTube drops the linked reply from the top of the thread list.
  // Request the layout that highlights it, for this result tab only.
  return COMMENT_TABS ? link + '&app=desktop&persist_app=0&syf_comment=1' : link;
}

// --- bottom pane ---
let selectedRow: HTMLElement | null = null;
let frameSelection = 0;
async function showBelow(commentId: string, row: HTMLElement): Promise<void> {
  const selection = ++frameSelection;
  selectedRow?.classList.remove('cs-row-sel');
  selectedRow = row;
  row.classList.add('cs-row-sel');
  if (COMMENT_TABS) { void openExternal(deepLink(commentId)).catch(() => setStatus('Could not open YouTube. Try again.', false)); return; }
  frame.style.display = 'none';
  placeholder.style.display = 'flex';
  placeholder.textContent = 'Opening the YouTube comment…';
  try {
    const response = await withTimeout(
      chrome.runtime.sendMessage({ type: 'SYF_PREPARE_COMMENT_FRAME' } as SyfMessage),
      10_000, 'The embedded page setup did not respond.'
    );
    if (!response?.ok) throw new Error('The embedded page is unavailable.');
    if (selection !== frameSelection) return; // a newer click owns the bottom pane
    placeholder.style.display = 'none';
    frame.style.display = 'block';
    frame.src = deepLink(commentId);
  } catch {
    if (selection !== frameSelection) return;
    placeholder.textContent = 'Could not open the embedded YouTube page. Click the comment again to retry, or use its ↗ button to open it in a separate window.';
  }
}

// --- search state ---
// Comments are fetched once and CACHED in memory while this window stays open, so
// re-searching a different word just re-filters the cached set (0 API calls). The
// cache is reused for FRESH_MS; after that — or if "order"/"Replies too" changes —
// the next search re-fetches. Closing the window drops the cache (reopen re-fetches).
// How many comments to load before pausing for "Load more" — user-configurable
// (options page), loaded once when this window opens. Comments aren't stored, so this only
// bounds one scan's time + API quota.
let scanCap = DEFAULT_SCAN_CAP;
chrome.storage.local.get(SETTINGS_KEY).then((o) => {
  const s = o[SETTINGS_KEY] as SyfSettings | undefined;
  const v = s?.commentScanCap;
  if (typeof v === 'number' && Number.isFinite(v)) scanCap = Math.min(Math.max(Math.trunc(v), MIN_SCAN_CAP), MAX_SCAN_CAP);
  if (typeof s?.commentSearchReplies === 'boolean') repliesChk.checked = s.commentSearchReplies; // restore the remembered toggle
  if (typeof s?.commentSearchWholeWords === 'boolean') wholeWordsChk.checked = s.commentSearchWholeWords;
});
const FRESH_MS = 5 * 60 * 1000;

interface Store {
  order: 'relevance' | 'time';
  includeReplies: boolean;
  threads: CsThread[];
  done: boolean;
  // Keep unread portions of *both* page types across Stop, failures and scan
  // limits. Only already-scanned comments belong in threads for re-filtering.
  pending: CsThread[];
  pageToken?: string;
  replies?: {
    thread: CsThread;
    pending: CsComment[];
    seen: Set<string>;
    more: boolean;
    pageToken?: string;
  };
  fetchedAt: number;
  scanned: number; // comments checked (top + replies)
  calls: number; // API calls used to build the cache
  threadsMore: number; // threads with unscanned extra replies (when !includeReplies)
}
let store: Store | null = null;
let term = ''; // current search term (case is preserved for display)
let matcher = createCommentMatcher('');
let matched = 0; // matches rendered for the current term
let stop = false;
let busy = false;

function renderComment(th: CsThread, comment: CsComment): void {
  if (!matcher.test(comment.text)) return;
  if (!matched) listEl.querySelector('.cs-empty')?.remove();
  matched++;
  listEl.appendChild(row(th, comment));
}

function row(thread: CsThread, c: CsComment): HTMLElement {
  const el = document.createElement('div');
  el.className = 'cs-row';
  const avatar = c.authorAvatar
    ? `<img class="cs-av" src="${esc(c.authorAvatar)}" loading="lazy" referrerpolicy="no-referrer" alt="" />`
    : `<div class="cs-av"></div>`;
  const context = c.isReply
    ? `<span class="cs-badge">reply</span><span>↳ to ${esc(thread.top.author || 'a comment')}</span>`
    : thread.totalReplyCount
      ? `<span>${num(thread.totalReplyCount)} repl${thread.totalReplyCount === 1 ? 'y' : 'ies'}</span>`
      : '';
  el.innerHTML = `${avatar}
    <div class="cs-main">
      <div class="cs-meta"><span class="cs-author">${esc(c.author)}</span><span>${esc(ago(c.publishedAt))}</span><span>👍 ${num(c.likeCount)}</span>${context}</div>
      <div class="cs-text">${highlight(c.text)}</div>
    </div>
    <button class="cs-open" title="Open this comment in a ${COMMENT_TABS ? 'YouTube tab' : 'separate window'}">↗</button>`;
  el.addEventListener('click', () => void showBelow(c.id, el));
  el.querySelector('.cs-open')!.addEventListener('click', (e) => {
    e.stopPropagation();
    if (COMMENT_TABS) void showBelow(c.id, el);
    else void openExternal(deepLink(c.id));
  });
  // Author avatar/name → open that channel in a window (don't load it below).
  const channelUrl = c.authorChannelId ? `https://www.youtube.com/channel/${c.authorChannelId}` : null;
  if (channelUrl) {
    el.querySelectorAll('.cs-av, .cs-author').forEach((n) => {
      const node = n as HTMLElement;
      node.classList.add('cs-chan');
      node.title = `Open ${c.author || 'this channel'} in a ${COMMENT_TABS ? 'tab' : 'new window'}`;
      node.addEventListener('click', (e) => {
        e.stopPropagation();
        void openExternal(channelUrl);
      });
    });
  }
  return el;
}

function setStatus(html: string, running: boolean): void {
  statusEl.innerHTML = html;
  goBtn.style.display = running ? 'none' : '';
  stopBtn.style.display = running ? '' : 'none';
}
function progressHtml(): string {
  return `<span class="cs-spin"></span> Scanning… ${(store?.scanned ?? 0).toLocaleString()} comments · ${matched} match${matched === 1 ? '' : 'es'}`;
}

async function startSearch(): Promise<void> {
  const raw = qInput.value.trim();
  if (!raw) {
    qInput.focus();
    return;
  }
  try {
    matcher = createCommentMatcher(raw, wholeWordsChk.checked);
  } catch (error) {
    setStatus(`<span class="cs-err">${esc(error instanceof Error ? error.message : 'Check your search terms.')}</span>`, false);
    qInput.focus();
    return;
  }
  term = raw;
  matched = 0;
  stop = false;
  listEl.innerHTML = '';
  const order = orderSel.value === 'time' ? 'time' : 'relevance';
  const includeReplies = repliesChk.checked;

  // Reuse the in-memory comment cache when it's still fresh and the scan params
  // match — re-searching a new word then costs zero API quota.
  const reusable =
    !!store && Date.now() - store.fetchedAt < FRESH_MS && store.order === order && store.includeReplies === includeReplies;

  if (reusable) {
    for (const th of store!.threads) {
      renderComment(th, th.top);
      for (const r of th.replies) renderComment(th, r);
    }
    finish(true);
  } else {
    store = {
      order,
      includeReplies,
      threads: [],
      done: false,
      pending: [],
      fetchedAt: Date.now(),
      scanned: 0,
      calls: 0,
      threadsMore: 0,
    };
    await fetchMore();
  }
}

async function requestPage<T extends CommentsPageResult | RepliesPageResult>(s: Store, message: SyfMessage): Promise<T | undefined> {
  setStatus(progressHtml(), true);
  let response: T | undefined;
  try {
    response = await chrome.runtime.sendMessage(message);
  } catch {
    // A disconnected worker can reject instead of returning an API error.
  }
  if (response && response.reason !== 'noKey' && response.reason !== 'network') s.calls++;
  if (response?.ok) return response;
  finishError(response?.error);
}

// Advance a page token only once its response is buffered. Stop can arrive
// during either request, including a request for the final page.
async function fetchMore(): Promise<void> {
  if (!store) return;
  const s = store;
  const limit = s.scanned + scanCap;
  busy = true;
  stop = false;
  try {
    while (!stop && !s.done && s.scanned < limit) {
      const replies = s.replies;
      if (replies) {
        if (replies.pending.length) {
          const batch = replies.pending.splice(0, limit - s.scanned);
          replies.thread.replies.push(...batch);
          s.scanned += batch.length;
          for (const r of batch) renderComment(replies.thread, r);
        } else {
          const res = await requestPage<RepliesPageResult>(s, {
            type: 'SYF_COMMENT_REPLIES', parentId: replies.thread.top.id, pageToken: replies.pageToken,
          });
          if (!res) return;
          // The API can repeat the preview replies on any page.
          for (const r of res.replies ?? []) {
            if (replies.seen.has(r.id)) continue;
            replies.seen.add(r.id);
            replies.pending.push(r);
          }
          replies.pageToken = res.nextPageToken;
          replies.more = !!replies.pageToken;
        }
        if (!replies.pending.length && !replies.more) s.replies = undefined;
      } else if (s.pending.length) {
        const next = s.pending.shift()!;
        const thread = { ...next, replies: [] };
        s.threads.push(thread);
        s.scanned++;
        renderComment(thread, thread.top);
        const more = s.includeReplies && next.hasMoreReplies;
        if (!s.includeReplies && next.hasMoreReplies) s.threadsMore++;
        if (next.replies.length || more) {
          s.replies = { thread, pending: next.replies, seen: new Set(next.replies.map((r) => r.id)), more };
        }
      } else {
        const res = await requestPage<CommentsPageResult>(s, {
          type: 'SYF_COMMENTS_PAGE', videoId, pageToken: s.pageToken, order: s.order,
        });
        if (!res) return;
        s.pending = res.threads ?? [];
        s.pageToken = res.nextPageToken;
      }
      s.done = !s.replies && !s.pending.length && !s.pageToken;
    }
  } finally {
    busy = false;
  }
  finish(false);
}

function finish(reused: boolean): void {
  if (!store) return;
  const s = store;
  if (!listEl.querySelector('.cs-row')) {
    listEl.innerHTML = `<div class="cs-empty">No comments matched “${esc(term)}” in the ${s.scanned.toLocaleString()} scanned.${
      !s.includeReplies && s.threadsMore ? ' Tip: enable “Replies too” to also search inside reply threads.' : ''
    }</div>`;
  }
  const lead = s.done ? 'Done' : stop ? 'Stopped' : 'Paused';
  const repliesNote = !s.includeReplies && s.threadsMore ? ` · ${s.threadsMore} thread${s.threadsMore === 1 ? '' : 's'} had extra replies not scanned` : '';
  const callsNote = reused ? 'reused cached comments · 0 new API calls' : `${s.calls} API call${s.calls === 1 ? '' : 's'}`;
  setStatus(`${lead} — ${matched} match${matched === 1 ? '' : 'es'} · ${s.scanned.toLocaleString()} scanned · ${callsNote}${repliesNote}`, false);
  if (!s.done) addMoreButton('Load more');
  void updateQuota(); // our call count just changed
}

function addMoreButton(label: string): void {
  const more = document.createElement('button');
  more.id = 'cs-more';
  more.className = 'cs-btn';
  more.textContent = label;
  more.style.marginLeft = 'auto';
  more.addEventListener('click', () => {
    if (busy) return;
    more.remove();
    void fetchMore();
  });
  statusEl.appendChild(more);
}

function finishError(error?: string): void {
  const msg = error || 'The search failed. Try again.';
  setStatus(`<span class="cs-err">${esc(msg)}</span>`, false);
  if (!listEl.querySelector('.cs-row')) listEl.innerHTML = `<div class="cs-empty cs-err">${esc(msg)}</div>`;
  if (store?.scanned || store?.pageToken) addMoreButton('Retry');
  else store = null; // a failed first request is not a reusable empty result
  void updateQuota(); // even failed calls usually consumed quota
}

// --- draggable divider ---
const split = $('cs-split');
const divider = $('cs-divider');
let dragging = false;
divider.addEventListener('pointerdown', (e) => {
  divider.setPointerCapture(e.pointerId);
  dragging = true;
  document.body.classList.add('cs-dragging');
  e.preventDefault();
});
window.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const rect = split.getBoundingClientRect();
  const top = Math.max(80, Math.min(rect.height - 120, e.clientY - rect.top));
  split.style.gridTemplateRows = `${top}px 9px 1fr`;
});
function stopDragging(): void {
  if (!dragging) return;
  dragging = false;
  document.body.classList.remove('cs-dragging');
}
window.addEventListener('pointerup', stopDragging);
window.addEventListener('pointercancel', stopDragging);

// --- wire up ---
goBtn.addEventListener('click', () => {
  if (!busy) void startSearch();
});
qInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !busy) void startSearch();
});
stopBtn.addEventListener('click', () => {
  stop = true;
});
// Remember the "Replies too" choice across sessions (serialized merge in the SW).
repliesChk.addEventListener('change', () => {
  void chrome.runtime
    .sendMessage({ type: 'SYF_PATCH_SETTINGS', patch: { commentSearchReplies: repliesChk.checked } } as SyfMessage)
    .catch(() => {});
});
// This only changes local matching on the next Search; it never invalidates the
// comment cache or changes the mode midway through a running scan.
wholeWordsChk.addEventListener('change', () => {
  void chrome.runtime
    .sendMessage({ type: 'SYF_PATCH_SETTINGS', patch: { commentSearchWholeWords: wholeWordsChk.checked } } as SyfMessage)
    .catch(() => {});
});
qInput.focus();
void updateQuota();
