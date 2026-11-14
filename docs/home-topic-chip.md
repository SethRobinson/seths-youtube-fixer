# Remember Home topic chip

YouTube Home's ordinary topic chips are single-select and reset to All on refresh.
The extension remembers the last non-All chip and replays YouTube's own chip click
on the next Home load. This is local UI behavior; it does not fabricate browse
requests or change recommendations on other devices.

## Implementation

- `src/content/youtube.ts` handles trusted chip clicks using `HOME_CHIP_SELECTOR`
  from `src/common/youtube-page.ts` (desktop and mobile layouts).
- A non-All click saves `settings.rememberedHomeChip`: the visible label, update
  time, and optional account metadata. An anchored toast confirms the choice.
- Clicking All clears the saved choice. Clicking the selected non-All chip again
  clears it and clicks All. Synthetic restore clicks do not save or show a toast.
- On Home, restoration runs within a short hydration/retry window. It waits for
  an actionable chip, including a brief grace period for YouTube's Polymer data,
  then clicks its native button. It only overrides All; an already-selected
  non-All chip is respected. Account metadata is checked when available.
- The content script runs at `document_start` and briefly monitors for YouTube
  resetting to All during hydration. `syf-home-chip-applying` masks already-rendered
  Home grid items during restoration, with a short hard timeout. The mask must
  clear after selection; the retry window must not keep the feed hidden.
- Settings has a Remember Home topic chip checkbox, saved-label readout, and
  Clear button. `rememberHomeChip` defaults to enabled. Changes apply live.

The original live probe (2026-06-30) found that ordinary chip clicks keep the URL
at `https://www.youtube.com/`, do not push history, and use `continuationCommand`
with a `POST /youtubei/v1/browse`. There is no known stable ordinary-chip deeplink.
The short grid mask reduces a visible All-to-saved-chip repaint; it cannot remove
YouTube's underlying feed reload.

## Missing left arrow (2026-11-14)

Seth reported a clipped selected category at the left edge with only the right
chevron available. Restoration called `scrollIntoView({ inline: 'center' })`
before clicking. This can scroll overflow-hidden ancestors independently of the
carousel's own position and arrow state, consistent with that screenshot.

Restoration now clicks without forcing a scroll. DOM clicks work on offscreen
chips, so the restore action does not need to reposition the strip. Leave both
strip positioning and arrow visibility to YouTube; do not force-show an arrow or
patch YouTube's carousel state. Reload the extension and the YouTube page to load
the fix and clear the old page's displaced strip.

## Validation

- `node --test scripts/test-home-chip-unit.mjs`: offline execution of the full
  Chromium/Safari content bundles in a DOM fixture. Covers visible and offscreen
  saved chips, Home SPA restoration, preserving an already-selected topic, no
  forced scrolling, and no settings/feedback writes during restoration. The
  four scrolling assertions fail against the old code.
- Validation passed on 2026-11-14: `npm run test:unit` (54 tests),
  `npm run typecheck`, `npm run build`, and `npm run build:safari`.
- `node scripts/test-home-chip-memory.mjs` is the existing live browser test for
  save, reload, cold-start, mask cleanup, and toggle-to-All. It requires explicit
  browser-control authorization; it does not yet assert carousel navigation.
- The 2026-11-14 change has no live browser/visual verification. Manual check:
  reload with a saved category, navigate right and left, and confirm that All and
  the earlier categories remain reachable, including with a far-right saved chip.
