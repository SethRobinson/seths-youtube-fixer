// Offline regression tests for slow/failed extension APIs. No browser control.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';

async function compile(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, format: 'iife',
    define: { __SYF_SAFARI__: 'false', __SYF_DEV__: 'false' }, logLevel: 'silent' });
  return result.outputFiles[0].text;
}
const [worker, content, search, embed] = await Promise.all([
  'src/background/service-worker.ts', 'src/content/youtube.ts', 'src/comments/search.ts',
  'src/content/embed.ts',
].map(compile));
const html = await readFile('src/comments/search.html', 'utf8');
const settle = () => new Promise(setImmediate);
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function timers() {
  const pending = new Map();
  let id = 0;
  return {
    setTimeout(fn, ms) { pending.set(++id, { fn, ms }); return id; },
    clearTimeout(key) { pending.delete(key); },
    run(ms) { for (const [key, timer] of [...pending]) if (timer.ms === ms) { pending.delete(key); timer.fn(); } },
    count(ms) { return [...pending.values()].filter((timer) => timer.ms === ms).length; },
  };
}
function backgroundRuntime(update = async () => {}, create = async () => {}) {
  let listener, removed;
  const tabs = [], opens = [], updates = [];
  const event = { addListener() {} };
  const chrome = {
    runtime: { id: 'test', getURL: (path) => `chrome-extension://test/${path}`,
      onInstalled: event, onStartup: event, onMessage: { addListener(fn) { listener = fn; } } },
    tabs: { onRemoved: { addListener(fn) { removed = fn; } }, async query() { return structuredClone(tabs); } },
    windows: { onRemoved: event, async create(options) {
      opens.push(options); await create(options);
      tabs.push({ id: tabs.length + 1, pendingUrl: options.url });
    } },
    declarativeNetRequest: { async updateEnabledRulesets(options) { updates.push(options); await update(options); } },
  };
  vm.runInNewContext(worker, { chrome, console: { log() {}, error() {} }, URL, URLSearchParams });
  return { tabs, opens, updates, close() { tabs.length = 0; removed(); },
    send(message, url = 'https://www.youtube.com/watch?v=abcdefghijk') {
      return new Promise((resolve) => {
        let responded = false;
        const keep = listener(message, { id: 'test', url }, (response) => { responded = true; resolve(response); });
        if (!keep && !responded) resolve(undefined);
      });
    },
  };
}
const openMessage = { type: 'SYF_OPEN_COMMENT_SEARCH', videoId: 'abcdefghijk' };
const frameMessage = { type: 'SYF_PREPARE_COMMENT_FRAME' };
const searchUrl = 'chrome-extension://test/comments/search.html?v=abcdefghijk';

test('embedded scrolling skips hidden duplicates of the highlighted comment', () => {
  const { document } = parseHTML('<html><body><div id="comments"><ytd-comment-view-model linked id="hidden-copy"></ytd-comment-view-model><ytd-comment-view-model linked id="visible-copy"></ytd-comment-view-model></div></body></html>');
  const scrolled = [];
  for (const id of ['hidden-copy', 'visible-copy']) {
    const element = document.getElementById(id);
    element.getBoundingClientRect = () => ({ width: id === 'visible-copy' ? 900 : 0, height: id === 'visible-copy' ? 104 : 0 });
    element.scrollIntoView = () => scrolled.push(id);
  }
  vm.runInNewContext(embed, { document, window: { top: {}, self: {}, name: 'syf-embed' },
    location: { search: '?lc=fixture-comment' }, setInterval() {}, clearInterval() {} });
  assert.deepEqual(scrolled, ['visible-copy']);
});

test('search opens and acknowledges while startup iframe-rule setup is stalled', { timeout: 2000 }, async () => {
  const slow = deferred();
  const runtime = backgroundRuntime(() => slow.promise);
  await settle();
  const response = await runtime.send(openMessage);
  assert.equal(response.ok, true);
  assert.equal(runtime.opens.length, 1);
  assert.ok(runtime.opens[0].url.includes('comments/search.html?v=abcdefghijk'));
  assert.equal(runtime.updates.length, 1, 'startup rule operation is still pending');
  slow.resolve();
  assert.equal((await runtime.send(frameMessage, searchUrl)).ok, true);
  assert.ok(runtime.updates.at(-1).enableRulesetIds.includes('syf_iframe'));
  runtime.close();
  await settle();
  assert.ok(runtime.updates.at(-1).disableRulesetIds.includes('syf_iframe'));
});

test('closing a search during slow iframe enable finishes with the rule disabled', async () => {
  const enabling = deferred();
  const runtime = backgroundRuntime((options) => options.enableRulesetIds ? enabling.promise : Promise.resolve());
  await runtime.send(openMessage);
  await settle();
  assert.ok(runtime.updates.at(-1).enableRulesetIds);
  runtime.close();
  enabling.resolve();
  await settle();
  assert.ok(runtime.updates.at(-1).disableRulesetIds);
  assert.equal((await runtime.send(frameMessage, searchUrl)).ok, false);
});

test('expired queued clicks and failed window creation do not enable framing', async () => {
  const runtime = backgroundRuntime(undefined, async () => { throw Error('browser refused'); });
  const expired = await runtime.send({ ...openMessage, expiresAt: Date.now() - 1 });
  assert.equal(expired.ok, false);
  assert.equal(runtime.opens.length, 0);
  const failed = await runtime.send(openMessage);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /Could not open/);
  await settle();
  assert.equal(runtime.updates.some((options) => options.enableRulesetIds), false);
});

