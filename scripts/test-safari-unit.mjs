// Offline DOM and extension-runtime tests. Never launch/control a browser or device.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';
import { extensionManifest } from './build-platform.mjs';

async function compile(entry, safari = true, format = 'iife') {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, format,
    platform: 'browser', define: { __SYF_SAFARI__: String(safari), __SYF_DEV__: 'false' }, logLevel: 'silent' });
  return result.outputFiles[0].text;
}
async function module(entry) {
  return import(`data:text/javascript;base64,${Buffer.from(await compile(entry, true, 'esm')).toString('base64')}`);
}
const platform = await module('src/common/platform.ts');
const pages = await module('src/common/youtube-page.ts');
const members = await module('src/common/members-only.ts');
const review = await module('src/wipe/activity-review.ts');
const background = await compile('src/background/service-worker.ts');
const bridge = await compile('src/content/page-bridge.ts');
const targetScript = await compile('src/content/comment-target.ts');

test('browser manifests retain shared assets and isolate Safari tab behavior', async () => {
  const base = JSON.parse(await readFile('src/manifest.json', 'utf8'));
  const original = JSON.stringify(base);
  for (const safari of [true, false]) {
    const output = extensionManifest(base, safari);
    for (const script of output.content_scripts.filter((entry) => entry.matches.includes('https://www.youtube.com/*'))) {
      assert.ok(script.matches.includes('https://m.youtube.com/*'));
    }
    assert.equal(output.content_scripts.some((entry) => entry.js.includes('content/embed.js')), !safari);
    const target = output.content_scripts.find((entry) => entry.js.includes('content/comment-target.js'));
    assert.equal(!!target, safari);
    if (target) {
      assert.equal(target.world, 'ISOLATED');
      assert.equal(target.run_at, 'document_start');
      assert.equal(target.all_frames ?? false, false);
      assert.ok(target.matches.includes('https://www.youtube.com/watch*'));
    }
    assert.equal(!!output.declarative_net_request, !safari);
    assert.ok(output.permissions.includes('unlimitedStorage'));
  }
  assert.equal(JSON.stringify(base), original);
});

test('authentication origin accepts only HTTPS desktop/mobile YouTube', () => {
  assert.equal(platform.youtubeOrigin('https://m.youtube.com/watch?v=abcdefghijk'), 'https://m.youtube.com');
  assert.equal(platform.youtubeOrigin('https://www.youtube.com/'), 'https://www.youtube.com');
  for (const url of ['http://m.youtube.com/', 'https://m.youtube.com.evil.test/', 'https://evil.test/', 'invalid']) {
    assert.throws(() => platform.youtubeOrigin(url));
  }
});

test('layout adapters select actual DOM and do not reuse mobile boot data after navigation', () => {
  const { document } = parseHTML('<html><body><ytm-app><ytm-slim-video-metadata-section-renderer></ytm-slim-video-metadata-section-renderer></ytm-app></body></html>');
  globalThis.document = document;
  globalThis.location = { pathname: '/watch', search: '?v=abcdefghijk' };
  globalThis.window = { ytInitialData: { marker: 'boot' } };
  assert.equal(pages.isMobileYouTube(), true);
  assert.equal(pages.watchMount().localName, 'ytm-slim-video-metadata-section-renderer');
  assert.equal(pages.pageRoots('/watch?v=abcdefghijk')[0].marker, 'boot');
  location.search = '?v=01234567890';
  assert.deepEqual(pages.pageRoots('/watch?v=abcdefghijk'), []);
  document.querySelector('ytm-app').data = { marker: 'live' };
  assert.equal(pages.pageRoots('/watch?v=abcdefghijk')[0].marker, 'live');
  document.body.innerHTML = '<ytd-watch-flexy></ytd-watch-flexy><ytd-watch-metadata></ytd-watch-metadata>';
  document.querySelector('ytd-watch-flexy').data = { marker: 'desktop' };
  assert.equal(pages.isMobileYouTube(), false);
  assert.equal(pages.watchMount().localName, 'ytd-watch-metadata');
  assert.equal(pages.pageRoots('/')[0].marker, 'desktop');
});

