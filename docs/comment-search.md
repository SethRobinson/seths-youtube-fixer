# Comment search matching

The **? Search tips** button beside the search field opens a help bubble with
examples for required words, exclusions, quoted phrases, and Whole words. It
uses the native HTML popover, with a Close button, outside-click/Escape dismissal,
keyboard/touch access, light/dark colors, and a scrollable panel for small screens.
The short syntax reminder below the controls remains visible.

## Opening the search window

Without an API key, **Find in comments** opens the **Comments** settings tab
directly via `#comments`. The API key instructions expand below the field.
Switching tabs hides a revealed key again. The scan cap and estimated daily
usage are in the same tab.

The watch-page button shows **Opening…** while awaiting the background response
and ignores repeat clicks until that response or a ten-second timeout. Failures
are shown in a toast and logged with `[SYF] comment search open failed`. An
invalidated extension context prompts a YouTube page reload. Requests include a
deadline so a message delivered after the UI times out cannot launch a late
window. Browser window creation, once started, cannot be canceled by that deadline.

The worker opens the search immediately, independently of iframe header-rule
setup. Rule reconciliation serializes its tab query and update, includes pending
search URLs, and enables the rule only while a search tab exists. Before loading
a selected comment in the bottom pane, the search page requests
`SYF_PREPARE_COMMENT_FRAME`; only the extension's search page can use that request.
On setup failure/timeout, the pane offers a retry or the row's external-window
button. A late response for an older selection cannot replace the current one.
Safari still opens comments in a tab without using iframe rules.

On 2026-11-06 Seth reported that the button appeared inert until Info was opened;
only one search window appeared. The exact live trigger is **unconfirmed**.
Code inspection found a blocking iframe-rule dependency and silently ignored
launch failures. Offline tests reproduce stalled/failed browser APIs and verify
the behavior above; they do not reproduce the browser-specific Info interaction.

## Opening a match on iPhone or iPad

On iPhone, the ordinary watch link redirected to mobile YouTube. Its Comments
preview stayed closed and its thread list omitted the selected reply. Safari
search rows and their ↗ buttons now request YouTube’s desktop watch layout for
that result tab (`app=desktop&persist_app=0`) and include the selected
comment’s full `lc` ID. Regular video links still follow Safari’s usual layout.

On links marked `syf_comment=1`, the Safari content script
(`src/content/comment-target.ts`) scrolls the comments section into view to
trigger loading. It centers the rendered row whose timestamp links to that exact
ID and can expand the selected reply’s parent thread. It skips hidden copies,
stops on user input or navigation, and reports when YouTube hasn’t shown the
target within 20 seconds.

On 2026-11-18, signed-out Safari in the iPhone simulator reproduced the closed
preview. With build 6 enabled in Safari and granted access to YouTube, opening
fresh result links automatically revealed both a top-level comment and a nested
reply. Each rendered row had the correct permalink and its native Reply button
fully on screen. An ordinary watch link returned to mobile YouTube.
In a separate WebKit test host on iPhone 17 Pro and 13-inch iPad Pro (M4)
simulators, the registered extension consumed seeded search responses with real
public top-level comment and reply IDs. Tapping each row in the shipped search
page opened the live YouTube tab. All four selections matched the exact permalink
and passed an on-screen hit test for the row’s Reply button. Offline regression coverage is in
`scripts/test-safari-unit.mjs`.

## Query syntax

The shared Chromium/Safari search page supports these case-insensitive queries:

| Query | Matches |
| --- | --- |
| `garden` | One search term |
| `garden flowers` | Both terms anywhere in the same comment, in either order |
| `garden flowers -roses` | Both required terms, excluding comments containing roses |
| `"vegetable garden" flowers` | The exact phrase plus flowers anywhere |
| `garden -"garden center"` | Garden, excluding the exact phrase garden center |
| `-roses` | Any scanned comment without roses |

Enable **Whole words** to match `rose`, `(rose)`, and `rose-scented` without matching
`prose` or `roses`. It applies to required and excluded terms. For a
phrase, the boundaries surround the entire phrase. Unicode letters, combining
marks, numbers, connector punctuation (including underscore), and join controls
belong to words. Other punctuation, whitespace, and text edges are boundaries.

