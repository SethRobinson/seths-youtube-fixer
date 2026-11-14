// Offline DOM regression tests. No browser, desktop control or network access.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';

async function homeRuntime(code, { left = 1800, selected = 'All' } = {}) {
  const { document, window: dom } = parseHTML(`<html><body>
    <ytd-feed-filter-chip-bar-renderer>
      <div style="overflow: hidden">
        <yt-chip-cloud-chip-renderer><button>All</button></yt-chip-cloud-chip-renderer>
        <yt-chip-cloud-chip-renderer><button>Music</button></yt-chip-cloud-chip-renderer>
        <yt-chip-cloud-chip-renderer><button>Podcasts</button></yt-chip-cloud-chip-renderer>
      </div>
    </ytd-feed-filter-chip-bar-renderer>
  </body></html>`);
  const chips = [...document.querySelectorAll('yt-chip-cloud-chip-renderer')];
  const clicks = [], scrolls = [], messages = [], frames = [];
  const timers = new Map();
  let nextTimer = 0;
  for (const chip of chips) {
    chip.data = { text: chip.textContent };
    chip.getBoundingClientRect = () => ({ left, right: left + 100, top: 100, bottom: 140, width: 100, height: 40 });
    chip.scrollIntoView = (options) => scrolls.push({ label: chip.textContent, options });
    if (chip.textContent === selected) chip.setAttribute('selected', '');
    chip.querySelector('button').addEventListener('click', () => {
      clicks.push(chip.textContent);
      for (const other of chips) other.removeAttribute('selected');
      chip.setAttribute('selected', '');
    });
  }
  const window = { addEventListener() {}, postMessage() {}, innerWidth: 1000 };
  const chrome = {
    storage: {
      local: { async get() { return { 'syf.settings': { rememberHomeChip: true, rememberedHomeChip: { label: 'Music', updatedAt: 1 } } }; } },
      onChanged: { addListener() {} },
    },
    runtime: {
      id: 'test', onMessage: { addListener() {} },
      async sendMessage(message) { messages.push(message); return { ok: true }; },
    },
  };
  vm.runInNewContext(code, {
    document, window, chrome, location: new URL('https://www.youtube.com/'), URL, URLSearchParams,
    console: { log() {} }, MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => frames.push(fn),
    setTimeout(fn, delay = 0) { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
    clearTimeout: (id) => timers.delete(id), setInterval() {}, clearInterval() {},
    fetch() { throw Error('Unexpected network request'); },
  });
  async function settle() {
    await new Promise(setImmediate);
    while (frames.length) frames.shift()();
    for (const [id, timer] of timers) {
      if (timer.delay === 0) { timers.delete(id); timer.fn(); }
    }
  }
  await settle();
  return {
    document, clicks, scrolls, messages,
    async revisit() {
      for (const chip of chips) chip.toggleAttribute('selected', chip.textContent === 'All');
      document.dispatchEvent(new dom.Event('yt-navigate-finish'));
      await settle();
    },
  };
}

for (const safari of [false, true]) {
  const { outputFiles } = await build({ entryPoints: ['src/content/youtube.ts'], bundle: true, write: false,
    format: 'iife', platform: 'browser', define: { __SYF_SAFARI__: String(safari), __SYF_DEV__: 'false' }, logLevel: 'silent' });
  const code = outputFiles[0].text;
  const browser = safari ? 'Safari desktop layout' : 'Chromium';

  for (const left of [48, 1800]) {
    test(`${browser}: restores ${left > 1000 ? 'offscreen' : 'visible'} Home topic without scrolling its ancestors`, async () => {
      const runtime = await homeRuntime(code, { left });
      assert.deepEqual(runtime.clicks, ['Music']);
      assert.equal(runtime.document.querySelector('[selected]').textContent, 'Music');
      assert.deepEqual(runtime.scrolls, [], 'native chip navigation must own the strip position and arrow state');
      await runtime.revisit();
      assert.deepEqual(runtime.clicks, ['Music', 'Music']);
      assert.deepEqual(runtime.scrolls, [], 'SPA restoration must also leave chip scrolling to YouTube');
      assert.deepEqual(runtime.messages, [], 'restoring a topic must not rewrite settings or submit feedback');
    });
  }

  test(`${browser}: preserves an already selected Home topic`, async () => {
    const runtime = await homeRuntime(code, { selected: 'Podcasts' });
    assert.equal(runtime.document.querySelector('[selected]').textContent, 'Podcasts');
    assert.deepEqual(runtime.clicks, []);
    assert.deepEqual(runtime.scrolls, []);
  });
}