test('mobile membership filtering collapses cards and preserves manual exceptions', () => {
  const id = 'abcdefghijk', owner = 'UCabcdefghijklmnopqrstuv';
  const card = { videoWithContextRenderer: { videoId: id, badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_MEMBERS_ONLY' } }],
    shortBylineText: { runs: [{ navigationEndpoint: { browseEndpoint: { browseId: owner } } }] } } };
  const state = members.memberVideoState(card);
  assert.equal(state.membersOnly, true);
  assert.equal(state.channelId, owner);
  const { document } = parseHTML(`<html class="syf-hide-members-only"><body><ytm-rich-item-renderer><ytm-video-with-context-renderer><a href="/watch?v=${id}">Video</a></ytm-video-with-context-renderer></ytm-rich-item-renderer></body></html>`);
  const selector = members.membersOnlyCss([state]).split(' {')[0];
  assert.equal(document.querySelectorAll(selector).length, 2);
  assert.equal(document.querySelectorAll(members.membersOnlyCss([state], [owner]).split(' {')[0]).length, 0);
});

function backgroundRuntime() {
  let listener;
  const values = {};
  const tabs = [];
  const event = { addListener() {}, removeListener() {} };
  const chrome = {
    runtime: { id: 'test-extension', getURL: (path) => `safari-web-extension://test/${path}`,
      onInstalled: event, onStartup: event, onMessage: { addListener(fn) { listener = fn; } } },
    storage: { local: {
      async get(key) { return structuredClone({ [key]: values[key] }); },
      async set(data) { await Promise.resolve(); Object.assign(values, structuredClone(data)); },
      async getBytesInUse() { return 100; }, async remove(keys) { for (const key of keys) delete values[key]; },
    } },
    tabs: { onRemoved: event, onUpdated: event, async query() { return []; },
      async create(options) { tabs.push(options); return { id: tabs.length }; } },
  };
  vm.runInNewContext(background, { chrome, console, URL, URLSearchParams, crypto: webcrypto, structuredClone,
    setTimeout, clearTimeout, setInterval, clearInterval, fetch: () => { throw Error('Unexpected network access'); } });
  return { values, tabs, async send(message) {
    return Promise.race([new Promise((resolve) => listener(message, { id: chrome.runtime.id }, resolve)),
      new Promise((_, reject) => { const t = setTimeout(() => reject(Error('No response')), 2000); t.unref(); })]);
  } };
}

test('Safari worker starts without windows, DNR or onSuspend and persists before acknowledging', async () => {
  const runtime = backgroundRuntime();
  assert.equal((await runtime.send({ type: 'SYF_PATCH_SETTINGS', patch: { hideShorts: true } })).ok, true);
  assert.equal(runtime.values['syf.settings'].hideShorts, true);
  await runtime.send({ type: 'SYF_CAPTURE', items: [{ videoId: 'abcdefghijk', notInterestedToken: 'fixture-token' }] });
  assert.ok(runtime.values['syf.feedback'].videos.abcdefghijk);
  const logged = await runtime.send({ type: 'SYF_LOG_ACTION', entry: { type: 'notInterested', source: 'app', videoId: 'abcdefghijk' } });
  assert.equal(runtime.values['syf.actionlog'][0].id, logged.id);
  await runtime.send({ type: 'SYF_MARK_UNDONE', id: logged.id });
  assert.equal(runtime.values['syf.actionlog'][0].undone, true);
  await runtime.send({ type: 'SYF_OPEN_COMMENT_SEARCH', videoId: 'abcdefghijk' });
  assert.ok(runtime.tabs[0].url.includes('/comments/search.html?'));
});

test('Safari Forget recent opens a foreground tab routed to the selected Brand account', async () => {
  const runtime = backgroundRuntime();
  await runtime.send({ type: 'SYF_OPEN_PAGE', page: 'wipe', minutes: 30, authUser: '2', pageId: '12345' });
  const url = new URL(runtime.tabs[0].url);
  assert.equal(url.pathname, '/b/12345/product/youtube');
  assert.equal(url.searchParams.get('authuser'), '2');
  assert.equal(url.hash, '#syf-forget=30');
  assert.equal(runtime.tabs[0].active, true);
});

