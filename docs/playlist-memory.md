# Playlist position and reverse playback

**Settings → Feed → Remember playlist position** defaults to on. Turning it off
stops both saving and restoring. **Clear saved playlist positions** removes all
account positions in this browser. Reset data also clears them. Neither operation
changes YouTube watch history. The extension remembers the video in the list.
In-video seeking remains YouTube's responsibility.

## Playback and navigation

- The isolated `src/content/playlist-memory.ts` waits for the watch context to
  match the URL and for a playing video inside the main player. Ads, paused
  pages, thumbnail previews, Mixes, temporary lists and shuffle URLs are ignored.
- A new playlist visit at entry one resumes a different saved video via
  `location.replace`, keeping the host and any explicit account slot. This avoids
  leaving a second entry in Back history. A click on a playlist row in the same
  tab, navigation within that playlist, timestamps, comment links, reload and
  browser history all take precedence.
- When the URL lacks an index, `src/content/page-bridge.ts` checks the live player
  and watch payload. The isolated script can also read the selected playlist row.
  These sources must match both list and video. If no source can identify entry
  one, play the requested video and store its ID once playback is established.
- On the playlist overview, show a dismissible Resume link. During the first
  five seconds, center the saved video once if its row is rendered and the user
  hasn't started interacting. A moved row updates the link's index. Never
  scroll repeatedly to force pagination. The link works without loading the row.
- The worker serializes writes to `syf.playlists` and keeps the most recent 200
  account/list pairs. Each record has an account identifier (or a session slot
  when no identifier is available), a playlist ID, a video ID and optionally the
  one-based index. A reused account slot cannot distinguish users when YouTube
  omits its identifier. No timestamps, video titles or playback offsets are collected.

## Reverse playback

Choose **Play in reverse** on the playlist page or **Reverse** while watching.
On mobile and iPad the toolbar puts **Reverse** first. In the playlist panel,
look for the list with an up arrow after Loop and Shuffle. The buttons share
one setting. When enabled, the toolbar reads **Reverse ✓** and the icon
turns blue with a dot underneath.
The worker stores up to 200 account/playlist pairs in `syf.reversedPlaylists`.
Clearing positions or turning off position memory leaves directions intact.
Turning off Reverse removes that pair. Reset data clears both stores.

- Enabling Reverse mid-list keeps the current video. From the overview or
  video 1 it starts at the verified final video. If the end is unknown, the
  viewer chooses where to start. For a new Play all visit the saved position
  takes priority over the end of the playlist. Explicit selections still win.
- Desktop YouTube reuses `#top-level-buttons-computed` in the hidden header
  menu, the playlist controls, the overflow menu and the video rows. Use
  `#playlist-action-menu` or the native loop renderer to locate the visible
  group. A course without playback controls still has the toolbar button.
  The desktop toolbar sizes itself to the video column and wraps at narrow
  widths so the thumbnail and Info buttons cannot overlap the playlist.
- `src/content/page-bridge.ts` collects neighbors for the current video from the
  player or the matching watch payload. It accounts for the visible window's
  offset. An explicit total must agree with the data before the bridge reports
  the last video. The overview uses `PLAYLIST_END` for a complete list.
- `src/content/playlist-reverse.ts` handles the main player's ended event, Next
  and Previous buttons and Shift+N / Shift+P. Next counts down and stops at 1.
  Mobile uses the same class for Previous and Next, so only a pair of controls
  is intercepted. The mobile playlist header lives outside the video list.
  Recheck its action group when the panel opens and during normal page updates.
  A matching panel link lets YouTube navigate in place. A direct watch URL
  works when a row is missing but the bridge supplied its video ID. The hop
  to video 1 uses `t=0s` to prevent automatic resume on a fresh page load.
  Missing neighbors prompt the viewer to select a video. The extension makes
  no playlist edits and leaves ads, preview players and shuffled playback alone.

## Verification

`node --test scripts/test-playlist-unit.mjs scripts/test-playlist-bridge-unit.mjs scripts/test-storage-unit.mjs` runs
the Chromium and Safari bundles with mock players, DOM and storage. This covers
SPA navigation, explicit row selection, scroll cancellation, playlist reordering,
ads, account changes, settings, concurrent writes, eviction, reset, reverse
3 → 2 → 1 playback, partial lists, player controls, shortcut handling, delayed
panel rendering, replacement of native controls and synchronized toggles.

With explicit browser-control permission, run `npm run build` followed by
`node scripts/test-playlist-layout.mjs --allow-browser-control` in the dedicated
Chrome profile. This checks both panel locations, light and dark icon colors,
and a copy of the toolbar at widths from 300 to 1080 CSS pixels with normal
and longer labels and without a playlist. It does not click any action buttons.

On 2026-12-19 the live Chrome check passed. A separate test on a public
playlist enabled Reverse from the panel, verified the toolbar check mark
and restored normal order from the toolbar. Playback was paused.

Seth confirmed that position memory worked on build 7. For live validation of
build 8, check Play all, opening a playlist card, selecting the first row
deliberately and returning to a long playlist. Check automatic reverse
transitions with and without a visible playlist panel, including stopping at 1.
