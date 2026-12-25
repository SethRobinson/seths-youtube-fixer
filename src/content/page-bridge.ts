import { isVideoId, memberVideoState, MEMBER_VIDEO_CAP, type MemberVideoState } from '../common/members-only';
import { isPlaylistId, validIndex } from '../common/playlists';
import { isChannelId } from '../common/channel-exceptions';
import { pageRoots, isYouTubeDataRequest, parseYouTubeResponse } from '../common/youtube-page';

const initialRoute = location.pathname + location.search;
let networkPlayerResponse: any;

// MAIN-world bridge: reads YouTube's innertube JSON to capture "Not interested"
// and "Don't recommend channel" feedback tokens, and reports the current watch
// video's context. Talks to the isolated content script via window.postMessage.
// No chrome.* APIs or authenticated writes here. It also reports explicit
// members-only video badges for the isolated world's optional display filter.

interface BridgeMsg {
  __syf: true;
  dir: 'from-page';
  type: string;
  [k: string]: unknown;
}

function post(type: string, payload: Record<string, unknown> = {}): void {
  const msg: BridgeMsg = { __syf: true, dir: 'from-page', type, ...payload };
  window.postMessage(msg, location.origin);
}

function textOf(t: any): string | undefined {
  try {
    if (t?.runs) return t.runs.map((r: any) => r.text).join('');
    if (t?.simpleText) return t.simpleText;
  } catch {
    /* noop */
  }
  return undefined;
}

// The undo token lives under feedbackEndpoint.actions[]…undoFeedbackEndpoint.undoToken.
function findUndoToken(node: any, d = 0): string | undefined {
  if (!node || typeof node !== 'object' || d > 15) return undefined;
  if (typeof node.undoToken === 'string') return node.undoToken;
  for (const k of Object.keys(node)) {
    const r = findUndoToken(node[k], d + 1);
    if (r) return r;
  }
  return undefined;
}

// Label/icon work for both classic (text.runs / icon.iconType) and the new
// lockup view-model (title.content / leadingImage…clientResource.imageName).
function labelOf(o: any): string {
  return (o?.title?.content || textOf(o?.text) || '').toLowerCase();
}
function iconOf(o: any): string {
  return o?.leadingImage?.sources?.[0]?.clientResource?.imageName || o?.icon?.iconType || '';
}

// Find the feedbackEndpoint (carrying feedbackToken) inside a menu item — handles
// classic serviceEndpoint.feedbackEndpoint and lockup
// rendererContext.commandContext.onTap.innertubeCommand.feedbackEndpoint.
function findFeedbackEndpoint(o: any, d = 0): any {
  if (!o || typeof o !== 'object' || d > 8) return null;
  if (o.feedbackEndpoint && typeof o.feedbackEndpoint.feedbackToken === 'string') return o.feedbackEndpoint;
  if (typeof o.feedbackToken === 'string') return o;
  for (const k of Object.keys(o)) {
    const r = findFeedbackEndpoint(o[k], d + 1);
    if (r) return r;
  }
  return null;
}

// Walk a card/menu container for "Not interested" / "Don't recommend channel"
// items (works regardless of classic vs lockup shape).
function classify(container: any): {
  notInterestedToken?: string;
  notInterestedUndoToken?: string;
  dontRecommendChannelToken?: string;
  dontRecommendChannelUndoToken?: string;
} {
  const res: ReturnType<typeof classify> = {};
  const seen = new WeakSet<object>();
  (function walk(o: any, d: number) {
    if (!o || typeof o !== 'object' || d > 22) return;
    if (seen.has(o)) return;
    seen.add(o);
    if (Array.isArray(o)) {
      for (const x of o) walk(x, d + 1);
      return;
    }
    const label = labelOf(o);
    const icon = iconOf(o);
    if (label || icon) {
      const fe = findFeedbackEndpoint(o, 0);
      if (fe && typeof fe.feedbackToken === 'string') {
        if (icon === 'HIDE' || label.includes('not interested')) {
          if (!res.notInterestedToken) {
            res.notInterestedToken = fe.feedbackToken;
            res.notInterestedUndoToken = findUndoToken(fe);
          }
        } else if (icon === 'REMOVE' || label.includes("don't recommend") || label.includes('dont recommend')) {
          if (!res.dontRecommendChannelToken) {
            res.dontRecommendChannelToken = fe.feedbackToken;
            res.dontRecommendChannelUndoToken = findUndoToken(fe);
          }
        }
        return; // matched item — don't descend further into it
      }
    }
    for (const k of Object.keys(o)) walk(o[k], d + 1);
  })(container, 0);
  return res;
}

