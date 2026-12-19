// Offline regression tests for slow/failed extension APIs. No browser control.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';

async function compile(entry, safari = false) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, format: 'iife',
    define: { __SYF_SAFARI__: String(safari), __SYF_DEV__: 'false' }, logLevel: 'silent' });
  return result.outputFiles[0].text;
}
const [worker, content, search, embed] = await Promise.all([
  'src/background/service-worker.ts', 'src/content/youtube.ts', 'src/comments/search.ts',
  'src/content/embed.ts',
].map((entry) => compile(entry)));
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
function backgroundRuntime(update = async () => {}, create = async () => {}, { bundle = worker, local, fetch } = {}) {
  let listener, removed;
  const tabs = [], opens = [], updates = [];
  const event = { addListener() {} };
  const chrome = {
    storage: { local },
    runtime: { id: 'test', getURL: (path) => `chrome-extension://test/${path}`,
      onInstalled: event, onStartup: event, onMessage: { addListener(fn) { listener = fn; } } },
    tabs: { onRemoved: { addListener(fn) { removed = fn; } }, async query() { return structuredClone(tabs); } },
    windows: { onRemoved: event, async create(options) {
      opens.push(options); await create(options);
      tabs.push({ id: tabs.length + 1, pendingUrl: options.url });
    } },
    declarativeNetRequest: { async updateEnabledRulesets(options) { updates.push(options); await update(options); } },
  };
  vm.runInNewContext(bundle, { chrome, console: { log() {}, error() {} }, URL, URLSearchParams, fetch, ...timers() });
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

const pageRequests = [
  { type: 'SYF_COMMENTS_PAGE', videoId: 'abcdefghijk' },
  { type: 'SYF_COMMENT_REPLIES', parentId: 'parent' },
];
const getSettings = async () => ({ 'syf.settings': { apiKey: 'fixture-key' } });

const optionsCode = await compile('src/options/options.ts');
const optionsHtml = await readFile('src/options/options.html', 'utf8');
async function settingsPage(hash = '') {
  const { document, Event, window } = parseHTML(optionsHtml);
  const location = new URL('chrome-extension://test/options/options.html' + hash);
  const history = { replaceState(state, title, url) { location.href = new URL(url, location).href; } };
  const clock = timers(), writes = [];
  const chrome = {
    storage: { local: { get: getSettings, async getBytesInUse() { return 0; } }, onChanged: { addListener() {} } },
    runtime: { async sendMessage(message) {
      if (message.type === 'SYF_GET_LOG') return { ok: true, log: [] };
      if (message.type === 'SYF_GET_QUOTA') return { ok: false };
      writes.push(structuredClone(message));
      return { ok: true };
    } },
  };
  const tabs = [...document.querySelectorAll('[role="tablist"] button[role="tab"]')];
  let focused;
  for (const tab of tabs) tab.focus = () => { focused = tab.id; };
  vm.runInNewContext(optionsCode, { document, chrome, location, history, URL, URLSearchParams,
    addEventListener: window.addEventListener.bind(window), ...clock });
  await settle();
  assert.deepEqual(writes, [], 'loading settings must not modify them');
  function selected(id) {
    for (const tab of tabs) {
      const active = tab.id === 'tab-' + id;
      assert.equal(tab.getAttribute('aria-selected'), String(active));
      assert.equal(tab.getAttribute('tabindex'), active ? '0' : '-1');
      const panel = document.getElementById(tab.getAttribute('aria-controls'));
      assert.equal(panel.getAttribute('role'), 'tabpanel');
      assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
      assert.equal(panel.hidden, !active);
    }
  }
  function press(key, expected) {
    const event = Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), { key });
    tabs.find(tab => tab.getAttribute('aria-selected') === 'true').dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(focused, 'tab-' + expected);
    assert.equal(location.hash, '#' + expected);
    selected(expected);
  }
  return { document, Event, tabs, selected, press, writes, clock, navigate(hash) {
    location.hash = hash;
    window.dispatchEvent(new Event('hashchange'));
  } };
}

