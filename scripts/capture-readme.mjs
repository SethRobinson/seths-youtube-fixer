// Capture README images using the dedicated test profile. Requires explicit
// browser-control permission for this run. No feedback/history actions or resets.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connect, findExtensionId, reloadExtension } from './chrome-lib.mjs';

if (!process.argv.includes('--allow-browser-control')) {
  throw new Error('Ask for explicit browser-control permission before running with --allow-browser-control.');
}
const videoId = process.env.SYF_SHOT_VID || 'gnxnmw5ryhg';
if (!/^[\w-]{11}$/.test(videoId)) throw new Error('SYF_SHOT_VID must be a YouTube video ID.');
const output = path.resolve('test-results/readme-shots');
await mkdir(output, { recursive: true });
const { browser, context } = await connect();
const created = new Set();
let search;
let wholeWordsBefore;
try {
  const id = await findExtensionId(context);
  if (!id) throw new Error('Load the extension into the dedicated test profile first.');
  if (!await reloadExtension(context)) throw new Error('Could not reload the extension.');
  const watch = await context.newPage();
  created.add(watch);
  await watch.setViewportSize({ width: 1200, height: 1000 });
  await watch.goto(`https://www.youtube.com/watch?v=${videoId}`, { waitUntil: 'domcontentloaded' });
  const find = watch.locator('#syf-bar [data-action="find-comments"]');
  await find.waitFor({ state: 'visible', timeout: 30000 });
  await watch.locator('h1 yt-formatted-string').first().waitFor({ state: 'visible', timeout: 15000 });
  if (await find.getAttribute('data-state') !== 'ready') throw new Error('Comment search needs an API key in the test profile.');
  await watch.locator('video').first().evaluate((video) => { video.muted = true; video.pause(); });
  await watch.waitForFunction(() => document.querySelector('video')?.paused);
  const bar = await watch.locator('#syf-bar').boundingBox();
  const player = await watch.locator('#movie_player').boundingBox();
  if (!bar || !player) throw new Error('Could not locate the player and toolbar for capture.');
  const x = Math.max(0, Math.min(bar.x, player.x));
  const y = Math.max(0, player.y);
  await watch.screenshot({ path: path.join(output, 'feature-bar.png'), clip: {
    x, y, width: Math.min(1200 - x, Math.max(bar.x + bar.width, player.x + player.width) - x),
    height: Math.min(1000 - y, Math.max(player.y + player.height, bar.y + bar.height + 160) - y),
  } });
  console.log('Captured toolbar.');

  const searchOpened = context.waitForEvent('page', { timeout: 20000 });
  await find.click();
  search = await searchOpened;
  created.add(search);
  await search.waitForURL(`chrome-extension://${id}/comments/search.html*`, { timeout: 20000 });
  await search.setViewportSize({ width: 1000, height: 820 });
  await search.locator('#cs-q').waitFor({ state: 'visible' });
  wholeWordsBefore = await search.evaluate(() => chrome.storage.local.get('syf.settings')
    .then((stored) => !!stored['syf.settings']?.commentSearchWholeWords));
  await search.locator('#cs-whole-words').check();
  await search.locator('#cs-q').fill('game');
  await search.locator('#cs-go').click();
  console.log('Scanning public comments for screenshot results.');
  try {
    await search.waitForFunction(() => /^(Done|Paused|Stopped)/.test(document.querySelector('#cs-status')?.textContent || ''), null, { timeout: 180000 });
  } catch {
    if (await search.locator('#cs-stop').isVisible()) await search.locator('#cs-stop').click();
    await search.locator('#cs-go').waitFor({ state: 'visible', timeout: 30000 });
  }
  if (!await search.locator('.cs-row').count()) throw new Error('No matching comments; inspect the search page before retrying.');
  await search.locator('#cs-list').evaluate((element) => element.scrollTo(0, 0));
  await search.screenshot({ path: path.join(output, 'feature-find-comments.png') });
  await search.locator('#cs-help-btn').click();
  await search.locator('#cs-search-help').waitFor({ state: 'visible' });
  await search.screenshot({ path: path.join(output, 'feature-search-tips.png') });
  await search.locator('#cs-search-help button').click();
  console.log('Captured search results and help bubble.');

  const topRows = search.locator('.cs-row').filter({ hasNot: search.locator('.cs-badge') });
  const target = (await topRows.count()) ? topRows.first() : search.locator('.cs-row').first();
  await target.click();
  await search.waitForFunction(() => /[?&]lc=/.test(document.querySelector('#cs-frame')?.getAttribute('src') || ''), null, { timeout: 15000 });
  const linked = search.frameLocator('#cs-frame').locator(':is(ytd-comment-view-model[linked], ytd-comment-thread-renderer[linked], #comments [highlighted]):visible').first();
  try { await linked.waitFor({ state: 'visible', timeout: 30000 }); }
  catch {
    console.log('Comment pane not ready; retrying the selected row once.');
    await target.click();
    await linked.waitFor({ state: 'visible', timeout: 60000 });
  }
  await linked.scrollIntoViewIfNeeded();
  await search.screenshot({ path: path.join(output, 'feature-comments-live.png') });
  await writeFile(path.join(output, 'capture.json'), JSON.stringify({
    videoId, capturedAt: new Date().toISOString(), status: await search.locator('#cs-status').textContent(),
    images: ['feature-bar.png', 'feature-find-comments.png', 'feature-search-tips.png', 'feature-comments-live.png'],
  }, null, 2) + '\n');
  console.log(`Captured all four images in ${output}`);
} finally {
  if (search && !search.isClosed() && typeof wholeWordsBefore === 'boolean') {
    await search.locator('#cs-whole-words').setChecked(wholeWordsBefore).catch(() => {});
    // Ensure the extension has finished saving the restored preference.
    await search.waitForFunction((expected) => chrome.storage.local.get('syf.settings')
      .then((stored) => !!stored['syf.settings']?.commentSearchWholeWords === expected), wholeWordsBefore, { timeout: 5000 }).catch(() => {});
  }
  for (const page of created) if (!page.isClosed()) await page.close().catch(() => {});
  await browser.close(); // disconnect the CDP client; leave pre-existing tabs alone
}