// Channel id = a "UC…" 24-char string anywhere in the node.
function findChannelId(node: any, d = 0): string | undefined {
  if (!node || typeof node !== 'object' || d > 12) return undefined;
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (typeof v === 'string' && /^UC[0-9A-Za-z_-]{22}$/.test(v)) return v;
    const r = findChannelId(v, d + 1);
    if (r) return r;
  }
  return undefined;
}

function bylineChannel(node: any): { channelName?: string; channelId?: string } {
  const channelName = textOf(node?.longBylineText) || textOf(node?.ownerText) || textOf(node?.shortBylineText);
  return { channelName, channelId: findChannelId(node) };
}

function lockupTitle(lv: any): string | undefined {
  return lv?.metadata?.lockupMetadataViewModel?.title?.content;
}

function extractTuples(root: any, membership?: MemberVideoState[]): any[] {
  const out: any[] = [];
  const seen = new WeakSet<object>();
  const channelRoots = new WeakMap<object, string>();
  const channelId = root?.metadata?.channelMetadataRenderer?.externalId;
  // Upload grids omit the uploader on individual cards. Scope this fallback to
  // selected Videos/Streams/Membership tabs; featured pages can show other creators.
  if (isChannelId(channelId)) {
    const tabs = root?.contents?.twoColumnBrowseResultsRenderer?.tabs || root?.contents?.singleColumnBrowseResultsRenderer?.tabs;
    for (const entry of Array.isArray(tabs) ? tabs : []) {
      const tab = entry?.tabRenderer;
      const url = tab?.endpoint?.commandMetadata?.webCommandMetadata?.url || '';
      if (tab?.selected && tab.content && /\/(videos|streams|membership)\/?(?:[?#]|$)/.test(url)) {
        channelRoots.set(tab.content, channelId);
      }
    }
  }
  (function walk(o: any, d: number, inheritedOwner?: string) {
    if (!o || typeof o !== 'object' || d > 45) return;
    if (seen.has(o)) return;
    seen.add(o);
    const continuation = o.appendContinuationItemsAction || o.reloadContinuationItemsCommand;
    const owner = channelRoots.get(o) || channelGridOwners.get(continuation?.targetId) || inheritedOwner;
    const targetId = o.richGridRenderer?.targetId || o.gridRenderer?.targetId;
    if (owner && typeof targetId === 'string') {
      channelGridOwners.set(targetId, owner);
      if (channelGridOwners.size > 128) channelGridOwners.delete(channelGridOwners.keys().next().value!);
    }
    if (membership) {
      if (o.playlistVideoListRenderer && location.pathname === '/playlist') {
        reportPlaylistEnd(root, o.playlistVideoListRenderer);
      }
      const member = memberVideoState(o, owner);
      if (member) membership.push(member);
    }
    if (Array.isArray(o)) {
      for (const v of o) walk(v, d + 1, owner);
      return;
    }

    let videoId: string | undefined;
    let container: any;
    let channel: { channelName?: string; channelId?: string } = {};
    let title: string | undefined;

    if (typeof o.videoId === 'string' && o.videoId.length === 11 && o.menu) {
      videoId = o.videoId;
      container = o.menu;
      channel = bylineChannel(o);
      title = textOf(o.title);
    } else if (
      o.lockupViewModel &&
      typeof o.lockupViewModel.contentId === 'string' &&
      o.lockupViewModel.contentId.length === 11
    ) {
      const lv = o.lockupViewModel;
      videoId = lv.contentId;
      container = lv;
      channel = { channelId: findChannelId(lv) };
      title = lockupTitle(lv);
    }

    if (videoId && container) {
      const c = classify(container);
      if (c.notInterestedToken || c.dontRecommendChannelToken) {
        out.push({
          videoId,
          channelId: channel.channelId,
          channelName: channel.channelName,
          title,
          notInterestedToken: c.notInterestedToken,
          notInterestedUndoToken: c.notInterestedUndoToken,
          dontRecommendChannelToken: c.dontRecommendChannelToken,
          dontRecommendChannelUndoToken: c.dontRecommendChannelUndoToken,
          sourcePage: location.pathname,
        });
      }
    }
    for (const k of Object.keys(o)) walk(o[k], d + 1, owner);
  })(root, 0);
  return out;
}

// Index captured tokens so we can identify NATIVE feedback the user triggers
// via YouTube's own menus (and offer the same logging/undo).
// These only ever need RECENTLY-seen videos (native-action id + click-time capture
// both concern videos currently on screen / just clicked), so cap them with
// insertion-order LRU eviction. Without a cap they grow one entry per unique video
// for the whole session — a slow heap leak over hours of browsing. The SW feedback
// cache has its own (configurable) cap; this just bounds the in-page mirror.
const INDEX_CAP = 5000;
function cappedSet(map: Map<string, any>, key: string, value: any): void {
  map.delete(key); // re-insert, so a video still on screen isn't evicted as the oldest
  map.set(key, value);
  if (map.size > INDEX_CAP) {
    const oldest = map.keys().next().value; // Map preserves insertion order
    if (oldest !== undefined) map.delete(oldest);
  }
}
const tokenIndex = new Map<string, any>();
const undoIndex = new Map<string, any>();
const videoIndex = new Map<string, any>(); // videoId -> capture tuple, for click-time capture
const membersOnlyVideos = new Map<string, MemberVideoState>();
const channelGridOwners = new Map<string, string>(); // channel upload continuation target -> uploader
function indexTuple(t: any): void {
  if (t.videoId) cappedSet(videoIndex, t.videoId, t);
  if (t.notInterestedToken)
    cappedSet(tokenIndex, t.notInterestedToken, {
      type: 'notInterested',
      videoId: t.videoId,
      channelId: t.channelId,
      title: t.title,
      channelName: t.channelName,
      actionToken: t.notInterestedToken,
      undoToken: t.notInterestedUndoToken,
    });
  if (t.notInterestedUndoToken)
    cappedSet(undoIndex, t.notInterestedUndoToken, { type: 'notInterested', videoId: t.videoId, channelId: t.channelId });
  if (t.dontRecommendChannelToken)
    cappedSet(tokenIndex, t.dontRecommendChannelToken, {
      type: 'dontRecommendChannel',
      videoId: t.videoId,
      channelId: t.channelId,
      title: t.title,
      channelName: t.channelName,
      actionToken: t.dontRecommendChannelToken,
      undoToken: t.dontRecommendChannelUndoToken,
    });
  if (t.dontRecommendChannelUndoToken)
    cappedSet(undoIndex, t.dontRecommendChannelUndoToken, { type: 'dontRecommendChannel', videoId: t.videoId, channelId: t.channelId });
}

// window.ytInitialData is FROZEN at the first full page load. After an SPA
// navigation (e.g. clicking sidebar videos while watching) it is never updated,
// and YouTube serves the new "watch next" data WITHOUT a /next request we can
// hook — the live page state lives on the polymer elements instead. So read the
// element data: ytd-watch-flexy.data (watch), ytd-browse.data (home/feeds),
// ytd-search.data (results). This is the root-cause fix for "Hate content stays
// gray on sidebar-clicked videos" — every video that rotated into the sidebar
// after the first SPA nav was previously never captured.
function liveRoots(): any[] {
  return pageRoots(initialRoute);
}

function captureFrom(root: any): void {
  try {
    const candidates = Array.isArray(root) ? root : [root];
    for (const candidate of candidates) {
      const player = candidate?.playerResponse || candidate?.response?.playerResponse || candidate;
      if (player?.videoDetails?.videoId) networkPlayerResponse = player;
    }
    const membership: MemberVideoState[] = [];
    const items = extractTuples(root, membership);
    const changedMembership: MemberVideoState[] = [];
    for (const member of membership) {
      const previous = membersOnlyVideos.get(member.videoId);
      if (member.membersOnly) {
        // Sparse continuations can omit the owner; retain a previously known ID.
        const next = { ...member, ...(member.channelId || previous?.channelId ? { channelId: member.channelId || previous?.channelId } : {}) };
        if (previous && previous.channelId === next.channelId) continue;
        membersOnlyVideos.set(member.videoId, next);
        changedMembership.push(next);
      } else if (previous) {
        membersOnlyVideos.delete(member.videoId);
        changedMembership.push(member);
      }
    }
    while (membersOnlyVideos.size > MEMBER_VIDEO_CAP) {
      const videoId = membersOnlyVideos.keys().next().value!;
      membersOnlyVideos.delete(videoId);
      changedMembership.push({ videoId, membersOnly: false });
    }
    if (changedMembership.length) post('MEMBER_VIDEOS', { items: changedMembership });
    const fresh: any[] = [];
    for (const t of items) {
      const prev = videoIndex.get(t.videoId);
      // Only push to the SW when the video is new or its token changed — avoids
      // re-sending the whole sidebar on every 700ms tick / every navigation.
      if (
        !prev ||
        prev.notInterestedToken !== t.notInterestedToken ||
        prev.dontRecommendChannelToken !== t.dontRecommendChannelToken
      ) {
        fresh.push(t);
      }
      indexTuple(t);
    }
    if (fresh.length) post('CAPTURE', { items: fresh });
  } catch {
    /* noop */
  }
}

// Capture one specific video on demand (the user just clicked it) so its data is
// guaranteed in the cache before navigation, even under fast clicking. Reads the
// LIVE element data (not stale ytInitialData) so it works after SPA navigation.
function captureVideo(videoId: string): void {
  try {
    let t = videoIndex.get(videoId);
    if (!t) {
      for (const root of liveRoots()) {
        const found = extractTuples(root).find((x: any) => x.videoId === videoId);
        if (found) {
          indexTuple(found);
          t = found;
          break;
        }
      }
    }
    if (t) post('CAPTURE', { items: [t] });
  } catch {
    /* noop */
  }
}

// --- hook fetch to catch infinite-scroll / up-next / search continuations ---
// Detect native feedback the user submits through YouTube's own UI. Our own
// submissions go through origFetch (below), so they are NOT seen here.
function inspectNativeFeedback(init: any): void {
  try {
    const bodyStr = typeof init?.body === 'string' ? init.body : null;
    if (!bodyStr) return;
    const tokens = JSON.parse(bodyStr)?.feedbackTokens || [];
    for (const t of tokens) {
      const info = tokenIndex.get(t);
      if (info) {
        post('NATIVE_ACTION', { info });
        continue;
      }
      const undoInfo = undoIndex.get(t);
      if (undoInfo) post('NATIVE_UNDO', { info: undoInfo });
    }
  } catch {
    /* noop */
  }
}

const origFetch = window.fetch;
window.fetch = function (this: unknown, ...args: any[]) {
  try {
    const input = args[0];
    const url = typeof input === 'string' ? input : input?.url;
    if (url && /\/youtubei\/v1\/feedback/.test(url)) inspectNativeFeedback(args[1]);
  } catch {
    /* noop */
  }
  const p = origFetch.apply(this, args as any);
  try {
    const input = args[0];
    const url = typeof input === 'string' ? input : input?.url;
    if (url && isYouTubeDataRequest(url, location.href || location.origin)) {
      p.then((res: Response) => {
        res
          .clone()
          .text()
          .then((text) => {
            const data = parseYouTubeResponse(text);
            captureFrom(data);
            readWatchContext(data);
          })
          .catch(() => {});
      }).catch(() => {});
    }
  } catch {
    /* noop */
  }
  return p;
};

// Mobile YouTube can use XHR for the same responses. Observe the site's own
// requests; this never initiates an innertube request or sends credentials.
if (typeof XMLHttpRequest !== 'undefined') {
  const urls = new WeakMap<XMLHttpRequest, string>();
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (...args: any[]) {
    urls.set(this, String(args[1]));
    return (originalOpen as any).apply(this, args);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const url = urls.get(this) || '';
    if (/\/youtubei\/v1\/feedback(?:[?]|$)/.test(url)) inspectNativeFeedback({ body });
    if (isYouTubeDataRequest(url, location.href || location.origin)) {
      this.addEventListener('load', () => {
        try {
          const data = this.responseType === 'json' ? this.response : parseYouTubeResponse(this.responseText);
          captureFrom(data);
          readWatchContext(data);
        } catch { /* unsupported response, leave YouTube alone */ }
      }, { once: true });
    }
    return originalSend.call(this, body);
  };
}

// The page's innertube config feeds the isolated content script's authenticated feedback
// POST — which it performs itself, reading SAPISID from document.cookie. No feedback
// submission (and no SAPISIDHASH signing) happens in this page world anymore.
function ytcfgGet(k: string): any {
  const c: any = (window as any).ytcfg;
  return c?.get?.(k) ?? c?.data_?.[k];
}

// Hand the page's PUBLIC innertube config (api key + client context — not secrets) to the
// isolated content script so IT can perform the authenticated feedback POST itself, reading
// SAPISID straight from document.cookie. Submission no longer happens in this page world, so a
// hostile page-world script can't forge a message to write feedback with the user's session.
// Posted on demand (the isolated script polls REQUEST_CONFIG until it has it, since ytcfg may
// not be ready yet and the isolated script loads after this one).
function postConfig(): void {
  const apiKey = ytcfgGet('INNERTUBE_API_KEY');
  const context = ytcfgGet('INNERTUBE_CONTEXT');
  if (!apiKey || !context) return;
  const delegatedSessionId = String(ytcfgGet('DELEGATED_SESSION_ID') ?? '');
  post('YT_CONFIG', {
    apiKey,
    context,
    clientName: ytcfgGet('INNERTUBE_CONTEXT_CLIENT_NAME') ?? 1,
    clientVersion: ytcfgGet('INNERTUBE_CONTEXT_CLIENT_VERSION') ?? '',
    // Opaque per-account fingerprint (not a credential) + the X-Goog-AuthUser slot for the
    // active account. The isolated world uses accountId to detect an account switch (and clear
    // stale tokens), authUser to target the signed-in slot, and pageId to route Brand-account
    // helper pages (My Activity uses /b/<pageId>/... for those).
    accountId: String(ytcfgGet('DATASYNC_ID') ?? delegatedSessionId ?? ytcfgGet('SESSION_INDEX') ?? ''),
    authUser: String(ytcfgGet('SESSION_INDEX') ?? '0'),
    pageId: delegatedSessionId,
  });
}

// Dev-only READ hook for tests (token-index peek). The account-write primitive that used
// to live here is gone — feedback submission moved to the isolated content script — so the
// page world no longer exposes any way to write feedback. Compiled out unless SYF_DEV=1.
declare const __SYF_DEV__: boolean;
if (__SYF_DEV__) {
  (window as any).__syfDebug = {
    size: () => tokenIndex.size,
    firstToken: () => tokenIndex.keys().next().value,
    hasToken: (t: string) => tokenIndex.has(t),
  };
}

// Requests from the isolated content script. Both are read-only / non-authenticated:
// re-capture a clicked video, or (re)send the page's innertube config. The bridge no
// longer exposes a feedback-submit primitive to the page world — that moved to the
// isolated world so a page-world script can't forge a message to write feedback.
window.addEventListener('message', (e: MessageEvent) => {
  if (e.source !== window) return;
  const d: any = e.data;
  if (!d || d.__syf !== true || d.dir !== 'to-page') return;
  if (d.type === 'CAPTURE_VIDEO' && typeof d.videoId === 'string') {
    captureVideo(d.videoId);
  } else if (d.type === 'REQUEST_CONFIG') {
    postConfig();
    // The first capture can precede the isolated script's message listener.
    post('MEMBER_VIDEOS', { items: [...membersOnlyVideos.values()] });
  } else if (d.type === 'PAGE_NAVIGATED') {
    onNavigate();
  }
});

// --- current watch-page context (works across SPA nav via the live player) ---
// Watch payload indices and watchEndpoint.index are zero-based. Messages to the
// isolated script use the one-based indices found in YouTube watch URLs.
function playlistCount(value: unknown): number | undefined {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return validIndex(n) ? n : undefined;
}

function playlistItem(row: any, listId: string, index: number) {
  if (!validIndex(index)) return;
  const item = row?.playlistPanelVideoRenderer ?? row?.playlistVideoRenderer ??
    row?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
  const endpoint = item?.navigationEndpoint?.watchEndpoint;
  const videoId = typeof row === 'string' ? row : item?.videoId;
  if (!isVideoId(videoId) || item?.isPlayable === false ||
      (endpoint?.playlistId != null && endpoint.playlistId !== listId) ||
      (endpoint?.videoId != null && endpoint.videoId !== videoId) ||
      (endpoint?.index != null && endpoint.index !== index - 1)) return;
  return { videoId, index };
}

// Reuse the existing page traversal. A page of rows with no verified count
// (or with a continuation) is insufficient evidence of the end of a playlist.
function reportPlaylistEnd(root: any, list: any): void {
  const listId = new URLSearchParams(location.search).get('list');
  const header = (root?.response ?? root)?.header?.playlistHeaderRenderer;
  if (!isPlaylistId(listId) || (list.playlistId ?? header?.playlistId) !== listId ||
      (header?.playlistId && header.playlistId !== listId) || list.continuations?.length) return;
  const headerCount = playlistCount(header?.videoCount ??
    header?.numVideosText?.runs?.[0]?.text ?? header?.numVideosText?.simpleText);
  const count = playlistCount(list.totalVideos) ?? headerCount;
  const rows = list.contents;
  if (!count || (headerCount && count !== headerCount) || !Array.isArray(rows) || rows.length !== count ||
      !rows.every((row, i) => row?.playlistVideoRenderer && playlistItem(row, listId, i + 1))) return;
  const last = playlistItem(rows[count - 1], listId, count);
  if (last) post('PLAYLIST_END', { listId, ...last });
}

function watchPlaylist(mp: any, videoId: string, observed?: any, roots?: any[]) {
  const params = new URLSearchParams(location.search);
  const listId = params.get('list');
  if (location.pathname !== '/watch' || !isPlaylistId(listId) || !isVideoId(videoId)) return;
  const sources = Array.isArray(observed) ? [...observed] : [observed];
  sources.push(...(roots ?? liveRoots()));
  let index: number | undefined, total: number | undefined;
  let rows: any[] = [], offset = 0;
  for (const source of sources) {
    const data = source?.response ?? source;
    if (!data || (data === (window as any).ytInitialData && location.pathname + location.search !== initialRoute)) continue;
    const results = data.contents?.twoColumnWatchNextResults ?? data.contents?.singleColumnWatchNextResults;
    const list = results?.playlist?.playlist;
    const current = data.currentVideoEndpoint?.watchEndpoint;
    if (list?.playlistId !== listId || (current?.playlistId && current.playlistId !== listId) ||
        (current?.videoId && current.videoId !== videoId) || !Number.isInteger(list.currentIndex)) continue;
    const local = list.localCurrentIndex ?? list.currentIndex;
    const n = list.currentIndex + 1;
    const items = Array.isArray(list.contents) ? list.contents : [];
    const size = playlistCount(list.totalVideos);
    if (!validIndex(n) || !Number.isInteger(local) || local < 0 || local >= n || (size && n > size)) continue;
    if (items.length ? playlistItem(items[local], listId, n)?.videoId !== videoId : current?.videoId !== videoId) continue;
    index = n;
    offset = list.currentIndex - local;
    rows = items;
    total = size;
    break;
  }

  // A player array can be a sliding window. Align it on the actual current
  // video, and only use its length as a bound, never as a playlist total.
  let playerRows: string[] = [], playerOffset = 0;
  try {
    if (mp?.getPlaylistId?.() === listId) {
      const i = mp.getPlaylistIndex?.();
      const items = mp.getPlaylist?.();
      const urlIndex = playlistCount(params.get('index'));
      if (typeof i === 'number' && Number.isInteger(i) && validIndex(i + 1) && Array.isArray(items) && items[i] === videoId &&
          (index ? i === index - 1 || i === index - 1 - offset : !urlIndex || i === urlIndex - 1)) {
        index ??= i + 1;
        playerOffset = index - i - 1;
        playerRows = items;
      }
    }
  } catch { /* player not hydrated yet */ }
  if (!index) return;
  const at = (n: number) => {
    if (total && n > total) return;
    return playlistItem(rows[n - offset - 1] ?? playerRows[n - playerOffset - 1], listId, n);
  };
  const last = total && offset + rows.length <= total && playerOffset + playerRows.length <= total
    ? at(total) : undefined;
  return {
    playlistId: listId, playlistIndex: index,
    playlistPrevious: at(index - 1), playlistNext: at(index + 1),
    playlistLast: last,
  };
}

function readWatchContext(observed?: any, roots?: any[]): void {
  try {
    const mp: any = document.getElementById('movie_player');
    const videoId = new URLSearchParams(location.search).get('v');
    const vd = [mp?.getPlayerResponse?.(), networkPlayerResponse, (window as any).ytInitialPlayerResponse]
      .map((response) => response?.videoDetails).find((details) => details?.videoId === videoId && videoId);
    if (vd) {
      post('WATCH_CONTEXT', {
        videoId: vd.videoId,
        ...watchPlaylist(mp, vd.videoId, observed, roots),
        channelId: vd.channelId,
        channelName: vd.author,
        title: vd.title,
      });
    }
  } catch {
    /* noop */
  }
}

// --- watch-history pause/resume token (only present on /feed/history) ---

// Locate the watch-history pause/resume control's feedbackToken by its ICON, which
// — unlike the label — is language-independent. /feed/history ALSO exposes a
// DELETE-icon "Clear all watch history" token and ~one null-icon "Remove from watch
// history" token per listed video; submitting the wrong one would wipe all history
// or delete a video, so we accept ONLY a pause/play-type icon and skip everything
// else. State comes from the icon: PAUSE* = currently recording (so the action is
// "pause"), PLAY*/RESUME* = currently paused. Returns a null token when no such
// control exists (→ honest backoff, never a wrong-token submit). The nearest icon
// is threaded down the walk because the feedbackToken sits a few levels below the
// button's icon (under serviceEndpoint/confirmEndpoint → feedbackEndpoint).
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
      // A feedbackToken with a non-pause icon (DELETE = clear-all-history, null =
      // per-item remove) — ignore it and keep looking for the pause/resume control.
    }
    for (const k of Object.keys(o)) walk(o[k], d + 1, icon);
  })(data, 0, '');
  return { token, paused };
}

