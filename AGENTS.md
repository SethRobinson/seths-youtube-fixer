# AGENTS.md — Seth's YouTube Fixer

> **Single source of truth for any AI/agent working on this repo** (universal,
> cross-tool convention — Claude, Cursor, etc.). **Keep this file up to date**
> whenever status, architecture, commands, or decisions change — in the same change.
> Sensitive/login/secret info goes in **`AGENTS-secret.md`** (gitignored), not here —
> and keep that current too.

## What this is

A Manifest V3 Chromium extension (TypeScript + esbuild) adding power-user controls to
YouTube. Personal project; owner is Seth. Main features:

1. **Less like this** — submit YouTube's real *Not interested* feedback for the current video.
2. **Don't recommend channel** — submit YouTube's real *Don't recommend channel* feedback.
3. **Forget recent** — fast-delete recent YouTube activity via Google My Activity after review.
4. **Find in comments** — opens a separate two-pane window: search every public comment/reply on the
   current video via the YouTube Data API (top), click a match to open the real YouTube page at that
   comment (bottom) and Like/Reply natively. (DONE — see Feature 3 in Status.)
5. **Remember Home topic chip** — locally remember the last non-All YouTube Home topic chip and
   replay YouTube's own chip click on the next Home load.
6. **Show thumbnail** — overlay the current video's original/highest-available thumbnail over the
   player so it can be compared against the video, then close it to return to playback.
7. **Hide members-only videos** — optional local filtering of cards with YouTube's explicit membership badge.
8. **Remember playlist position** — resume the last played video locally when opening a playlist at its first entry.
9. **Reverse playback** — play toward video 1, keeping the direction local to each account and playlist.