test('mobile bridge observes fetch and XHR feedback data without initiating requests', async () => {
  const { document } = parseHTML('<html><body><ytm-app></ytm-app></body></html>');
  const messages = [], listeners = {};
  const card = (id) => ({ videoWithContextRenderer: { videoId: id, menu: { menuRenderer: { items: [
    { menuServiceItemRenderer: { icon: { iconType: 'HIDE' }, serviceEndpoint: { feedbackEndpoint: { feedbackToken: 'captured-only' } } } },
  ] } } } });
  const window = { ytInitialData: card('abcdefghijk'), postMessage: (m) => messages.push(m),
    addEventListener: (name, fn) => { listeners[name] = fn; },
    fetch: async () => ({ clone: () => ({ text: async () => JSON.stringify(card('01234567890')) }) }),
  };
  class XHR {
    open() {} send() {} addEventListener(name, fn) { this[name] = fn; }
  }
  const location = { pathname: '/', search: '', origin: 'https://m.youtube.com' };
  vm.runInNewContext(bridge, { document, window, location, URL, URLSearchParams, XMLHttpRequest: XHR, console,
    setInterval: () => 1, clearInterval() {} });
  assert.ok(messages.some((m) => m.type === 'CAPTURE' && m.items[0].videoId === 'abcdefghijk'));
  await window.fetch('/youtubei/v1/next');
  await new Promise((r) => setImmediate(r));
  assert.ok(messages.some((m) => m.type === 'CAPTURE' && m.items[0].videoId === '01234567890'));
  const xhr = new XHR(); xhr.open('POST', '/youtubei/v1/browse'); xhr.send('{}');
  xhr.responseType = 'json'; xhr.response = card('newvideo001'); xhr.load();
  assert.ok(messages.some((m) => m.type === 'CAPTURE' && m.items[0].videoId === 'newvideo001'));
  assert.ok(!('__syfSubmitFeedback' in window));
  xhr.open('GET', '/watch?v=pbjvideo001&pbj=1'); xhr.send();
  xhr.responseType = ''; xhr.responseText = ")]}'\n" + JSON.stringify([{ response: card('pbjvideo001') }]); xhr.load();
  assert.ok(messages.some((m) => m.type === 'CAPTURE' && m.items[0].videoId === 'pbjvideo001'));
});

test('mobile navigation response hooks accept PBJ but exclude unrelated responses', () => {
  const base = 'https://m.youtube.com/';
  assert.ok(pages.isYouTubeDataRequest('/watch?v=abcdefghijk&pbj=1', base));
  assert.ok(pages.isYouTubeDataRequest('/youtubei/v1/player?key=public', base));
  assert.equal(pages.isYouTubeDataRequest('https://evil.test/watch?pbj=1', base), false);
  assert.equal(pages.isYouTubeDataRequest('/watch?v=abcdefghijk', base), false);
  assert.deepEqual(pages.parseYouTubeResponse(")]}'\n[{}]"), [{}]);
});

test('foreground history review deletes only the reviewed tokens and stops on failure', async () => {
  const { document, window } = parseHTML('<html><body></body></html>');
  globalThis.document = document;
  globalThis.location = { pathname: '/product/youtube', search: '' };
  let shadow;
  const attach = window.HTMLElement.prototype.attachShadow;
  window.HTMLElement.prototype.attachShadow = function (options) { shadow = attach.call(this, options); return shadow; };
  const rows = [{ title: '<img onerror=bad()>', timeText: 'now', ms: Date.now(), token: 'one' }];
  const deleted = [];
  review.mountActivityReview(() => rows, async (token) => { deleted.push(token); return false; }, 15);
  assert.deepEqual(deleted, []);
  shadow.querySelector('#scan').click();
  assert.equal(shadow.querySelector('li').textContent, 'now — <img onerror=bad()>');
  assert.equal(shadow.querySelector('img'), null);
  rows.push({ title: 'arrived after review', timeText: 'now', ms: Date.now(), token: 'two' });
  await shadow.querySelector('#delete').onclick();
  assert.deepEqual(deleted, ['one']);
  assert.equal(shadow.querySelector('#delete').hidden, true);
  assert.equal(shadow.querySelector('#scan').disabled, true);
});