Whole words defaults off and is remembered as `settings.commentSearchWholeWords`.
Changes apply on **Search**, not midway through a scan. With it off, each term
uses substring matching. Surrounding input/phrase whitespace is trimmed; use the
checkbox rather than padding a term with spaces. Double quotes now group phrases
instead of searching for literal quote characters. Escape a literal double quote
or backslash with a backslash; apostrophes and internal hyphens stay literal.
Malformed or empty quoted phrases show an error without requesting comments.

Matching happens separately for each top-level comment and each reply. Required
words cannot be split across a parent/reply, and an excluded word in a reply does
not exclude its parent. All required terms are highlighted, with overlapping
spans merged and comment text HTML-escaped. Excluded terms are never highlighted.

`src/comments/matching.ts` owns parsing, matching, and highlight ranges.
`src/comments/search.ts` uses the same matcher for both filtering and rendering.
The five-minute in-window comment cache depends only on scan order and Replies
too, so changing queries or Whole words re-filters a fresh cache with zero new
API calls. Load more keeps the active matcher and clears a previous no-match
notice when a later page produces results. Reloading/closing the page loses the
cache. These matching changes do not change the YouTube API requests.

Offline regression coverage: `scripts/test-comment-matching-unit.mjs`, included
in `npm run test:unit`. It checks boundaries, phrases, AND/exclusion queries,
Unicode offsets, literal regex characters, overlapping highlights, HTML escaping,
saved preferences, individual replies, cached re-search, and pagination in a DOM
fixture. Both Chromium and Safari bundles run in mocked extension runtimes;
no browser, account, or desktop control is used.

Opening regressions live in `scripts/test-comment-opening-unit.mjs`: stalled rule
setup, open/close races, rejected and expired requests, repeated clicks, context
loss, timeouts, and safe iframe navigation. All tests use mocked extension APIs.

Verified on 2026-11-06: TypeScript, all 48 offline tests (13 for comment matching,
9 for opening/embedded scrolling), and both Chromium/Safari bundles pass. The
rebuilt Safari bundle has not been installed or checked on a device.

## Stopping and resuming a scan

**Stop** lets the current request finish, then pauses before scanning the
received page. The search tab keeps unread comments, replies and both page
tokens in memory. **Load more** continues at the first unread item, even on
the last page or halfway through a reply thread. Each click allows another
batch up to the configured comment limit, counting replies. With **Replies
too** enabled, the scan counts preview replies once even if they also appear
in a later reply page.

If the first request fails, **Search** tries it again. If a later request
fails, **Retry** requests that same page and keeps earlier results. The tab
only reports **Done** after processing all requested pages. Changing the
query while paused rechecks the scanned comments and applies the new query to
subsequent batches while the cache is fresh.

Offline regressions in `scripts/test-comment-matching-unit.mjs` cover stops
during both request types, a failed first request, retry after a reply error,
a disconnected extension worker and the scan limit inside a thread.

The worker treats an unreadable API response as a failed page. An empty
`items` array is still a valid page. Each response counts toward the local
quota estimate. Safari waits for the storage write before returning the page
to the search tab, and a failed quota write still leaves the results usable.
`scripts/test-comment-opening-unit.mjs` covers these worker behaviors.

## Screenshot refresh and live verification

With Seth's explicit browser-control permission, the dedicated Chromium test
profile was used to refresh the four README images: toolbar, complete search,
Search tips, and the matching real YouTube comment in the bottom pane. The
`game` query with Whole words and Replies too completed: 214 matches, 2,478
comments/replies scanned, 54 API calls. The help screenshot uses neutral gardening
examples. The previous Whole words preference was restored after capture.

YouTube exposed two `[linked]` copies of the highlighted comment: the first had
a zero-size rectangle, while the later one was rendered. `embed.ts` now chooses
a rendered match before scrolling; an offline regression covers this duplicate
case. Capture waits for a visible marker too. The first capture's black pane did
not recur in the final run; its cause was not established. The earlier
Info-triggered launch report also remains unconfirmed.

For future refreshes, build Chromium, obtain explicit browser-control permission
for that run, and execute `node scripts/capture-readme.mjs --allow-browser-control`.
Review all four images in `test-results/readme-shots/` before copying them into
`docs/images/`. The script uses the existing test-profile API key, closes only its
own capture pages, and performs no feedback actions, log clearing, or history
deletion. The older `release-shots.mjs` also performs feedback validation and must
not be used for a screenshot-only request.
