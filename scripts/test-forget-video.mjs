// LIVE and IRREVERSIBLE: plays one public video in the dedicated profile, clicks
// "Forget I watched this video", then checks that only its activity was deleted.
// Refuses to run if the video is already in the loaded activity, so it can only
// remove the entries it creates. Prints counts, never the account's history.
// --rewatch plays it twice, over two minutes apart, and forgets right after the
// second viewing starts, so an older entry can be listed before the current one.
import assert from 'node:assert/strict';
import { connect, findExtensionId, reloadExtension } from './chrome-lib.mjs';

if (!process.argv.includes('--allow-real-delete')) {
  throw new Error('Ask for permission to delete one video before running with --allow-real-delete.');
}
const REWATCH = process.argv.includes('--rewatch');
const VIDEO = process.env.SYF_VIDEO || 'aqz-KE-bpKQ'; // Big Buck Bunny
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const { browser, context } = await connect();
const started = Date.now();
const log = (...args) => console.log(((Date.now() - started) / 1000).toFixed(1).padStart(5) + 's', ...args);
const pages = [];
const open = async (url) => {
  const page = await context.newPage();
  pages.push(page);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return page;
};

async function activity(page) {
  await page.waitForFunction(() => document.querySelectorAll('[data-token]').length > 0, null, { timeout: 20_000 });
  await wait(2000);
  return page.evaluate(() => [...document.querySelectorAll('[data-token]')].map((card) => ({
    token: card.dataset.token,
    time: card.innerText.match(/\d{1,2}:\d{2}\s*[AP]M/)?.[0],
    video: new URL(card.querySelector('a[href*="watch?v="]')?.href ?? location.href).searchParams.get('v'),
  })));
}

async function play(page, seconds) {
  await page.bringToFront();
  await page.evaluate(() => { const v = document.querySelector('video'); v.muted = true; v.currentTime = 0; return v.play(); });
  await page.waitForFunction((until) => {
    const player = document.querySelector('#movie_player');
    player.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button-modern')?.click();
    return !player.classList.contains('ad-showing') && document.querySelector('video').currentTime > until;
  }, seconds, { timeout: 75_000, polling: 250 });
  log(`played for ${seconds} seconds`);
}
const listed = (items) => items.filter((item) => item.video === VIDEO).map((item) => item.time);

try {
  assert(await findExtensionId(context), 'Load the local extension in the test profile first.');
  assert(await reloadExtension(context), 'Extension reload failed.');
  await wait(1000);
  const page = await open('https://www.youtube.com/watch?v=' + VIDEO);
  const account = await page.evaluate(() => ({ slot: ytcfg.get('SESSION_INDEX') ?? '0', brand: ytcfg.get('DELEGATED_SESSION_ID') ?? '' }));
  const activityUrl = `https://myactivity.google.com/${account.brand ? `b/${account.brand}/` : ''}product/youtube?authuser=${account.slot}`;
  await page.evaluate(() => { document.querySelector('video').muted = true; document.querySelector('video').pause(); });
  const history = await open(activityUrl);
  const before = await activity(history);
  log('entries before:', before.length);
  assert(!before.some((item) => item.video === VIDEO), 'That video is already in this history. Set SYF_VIDEO to another one.');

  await play(page, 12);
  if (REWATCH) {
    const firstEnded = Date.now();
    await page.goto('about:blank');
    await wait(20_000);
    await history.reload({ waitUntil: 'domcontentloaded' });
    const older = listed(await activity(history));
    log('listed after the first viewing:', older);
    assert.equal(older.length, 1);
    await wait(Math.max(0, 195_000 - (Date.now() - firstEnded)));
    await page.goto('https://www.youtube.com/watch?v=' + VIDEO, { waitUntil: 'domcontentloaded' });
    log('second viewing opened at', new Date().toLocaleTimeString());
    await play(page, 4);
  }
  let looks = 0;
  context.on('page', (opened) => { looks++; log('My Activity look', looks); opened.once('close', () => log('look closed')); });

  await page.locator('#syf-bar [data-action="wipe"]').click();
  const section = page.locator('.syf-forget-video');
  log('dialog:', (await section.innerText()).replace(/\s+/g, ' '));
  await page.screenshot({ path: 'test-results/forget-video-dialog.png' });
  await page.locator('#syf-forget-video').click();
  await page.waitForURL((url) => url.pathname === '/', { timeout: 15_000 });
  log('arrived Home');
  let text = '';
  for (let last = ''; Date.now() - started < 420_000; await wait(250)) {
    text = await page.locator('#syf-toast').textContent({ timeout: 200 }).catch(() => '');
    if (text && text !== last) { log('toast:', text); last = text; }
    if (/^(Forgotten|Nothing|Couldn|Removed)/.test(text)) break;
  }
  await page.screenshot({ path: 'test-results/forget-video-home.png' });

  if (REWATCH) await wait(45_000); // a late listing would show up here
  await history.goto(activityUrl, { waitUntil: 'domcontentloaded' });
  const after = await activity(history);
  const remaining = new Set(after.map((item) => item.token));
  const lost = before.filter((item) => !remaining.has(item.token)).length;
  const times = listed(after);
  const video = times.length;
  log(`entries after: ${after.length}, entries for the video: ${video}, other entries lost: ${lost}`);
  if (video) log('still listed:', times);
  assert.match(text, /^Forgotten/);
  assert.equal(video, 0);
  assert.equal(lost, 0);
  log('PASS');
} finally {
  for (const page of pages) await page.close().catch(() => {});
  await browser.close();
}