async function watchToolbar({ safari = true, mobile = true, reduced = false } = {}) {
  const code = await compile('src/content/youtube.ts', safari);
  const mount = mobile ? '<ytm-app><ytm-slim-video-metadata-renderer></ytm-slim-video-metadata-renderer></ytm-app>'
    : '<ytd-watch-metadata></ytd-watch-metadata>';
  const { document } = parseHTML(`<html dir="rtl"><body>${mount}</body></html>`);
  document.cookie = 'SAPISID=fixture-cookie';
  const frames = [], requests = [], sent = [], listeners = {};
  let active = false;
  const location = new URL(`https://${mobile ? 'm' : 'www'}.youtube.com/watch?v=abcdefghijk`);
  const observers = new Map();
  class ResizeObserver {
    constructor(fn) { this.fn = fn; }
    observe(el) { observers.set(el, this.fn); }
    disconnect() { observers.clear(); }
  }
  const matchMedia = (query) => ({ matches: reduced && query.includes('prefers-reduced-motion') });
  const window = { addEventListener: (name, fn) => { listeners[name] = fn; }, postMessage() {}, matchMedia, ResizeObserver };
  const chrome = {
    storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
    runtime: { id: 'test', onMessage: { addListener() {} },
      getURL: (path) => `${safari ? 'safari-web' : 'chrome'}-extension://test/${path}`,
      async sendMessage(message) {
        sent.push(message);
        if (message.type === 'SYF_LOG_ACTION') { active = true; return { ok: true, id: 'logged' }; }
        if (message.type === 'SYF_MARK_UNDONE') { active = false; return { ok: true }; }
        if (message.type === 'SYF_LOOKUP') return { ok: true, nahToken: 'captured', nahUndoToken: 'undo-captured',
          nahActive: active ? { id: 'logged', undoToken: 'undo-captured' } : undefined };
        return { ok: true };
      } },
  };
  vm.runInNewContext(code, { document, window, location, chrome, URL, URLSearchParams, ResizeObserver, matchMedia,
    crypto: webcrypto, TextEncoder, console: { log() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => frames.push(fn), setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    fetch: async (url, init) => { requests.push({ url, init }); return { ok: true, status: 200, json: async () => ({ feedbackResponses: [{ isProcessed: true }] }) }; },
  });
  // WebCrypto uses a real worker thread. A fixed number of setImmediate turns
  // can finish before its digest when the test files run concurrently.
  const settle = async (ready) => {
    const deadline = Date.now() + 2000;
    do {
      while (frames.length) frames.shift()();
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (ready()) return;
    } while (Date.now() < deadline);
    assert.fail('Toolbar did not reach the expected state');
  };
  const buttonState = () => document.querySelector('[data-action="nah"]')?.dataset.state;
  await settle(() => buttonState() === 'ready');
  return { document, window, requests, sent, listeners, buttonState, settle, observers };
}

for (const safari of [true, false]) test(`${safari ? 'Safari' : 'Chromium'} opens Comments settings when the API key is missing`, async () => {
  const { document, sent } = await watchToolbar({ safari, mobile: safari });
  document.querySelector('[data-action="find-comments"]').click();
  await new Promise(setImmediate);
  assert.equal(sent.some(m => m.type === 'SYF_OPEN_COMMENT_SEARCH'), false);
  const options = sent.filter(m => m.type === 'SYF_OPEN_OPTIONS');
  if (safari) {
    assert.equal(document.querySelector('iframe'), null);
    assert.deepEqual(structuredClone(options), [{ type: 'SYF_OPEN_OPTIONS', section: 'comments' }]);
    const runtime = backgroundRuntime();
    await runtime.send(options[0]);
    assert.equal(runtime.tabs[0].url, 'safari-web-extension://test/options/options.html#comments');
  } else {
    assert.deepEqual(options, []);
    assert.equal(document.querySelector('#syf-settings iframe').getAttribute('src'),
      'chrome-extension://test/options/options.html#comments');
  }
});

test('phone toolbar opens settings in a tab and submits/undoes only through isolated code', async () => {
  const { document, window, requests, sent, listeners, buttonState, settle } = await watchToolbar();
  assert.equal(document.querySelectorAll('#syf-bar').length, 1);
  assert.equal(document.querySelectorAll('.syf-action-scroll .syf-btn').length, 7);
  document.querySelector('[data-action="info"]').click();
  assert.ok(sent.some((message) => message.type === 'SYF_OPEN_OPTIONS'));
  assert.equal(document.querySelector('iframe'), null);
  listeners.message({ source: window, data: { __syf: true, dir: 'from-page', type: 'YT_CONFIG',
    apiKey: 'public-key', context: { client: { clientName: 'MWEB' } }, clientName: 2, clientVersion: 'test', authUser: '2' } });
  assert.equal(requests.length, 0, 'page messages cannot trigger an authenticated write');
  document.querySelector('[data-action="nah"]').click();
  await settle(() => buttonState() === 'sent');
  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.startsWith('https://m.youtube.com/youtubei/'));
  assert.equal(requests[0].init.headers['X-Origin'], 'https://m.youtube.com');
  assert.equal(requests[0].init.headers['X-Goog-AuthUser'], '2');
  assert.equal(JSON.parse(requests[0].init.body).feedbackTokens[0], 'captured');
  assert.equal(document.querySelector('[data-action="nah"]').dataset.state, 'sent');
  document.querySelector('[data-action="nah"]').click();
  await settle(() => buttonState() === 'ready');
  assert.equal(requests.length, 2);
  assert.equal(JSON.parse(requests[1].init.body).feedbackTokens[0], 'undo-captured');
  assert.equal(document.querySelector('[data-action="nah"]').dataset.state, 'ready');
  document.cookie = '';
  document.querySelector('[data-action="nah"]').click();
  await settle(() => buttonState() === 'error');
  assert.equal(requests.length, 2, 'signed-out pages cannot submit previously cached feedback');
});

