<div align="center">
  <img src="docs/images/icon128.png" width="96" height="96" alt="Seth's YouTube Fixer icon" />
  <h1>Seth's YouTube Fixer</h1>
  <p><b>Take back control of YouTube.</b> Tune your recommendations, resume a playlist or play it in reverse, forget recent activity and search comments.</p>
</div>

<!-- Local previews play this copy. GitHub replaces the standalone attachment below with its own player. -->
<p align="center">
  <video controls playsinline preload="metadata" width="480" style="max-width: 100%; border-radius: 12px"
    aria-label="Play the 20-second demo of Seth's YouTube Fixer"
    poster="docs/images/demo-cover.jpg" src="docs/images/demo-preview.mp4"></video>
</p>

<div hidden>

https://github.com/user-attachments/assets/7ddd8e54-064c-4df8-8315-2994c1223ea1

</div>

**Version 1.00** is a free extension for Chrome and Brave on PC. No separate account or tracking.

You can also use it in **Safari on iPhone and iPad**. It isn’t in the App Store.
You’ll need to [build and install it yourself with Xcode](docs/safari-ios.md).

---

## What it does

<p align="center">
  <img src="docs/images/feature-bar.png" width="640" alt="The Seth's YouTube Fixer button bar under a YouTube video" />
</p>

### Less like this

One click sends YouTube's **real** "Not interested" signal for the video you're watching, so its recommendations actually learn. Click again to undo.

### Don't recommend channel

One click sends YouTube's **real** "Don't recommend channel" signal for the creator. Click again to undo.

> These aren't fake. The buttons reuse YouTube's own feedback actions. A button stays gray until YouTube has shown you that video or channel as a recommendation card, which is where the real action lives. Browse Home or the sidebar for a moment and it lights up.

### Forget recent

Review YouTube watch and search activity from the last 15, 30, 60, or 120 minutes, or choose a custom window. **Only the items shown in your review can be deleted.** The review covers the entries Google My Activity has loaded. New items that appear later stay untouched.

On a video page in Chrome or Brave, **Forget I watched this video** takes you to YouTube Home and deletes that video's recent entries from your activity. It runs right away with no review step, and a message on Home tells you whether it worked. Keep that tab open until the message appears.

### Pause history

Turn YouTube's watch-history recording on or off without digging through settings.

### Find in comments

Search **every** public comment and reply on a video, something YouTube itself won't let you do. Click a match and the **real YouTube page** opens right below it, scrolled to that comment, so you can Like or Reply normally. On iPhone and iPad, Safari opens the match in a separate tab using YouTube’s desktop layout. Return to the search tab to pick another match.

Use `garden flowers -roses` to require both words in any order while excluding `roses`.
Put phrases in double quotes, like `"vegetable garden" flowers -"garden center"`.
Enable **Whole words** to find `rose` without matching `prose` or `roses`; this choice
is remembered. Re-searching recently cached comments uses no extra API quota.

<p align="center">
  <img src="docs/images/feature-find-comments.png" width="480" alt="Searching every comment on a video" />
  &nbsp;
  <img src="docs/images/feature-comments-live.png" width="430" alt="Clicking a match opens the real comment below" />
</p>

<p align="center">
  <img src="docs/images/feature-search-tips.png" width="600" alt="Search tips explaining required words, quoted phrases, exclusions, and whole-word matching" />
</p>

### Settings

Open **ℹ Info** under a video or choose **Settings** from the extension icon. Changes save automatically.

| Tab | What you can do |
| --- | --- |
| Feed | Filter recommendations and remember your Home topic and playlist position. |
| Comments | Add your API key, adjust the search limit and check estimated usage. |
| Action log | Review, undo or redo recommendation feedback. |
| Data | Adjust the feedback cache or reset the extension’s local data. |

### Hide Shorts

A single toggle hides Shorts shelves, cards, and the sidebar link across YouTube.

### Hide playlists from recommendations

A single toggle hides playlist and Mix recommendations on Home and in the Watch page sidebar. It is local display filtering only: it does not submit feedback to YouTube or change recommendations on other devices.

### Hide members-only videos

An optional toggle in **Settings → Feed** hides video cards marked **Members only** on Home, Search, Subscriptions, channel pages, and in the Watch page sidebar. It starts off and applies immediately, including newly loaded cards. To keep a channel visible, expand **Channel exceptions**, enter its **@handle or channel URL** and click **Add channel**. Use **Remove** to filter that channel again. This only changes what your browser displays.

### Remember Home topic chip

Click a topic chip on YouTube Home, like Gaming or Recently uploaded, and the extension remembers that choice locally. The next time Home loads, it selects that chip again automatically. Clicking All clears the remembered chip.

### Remember playlist position

Leave a playlist on video 12 and reopen it from the beginning. The extension takes you back to video 12. On the playlist page, **Resume at video 12** works even when YouTube hasn’t loaded that far down the list. Pick a particular video in the list to start there instead.

This is on by default. It remembers the last video you played in each playlist in this browser. YouTube handles the playback time within that video. Mixes and temporary queues are skipped. Turn it off or clear saved positions under **Settings → Feed**.

