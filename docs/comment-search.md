# Comment search matching

The **? Search tips** button beside the search field opens a help bubble with
examples for required words, exclusions, quoted phrases, and Whole words. It
uses the native HTML popover, with a Close button, outside-click/Escape dismissal,
keyboard/touch access, light/dark colors, and a scrollable panel for small screens.
The short syntax reminder below the controls remains visible.

The shared Chromium/Safari search page supports these case-insensitive queries:

| Query | Matches |
| --- | --- |
| `AI` | One search term |
| `AI jobs` | Both terms anywhere in the same comment, in either order |
| `AI jobs -crypto` | Both required terms, excluding comments containing crypto |
| `"artificial intelligence" jobs` | The exact phrase plus jobs anywhere |
| `AI -"stock market"` | AI, excluding the exact phrase stock market |
| `-crypto` | Any scanned comment without crypto |

Enable **Whole words** to match `AI`, `(AI)`, and `AI-powered` without matching
`gain`, `said`, or `OpenAI`. It applies to required and excluded terms. For a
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

Verified on 2026-11-06: TypeScript, all 39 offline tests (13 for comment matching),
and both Chromium/Safari bundles pass. Live browser/device appearance has not
been checked for this change; the rebuilt Safari bundle has not been installed.