for (const reduced of [false, true]) test(`compact toolbar follows native scrolling, taps and resize (reduced motion: ${reduced})`, async () => {
  // Cover both the mobile page and Safari's Request Desktop Website layout.
  const { document, requests, sent, observers } = await watchToolbar({ mobile: !reduced, reduced });
  const bar = document.querySelector('#syf-bar.syf-bar-mobile');
  assert.equal(bar.querySelector('details, .syf-more'), null);
  const scroller = bar.querySelector('.syf-action-scroll');
  assert.equal(scroller.closest('[dir]').dir, 'ltr');
  const actions = scroller.querySelector('.syf-actions');
  const buttons = [...actions.querySelectorAll('button.syf-btn')];
  assert.deepEqual(buttons.map(b => b.dataset.action),
    ['nah', 'hate-channel', 'pause-history', 'wipe', 'find-comments', 'thumbnail', 'info']);
  assert.deepEqual(buttons.map(b => b.textContent || b.getAttribute('aria-label')),
    ['Less like this', 'Don’t recommend channel', '⏸ Pause history', 'Forget recent', 'Find in comments', 'Show thumbnail', 'ℹ Info']);

  // linkedom has no layout. Model a native scrollport and seven unequal buttons.
  let width = 310, contentWidth = 0;
  const rect = (left, width) => ({ left, width, right: left + width, top: 0, height: 44, bottom: 44 });
  scroller.scrollLeft = 0;
  scroller.getBoundingClientRect = () => rect(40, width);
  actions.getBoundingClientRect = () => rect(40 - scroller.scrollLeft, contentWidth);
  for (const [i, size] of [122, 212, 142, 130, 155, 44, 70].entries()) {
    const offset = contentWidth;
    buttons[i].getBoundingClientRect = () => rect(40 + offset - scroller.scrollLeft, size);
    contentWidth += size + 6;
  }
  Object.defineProperties(scroller, {
    clientWidth: { get: () => width }, scrollWidth: { get: () => Math.max(contentWidth, width) },
  });
  function swipe(left) {
    scroller.scrollLeft = left;
    scroller.dispatchEvent(new document.defaultView.Event('scroll'));
  }
  const moves = [];
  scroller.scrollTo = ({ left, behavior }) => { moves.push(behavior); swipe(left); };
  const arrows = [...bar.querySelectorAll('button.syf-scroll-arrow')];
  assert.deepEqual(arrows.map(b => b.dataset.direction), ['left', 'right']);
  for (const arrow of arrows) {
    Object.defineProperty(arrow, 'offsetWidth', { value: 44 });
    assert.equal(arrow.getAttribute('aria-controls'), scroller.id);
    assert.ok(arrow.getAttribute('aria-label')?.includes(arrow.dataset.direction));
  }
  function checkEdges(left, right) {
    assert.deepEqual(arrows.map(b => b.disabled), [!left, !right]);
    assert.deepEqual(arrows.map(b => b.hidden), [!left, !right]);
  }
  assert.ok(observers.has(scroller) && observers.has(actions));
  observers.get(actions)([{ target: actions }]);
  checkEdges(false, true);
  const count = sent.length;
  arrows[1].click();
  checkEdges(true, true);
  assert.equal(buttons[1].getBoundingClientRect().left, scroller.getBoundingClientRect().left + 44);
  swipe(contentWidth - width - 0.3); // fractional WebKit endpoint
  checkEdges(true, false);
  arrows[0].click();
  checkEdges(true, true);
  assert.equal(buttons[4].getBoundingClientRect().right, scroller.getBoundingClientRect().right - 44);
  assert.deepEqual(moves, Array(2).fill(reduced ? 'instant' : 'smooth'));
  assert.equal(sent.length, count, 'arrow taps only scroll the toolbar');
  assert.equal(requests.length, 0);
  swipe(-4); // iOS overscroll
  checkEdges(false, true);
  width = 1050;
  scroller.scrollLeft = 0;
  observers.get(scroller)([{ target: scroller }]);
  checkEdges(false, false);
});

