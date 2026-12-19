// Run both shipped YouTube scripts against a local DOM and mock player, without
// opening YouTube, driving a browser or touching a real account.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';

const first = 'abcdefghijk', second = '01234567890', later = 'lmnopqrstuv';
const listId = 'PLgarden';
const saved = { account: 'one', listId, videoId: later, index: 8 };
const list = '/playlist?list=' + listId;
const watch = (v, i, id = listId) => `/watch?v=${v}&list=${id}` + (i ? '&index=' + i : '');

async function compile(file, safari) {
  const { outputFiles } = await build({ entryPoints: ['src/content/' + file + '.ts'],
    bundle: true, write: false, format: 'iife', platform: 'browser', target: safari ? 'safari18' : 'chrome120',
    define: { __SYF_SAFARI__: String(safari), __SYF_DEV__: 'false' }, logLevel: 'silent' });
  return outputFiles[0].text;
}

async function openPage({ safari, content, bridge }, path, {
  positions = [saved], settings = {}, navigation = 'navigate',
} = {}) {
  const origin = safari ? 'https://m.youtube.com' : 'https://www.youtube.com';
  const host = safari ? '<ytm-app><ytm-slim-video-metadata-renderer></ytm-slim-video-metadata-renderer></ytm-app>'
    : '<ytd-watch-flexy><ytd-watch-metadata></ytd-watch-metadata></ytd-watch-flexy>';
  const { document, window: dom } = parseHTML(`<html><body>${host}
    <div id="movie_player"><video></video></div><video id="preview"></video></body></html>`);
  const player = document.querySelector('#movie_player');
  const video = player.querySelector('video');
  const location = new URL(path, origin);
  const redirects = [], saves = [], scrolls = [], frames = [], changes = [];
  const values = { 'syf.playlists': positions, 'syf.settings': settings };
  const listeners = {};
  const emit = (name, event) => { for (const fn of listeners[name] ?? []) fn(event); };
  const config = { INNERTUBE_API_KEY: 'fixture', INNERTUBE_CONTEXT: {}, DATASYNC_ID: 'one', SESSION_INDEX: '2' };
  const window = {
    ytcfg: { data_: config },
    addEventListener(name, fn) { (listeners[name] ??= []).push(fn); },
    postMessage(data) { queueMicrotask(() => emit('message', { source: window, data })); },
    performance: { getEntriesByType() { return [{ type: navigation }]; } },
  };
  location.replace = (url) => redirects.push(url);
  const chrome = {
    storage: { local: { async get(key) { return structuredClone({ [key]: values[key] }); } },
      onChanged: { addListener(fn) { changes.push(fn); } } },
    runtime: { id: 'test', onMessage: { addListener() {} }, async sendMessage(msg) {
      if (msg.type === 'SYF_SAVE_PLAYLIST') saves.push(structuredClone(msg.position));
      return { ok: true };
    } },
  };
  let time = 10000;
  const globals = {
    document, window, location, URL, URLSearchParams, console: { log() {}, warn() {} },
    Date: class extends Date { static now() { return time; } },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame(fn) { frames.push(fn); },
    setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
  };
  async function render(event) {
    if (event) emit(event);
    await new Promise(setImmediate);
    while (frames.length) frames.shift()();
    await new Promise(setImmediate);
  }
  vm.runInNewContext(bridge, { ...globals });
  vm.runInNewContext(content, { ...globals, chrome });
  await render();
  return {
    document, origin, player, video, saves, scrolls, redirects,
    resume: () => document.querySelector('#syf-playlist-resume a'),
    async navigate(path, event = 'yt-navigate-finish') {
      location.href = new URL(path, origin).href;
      await render(event);
    },
    async account(id) { config.DATASYNC_ID = id; await render('yt-navigate-finish'); },
    async context(videoId) {
      window.ytInitialPlayerResponse = { videoDetails: { videoId } };
      await render('yt-navigate-finish');
    },
    watchData(videoId, currentIndex) {
      const key = safari ? 'singleColumnWatchNextResults' : 'twoColumnWatchNextResults';
      const data = {
        currentVideoEndpoint: { watchEndpoint: { videoId } },
        contents: { [key]: { playlist: { playlist: { playlistId: listId, currentIndex } } } },
      };
      if (safari) window.ytInitialData = data;
      else document.querySelector('ytd-watch-flexy').data = data;
    },
    row(path) {
      const row = document.createElement((safari ? 'ytm' : 'ytd') + '-playlist-video-renderer');
      row.innerHTML = `<a href="${path}"><span>Watch</span></a>`;
      row.getClientRects = () => [{}];
      row.scrollIntoView = (opts) => scrolls.push([row, opts.block]);
      document.body.append(row);
      return row;
    },
    change(key, newValue) {
      values[key] = newValue;
      for (const fn of changes) fn({ [key]: { newValue: structuredClone(newValue) } }, 'local');
    },
    advance(ms) { time += ms; },
    fire(type, target = video) { target.dispatchEvent(new dom.Event(type, { bubbles: true })); },
  };
}