function readHistoryInfo(): void {
  if (!/\/feed\/history/.test(location.pathname)) return;
  try {
    // ytd-browse.data is the live (SPA-fresh) source; ytInitialData is only
    // correct on a full load and goes stale after navigation.
    const data = liveRoots()[0];
    if (!data) return;
    let token: string | null = null;
    let paused: boolean | null = null;
    // (A) Proven English path: match the label, then dig out its feedbackToken.
    // Kept first and unchanged so English behavior is identical.
    const seen = new WeakSet<object>();
    (function walk(o: any) {
      if (token || !o || typeof o !== 'object' || seen.has(o)) return;
      seen.add(o);
      if (Array.isArray(o)) return o.forEach(walk);
      const label = (textOf(o.text) || textOf(o.title) || (typeof o.content === 'string' ? o.content : '') || '').trim();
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
    // (B) Non-English fallback: identify the pause/resume control by its icon
    // (PAUSE*/PLAY*), which is language-independent. This deliberately ignores the
    // page's other feedbackTokens — the DELETE-icon "clear all history" and the
    // null-icon per-item "remove from history" — so it can never submit the wrong
    // one. If no pause/play control is found, token stays null → backoff.
    if (!token) ({ token, paused } = findHistoryToggleByIcon(data));
    post('HISTORY_INFO', { token, paused, found: !!token });
  } catch {
    /* noop */
  }
}

// --- triggers: parse embedded data + watch context after each navigation ---
let navigationTimer: ReturnType<typeof setInterval> | undefined;
function onNavigate(): void {
  if (navigationTimer) clearInterval(navigationTimer);
  let tries = 0;
  const tick = () => {
    const roots = liveRoots();
    for (const root of roots) captureFrom(root);
    readWatchContext(undefined, roots);
    readHistoryInfo();
    postConfig();
  };
  tick(); // capture immediately, then retry as the SPA hydrates
  navigationTimer = setInterval(() => {
    tick();
    if (++tries >= 6) { clearInterval(navigationTimer); navigationTimer = undefined; }
  }, 700);
}

window.addEventListener('yt-navigate-finish', onNavigate);
onNavigate();
post('BRIDGE_READY');