test('desktop Chromium keeps the original toolbar without scroll arrows', async () => {
  const { document } = await watchToolbar({ safari: false, mobile: false });
  assert.equal(document.querySelectorAll('#syf-bar button.syf-btn').length, 7);
  assert.equal(document.querySelector('.syf-bar-mobile, .syf-scroll-arrow, .syf-action-scroll'), null);
});

for (const safari of [true, false]) test(`${safari ? 'Safari' : 'Chromium'} search row, pop-out, thumbnail and author open the intended URLs`, async () => {
  const code = await compile('src/comments/search.ts', safari);
  const { document } = parseHTML(await readFile('src/comments/search.html', 'utf8'));
  const created = [], updated = [], windows = [];
  let apiCalls = 0;
  const chrome = {
    storage: { local: { get: async () => ({}) } },
    runtime: { async sendMessage(message) {
      if (message.type === 'SYF_COMMENTS_PAGE') {
        apiCalls++;
        const top = { id: 'comment-id', text: 'A wonderful example', author: 'Viewer', authorChannelId: 'UCfixture', publishedAt: new Date().toISOString(), likeCount: 1 };
        return { ok: true, threads: [{ top, replies: [{ ...top, id: 'comment-id.reply', isReply: true }], totalReplyCount: 1 }] };
      }
      return { ok: true, used: 1, limit: 10000 };
    } },
    tabs: { async create(options) { created.push(options); return { id: 17 }; }, async update(id, options) { updated.push({ id, ...options }); } },
    windows: { async create(options) { windows.push(options); return { id: 23 }; }, async update() {} },
  };
  vm.runInNewContext(code, { document, window: { addEventListener() {} }, chrome, URLSearchParams,
    location: { search: '?v=abcdefghijk' }, console, setTimeout, clearTimeout });
  await new Promise(setImmediate);
  document.querySelector('#cs-q').value = 'wonderful';
  document.querySelector('#cs-go').click();
  await new Promise(setImmediate);
  const rows = document.querySelectorAll('.cs-row');
  const frame = document.querySelector('#cs-frame');
  const watch = 'https://www.youtube.com/watch?v=abcdefghijk';
  const targetLink = (id) => watch + '&lc=' + id + (safari ? '&app=desktop&persist_app=0&syf_comment=1' : '');
  assert.equal(rows.length, 2);
  rows[0].click();
  await new Promise(setImmediate);
  assert.equal(safari ? created[0].url : frame.src, targetLink('comment-id'));
  if (safari) assert.equal(frame.getAttribute('src'), null);
  rows[1].querySelector('.cs-open').click();
  await new Promise(setImmediate);
  assert.equal(safari ? updated[0].url : windows[0].url, targetLink('comment-id.reply'));
  document.querySelector('#cs-thumb').click();
  await new Promise(setImmediate);
  rows[0].querySelector('.cs-author').click();
  await new Promise(setImmediate);
  assert.deepEqual((safari ? updated.slice(1) : created).map((tab) => tab.url), [watch, 'https://www.youtube.com/channel/UCfixture']);
  if (safari) {
    assert.equal(created.length, 1);
    assert.ok(updated.every((tab) => tab.id === 17 && tab.active));
  }
  document.querySelector('#cs-q').value = 'example';
  document.querySelector('#cs-go').click();
  await new Promise(setImmediate);
  assert.equal(apiCalls, 1);
  assert.equal(document.querySelectorAll('.cs-row').length, 2);
});

