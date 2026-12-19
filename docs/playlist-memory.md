# Remember playlist position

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

## Verification

`node --test scripts/test-playlist-unit.mjs scripts/test-storage-unit.mjs` runs
the Chromium and Safari bundles with mock players, DOM and storage. This covers
SPA navigation, explicit row selection, scroll cancellation, playlist reordering,
ads, account changes, settings, concurrent writes, eviction and reset.

Live validation is pending. With browser-control permission, check Play all,
opening a playlist card, selecting the first row deliberately and returning to
a long playlist. Recheck mobile Safari after rebuilding the iOS wrapper.
