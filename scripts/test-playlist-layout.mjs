// Live desktop layout check. Use the dedicated profile only with explicit permission.
// Playback is paused. Long labels and theme changes are tested only in this tab.
import assert from 'node:assert/strict';
import { connect, findExtensionId, reloadExtension } from './chrome-lib.mjs';

if (!process.argv.includes('--allow-browser-control')) {
  throw new Error('Ask for browser-control permission before running with --allow-browser-control.');
}
const { browser, context } = await connect();
let page;
try {
  assert(await findExtensionId(context), 'Load the local extension in the test profile first.');
  assert(await reloadExtension(context), 'Extension reload failed.');
  page = await context.newPage();
  await page.addInitScript(() => {
    document.addEventListener('play', e => {
      if (e.target instanceof HTMLMediaElement) {
        e.target.muted = true;
        e.target.pause();
      }
    }, true);
  });
  await page.goto('https://www.youtube.com/watch?v=Yocja_N5s1I&list=PLBDA2E52FB1EF80C9&index=1',
    { waitUntil: 'commit' });
  const bar = page.locator('#syf-bar');
  const icon = page.locator('#syf-playlist-panel-reverse');
  await bar.locator('[data-action="reverse"]').waitFor();
  for (const width of [1024, 750, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = width < 1000 ? '#below' : '#secondary-inner';
    await page.locator(layout + ' ytd-playlist-panel-renderer #syf-playlist-panel-reverse').waitFor();
    for (const dark of [true, false]) {
      await page.evaluate(on => document.documentElement.toggleAttribute('dark', on), dark);
      await icon.evaluate(button => {
        const shuffle = button.previousElementSibling?.querySelector('button');
        const loop = button.parentElement.querySelector('ytd-playlist-loop-button-renderer button');
        if (!shuffle || !loop) throw new Error('Missing native playlist controls');
        const b = button.getBoundingClientRect(), s = shuffle.getBoundingClientRect();
        if (Math.abs(b.left - s.right) > 1 || b.top !== s.top || b.width !== s.width || b.height !== s.height) {
          throw new Error('Reverse is misaligned with Shuffle');
        }
        if (button.getAttribute('aria-pressed') === 'false' && getComputedStyle(button).color !== getComputedStyle(loop).color) {
          throw new Error('Reverse does not match the current theme');
        }
      });
    }
  }
  // Only a real layout engine can exercise container queries and font metrics.
  await bar.evaluate(original => {
    const copy = original.cloneNode(true);
    copy.removeAttribute('id');
    copy.style.cssText = 'position:absolute;visibility:hidden';
    original.after(copy);
    try {
      for (const mode of ['normal', 'long labels', 'no playlist']) {
        if (mode === 'long labels') {
          copy.querySelector('[data-action="nah"]').textContent = 'Less like this ✓';
          copy.querySelector('[data-action="pause-history"]').textContent = '▶ Resume history';
          copy.querySelector('[data-action="reverse"]').textContent = 'Reverse ✓';
        }
        if (mode === 'no playlist') copy.querySelector('[data-action="reverse"]').remove();
        const buttons = Array.from(copy.querySelectorAll('button'));
        for (let width = 300; width <= 1080; width += 5) {
          copy.style.width = width + 'px';
          const bounds = copy.getBoundingClientRect();
          const rows = new Map();
          for (const button of buttons) {
            const b = button.getBoundingClientRect();
            if (!b.width || b.left < bounds.left || b.right > bounds.right || button.scrollWidth > button.clientWidth + 1) {
              throw new Error(mode + ' at ' + width + 'px overflowed on ' + button.dataset.action);
            }
            rows.set(b.top, (rows.get(b.top) || 0) + 1);
          }
          if ([...rows.values()].includes(1)) throw new Error(mode + ' at ' + width + 'px left a button alone');
        }
      }
    } finally {
      copy.remove();
    }
  });
  console.log('Playlist placement, both themes and 300–1080px toolbar widths passed.');
} finally {
  await page?.close();
  await browser.close();
}