const targetVideo = 'abcdefghijk';
const parentId = 'UgyFixtureParentComment';
const replyId = parentId + '.FixtureReply';
const resultUrl = (id) => `https://www.youtube.com/watch?v=${targetVideo}&lc=${id}&app=desktop&persist_app=0&syf_comment=1`;

function commentRow(id, label, attributes = '') {
  return `<ytd-comment-view-model data-label="${label}" ${attributes}>
    <span id="published-time-text"><a href="/watch?v=${targetVideo}&amp;lc=${id}">2 weeks ago</a></span>
  </ytd-comment-view-model>`;
}

function targetPage(url, contents) {
  const { document } = parseHTML(`<html><body><video></video><ytd-watch-flexy video-id="${targetVideo}">
    <ytd-comments id="comments">${contents}</ytd-comments></ytd-watch-flexy></body></html>`);
  const location = new URL(url);
  const scrolled = [];
  for (const element of document.querySelectorAll('*')) {
    element.getBoundingClientRect = () => {
      const visible = !element.closest('[hidden]');
      return { width: visible ? 320 : 0, height: visible ? 65 : 0, top: 0, bottom: visible ? 65 : 0 };
    };
    element.scrollIntoView = () => scrolled.push(element);
  }
  const video = document.querySelector('video');
  video.muted = false;
  video.pause = () => assert.fail('Revealing a comment must preserve playback');
  let elapsed = 0;
  let interval;
  const timers = {
    setInterval(callback, delay) { interval = { callback, delay }; return 1; },
    clearInterval() { interval = undefined; },
  };
  const window = Object.assign(new EventTarget(), timers, { document, location });
  window.self = window.top = window;
  const performance = { now: () => elapsed };
  vm.runInNewContext(targetScript, {
    window, self: window, document, location, performance, ...timers, URL, URLSearchParams,
    requestAnimationFrame: (fn) => fn(), setTimeout() {},
  });
  return {
    document, location, video, scrolled,
    centeredRows: () => scrolled.filter((element) => element.matches('ytd-comment-view-model')).map((row) => row.dataset.label),
    active: () => !!interval,
    advance(ms) {
      const until = elapsed + ms;
      while (interval && elapsed + interval.delay <= until) {
        elapsed += interval.delay;
        interval.callback();
      }
      elapsed = until;
    },
    dispatch(type, trusted = true) {
      const event = new Event(type);
      Object.defineProperty(event, 'isTrusted', { value: trusted });
      window.dispatchEvent(event);
    },
  };
}

test('Safari centers the exact rendered comment permalink and skips a hidden linked duplicate', () => {
  const page = targetPage(resultUrl(parentId), [
    commentRow(parentId, 'hidden copy', 'linked hidden'),
    commentRow('other-id', 'unrelated marked row', 'linked'),
    commentRow(parentId, 'selected row', 'linked'),
  ].join(''));
  page.advance(2000);
  assert.deepEqual(page.centeredRows(), ['selected row']);
  assert.equal(page.active(), false);
  assert.equal(page.video.muted, false);
});

test('Safari scrolls the empty comments section to load it, then centers the newly rendered match', () => {
  const page = targetPage(resultUrl(parentId), '');
  const section = page.document.querySelector('#comments');
  page.advance(2000);
  assert.deepEqual(page.scrolled, [section]);
  section.innerHTML = `<ytd-comment-thread-renderer>${commentRow(parentId, 'arrived')}</ytd-comment-thread-renderer>`;
  const row = section.querySelector('ytd-comment-view-model');
  row.getBoundingClientRect = () => ({ width: 320, height: 65 });
  row.scrollIntoView = () => page.scrolled.push(row);
  page.advance(1000);
  assert.deepEqual(page.scrolled, [section, row]);
  assert.equal(page.active(), false);
});