### Play a playlist in reverse

For a series listed newest first, choose **Play in reverse** above the videos on the playlist page. It starts at the last video if YouTube has loaded enough of the list. Otherwise, pick the video you want to start with.

Already watching? Click **Reverse** in the toolbar or the **list with an up arrow** beside YouTube’s Loop and Shuffle buttons. The icon turns blue and gains a dot when Reverse is on. On iPhone and iPad, **Reverse** comes first in the toolbar. Swipe left or tap the arrow to see the other buttons.

From video 12, you’ll see 11, 10, and so on until video 1. Tap **Reverse ✓** to go back to normal order. The extension remembers the direction separately for each playlist and account in this browser, even with position memory off. Your YouTube playlist stays in its original order.

## Beware

Some of these features are 'brittle', if youtube.com changes its internal APIs or page structure, uh, this may break.  No guarantees I'll be around to fix it, but, hey, the source is right here.

Because of this I sort of doubt this would be accepted into the Chrome store as an official extension, but it's easy to install yourself.

---

## Install it (Chrome or Brave)

This extension isn't on the Chrome Web Store, so you have install it as an "unpacked" extension.  It's pretty easy to do.

**SAFETY:** I'm Seth A. Robinson, long time indie developer and creator of a ton of free software.  But you should probably get in the habbit of checking the source of any extension you install, and maybe even building it yourself from the source.

1. **Get the extension folder.** Download [**seths-youtube-fixer-latest.zip**](https://www.rtsoft.com/files/seths-youtube-fixer-latest.zip) (or build it yourself, see [below](#build-it-yourself)) and **unzip it** to a folder you'll keep, for example `Documents\SethsYoutubeFixer`. Don't delete this folder later, because the browser loads from it.
2. Open your extensions page:

   - **Chrome:** go to `chrome://extensions`
   - **Brave:** go to `brave://extensions`
3. Turn on **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the unzipped folder.
5. Done. Click the puzzle-piece icon in the toolbar and **pin** "Seth's YouTube Fixer" so you can reach its settings easily.

Open any YouTube video and you'll see the new bar under the player.

> **Updating later:** download or build a new zip, unzip it over the same folder (replacing the files), then click the reload icon on the extension's card at `chrome://extensions`.

---

## Optional: turn on comment search

"Find in comments" needs a free **YouTube Data API key**. It's the only feature that does; everything else works with no setup. The key is your own, used only from your browser, on your own daily quota.

1. Click the extension's **Info** button (or open the toolbar icon and choose **Settings**).
2. Choose **Comments** and expand **How to get a free API key**. It takes about 3 minutes in the Google Cloud Console.
3. Paste the key in. Settings save automatically. The key stays in your browser and is hidden by default. Click **Show** to check it.

Settings also show an **estimate of how much of your daily Google YouTube API quota you've used today**, and the search window keeps a running tally, so you can see how much headroom you have. You can set how many comments each search loads (default 50,000) there too.

---

## Privacy

- **Everything stays in your browser.** No analytics, no telemetry, no third-party servers.
- The extension stores feedback actions, video and channel IDs and titles, playlist positions and playback directions, account identifiers, your remembered Home topic chip and your API key locally. The short-lived comment cache stays in memory.
- It **never** stores your Google password, cookies, or session tokens.
- The extension contacts **YouTube** for site features, **Google My Activity** for Forget recent, and the **YouTube Data API** for comment search with your key.
- **Settings → Data → Reset data for this extension** erases the local data at any time.

See [PRIVACY.md](PRIVACY.md) for the full policy.

---

## AI Disclosure

This project was developed with significant assistance from AI tools.  I mean, you can still blame me (Seth) for bugs, but I just wanted to mention it.

--
## Build it yourself

You need [Node.js](https://nodejs.org/) (18+).

```bash
npm install
```

**To produce an installable zip** (Windows): double-click **`build_release.bat`**. It builds the extension and writes `releases\seths-youtube-fixer-latest.zip`, ready to unzip and "Load unpacked", or to upload to the Chrome Web Store dashboard.

**Or build the folder manually:**

```bash
npm run build      # bundles src/ into dist/   (load dist/ as unpacked)
npm run watch      # rebuild on change
npm run typecheck  # tsc --noEmit
```

### Developing and testing

There's a CDP-based harness that drives the extension in a real, signed-in Chrome profile. Chrome blocks the `--load-extension` switch, so a dedicated dev profile is loaded once via the UI and reused.

```bash
npm run setup      # one-time: opens a dev profile at chrome://extensions to Load unpacked and sign in
npm run reload     # rebuild and hot-reload into the running Chrome
npm run drive      # rebuild, reload, and run a quick smoke test (injects the bar, screenshots)
npm test           # full Playwright suite
```

Architecture, design decisions, and status live in **[AGENTS.md](AGENTS.md)**.

---

<div align="center">
  by <b>Seth A. Robinson</b> · <a href="https://www.rtsoft.com">rtsoft.com</a>
</div>