The two feedback buttons work by capturing YouTube's internal feedback endpoints from
recommendation cards and replaying them — **never fabricated**. They stay grayed (but still
clickable, to explain why via a toast) until a real cached endpoint exists for that
video/channel. **User-facing labels have changed over time** (Nah → Hate content → **Less like
this**; Hate this channel → Hate channel → **Don't recommend channel**), but the **internal action
ids stay `nah` / `hate-channel`** and the cache/log keys are unchanged.

## Status

- **Version 1.01 (2026-12-26)** — Source bump for Forget I watched this video and the bug pass: `1.0.1` in the manifest, package and Xcode project, iOS build 10. Not yet uploaded to RTsoft or installed on the devices, which still have 1.00.
- **Release 1.00 (2026-12-19)** — Use `version_name` for display and `1.0.0` for the manifests, package and Xcode marketing version. The public RTsoft ZIP matched the PC build byte for byte. Both devices reported [iOS build 9](docs/safari-ios.md#build-9-verification--2026-12-19) installed. TypeScript and 175 offline tests passed.
- **Forget I watched this video (2026-12-25)** — One click in the Forget recent dialog, desktop only (hidden on Safari, which can't run the background helper tab). `youtube.ts` sends `SYF_FORGET_VIDEO`, pauses and fully loads Home. `forgetVideo` in the worker opens My Activity, finds cards through read-only `SYF_MA_FIND_VIDEO`, deletes through the existing `SYF_MA_DELETE` and reports to the tab with `SYF_TOAST`. There is no review, so match only on the exact video ID in the card's links (a card naming several videos never matches), require a known account, and retry only when the video isn't listed yet, never after a delete attempt. It covers loaded cards only. Before sending, the page fetches Home and requires the same `DATASYNC_ID` and `SESSION_INDEX`, because a slot can be reused after a sign-out in another tab. An older entry for the same video doesn't prove the current viewing was listed: keep looking (three looks at most) until an entry from this viewing is deleted, and never resend a submitted token. `showToastWhenVisible` holds the result until the tab is visible. A closed tab gets no result. Verified live 2026-12-25 on a personal account: all 100 cards linked to one video each, one entry was deleted and no other was lost. The account check, Home and held message were then checked live with deletion blocked. A live rewatch on the final build also passed: Google merged two viewings four minutes apart into one entry with the newer time, and it was deleted on the first look. Brand accounts, the listing delay and separate older entries (such as another day's viewing) have offline tests only.
- **Bug pass (2026-12-25)** — Log Undo/Redo skips sleeping tabs ("Receiving end does not exist" proves nothing was submitted; every other error still stops). A failed history request restores its button. The page-bridge token maps now evict the least recently seen video. Open question: `submitFeedback` sends no `X-Goog-PageId`, so confirm live that Brand-account feedback lands on the Brand channel.
- **Settings tabs** — `src/options/options.html` and `options.ts` share Feed, Comments, Action log and Data between the watch iframe and the standalone settings page. Use `#comments` for missing-key setup. Keep auto-save on change, remask the key on exit, and avoid adding watch-page history entries. Chrome verified keyboard and click navigation, both themes and 320–680px layouts.
- **Desktop playlist layout (2026-12-19)** — [Live Chrome verification](docs/playlist-memory.md#verification) covers responsive toolbar widths and the Reverse icon after Shuffle. Anchor to `#playlist-action-menu` or the loop renderer. The first `#top-level-buttons-computed` can belong to a CSS-hidden menu. Local PC build only.
- **Safari toolbar (2026-12-19, [build 8](docs/safari-ios.md#build-8-verification--2026-12-19))** — `src/content/mobile-toolbar.ts` replaces More with one native scrolling row and tappable arrows on mobile YouTube and iOS Safari, including desktop mode. Observe both row and viewport widths and disconnect on toolbar replacement. Both devices reported 0.1.4 (8) installed. TypeScript, 171 offline tests, WebKit and signature checks passed. Live UI checks pending. Local update only.
- **Release 0.1.4 (2026-12-19)** — TypeScript and 164 offline tests passed. The public RTsoft PC ZIP matched the release build byte for byte. WebKit and deep signature checks passed for iOS build 7. Both the iPhone 17 Pro and iPad Pro reported 0.1.4 (7) installed. See [Safari verification](docs/safari-ios.md#build-7-verification--2026-12-19) for signing and remaining live checks.
- **Reverse playback (2026-12-19)** — [Playlist controls](docs/playlist-memory.md#reverse-playback) cover **Play in reverse** on the overview, **Reverse** first in compact toolbars and beside Loop and Shuffle in the playlist panel, player controls and Shift+N/P. `src/content/playlist-reverse.ts` synchronizes both buttons and uses matching watch data or panel rows. Never assume the last loaded row ends the list. Keep `syf.reversedPlaylists` independent of position memory and clear both on extension reset.
- **Playlist memory (2026-12-19)** — [docs/playlist-memory.md](docs/playlist-memory.md) covers automatic resume, the playlist-page link, account scoping, live settings and the 200-position cap. Never override a deliberate row selection or assume a missing index means the first video.
- **Reliability pass (2026-12-19)** — feedback state follows the current video and mounted controls. Log replay verifies the row and fresh tab owner. Storage reads wait for queued writes. Chromium Forget recent deletes only the confirmed snapshot. [Comment search](docs/comment-search.md) can stop, resume and retry inside a page. Thumbnail overlays survive tab switches.
- **Feature validation (2026-12-19)** — The browser checks used offline fixtures. Live YouTube playback, account actions and on-device Safari behavior remain untested for this release.
- **Promo 1.00 (2026-12-19)** — [store-assets/seths-youtube-fixer.mp4](store-assets/seths-youtube-fixer.mp4) shows the responsive toolbar, swiping, Feed settings, search, Forget recent, resume and the new Reverse icon. The 20-second square H.264/AAC video stays outside extension bundles. Local edit and audio scripts are `test-results/promo/cut-v3.mjs` and `mix-v3.py`.
- **README player** — VS Code shows `docs/images/demo-cover.jpg` over `docs/images/demo-preview.mp4` (720p square, H.264/MP3 for webview sound). Seth confirmed the native lower-left Play button works. Leave playback controls to the player, since a play graphic on the cover is inert. GitHub's Markdown renderer removes the local video and the wrapper's `hidden` attribute, then turns the standalone attachment URL into one player. Keep blank lines around the URL. On a recut, refresh both local assets and upload the new master. Check the rendered stream against the master, since a direct request to the bare URL returned 404 before publication.
- **Safari comment links (2026-11-18, iOS build 6):** Search matches open a per-tab desktop YouTube watch link and reveal the exact comment or reply by its timestamp permalink. See `docs/comment-search.md` for simulator verification and `docs/safari-ios.md` for the verified iPhone and iPad Pro installs.
- **Home category navigation fix (2026-11-14):** `docs/home-topic-chip.md` covers removal of forced restore scrolling, which can clip earlier categories without updating YouTube's left arrow. Native clicks still restore offscreen chips; offline regression coverage added, live verification pending.
- **README icon sync (2026-11-11):** `docs/images/icon128.png` now uses the approved play/wrench artwork. `scripts/export-icons.ps1` includes this README asset so future exports keep it identical to the 128px extension icon.
- **README screenshots (2026-11-06):** refreshed toolbar, search results, live comment, and new Search tips images using `scripts/capture-readme.mjs` with Seth's explicit browser-control permission. Capture also exposed hidden duplicate highlighted comments; `embed.ts` now scrolls only to a rendered match. See `docs/comment-search.md` for live verification and capture workflow.
- **Comment-search launch (2026-11-06):** `docs/comment-search.md` covers the immediate window open, visible failures/timeouts, queued-request expiry, and serialized iframe readiness. The reported Info-triggered recovery remains unconfirmed live; offline tests cover stalled APIs and open/close races.
- **Comment query matching (2026-11-06):** `docs/comment-search.md` covers required terms in any order, quoted phrases, exclusions, and the remembered Whole words checkbox; the **? Search tips** popover explains them beside the search field. Filtering/highlighting share Unicode-aware matching and reuse the fresh comment cache. Offline tests cover both browser bundles without computer control.

- **Safari/iPhone/iPad port (development 0.1.4):** `docs/safari-ios.md` covers builds, mobile adapters, validation, and known gaps. SSH signing uses optional `loginSession` mode.
- **Safari contrast fix (build 4):** the Safari build appends `src/content/safari-theme.css` to its content stylesheet. Toolbar/disclosure/dialog colors use complete palettes selected by `prefers-color-scheme`, scoped to extension UI. This avoids mobile YouTube's partial desktop CSS variables mixing dark text with a dark fallback background. Unavailable buttons use readable muted text instead of opacity. Palette contrast and bundling checked; Seth approved committing the updated build after trying it on the phone.
- **Build targets:** Chromium remains `dist/`; `npm run build:safari` produces `dist-safari/`. Safari uses tabs for settings/comments and a foreground My Activity review; it ships no iframe header-stripping rule. Machine/signing/device configuration belongs in ignored `platforms/safari/build.local.json` or `agents_local.md`.
- **Build 5 polish and review:** settings/popup/My Activity review follow light/dark appearance; touch controls use 44px targets and 16px text inputs. The sharper play/wrench artwork is `store-assets/icon-master.png`; `scripts/export-icons.ps1` exports all sizes and `store-assets/icon-artwork.txt` records its prompt. Remaining gaps include unverified account routing for log Undo/Redo, comment cache loss on tab discard, and loaded-items-only activity review; see `docs/safari-ios.md`.

- **Members-only filter (2026-11-04):** `docs/members-only-filter.md` covers detection, rendering, and tests.
  Default off; manual channel exceptions resolve handles/URLs to stable IDs. Upload grids omit uploader IDs: scope fallbacks to the selected uploads tab and its continuation target, never the whole channel page.
- **Version 0.1.2 (2026-11-04):** package, lockfile, and extension manifest bumped for the members-only filter and channel exceptions.
- **Phase 0 — DONE:** Scaffold + dynamic CDP test harness. Button bar injects on watch
  pages. Verified end-to-end via `npm run drive`.
- **Feature 1a — DONE (capture + availability, dry-run clicks):** The MAIN-world bridge reads the
  **live polymer element data** (`ytd-watch-flexy.data` / `ytd-browse.data` / `ytd-search.data`,
  scoped by `location.pathname`) + hooks `/youtubei/v1/{browse,next,search}` responses (scroll
  continuations) to capture "Not interested" (`feedbackToken`, icon HIDE) and "Don't recommend
  channel" (icon REMOVE) tokens, keyed by video/channel in the SW cache (`syf.feedback`, 7-day TTL).
  Because the manifest has `unlimitedStorage` there is **no** 10 MB `storage.local` quota, so the cache
  is bounded only by a **user-configurable** LRU cap (`settings.maxCacheVideos`, default **10,000**,
  configurable **100–50,000** in the options page — applied to BOTH the video and channel maps) plus a
  **50 MB** byte backstop (`DEFAULT_CACHE_CAP`/`MIN_CACHE_CAP`/`MAX_CACHE_CAP`/`MAX_FEEDBACK_BYTES` in
  `common/feedback.ts`, shared with the options UI) — both just keep load/save fast. Lowering the cap
  evicts immediately (on `SYF_PATCH_SETTINGS`), not just on the next capture. The SW keeps cache/log/settings **in memory** (no
  re-parse per lookup; invalidated on reset). Cache **writes are throttled (≤ once/2 s) and coalesced**,
  and `mergeCapture` **skips no-op re-sightings** (only a genuinely new/changed token flags a write), so
  a scroll burst (~160 videos) is a single write — it no longer rewrites the whole blob on every capture.
  The DR token is stored channel-level only (not duplicated in the video entry) → ~0.8 KB/video.
  `captureFrom` only pushes new/changed tuples to the SW (per-tick dedup vs
  `videoIndex`). Clicking a video link triggers a **click-time capture** of that exact video
  (`CAPTURE_VIDEO` → bridge `videoIndex`, falling back to the live element data) so fast clicks still
  cache the clicked video. On a watch page, the two feedback buttons light up when a token is
  cached. This was the dry-run phase. Production clicks now send real feedback. Measure with `node scripts/measure-feedback.mjs`.
  - **Root-cause fix (2026-06-16): sidebar-clicked videos stayed gray.** `window.ytInitialData` is
    **frozen at the first full page load** — after an SPA navigation (clicking sidebar videos while
    watching) it never updates, *and* YouTube serves the new "watch next" data **with no `/next`
    request** we can hook (prefetched). So the old `captureFrom(ytInitialData)` tick only ever
    captured the *original* page's sidebar; every video that rotated in after the first hop was never
    cached. Reproduced at 3/5 hops, fixed to 15/15 by reading `ytd-watch-flexy.data` (the SPA-fresh
    source) instead. Regression tests: `scripts/test-hops-real.mjs` (multi-hop real-card clicks),
    `scripts/test-spa-data.mjs` (proves the staleness), `scripts/test-flexy-data.mjs` (proves the
    live source).
  - Coverage (fixed 2026-06-16): the extractor now handles BOTH classic (`videoId`+`menu`) and the
    new `lockupViewModel` cards (`contentId` + `rendererContext.commandContext.onTap.innertubeCommand
    .feedbackEndpoint`). Tokens are inline in the feed — no need to open menus (confirmed all 70 home
    lockups carry them). ~160 videos / ~118 channels captured per home browse+scroll (was ~12/3).
    Classify by icon `HIDE`/`REMOVE` or label; channelId = first `UC…`(24) string in the node.
- **Feature 1b — replay VALIDATED:** `POST /youtubei/v1/feedback` with the cached token works.
  Auth = `Authorization: SAPISIDHASH <ts>_<sha1(ts SAPISID origin)>` + `X-Goog-AuthUser`,
  `X-Origin`, innertube context/client from `ytcfg`. A home-feed token replayed on the watch
  page returned `feedbackResponses:[{isProcessed:true}]`. So same-session capture→replay is
  confirmed (cross-session/aged tokens still untested). The old bridge test hook and
  page-world replay handler were removed in the security pass below.
  - **Undo caveat:** the "Not interested" response has NO undo token — only "Tell us why" reason
    tokens. There is no clean programmatic undo for the watch-page action *from the response itself*
    (real Undo lives in the feed's replacement card). Don't show a fake Undo; the toggled "✓" state
    (e.g. "Less like this ✓") is the honest end state. (Toggle-undo still works — see Feature 1 — via
    the `undoToken` captured from the card's `feedbackEndpoint`, not from the submit response.)
- **Feature 1 — DONE (submit + toggle + log + native capture):**
  - Click submits real feedback; **click again undoes it** (toggle). Undo works because the card's
    `feedbackEndpoint` embeds `…undoFeedbackEndpoint.undoToken`; POSTing that reverses the action
    (`isProcessed:true`). Captured + cached alongside the action token.
  - **Action log** (`syf.actionlog`, ≤1000 entries) records every action with type/source/video/
    channel/undo token. The bar's **ℹ Info** button opens an in-page panel with per-row **Undo /
    Redo**. Each row shows the **video title** (links → the video) on one line and the **channel
    name** (links → `/channel/<id>`) below it; both open in a new tab. `channelName`/`channelId`
    were already captured per entry (from the player's `videoDetails.author`/`channelId`, or the
    capture tuple for native actions) — surfacing them needed no cache/log format change.
  - **Native capture:** bridge hooks YouTube's own `/youtubei/v1/feedback` POSTs; if the token
    matches our captured index, it's logged `source:'native'` (undoable). Limitation: only matches
    videos captured classically — native actions on `lockupViewModel` cards can't be identified.
  - Verified net-neutral via `scripts/{test-toggle-log,test-native,test-undo,validate-replay}.mjs`.
  - The `window.__syfDebug` test hook is compiled only for explicit development builds.
  - On navigation, retire old tokens before the new async lookup. Ignore stale results,
    keep the original submission metadata and require a confirmed processed response.
    Log Undo/Redo takes an entry ID and direction. The worker and isolated tab check
    the log, and the tab checks refreshed account/slot/Brand data before sending.
    Entries with no known owner stay readable. Only a pre-submit mismatch can try another tab.
- **UX:** grayed "Less like this"/"Don't recommend channel" buttons stay clickable — clicking a
  grayed one shows a toast explaining why it's unavailable (`showToast`). Bar buttons: **Less like
  this** · **Don't recommend channel** · **⏸ Pause history** · **Forget recent** · **Find in
  comments** · **Show thumbnail** (icon-only) · **ℹ Info**. (See above for the label history;
  internal ids stay `nah`/`hate-channel`.)
- **UX (bar layout, 2026-12-19)** — Desktop uses the `syf-toolbar` container width to arrange
  readable 12–13px labels in one, two or three rows. Keep mobile and iOS Safari on one swipeable
  row. Keep the product name on the **ℹ Info** tooltip and in the settings dialog.
- **UX (thumbnail overlay, 2026-07-04):** the compact icon button immediately before **ℹ Info**
  toggles an overlay inside the YouTube player using `i.ytimg.com/vi/<id>/maxresdefault.jpg` with
  SD/HQ/MQ fallbacks. Opening it pauses the video if it was playing; closing via the player X button,
  Escape, the toolbar toggle, or SPA navigation restores/cleans up appropriately.
- **UX (2026-06-16):**
  - **⏸ Pause history / ▶ Resume history** — REAL inline toggle. Pausing/resuming watch history is
    a `feedbackToken` on the same `/youtubei/v1/feedback` endpoint as the two feedback buttons. The
    bar first fetches `/feed/history?authuser=N` from the active YouTube tab, parses that page's
    `ytInitialData`, finds the pause/resume token by English label or language-independent
    `PAUSE_*`/`PLAY_*` icon, then submits from the same active tab's isolated-world session
    (`SAPISID` + current `ytcfg` context). This keeps the operation in the currently selected
    YouTube/Brand-account context and avoids depending on a slow or misrouted background helper tab.
    If the active-tab read fails before any submit attempt, it falls back to the older
    `SYF_HISTORY` → SW background `/feed/history` tab → `SYF_HISTORY_DO` path. Successful toggles
    patch `settings.lastHistoryPaused` (drives the button label). Safety: if the token's gone
    (`no-control`), `showBackoff('history')` shows a "YouTube changed its code" notice with
    **Don't show again** (`settings.dismissedWarnings`).
  - **Forget recent** — quick in-page **presets** dialog; picking a window opens the slow
    scan/review/delete in a new tab (`wipe.html?minutes=N&authuser=N`) so it doesn't block viewing.
    Tooltip/dialog copy explicitly says the exact list is reviewed before anything is deleted, and
    each "YouTube activity" mention in the related dialogs links to the real My Activity page.
  - **Info** — opens **settings as an in-page dialog** (iframe of `options/options.html`, allowed by
    `web_accessible_resources` for youtube.com; CSP permits it). The options page holds: API key +
    help, Hide Shorts, feedback TTL, **max cached videos**, the **action log** (Undo/Redo via `SYF_RELAY_REPLAY` →
    `SYF_DO_REPLAY` relayed through a YouTube tab), **Reset data** (`SYF_RESET` clears
    `ALL_STORAGE_KEYS` incl. dismissed warnings), and **credits (Seth A. Robinson / rtsoft.com)**.
    (The standalone `src/log/` page was removed.)
  - **Settings auto-save (2026-06-17):** the options page has **no Save button** — each field patches
    via `SYF_PATCH_SETTINGS` the moment it's committed (checkboxes on `change`/toggle; number/text
    fields on `change` = blur/Enter, clamped on commit so editing doesn't fight you mid-typing and
    lowering the cache cap evicts only once; the API key also gets a debounced `input` backstop so a
    paste-then-close-the-dialog still persists). A small "✓ Saved" toast confirms each write; a
    "Changes are saved automatically." subtitle sits under the `<h1>`. The old bottom save card was
    removed.
  - **Find in comments** opens settings/options (with a toast) when no API key is set.
  - **Hide Shorts** setting toggles `html.syf-hide-shorts`; CSS hides Shorts shelves/cards/nav (live
    via `storage.onChanged`). **Hide playlists from recommendations** toggles
    `html.syf-hide-recommended-playlists` and locally hides playlist/Mix recommendation cards on Home
    (`ytd-browse[page-subtype="home"]`) and in the Watch page sidebar
    (`ytd-watch-next-secondary-results-renderer`), plus legacy playlist/radio renderer fallbacks. It
    deliberately does **not** submit "Not interested" or mutate YouTube recommendation data.
    `hideHomePlaylists` is still honored as a legacy fallback, but options writes
    `hideRecommendedPlaylists`.
  - **Remember Home topic chip:** `docs/home-topic-chip.md` covers saving, native-click restoration,
    hydration, and tests. Leave strip scrolling/arrows to YouTube and keep the grid mask short.
    Settings include
    `hideShorts`, `hideRecommendedPlaylists`, `rememberPlaylists`, `rememberHomeChip`, `rememberedHomeChip`,
    `hideMembersOnly`, `membersOnlyChannelExceptions`, `feedbackTtlDays`, `maxCacheVideos`, `lastHistoryPaused`, `dismissedWarnings`. No current setting
    needs a page reload (all apply live).
- **Release prep (2026-06-17 — public-release pass):** rewrote `README.md` for end users
  (features + screenshots in `docs/images/` + Load-unpacked install for Chrome/Brave);
  **added extension icons** (`src/icons/` 16/32/48/128 generated via System.Drawing, wired
  into the manifest `icons`/`action.default_icon`; 512 master kept in `store-assets/`, NOT
  bundled); **masked the API key field** (options page input is now `type=password` + a
  Show/Hide toggle); **trimmed permissions** — removed `sidePanel` + `scripting` (verified
  unused) and `activeTab` (redundant with `tabs` + host perms); manifest now requests only
  `storage`/`unlimitedStorage`/`tabs`/`declarativeNetRequest`. Added **`build_release.bat`**
  (sets `SYF_RELEASE=1`, which makes `build.mjs` drop sourcemaps — code stays unminified for
  review — then zips `dist/` → `releases/seths-youtube-fixer-latest.zip`, manifest at zip root).
  Added a privacy-policy draft (`PRIVACY.md`) and two reports under `docs/`:
  `CHROME_WEB_STORE_REVIEW.md` (verdict: fine to install privately; a store listing still
  needs a hosted privacy policy + the framing/internal-endpoint automation is a real
  §4.4.1/YouTube-ToS takedown risk) and `SECURITY_REVIEW.md`.
- **Release 0.1.1 (2026-06-30):** bumped `package.json`/`package-lock.json` and
  `src/manifest.json` from 0.1.0 to 0.1.1, verified `npm run typecheck`, then ran
  `build_release.bat` to produce `releases/seths-youtube-fixer-latest.zip` with
  manifest version 0.1.1. Uploaded that zip to the stable RTsoft download path via
  `upload-to-rtsoft.bat`.
- **Security hardening (2026-06-17 — both fixed + validated in real signed-in Chrome via
  `scripts/release-shots.mjs`):**
  1. **iframe header-strip rule is now DYNAMIC.** `syf_iframe` ships `enabled:false`; the SW
     enables it **only while a `comments/search.html` window is open** and disables it on close
     (`scheduleIframeSync`/`syncIframeRuleset`, keyed to a search tab existing; self-heals on SW
     wake). As of 2026-11-06, launch no longer waits for this setup; serialized tab-presence
     reconciliation includes pending URLs, and the search page waits for readiness before framing. Verified in the original live check:
     rulesets `[]`→`["syf_iframe"]`→`[]` across open/close, bottom pane still frames the real page.
  2. **Authenticated feedback submission moved OUT of the MAIN-world bridge into the isolated
     world** (`youtube.ts`): it reads `SAPISID` from `document.cookie` and gets the page's public
     innertube config via a one-way `YT_CONFIG` message (bridge `postConfig`, polled with
     `REQUEST_CONFIG`). The bridge's page-reachable `REPLAY` handler + `submitFeedback` are gone
     (confirmed absent from the prod bundle). Closes the forgeable-`REPLAY` write primitive.
     Verified net-neutral apply→undo via the button UI. (The old `__syfSubmitFeedback` MAIN hook
     was removed; `__syfDebug` read-only peek stays, still `__SYF_DEV__`-gated. Dev scripts
     test-undo/test-native/validate-replay/recon-yt-history3 used that hook and are now superseded
     by the UI-driven path.)
  `typecheck` + `build` green after all changes.
- **Comment-search settings (2026-06-17):** the per-scan comment cap is now a **user setting**
  (`settings.commentScanCap`, default **50,000**, range **1,000–200,000** in the options page) instead
  of a hardcoded 10,000 — comments aren't persisted, so it only bounds one scan's time/quota; search.ts
  reads it on window open. Added a **local API-quota estimate** (the Data API can't report real
  remaining quota to a key): the SW counts each `commentThreads`/`comments` call (1 unit) into
  `syf.quota` `{ptDate, used}`, **resets at midnight Pacific** (`Intl` `America/Los_Angeles` date),
  throttled writes, exposed via `SYF_GET_QUOTA` / `SYF_RESET_QUOTA`. Options page shows a gauge + a
  configurable daily limit (`settings.apiDailyQuota`, default 10,000) + a Google Cloud quota link +
  "Reset counter"; the search window shows a compact readout (refreshed after each search). It's an
  estimate (doesn't see other consumers of the same key). `QUOTA_KEY` is in `ALL_STORAGE_KEYS` (cleared
  by Reset). Validated end-to-end: counter == actual API calls, both UIs render, limit + reset work.
  The **"Replies too" checkbox now persists** (`settings.commentSearchReplies`): restored when the
  search window opens, saved (via `SYF_PATCH_SETTINGS`) whenever toggled.
- **Internationalization audit (2026-06-17 — ja/fr/de/es/ko, LIVE-validated in real Chrome via
  `scripts/recon-i18n.mjs`):** the icon-based feedback capture ("Less like this"/"Don't recommend
  channel") and the Data-API comment search are locale-safe (icon enums / structured JSON, not UI
  text). Two features parsed English-only UI strings and were fixed to be locale-tolerant:
  - **Forget recent** — anchors on the delete `data-token` (not the localized "Delete activity item"
    aria-label, which matched **zero** items in every non-English locale), and parses the timestamp
    across 12-hour (en "3:32 PM"), 24-hour (fr/de/es/ja "15:32") and Korean ("오후 3:32") formats.
    The live run caught two more bugs the unit tests missed: (1) the video DURATION badge (also
    "\d+:\d+", e.g. "4:21") was shadowing the real timestamp — fixed by **skipping text inside the
    thumbnail `<a>`**; (2) an **off-by-one** — the delete button precedes the item's own timestamp in
    document order, so "last time before the button" grabbed the PREVIOUS item's time — fixed by
    reading each item's own inline time from its container (`ownTime`), falling back to the
    document-order time only for shared group headers. Live: 96 items + **96/96** timestamps parsed,
    each correctly attributed, in ALL of en/ja/fr/de/es/ko.
  - **Pause/Resume history** — English label match first (unchanged); other locales find the control
    by its **icon** (`PAUSE_*`/`PLAY_*`, language-independent) via `findHistoryToggleByIcon`. This
    deliberately **ignores the page's other feedbackTokens** — the DELETE-icon "Clear all watch
    history" and the ~per-video null-icon "Remove from watch history" — so it can NEVER submit the
    wrong (destructive) token; if no pause/play control exists it shows the honest backoff. An honest
    "toggled" toast is shown when the new on/off state can't be read. Live: the icon-based token
    **matches the proven English-label token** in all six locales (the /feed/history data structure
    is language-independent; only label TEXT differs). Caveat: the resume-state PLAY icon wasn't
    exercised live (history was active) — low-risk assumption, falls back to backoff if wrong.
- **Security & known residuals** (from the 2026-06-16 adversarial review; fixes landed for storage
  races, the debug globals, CSP, sender check, and transient-vs-permanent history backoff). Still
  open, low-risk for personal single-account English use — revisit before any wider distribution:
  - History button label is driven by cached `lastHistoryPaused` (default = assume ON). The *action
    and toast are always correct* (the toggle reads live state from /feed/history first), but on a
    fresh install / after toggling via YouTube's own UI the pre-click label can be stale until the
    first toggle. A live state read on bar build would fix it but means fetching /feed/history.
  - History pause/resume: English labels (`pause/turn on watch history`) are the primary match;
    non-English locales identify the control by its **icon** (`PAUSE_*`/`PLAY_*`, via
    `findHistoryToggleByIcon`, mirrored in the active-tab fetch path and the page bridge fallback) —
    which by construction ignores the page's DELETE-icon "clear all history" token and the null-icon
    per-item "remove" tokens, so it can't submit a destructive wrong token. Live-validated (icon
    token == English-label token in en/ja/fr/de/es/ko); the resume-state PLAY icon wasn't exercised
    (history was active). If no pause/play control is found → backoff.
  - Settings dialog frames `options.html` from youtube.com (needed for the feature); a malicious
    youtube.com page could clickjack the one-click Undo/Redo (Reset is behind a native confirm). The
    CSP blocks non-youtube origins.
  - The account-aware log relay needs live verification with multiple YouTube tabs and Brand accounts.
  - **(Feature 3) declarativeNetRequest strips `X-Frame-Options`/CSP** on framed
    `https://www.youtube.com/watch` sub_frames so the comment-search window can embed the real page.
    Scoped to watch pages (not `/embed/`) and enabled only while a search window is open, but
    during that window any site could frame a YouTube *watch* page (clickjacking the user's
    logged-in session there). A tighter option for later is nonce/initiator-gating.
    The framed page runs the user's real authenticated session — fine for this single-user tool.
- **Feature 2 — Forget recent (scan + UI DONE; real RPC delete VALIDATED 2026-06-17):**
  - `src/content/myactivity.ts` runs on myactivity.google.com: it anchors each item on its delete
    **token** (`data-token`/`data-date` on the item's `<c-wiz>` — **not** the localized "Delete
    activity item" aria-label) and pairs it with its own inline timestamp (`ownTime`; falls back to a
    shared group-header time), filters to a window. Timestamps parse across locales — English 12-hour
    AM/PM, 24-hour (fr/de/es/ja), and Korean 오전/오후 (`timeTextOf`/`parseTimeOfDay`); time-text
    inside the thumbnail `<a>` is skipped so the video DURATION badge (also "\d+:\d+") can't shadow
    the real timestamp. (Live-validated en/ja/fr/de/es/ko — see the i18n audit above.)
    SW (`handleWipe`) opens a fresh background My Activity tab for window scan/bulk delete and
    relays `SYF_MA_SCAN`/`SYF_MA_DELETE`, then closes the tab. Watch-page dialog: presets
    (15/30/60/120 + custom) → **scan → review the exact item list + window times → red Delete**
    (gated). Each reviewed row also has a trash icon shortcut that deletes that one scanned
    `data-token` only via a direct service-worker My Activity RPC (no helper tab opened) and removes
    the row from the review list. Scan verified
    (`test-wipe-scan`, `test-wipe-ui`). **The real RPC delete is now validated end-to-end** on a
    Japanese (`?hl=ja`) page via `test-wipe-delete-ja.mjs`: a single-item ±30s window (hard-gated to
    exactly one item), `deleted=1`, and the item was gone from its window after reload (total 67→66).
    So token-based detection + localized timestamp parsing + the `TmdDAd` RPC all work together.
  - **Rename/account routing (2026-06-29):** user-facing "Wipe history" became **Forget recent**.
    `youtube.ts` passes the active YouTube `SESSION_INDEX` through `SYF_OPEN_PAGE` →
    `wipe.html?authuser=N` → `SYF_WIPE`, and `handleWipe` opens
    `https://myactivity.google.com/product/youtube?authuser=N`. This fixes the likely multi-login
    empty-scan case where YouTube was on account slot N but My Activity opened the default account.
  - **Brand-account routing (2026-06-29):** active YouTube channels can be Brand-account identities
    under the same Google account. In that case the real My Activity page is
    `https://myactivity.google.com/b/<pageId>/product/youtube`, not bare `/product/youtube`.
    Confirmed live: bare slot 0 was stale while YouTube `/feed/history`, `myaccount .../yourdata/youtube?pageId=...`,
    and `/b/<pageId>/product/youtube` all showed today's watch history. `page-bridge.ts` now sends
    `DELEGATED_SESSION_ID` as `pageId`; `youtube.ts` includes it in `SYF_ACCOUNT` and
    `SYF_OPEN_PAGE`; `wipe.html` preserves it; and `handleWipe` routes Brand-account scans/deletes to
    `/b/<pageId>/product/youtube`. Pause/resume history does **not** route YouTube `/feed/history`
    through `/b/` or a `pageId` query; it uses the active YouTube session (`authuser` slot plus the
    selected channel context already present in the tab). The scanner's token/timestamp DOM still
    matches there (`data-token`/`data-date`; read-only live check found 100 rows).
  - Timestamps are minute-precision. Parse YYYYMMDD and YYYY-MM-DD dates when available.
    For undated rows infer today or yesterday. Only a time outside activity cards can
    act as a shared header. Chromium sends the remaining reviewed tokens to the helper
    after confirmation. Never rescan to expand a delete, retry an unconfirmed write,
    or borrow another account’s Brand route for an explicit personal account.
  - Adapter A (UI click) is dead: the confirm "Delete" is a Material Web button (`VfPpkd-LgbsSe`)
    requiring a TRUSTED event, which content scripts can't dispatch (verified: `.click()` and full
    pointer sequences leave the count unchanged).
  - **Adapter B — RPC delete (IMPLEMENTED, chosen by Seth; live-delete VERIFIED 2026-06-17):**
    `myactivity.ts` deletes via `POST /_/FootprintsMyactivityUi/data/batchexecute?rpcids=TmdDAd`
    with `f.req=[[["TmdDAd","[[null,[\"youtube\"]],[\"<token>\"]]",null,"generic"]]]&at=<at>`.
    Per-item `<token>` = the `data-token` attr on the item's `<c-wiz>` ancestor (also `data-date`);
    `at`/`f.sid`/`bl` parsed from the inline `WIZ_global_data` script (`SNlM0e`/`FdrFJe`/`cfb2h`).
    Same-origin authed fetch — no trusted-event problem. Captured from a real delete via
    `scripts/recon-ma-rpc(2).mjs`.
  - **Live validation DONE (2026-06-17):** `test-wipe-delete-ja.mjs` deleted one real item on a
    `?hl=ja` page through the shipped content script — `deleted=1`, gone from its ±30s window after
    reload, total 67→66. (Earlier the RPC path was unconfirmed only due to My Activity propagation
    lag; it's now independently confirmed.) The review-before-delete UI still makes real use safe.
- **Feature 3 — Find in comments (DONE; verified end-to-end with a real key, 2026-06-17):**
  - Bar **Find in comments** opens a **separate normal window** (`chrome.windows.create`
    `type:'normal'`, ~940×820 — a titled, modestly-sized window, not a big chrome-less popup) of
    `comments/search.html?v=…&title=…`, via `SYF_OPEN_COMMENT_SEARCH` — NOT an in-page modal — so the
    user can keep watching/reading in the original tab while the (slow) scan runs. Reworked from the
    first cut (in-page `#syf-cs` modal) at Seth's request, 2026-06-17.
  - **Two resizable panes** (`comments/search.ts` + `.html`, styled to **YouTube's own light/dark
    scheme** via CSS vars + `prefers-color-scheme`, not the dark `.syf-*` look): a header (video
    thumb + title + search controls), then a **draggable horizontal divider** (CSS grid
    `grid-template-rows`, drag updates it; iframe `pointer-events:none` while dragging). **Top pane** =
    scrollable list of matching comments (avatar, author, age, 👍, reply count / "reply to @x" badge,
    highlighted text, ↗ open-this-comment). **Bottom pane** = the **REAL YouTube watch page in an
    `<iframe name="syf-embed">`**; clicking a match sets the iframe to `watch?v=…&lc=<id>` so the user
    Likes/Replies **natively on the real, signed-in page** ("that is real in the bottom pane").
  - **Click-outs** (`openExternal`, reuses one auxiliary window so repeats don't pile up): the header
    **thumbnail** → opens the video (`watch?v=…`) in a new window (handy if the original tab was lost);
    a comment's **avatar or author name** → opens that channel (`/channel/<id>`) in a new window. The
    ↗ on a row pops that comment out into the same auxiliary window.
  - **Framing YouTube (the linchpin):** YouTube blocks being framed (`X-Frame-Options` / CSP
    `frame-ancestors`). A **`declarativeNetRequest`** static ruleset (`rules/iframe-rules.json`,
    permission `declarativeNetRequest`) **removes `x-frame-options` + `content-security-policy`** on
    **`sub_frame` loads of `https://www.youtube.com/watch`**, only while a search tab exists
    (scoped to framed watch pages — `/embed/`
    on other sites is untouched). Proven: the framed page renders fully + **stays signed in** (3p
    cookies OK in this profile). No JS framebust observed.
  - **`content/embed.ts`** (content script, `all_frames:true`, only acts when `window.name ===
    'syf-embed'`): **mutes + briefly pauses** the framed video so it doesn't fight the main window,
    and **drives the scroll** to the linked comment — YouTube's `&lc=` auto-scroll never fires in an
    iframe because comments lazy-load on scroll and nothing scrolls, so embed.ts scrolls `#comments`
    into view to trigger the load, then centers the highlighted/linked comment (YouTube shows it under
    a "Highlighted comment" header). Self-terminates once revealed so it never fights user scrolling.
  - **Search pipeline:** the **SW** makes the `googleapis.com` calls (`commentThreads.list`, plus
    `comments.list` when "Replies too" is on) with `settings.apiKey` (`SYF_COMMENTS_PAGE` /
    `SYF_COMMENT_REPLIES`) — key stays out of pages, dodges CORS. The search window drives pagination +
    client-side query filtering (see `docs/comment-search.md`), **streaming** matches in with live progress (scanned · matches ·
    API calls), **Stop**, and **Load more** (auto-pauses at a **user-configurable** cap
    `settings.commentScanCap`, default **50,000**, range **1,000–200,000** in the options page —
    comments aren't persisted, so it only bounds one scan's time/quota). 1 quota unit
    / 100-thread page; call count shown. `textFormat=plainText` + full HTML-escaping (no XSS). Default
    scans top-level + ≤5 free preview replies; "Replies too" deep-fetches all (more quota);
    unscanned-reply threads are counted + noted.
  - **In-window comment cache (quota saver, 2026-06-17):** fetched threads are cached in memory
    (`store`) while the window is open, so **re-searching a different word re-filters the cache with 0
    new API calls** (status shows "reused cached comments · 0 new API calls"). The cache is reused for
    `FRESH_MS` = **5 min** and only when **order + "Replies too" match**; after that, or on a param
    change, the next search re-fetches. A partial (Stopped/capped) cache is still reused and extended
    via **Load more**. Closing the window drops the cache (a reopen re-fetches). Verified by
    `scripts/test-comment-cache.mjs`.
  - **Why deep-link/embed instead of API writes** (Seth's call): the Data API has **no** like-a-comment
    endpoint and needs **OAuth** to reply; the embedded real page sidesteps both and uses the key only
    for search. **Bar button color:** "Find in comments" is a normal **ready** button once a key is
    set; it's grayed (`data-state='disabled'`) **only** when no key exists (clicking the gray one opens
    settings). `updateFindCommentsButton()` keeps it live on settings change.
  - Verified via `scripts/test-comment-search.mjs` (button state, window opens, real search, divider
    drag, bottom-pane frames + signed-in + scrolled-to-comment; screenshots in `test-results/`).
- **Open / next options:** more Feature 1 coverage
  (lockupViewModel), Hate end-to-end, aged replay. Possible Feature-3 extras: reuse one search window
  instead of opening a new one each click, paste a URL to search another video, regex
  match, remember the divider position.

Dev/test scripts in `scripts/`: recon-feedback, recon-undo, recon-myactivity(2), measure-feedback,
validate-replay, test-click, test-undo, test-toggle-log, test-native, test-toast, test-wipe-scan,
test-wipe-ui, test-comment-search, test-comment-cache, **test-recommended-playlists** (READ-ONLY:
temporarily toggles the local setting and validates Home + Watch-sidebar playlist hiding while
restoring settings), **test-home-chip-memory** (READ-ONLY/account-neutral: temporarily toggles local
settings, clicks a Home topic chip, validates remembered auto-selection after reload, then restores
settings), debug-ma, diag, **release-shots** (release
validation: regenerates the README comment-search screenshots + checks both 2026-06-17 security
fixes — dynamic iframe rule via DNR state, and isolated-world feedback apply/undo), **recon-i18n**
(READ-ONLY i18n validation: renders /feed/history + My Activity in ja/fr/de/es/ko via the
non-persistent `?hl=` override and runs our actual parsers against the live localized DOM/data;
`recon-ma-dom`/`recon-history-data` are the one-off DOM/data dumps used to design those parsers),
**test-wipe-delete-ja** (user-approved REAL single-item delete on a `?hl=ja` My Activity page —
hard-gated to one item — that validated the `TmdDAd` RPC end-to-end), **verify-log-channel**
(READ-ONLY: opens the options page and asserts each action-log row renders the channel name with
correct `watch?v=`/`/channel/UC…` links — does not mutate the stored log).

- **Long-session performance (2026-06-23 — slow/laggy after hours on one page):** two
  things grew/ran hot on an idle-or-scrolling watch page left open for ~2h. Fixed both
  (surgical, behavior-preserving):
  1. **Whole-document `MutationObserver` is now transient.** `youtube.ts` observed
     `document.documentElement` `{subtree:true}` for the whole session; every scroll-driven
     lazy-load mutation fired `schedule()` → `ensureBar()` → an unconditional
     `refreshAvailability()` `SYF_LOOKUP` to the SW, so scrolling fought itself and the cost
     rose as the DOM grew. Now the observer runs **only while the bar is missing**
     (`observeForChanges`/`stopObserving`): `ensureBar()` disconnects it once the bar is in
     place; nav events (`yt-navigate-finish`/`yt-page-data-updated` → `onNav`) and the 3s
     poll re-arm it after a navigation removes the bar. `refreshAvailability()` is also gated
     to fire only on a real videoId change (`lastRefreshedVideoId`) — `WATCH_CONTEXT`/
     `CAPTURE`/`NATIVE_ACTION` still refresh directly when tokens change. Net: an idle/
     scrolling watch page does ~no recurring work (no observation, no SW messages) until you
     navigate.
  2. **MAIN-world token maps are now LRU-capped.** `page-bridge.ts` `tokenIndex`/`undoIndex`/
     `videoIndex` gained one entry per unique video seen and were never trimmed (a slow heap
     leak over hours). Added `cappedSet()` (insertion-order eviction) with `INDEX_CAP=5000`
     per map — they only ever need recently-seen videos. The SW cache keeps its own
     configurable cap; this just bounds the in-page mirror.
  Verified: `typecheck`+`build` green, `npm run drive` injects the 6-button bar + capture
  path intact.

- **Account-switch safety (2026-06-29 — detect & clear):** the extension had **zero account
  awareness** — all storage (`syf.feedback`/`syf.actionlog`/`syf.settings`/`syf.quota`) is global
  to the Chrome profile, shared across whatever Google account is active. Two things are actually
  account-specific: the captured `feedbackToken`s (the cache *keys* are global video/channel IDs;
  the *tokens* are per-account) and the submit auth. Fixed:
  1. **Capture the active account identity.** `page-bridge.ts` `postConfig()` now also reads an
     opaque per-account fingerprint (`ytcfg` `DATASYNC_ID`, falling back to `DELEGATED_SESSION_ID`/
     `SESSION_INDEX`) + the `SESSION_INDEX` auth-user slot, and ships them in the existing
     `YT_CONFIG` message (page → bridge → isolated `youtube.ts`). Not a credential; never displayed.
  2. **Fix the hardcoded auth slot.** `submitFeedback()` (`youtube.ts`) replaced the hardcoded
     `X-Goog-AuthUser: '0'` with the live `cfg.authUser` — so feedback targets the account the user
     is actually viewing, not always the primary (slot 0) account in a multi-login session.
  3. **Detect & clear.** `youtube.ts` `reportAccount()` sends `SYF_ACCOUNT { accountId, authUser }`
     to the SW when config arrives / the id or auth slot changes (deduped per page; empty id ignored
     → behaves as before). The SW's `SYF_ACCOUNT` handler stores `{ id, authUser }` under
     `syf.account` (old string values are still read); on a *changed* id
     (a real switch — first sight never clears) it wipes `syf.feedback` (→ `emptyCache()`) +
     `syf.actionlog`, cancels any pending throttled flush, and `invalidateMem()`s — mirroring the
     `SYF_RESET` safety so an in-flight save can't resurrect stale tokens. `syf.settings`/`syf.quota`
     are **kept** (account-agnostic: the API key, hide-Shorts, TTL, quota are the user's). The
     action log is cleared too (it reflects the *current* account's actions and avoids cross-account
     undo/redo). `ACCOUNT_KEY` is in `ALL_STORAGE_KEYS` (cleared by Reset). This is **detect &
     clear**, not per-account namespacing — keeps the single-account simplicity.
  4. **Route helper tabs to the active account/channel.** The same live `authUser` now goes into the
     History helper tab and the Forget recent flow; Brand accounts also carry `pageId` and route My
     Activity to `/b/<pageId>/product/youtube`. This prevents multi-login profiles and Brand channels
     from scanning/deleting the wrong Google-account view by mistake.
  Caveat: the `ytcfg` field names (`DATASYNC_ID`/`SESSION_INDEX`) are the conventional keys —
  confirm against the live signed-in page (recon/CDP) and that they change across the avatar account
  switcher before relying on them; an empty id falls back to the previous behavior.

## Layout

- `src/manifest.json` — MV3 manifest.
- `src/background/service-worker.ts` — background SW (message router, storage).
- `src/content/youtube.ts` — isolated-world content script: SPA-nav detection, bar injection.
- `src/content/page-bridge.ts` — MAIN-world script: reads page data/ytcfg and observes fetch/XHR/PBJ responses; authenticated writes stay in the isolated content script.
- `src/content/embed.ts` — isolated-world, `all_frames`: tames the bottom-pane watch iframe (mute/pause
  the video, scroll to the linked comment); only acts when `window.name === 'syf-embed'`.
- `src/content/styles.css` — bar + in-page modal styles (the comment search has its own page styles).
- `src/comments/` — the **Find in comments** window (`search.html` + `search.ts`): two resizable panes,
  YouTube-themed; top = API search results, bottom = the real watch page framed at the clicked comment.
- `src/rules/iframe-rules.json` — `declarativeNetRequest` ruleset: strips `X-Frame-Options`/CSP on
  framed `youtube.com/watch` loads so the bottom pane can embed the real page.
- `src/options/`, `src/popup/` — options page (API key, hide-shorts, hide-recommended-playlists, TTL, **action log**, reset;
  also opened in-page as the **ℹ Info** dialog) and toolbar popup.
- `src/wipe/` — standalone Forget recent page, opened in a new tab via `wipe.html?minutes=N&authuser=N&pageId=<brandId>`.
  (The old standalone `src/log/` page was removed — the action log now lives in the options page.)
- `src/common/messages.ts` — shared messages/types/settings.
- `src/common/members-only.ts` — explicit members-only badge detection and card-filter CSS; see `docs/members-only-filter.md`.
- `src/common/channel-exceptions.ts` — validates channel input and resolves public channel metadata without credentials/API quota.
- `src/icons/` — extension icons (16/32/48/128 PNG), referenced by the manifest; copied to
  `dist/icons/` by the build. The 512px master lives in `store-assets/` (listing art, not shipped).
- `scripts/` — esbuild build + CDP harness (`chrome-lib`, `setup`, `drive`, `reload`, `diag`).
  `build.mjs` drops sourcemaps when `SYF_RELEASE=1`.
- `build_release.bat` — production build (`SYF_RELEASE=1`) → zips `dist/` to `releases/`.
- `upload-to-rtsoft.bat` — uploads `releases/seths-youtube-fixer-latest.zip` to the stable
  RTsoft download path using the local RTsoft SSH helper.
- `docs/` — `images/` (README screenshots), `CHROME_WEB_STORE_REVIEW.md`, `SECURITY_REVIEW.md`.
- `PRIVACY.md` — privacy-policy draft (host at a URL before any store listing).
- `test/` — Playwright (`fixtures.ts` attaches over CDP; `smoke.spec.ts`).

## Commands

- `npm run test:unit` — offline playlist, storage, feedback, activity, Home-chip, comment, membership and Safari/mobile DOM/runtime tests, no browser control.
- `node scripts/test-forget-video.mjs --allow-real-delete` — LIVE and irreversible, needs explicit permission for each run. Plays one public video in the dedicated profile, forgets it and checks that no other loaded entry was lost. Add `--rewatch` to play it twice (about five minutes). Set `SYF_VIDEO` if the default is already in that history.
- `node scripts/test-playlist-layout.mjs --allow-browser-control` — requires explicit permission for the run. Checks a live Chrome playlist and the [desktop toolbar](docs/playlist-memory.md#verification).
- `node scripts/capture-readme.mjs --allow-browser-control` — requires explicit browser-control permission for the run; captures four current UI images into `test-results/readme-shots/` for review before copying to `docs/images/`. Uses the dedicated test profile and real public comments; restores Whole words and performs no feedback/history actions. The older `release-shots.mjs` also clears feedback data and applies/undoes feedback, so do not use it for a screenshot-only request.
- `npm run build:safari` / `npm run watch:safari` — Safari bundle to `dist-safari/`.
- `npm run safari:check` — native WebKit manifest validation + unsigned iOS build over SSH.
- `npm run safari:build` / `npm run safari:install` — signed remote build / build + device installation (no app launch). See `docs/safari-ios.md` for local configuration and keychain requirements.
- `powershell -File scripts/export-icons.ps1` — resize the approved master artwork into browser/README/store/iOS PNGs on Windows.

- `npm run build` / `npm run watch` — bundle `src/` → `dist/`.
- `npm run typecheck` — `tsc --noEmit`.
- `npm run setup` — ONE-TIME: open dev profile to Load unpacked + sign in (see below).
- `npm run reload` — rebuild + hot-reload the live extension.
- `npm run drive` — rebuild + reload + smoke (injects bar, screenshots `test-results/`).
- `npm test` — rebuild + reload + full Playwright suite.
- `build_release.bat` — production build + zip to `releases/` (Windows; double-click or run).
- `upload-to-rtsoft.bat` — upload the latest release zip to RTsoft after building it.

## Critical: how dynamic testing works (do NOT re-derive this)

Chrome 149 stable **hard-blocks the `--load-extension` command-line switch** — the
`DisableLoadExtensionCommandLineSwitch` escape hatch was removed in Chrome 142. Verified
empirically and by research (2026-06). **There is no flag fix on branded Chrome**; do not
waste time trying `launchPersistentContext({args:['--load-extension']})`.

Instead:
- A dedicated **`.test-profile/`** (gitignored) has `dist/` loaded ONCE via the
  chrome://extensions "Load unpacked" UI. It persists and auto-reloads from `dist/` every
  launch, and also holds Seth's signed-in YouTube session.
- A secondary Chrome profile named **Dalen** is available for destructive validation such as
  My Activity single-item delete tests. Prefer Dalen over Seth's main session for real-delete
  testing when feasible; do not put login details or profile secrets in this file.
- `scripts/chrome-lib.mjs` `ensureChrome()` spawns real Chrome with that profile +
  `--remote-debugging-port=9222`; tests/scripts attach via `chromium.connectOverCDP`.
- Reload-after-rebuild calls `chrome.runtime.reload()` in the service worker (MV3 SW
  suspends after ~30s idle; fallback = the chrome://extensions reload button).
- **Headed only** (branded Chrome can't load extensions headless); single worker.

Env overrides: `SYF_PROFILE`, `SYF_CDP_PORT` (9222), `SYF_CHROME` (chrome.exe path).
Current dev extension ID: `ekmnapichhpgnidfdfjloebjcfpaanpo` (stable while `dist/` path
is unchanged). If `.test-profile/` is ever wiped, re-run `npm run setup` and Load unpacked.

## Conventions & rules

- Use neutral, everyday examples in user-facing help and placeholder text (for example, `garden flowers -roses`).
- TypeScript, strict. esbuild bundles each entry as IIFE (content scripts can't be ESM).
- No telemetry, no third-party servers; all data stays local. Never store Google
  cookies/session tokens/credentials. Never fabricate YouTube feedback. These are product
  requirements, not nice-to-haves.
- **Commit completed work locally without asking for separate approval.** After finishing a
  task and its relevant validation, review the diff and create a local Git commit of that
  task's changes. Keep unrelated changes out of the commit and check staged files for secrets.
- **Never `git push` (or force-push / push tags) without Seth's explicit permission for that
  specific push.** Authorization to commit is NOT authorization to push; each push requires
  a separate explicit go-ahead.
- Never add OpenAI, Codex, Claude, or another AI assistant as a commit co-author.

## Maintaining these files

Whenever the project changes, update **this file** alongside the code change. Put any
credential/key/account detail in **`AGENTS-secret.md`** (gitignored) and keep it current.