test('Safari expands only the selected reply’s parent thread and waits for the exact reply', () => {
  const more = '<ytd-comment-replies-renderer><div id="more-replies"><button hidden>Replies</button></div></ytd-comment-replies-renderer>';
  const page = targetPage(resultUrl(replyId), `
    <ytd-comment-thread-renderer>${commentRow('pinned', 'pinned')}${more}</ytd-comment-thread-renderer>
    <ytd-comment-thread-renderer>${commentRow(parentId, 'parent', 'linked')}
      ${more}<ytd-comment-replies-renderer>${commentRow(replyId, 'reply', 'linked hidden')}</ytd-comment-replies-renderer>
    </ytd-comment-thread-renderer>`);
  const [wrong, right] = page.document.querySelectorAll('#more-replies button');
  let opened = 0;
  wrong.onclick = () => assert.fail('The pinned thread must stay collapsed');
  right.onclick = () => { opened++; };
  wrong.hidden = right.hidden = false;
  page.dispatch('pointerdown', false);
  page.advance(2000);
  assert.equal(opened, 1);
  assert.deepEqual(page.centeredRows(), []);
  page.document.querySelector('[data-label="reply"]').hidden = false;
  page.advance(1000);
  assert.deepEqual(page.centeredRows(), ['reply']);
  assert.equal(page.active(), false);
});

test('Safari leaves ordinary watch and shared comment links alone', () => {
  for (const search of ['v=' + targetVideo, 'v=' + targetVideo + '&lc=' + parentId]) {
    const page = targetPage('https://www.youtube.com/watch?' + search, commentRow(parentId, 'ordinary'));
    page.advance(30_000);
    assert.equal(page.active(), false);
    assert.deepEqual(page.scrolled, []);
    assert.equal(page.video.muted, false);
  }
});

test('Safari stops looking for a missing target on timeout, navigation, pagehide or user input', () => {
  for (const stop of ['timeout', 'navigation', 'pagehide', 'touchstart', 'pointerdown', 'wheel', 'keydown']) {
    const page = targetPage(resultUrl(parentId), commentRow(parentId, 'late', 'hidden'));
    assert.ok(page.active(), stop);
    if (stop === 'timeout') page.advance(21_000);
    else if (stop === 'navigation') page.location.search = '?v=01234567890';
    else page.dispatch(stop);
    page.document.querySelector('[data-label="late"]').hidden = false;
    page.advance(1000);
    assert.deepEqual(page.centeredRows(), [], stop);
    assert.equal(page.active(), false, stop);
    assert.equal(!!page.document.querySelector('#syf-toast[role="status"]'), stop === 'timeout', stop);
  }
});

test('foreground history deletion stops after backgrounding and rejects changed account routes', async () => {
  const { document, window } = parseHTML('<html><body></body></html>');
  globalThis.document = document;
  globalThis.location = { pathname: '/b/12345/product/youtube', search: '?authuser=1' };
  let shadow;
  const attach = window.HTMLElement.prototype.attachShadow;
  window.HTMLElement.prototype.attachShadow = function (options) { shadow = attach.call(this, options); return shadow; };
  const rows = ['one', 'two'].map((token) => ({ title: token, timeText: 'now', ms: Date.now(), token }));
  const deleted = [];
  review.mountActivityReview(() => rows, async (token) => {
    deleted.push(token);
    document.hidden = true;
    document.dispatchEvent(new window.Event('visibilitychange'));
    return true;
  }, 15);
  shadow.querySelector('#scan').click();
  await shadow.querySelector('#delete').onclick();
  assert.deepEqual(deleted, ['one']);
  assert.equal(shadow.querySelectorAll('li').length, 1);
  document.hidden = false;
  location.search = '?authuser=2';
  await shadow.querySelector('#delete').onclick();
  assert.deepEqual(deleted, ['one']);
  assert.equal(shadow.querySelector('#delete').hidden, true);
});