test('frame preparation errors are returned and requests outside the search page are ignored', async () => {
  const runtime = backgroundRuntime(async () => { throw Error('DNR failed'); });
  await runtime.send(openMessage);
  assert.equal(await runtime.send(frameMessage), undefined);
  assert.equal((await runtime.send(frameMessage, searchUrl)).ok, false);
});

async function contentRuntime(open) {
  const { document, window } = parseHTML('<html><body><ytd-watch-metadata></ytd-watch-metadata></body></html>');
  const clock = timers(), frames = [], messages = [];
  const chrome = {
    storage: { local: { async get() { return { 'syf.settings': { apiKey: 'fixture-key' } }; } }, onChanged: { addListener() {} } },
    runtime: { id: 'test', getURL: (path) => `chrome-extension://test/${path}`, onMessage: { addListener() {} },
      sendMessage(message) { messages.push(message); return message.type === 'SYF_OPEN_COMMENT_SEARCH' ? open(message) : Promise.resolve({ ok: true }); } },
  };
  vm.runInNewContext(content, { document, window: { addEventListener() {}, postMessage() {} },
    chrome, location: new URL('https://www.youtube.com/watch?v=abcdefghijk'), URL, URLSearchParams,
    console: { log() {}, warn() {} }, MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => frames.push(fn), ...clock, setInterval() {}, clearInterval() {} });
  for (let i = 0; i < 3; i++) { while (frames.length) frames.shift()(); await settle(); }
  const button = document.querySelector('[data-action="find-comments"]');
  return { document, chrome, clock, messages, button,
    click() { button.dispatchEvent(new window.Event('click')); },
    opens: () => messages.filter((m) => m.type === 'SYF_OPEN_COMMENT_SEARCH'),
  };
}

test('toolbar shows opening, suppresses repeat clicks and restores itself after acknowledgement', async () => {
  const opening = deferred();
  const runtime = await contentRuntime(() => opening.promise);
  runtime.click(); runtime.click(); runtime.click();
  assert.equal(runtime.opens().length, 1);
  assert.ok(runtime.opens()[0].expiresAt > Date.now());
  assert.equal(runtime.button.textContent, 'Opening…');
  assert.equal(runtime.button.disabled, true);
  opening.resolve({ ok: true }); await settle();
  assert.equal(runtime.button.textContent, 'Find in comments');
  assert.equal(runtime.button.disabled, false);
  assert.equal(runtime.clock.count(10_000), 0);
});

test('toolbar displays rejected responses, thrown errors, and invalidated-context guidance', async () => {
  for (const open of [() => Promise.resolve({ ok: false, error: 'Could not open the window.' }),
    () => Promise.reject(Error('unavailable')), () => { throw Error('unavailable'); }]) {
    const runtime = await contentRuntime(open);
    runtime.click(); await settle();
    assert.match(runtime.document.querySelector('#syf-toast').textContent, /Could not open/);
    assert.equal(runtime.button.disabled, false);
  }
  const runtime = await contentRuntime(() => Promise.resolve({ ok: true }));
  runtime.chrome.runtime.id = undefined;
  runtime.click(); await settle();
  assert.equal(runtime.opens().length, 0);
  assert.match(runtime.document.querySelector('#syf-toast').textContent, /reload this page to reconnect/);
});

test('stalled toolbar requests time out visibly without retrying or reopening after a late reply', async () => {
  const opening = deferred();
  const runtime = await contentRuntime(() => opening.promise);
  runtime.click(); runtime.clock.run(10_000); await settle();
  assert.match(runtime.document.querySelector('#syf-toast').textContent, /did not respond/);
  assert.equal(runtime.button.disabled, false);
  opening.resolve({ ok: true }); await settle();
  assert.equal(runtime.opens().length, 1);
});

test('embedded page waits for framing readiness, ignores stale clicks, and offers an external fallback on timeout', async () => {
  const { document } = parseHTML(html);
  const clock = timers(), requests = [];
  const chrome = {
    storage: { local: { async get() { return {}; } } },
    runtime: { sendMessage(message) {
      if (message.type === 'SYF_PREPARE_COMMENT_FRAME') { const request = deferred(); requests.push(request); return request.promise; }
      if (message.type === 'SYF_COMMENTS_PAGE') return Promise.resolve({ ok: true, threads: ['one', 'two'].map((id) => ({
        top: { id, text: 'AI', author: 'Viewer', publishedAt: '2026-11-06', likeCount: 0 }, replies: [], totalReplyCount: 0,
      })) });
      return Promise.resolve({ ok: true, used: 1, limit: 10000 });
    } },
  };
  vm.runInNewContext(search, { document, window: { addEventListener() {} }, chrome, URLSearchParams,
    location: { search: '?v=abcdefghijk' }, ...clock });
  await settle();
  document.querySelector('#cs-q').value = 'ai'; document.querySelector('#cs-go').click(); await settle();
  const rows = document.querySelectorAll('.cs-row'), frame = document.querySelector('#cs-frame');
  rows[0].click(); rows[1].click();
  assert.equal(frame.getAttribute('src'), null);
  requests[1].resolve({ ok: true }); await settle();
  assert.ok(frame.src.endsWith('&lc=two'));
  requests[0].resolve({ ok: true }); await settle();
  assert.ok(frame.src.endsWith('&lc=two'));
  rows[0].click(); clock.run(10_000); await settle();
  assert.match(document.querySelector('#cs-placeholder').textContent, /↗/);
  assert.equal(frame.style.display, 'none');
  requests[2].resolve({ ok: true }); await settle();
  assert.ok(frame.src.endsWith('&lc=two'), 'late setup cannot navigate after timeout');
});