for (const safari of [false, true]) {
  const [content, bridge] = await Promise.all(['youtube', 'page-bridge'].map((name) => compile(name, safari)));
  const browser = safari ? 'Mobile Safari' : 'Chromium';
  const open = (path, options) => openPage({ safari, content, bridge }, path, options);

  test(`${browser} reopens a playlist at the saved entry once and preserves the account slot`, async () => {
    const page = await open(watch(first, 1) + '&authuser=2');
    await page.context(first);
    page.fire('playing');
    assert.deepEqual(page.redirects, [page.origin + watch(later, 8) + '&authuser=2']);
    assert.deepEqual(page.saves, []);
    await page.navigate(watch(later, 8));
    await page.context(later);
    page.fire('playing');
    assert.deepEqual(page.saves, []);
    assert.equal(page.redirects.length, 1);
  });

  test(`${browser} checks the live player before resuming an unnumbered playlist URL`, async () => {
    const page = await open(watch(first));
    page.player.getPlaylistId = () => 'PLother';
    page.player.getPlaylistIndex = () => 0;
    page.player.getPlaylist = () => [first, second];
    await page.context(first);
    page.player.getPlaylistId = () => listId;
    page.player.getPlaylist = () => [second, first];
    await page.context(first);
    page.fire('playing');
    assert.deepEqual(page.redirects, []);
    assert.deepEqual(page.saves, []);
    page.player.getPlaylist = () => [first, second];
    await page.context(first);
    assert.deepEqual(page.redirects, [page.origin + watch(later, 8)]);
  });

  test(`${browser} checks the watch payload for a missing index without guessing entry one`, async () => {
    const page = await open(watch(second));
    page.watchData(first, 0);
    await page.context(second);
    page.watchData(second, 1);
    await page.context(second);
    page.fire('playing');
    assert.deepEqual(page.redirects, []);
    assert.deepEqual(page.saves, [{ ...saved, videoId: second, index: 2 }]);
    const unknown = await open(watch(second));
    await unknown.context(second);
    unknown.advance(10000);
    unknown.fire('timeupdate');
    assert.deepEqual(unknown.redirects, []);
    assert.equal(unknown.saves[0].videoId, second);
    assert.equal(unknown.saves[0].index, undefined);
  });

  test(`${browser} playlist page shows a resume link and scrolls once to the visible video after hydration`, async () => {
    const page = await open(list + '&authuser=2');
    assert.equal(page.resume().href, page.origin + watch(later, 8) + '&authuser=2');
    assert.match(page.resume().textContent, /8/);
    page.row(watch(later, 8, 'PLother'));
    page.row(watch(later, 8)).hidden = true;
    const row = page.row(watch(later, 12)); // video moved within the playlist
    await page.navigate(list + '&authuser=2');
    await page.navigate(list + '&authuser=2');
    assert.equal(page.scrolls.length, 1);
    assert.equal(page.scrolls[0][0], row);
    assert.equal(page.scrolls[0][1], 'center');
    assert.equal(page.resume().href, page.origin + watch(later, 12) + '&authuser=2');
    assert.match(page.resume().textContent, /12/);
    page.document.querySelector('#syf-playlist-resume button').click();
    await page.navigate(list);
    assert.equal(page.resume(), null);
    assert.deepEqual(page.redirects, []);
  });

  test(`${browser} uses only a matching selected row on players without an index method`, async () => {
    const page = await open(watch(first));
    const panel = page.document.createElement((safari ? 'ytm' : 'ytd') + '-playlist-panel-video-renderer');
    panel.setAttribute('selected', '');
    panel.innerHTML = '<a href="' + watch(second, 1) + '"></a>';
    page.document.body.append(panel);
    await page.context(first);
    assert.deepEqual(page.redirects, []);
    panel.querySelector('a').setAttribute('href', watch(first, 1));
    await page.context(first);
    assert.deepEqual(page.redirects, [page.origin + watch(later, 8)]);
  });

  test(`${browser} returning to the tab keeps an open thumbnail and restores playback on close`, async () => {
    const path = watch(second, 2);
    const page = await open(path);
    let paused = 0, resumed = 0;
    page.video.pause = () => paused++;
    page.video.play = async () => resumed++;
    const thumbnail = page.document.querySelector('[data-action="thumbnail"]');
    thumbnail.click();
    await page.navigate(path, 'pageshow');
    assert.ok(page.document.getElementById('syf-thumbnail-overlay'));
    thumbnail.click();
    assert.equal(paused, 1);
    assert.equal(resumed, 1);
    assert.equal(page.document.getElementById('syf-thumbnail-overlay'), null);
    thumbnail.click();
    await page.navigate(watch(later, 8));
    assert.equal(page.document.getElementById('syf-thumbnail-overlay'), null);
    assert.equal(resumed, 1, 'never play a different video on overlay cleanup');
  });

  test(`${browser} honors a deliberate first-row click and manual scrolling`, async () => {
    const page = await open(list);
    page.fire('wheel', page.document);
    page.row(watch(later, 8));
    await page.navigate(list);
    assert.equal(page.scrolls.length, 0);
    page.row(watch(first, 1)).querySelector('span').click();
    await page.navigate(watch(first, 1));
    await page.context(first);
    page.fire('playing');
    assert.equal(page.resume(), null);
    assert.deepEqual(page.redirects, []);
    assert.deepEqual(page.saves, [{ ...saved, videoId: first, index: 1 }]);
  });

  test(`${browser} remembers playback once per entry and never redirects a previous-track action`, async () => {
    const page = await open(watch(second, 2));
    page.fire('playing');
    await page.context(first); // stale player response
    page.fire('playing');
    await page.context(second);
    page.fire('playing', page.document.querySelector('#preview'));
    page.player.className = 'ad-showing';
    page.fire('playing');
    page.player.className = '';
    page.video.paused = true;
    page.fire('timeupdate');
    assert.deepEqual(page.saves, []);
    page.video.paused = false;
    page.fire('timeupdate');
    page.fire('playing');
    await page.navigate(watch(first, 1));
    await page.context(first);
    page.fire('playing');
    assert.deepEqual(page.redirects, []);
    assert.deepEqual(page.saves, [{ ...saved, videoId: second, index: 2 }, { ...saved, videoId: first, index: 1 }]);
  });

  test(`${browser} keeps explicit links, reloads and browser history at their requested entry`, async () => {
    for (const suffix of ['&t=12', '&start=15', '&time_continue=20', '&lc=comment', '#t=5']) {
      const page = await open(watch(first, 1) + suffix);
      await page.context(first);
      assert.deepEqual(page.redirects, [], suffix);
    }
    for (const navigation of ['reload', 'back_forward']) {
      assert.deepEqual((await open(watch(first, 1), { navigation })).redirects, []);
    }
    const page = await open('/feed/subscriptions');
    await page.navigate(watch(first, 1), 'popstate');
    assert.deepEqual(page.redirects, []);
  });

  test(`${browser} switches playlist reminders with the account and obeys live settings and Clear`, async () => {
    const other = { ...saved, account: 'two', videoId: second, index: 2 };
    const page = await open(list, { positions: [other, saved] });
    assert.equal(page.resume().href, page.origin + watch(later, 8));
    await page.account('two');
    assert.equal(page.resume().href, page.origin + watch(second, 2));
    page.change('syf.settings', { rememberPlaylists: false });
    assert.equal(page.resume(), null);
    await page.navigate(watch(first, 1));
    await page.context(first);
    page.fire('playing');
    assert.deepEqual(page.saves, []);
    assert.deepEqual(page.redirects, []);
    await page.navigate(list);
    page.change('syf.settings', { rememberPlaylists: true });
    assert.equal(page.resume().href, page.origin + watch(second, 2));
    page.change('syf.playlists', undefined);
    assert.equal(page.resume(), null);
  });

  test(`${browser} does not save old playback to a newly selected account`, async () => {
    const page = await open(watch(second, 2));
    await page.context(second);
    await page.account('two');
    page.fire('playing');
    assert.deepEqual(page.saves, []);
    await page.navigate(watch(later, 8));
    await page.context(later);
    page.fire('playing');
    assert.deepEqual(page.saves, [{ ...saved, account: 'two' }]);
  });

  test(`${browser} leaves mixes, queues, and shuffle alone`, async () => {
    for (const path of [watch(first, 1, 'RDmix'), watch(first, 1, 'TLqueue'),
      watch(first, 1) + '&shuffle=1', watch(first, 1) + '&start_radio=1']) {
      const page = await open(path);
      await page.context(first);
      page.advance(10000);
      page.fire('playing');
      assert.deepEqual(page.redirects, [], path);
      assert.deepEqual(page.saves, [], path);
    }
  });
}

