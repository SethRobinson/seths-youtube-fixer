# Comment search matching

The **? Search tips** button beside the search field opens a help bubble with
examples for required words, exclusions, quoted phrases, and Whole words. It
uses the native HTML popover, with a Close button, outside-click/Escape dismissal,
keyboard/touch access, light/dark colors, and a scrollable panel for small screens.
The short syntax reminder below the controls remains visible.

## Opening the search window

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

Verified on 2026-11-06: TypeScript, all 47 offline tests (13 for comment matching,
8 for opening), and both Chromium/Safari bundles pass. Live browser/device
appearance has not been checked for these changes; the rebuilt Safari bundle
has not been installed.