test('settings opens each linked panel, defaults to Feed and supports keyboard navigation', async () => {
  const { tabs, selected, press, writes, navigate } = await settingsPage();
  assert.deepEqual(tabs.map(tab => tab.id), ['tab-feed', 'tab-comments', 'tab-log', 'tab-data']);
  assert.deepEqual(tabs.map(tab => tab.textContent.trim()), ['Feed', 'Comments', 'Action log', 'Data']);
  selected('feed');
  press('ArrowLeft', 'data');
  press('ArrowRight', 'feed');
  press('End', 'data');
  press('Home', 'feed');
  press('ArrowRight', 'comments');
  press('ArrowRight', 'log');
  navigate('#data');
  selected('data');
  navigate('#unknown');
  selected('feed');
  assert.deepEqual(writes, []);
  for (const id of ['feed', 'comments', 'log', 'data']) {
    const page = await settingsPage('#' + id);
    page.selected(id);
    const panel = page.document.querySelector('[role="tabpanel"]:not([hidden])');
    assert.ok(panel.querySelector({ feed: '#rememberPlaylists', comments: '#apiKey', log: '#log', data: '#reset' }[id]));
  }
});

test('switching settings tabs preserves autosave and hides a revealed API key', async () => {
  const { document, Event, selected, writes, clock } = await settingsPage();
  const shorts = document.getElementById('hideShorts');
  shorts.checked = true;
  shorts.dispatchEvent(new Event('change'));
  document.getElementById('tab-comments').click();
  selected('comments');
  const input = document.getElementById('apiKey');
  const toggle = document.getElementById('toggleKey');
  assert.equal(input.type, 'password');
  assert.equal(input.value, 'fixture-key');
  toggle.click();
  assert.equal(input.type, 'text');
  input.value = 'edited-fixture';
  input.dispatchEvent(new Event('input'));
  document.getElementById('tab-data').click();
  selected('data');
  assert.equal(input.type, 'password');
  assert.equal(toggle.textContent, 'Show');
  clock.run(800); // the pending paste must still be committed while the panel is hidden
  await settle();
  document.getElementById('tab-comments').click();
  assert.equal(input.type, 'password');
  assert.equal(input.value, 'edited-fixture');
  assert.equal(shorts.checked, true);
  assert.deepEqual(writes, [
    { type: 'SYF_PATCH_SETTINGS', patch: { hideShorts: true } },
    { type: 'SYF_PATCH_SETTINGS', patch: { apiKey: 'edited-fixture' } },
  ]);
});

test('Unreadable comment and reply pages report an error instead of silently ending a scan', async () => {
  const pages = [];
  const runtime = backgroundRuntime(undefined, undefined, {
    local: { get: getSettings },
    async fetch() { return { ok: true, async json() { return JSON.parse(pages.shift()); } }; },
  });
  for (const message of pageRequests) {
    pages.push('truncated', '{}', '{"items":[]}');
    for (let i = 0; i < 2; i++) {
      const result = await runtime.send(message, searchUrl);
      assert.equal(result.ok, false);
      assert.match(result.error, /unreadable/i);
    }
    assert.equal((await runtime.send(message, searchUrl)).ok, true, 'an empty page is valid');
  }
  assert.equal((await runtime.send({ type: 'SYF_GET_QUOTA' }, searchUrl)).used, 6);
});

test('Safari waits for quota writes before returning pages and tolerates a failed estimate write', async () => {
  let write;
  const recorded = [];
  const runtime = backgroundRuntime(undefined, undefined, {
    bundle: await compile('src/background/service-worker.ts', true),
    local: { get: getSettings, async set(values) { recorded.push(values['syf.quota'].used); await write.promise; } },
    async fetch() { return { ok: true, async json() { return { items: [] }; } }; },
  });
  for (const [i, message] of pageRequests.entries()) {
    write = deferred();
    let returned = false;
    const page = runtime.send(message, searchUrl).then((result) => { returned = true; return result; });
    await settle();
    assert.equal(recorded[i], i + 1);
    assert.equal(returned, false, 'the message must keep the worker alive through the storage write');
    if (i === 0) write.resolve();
    else write.reject(new Error('storage unavailable'));
    assert.equal((await page).ok, true);
  }
});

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