test('playlist settings default on, save changes live and require confirmation before clearing', async () => {
  const { readFile } = await import('node:fs/promises');
  const { document } = parseHTML(await readFile('src/options/options.html', 'utf8'));
  const { outputFiles } = await build({ entryPoints: ['src/options/options.ts'], bundle: true,
    write: false, format: 'iife', define: { __SYF_SAFARI__: 'false' }, logLevel: 'silent' });
  const messages = [];
  let change;
  const chrome = {
    storage: { local: { async get() { return {}; }, async getBytesInUse() { return 0; } },
      onChanged: { addListener(fn) { change = fn; } } },
    runtime: { async sendMessage(msg) {
      if (msg.type === 'SYF_GET_LOG') return { ok: true, log: [] };
      if (msg.type === 'SYF_GET_QUOTA') return { ok: false };
      messages.push(structuredClone(msg));
      return { ok: true };
    } },
  };
  vm.runInNewContext(outputFiles[0].text, { document, chrome, URL, URLSearchParams, setTimeout() {}, clearTimeout() {} });
  await new Promise(setImmediate);
  const toggle = document.getElementById('rememberPlaylists');
  assert.equal(toggle.checked, true);
  toggle.checked = false;
  toggle.dispatchEvent(new document.defaultView.Event('change'));
  assert.deepEqual(messages.pop(), { type: 'SYF_PATCH_SETTINGS', patch: { rememberPlaylists: false } });
  change({ 'syf.settings': { newValue: { rememberPlaylists: true } } }, 'local');
  assert.equal(toggle.checked, true);
  const clear = document.getElementById('clearPlaylists');
  clear.click();
  assert.equal(document.getElementById('confirmPlaylists').hidden, false);
  document.getElementById('cancelClearPlaylists').click();
  assert.equal(messages.length, 0);
  clear.click();
  document.getElementById('confirmClearPlaylists').click();
  await new Promise(setImmediate);
  assert.deepEqual(messages, [{ type: 'SYF_CLEAR_PLAYLISTS' }]);
  assert.equal(document.getElementById('confirmPlaylists').hidden, true);
  assert.match(document.getElementById('savedMsg').textContent, /positions cleared/);
});
