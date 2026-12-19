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
const entries = [first, second, later];
const reversed = [{ account: 'one', listId }];
const directionKey = 'syf.reversedPlaylists';
const list = '/playlist?list=' + listId;
const watch = (v, i, id = listId) => `/watch?v=${v}&list=${id}` + (i ? '&index=' + i : '');

async function compile(file, safari) {
  const { outputFiles } = await build({ entryPoints: ['src/content/' + file + '.ts'],
    bundle: true, write: false, format: 'iife', platform: 'browser', target: safari ? 'safari18' : 'chrome120',
    define: { __SYF_SAFARI__: String(safari), __SYF_DEV__: 'false' }, logLevel: 'silent' });
  return outputFiles[0].text;
}

async function openPage({ safari, content, bridge }, path, {
  positions = [saved], settings = {}, navigation = 'navigate', directions = [], directionWrite,
} = {}) {
  const origin = safari ? 'https://m.youtube.com' : 'https://www.youtube.com';
  const host = safari ? '<ytm-app><ytm-slim-video-metadata-renderer></ytm-slim-video-metadata-renderer></ytm-app>'
    : '<ytd-watch-flexy><ytd-watch-metadata></ytd-watch-metadata></ytd-watch-flexy>';
  const { document, window: dom } = parseHTML(`<html><body>${host}
    <div id="movie_player"><video></video><button class="ytp-next-button"></button>
    <button class="ytp-prev-button"></button></div><video id="preview"></video><input></body></html>`);
  const player = document.querySelector('#movie_player');
  const video = player.querySelector('video');
  const location = new URL(path, origin);
  const redirects = [], saves = [], scrolls = [], frames = [], changes = [];
  const assignments = [], preferences = [];
  const values = { 'syf.playlists': positions, 'syf.settings': settings, [directionKey]: directions };
  function change(key, newValue) {
    values[key] = newValue;
    for (const fn of changes) fn({ [key]: { newValue: structuredClone(newValue) } }, 'local');
  }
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
  location.assign = (url) => assignments.push(url);
  const chrome = {
    storage: { local: { async get(key) { return structuredClone({ [key]: values[key] }); } },
      onChanged: { addListener(fn) { changes.push(fn); } } },
    runtime: { id: 'test', onMessage: { addListener() {} }, async sendMessage(msg) {
      if (msg.type === 'SYF_SAVE_PLAYLIST') saves.push(structuredClone(msg.position));
      if (msg.type === 'SYF_SET_PLAYLIST_REVERSE') {
        preferences.push(structuredClone(msg));
        if (directionWrite) await directionWrite;
        const { account, listId, reverse } = msg;
        const keys = (values[directionKey] ?? []).filter((p) => p.listId !== listId || p.account !== account);
        if (reverse) keys.push({ account, listId });
        change(directionKey, keys);
      }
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
    document, origin, player, video, saves, scrolls, redirects, assignments, preferences, change, render,
    resume: () => document.querySelector('#syf-playlist-resume a'),
    reverse: () => document.querySelector('#syf-bar button[data-action="reverse"]'),
    async navigate(path, event = 'yt-navigate-finish') {
      location.href = new URL(path, origin).href;
      await render(event);
    },
    async account(id) { config.DATASYNC_ID = id; await render('yt-navigate-finish'); },
    async context(videoId) {
      window.ytInitialPlayerResponse = { videoDetails: { videoId } };
      await render('yt-navigate-finish');
    },
    watchData(videoId, currentIndex, videos) {
      const key = safari ? 'singleColumnWatchNextResults' : 'twoColumnWatchNextResults';
      const playlist = { playlistId: listId, currentIndex, totalVideos: videos?.length,
        contents: videos?.map((videoId) => ({ playlistPanelVideoRenderer: { videoId } })) };
      const data = {
        currentVideoEndpoint: { watchEndpoint: { videoId } },
        contents: { [key]: { playlist: { playlist } } },
      };
      if (safari) window.ytInitialData = data;
      else document.querySelector('ytd-watch-flexy').data = data;
    },
    async play(index) {
      const id = entries[index - 1];
      player.getPlaylistId = () => listId;
      player.getPlaylistIndex = () => index - 1;
      player.getPlaylist = () => entries;
      this.watchData(id, index - 1, entries);
      await this.context(id);
      video.ended = false;
      this.fire('playing');
    },
    async overview() {
      entries.forEach((id, i) => this.row(watch(id, i + 1)));
      window.ytInitialData = { contents: { playlistVideoListRenderer: {
        playlistId: listId, totalVideos: entries.length,
        contents: entries.map((videoId) => ({ playlistVideoRenderer: { videoId } })),
      } } };
      await render('yt-navigate-finish');
    },
    row(path) {
      const row = document.createElement((safari ? 'ytm' : 'ytd') + '-playlist-video-renderer');
      row.innerHTML = `<a href="${path}"><span>Watch</span></a>`;
      row.getClientRects = () => [{}];
      row.scrollIntoView = (opts) => scrolls.push([row, opts.block]);
      document.body.append(row);
      return row;
    },
    advance(ms) { time += ms; },
    fire(type, target = video, fields = {}) {
      const event = Object.assign(new dom.Event(type, { bubbles: true, cancelable: true }), fields);
      target.dispatchEvent(event);
      return event;
    },
    end(target = video) {
      target.ended = true;
      return this.fire('ended', target);
    },
    shortcut(key, target = document.body) {
      return this.fire('keydown', target, { shiftKey: true, key, code: 'Key' + key });
    },
  };
}

function assertDestination(page, index) {
  assert.equal(page.assignments.length, 1);
  const url = new URL(page.assignments[0], page.origin);
  assert.equal(url.origin, page.origin);
  assert.equal(url.pathname, '/watch');
  assert.equal(url.searchParams.get('v'), entries[index - 1]);
  assert.equal(url.searchParams.get('list'), listId);
  assert.equal(url.searchParams.get('index'), String(index));
  if (index === 1) assert.equal(url.searchParams.get('t'), '0s');
  return url;
}

for (const safari of [false, true]) {
  const [content, bridge] = await Promise.all(['youtube', 'page-bridge'].map((name) => compile(name, safari)));
  const browser = safari ? 'Mobile Safari' : 'Chromium';
  const open = (path, options) => openPage({ safari, content, bridge }, path, options);

  test(`${browser} Reverse follows the playlist from 3 to 2 to 1 and stops without looping`, async () => {
    const page = await open(watch(later, 3) + '&authuser=2', { positions: [] });
    await page.play(3);
    const toggle = page.reverse();
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    if (safari) {
      assert.ok(toggle.matches('.syf-action-scroll .syf-actions > button:first-child'));
    } else {
      assert.equal(toggle.nextElementSibling.dataset.action, 'thumbnail');
    }
    toggle.click();
    await page.render();
    assert.deepEqual(page.preferences, [{ type: 'SYF_SET_PLAYLIST_REVERSE', ...reversed[0], reverse: true }]);
    assert.equal(page.reverse().getAttribute('aria-pressed'), 'true');
    assert.deepEqual(page.assignments, []);
    page.end();
    page.end(); // duplicate event during navigation
    const next = assertDestination(page, 2);
    assert.equal(next.searchParams.get('authuser'), '2');

    // Each assignment creates a new document. The last saved position may
    // point at the preceding video until the destination begins playing.
    const middle = await open(next.href, { directions: reversed, positions: page.saves });
    await middle.play(2);
    assert.equal(middle.reverse().getAttribute('aria-pressed'), 'true');
    middle.end();
    const final = await open(assertDestination(middle, 1).href, { directions: reversed, positions: middle.saves });
    await final.play(1);
    let advanced = false;
    final.document.addEventListener('ended', () => { advanced = true; }, true);
    final.end();
    assert.equal(advanced, false, 'do not pass the last ended event to the forward autoplay handler');
    assert.deepEqual(final.assignments, []);
    assert.deepEqual(final.redirects, []);
    assert.equal(final.saves[0].videoId, first);
  });

  test(`${browser} playlist panel and toolbar share Reverse across late renders and navigation`, async () => {
    const page = await open(watch(later, 3), { positions: [] });
    await page.play(3);
    const { document } = page;
    const panel = document.createElement('div');
    const panelToggle = () => document.getElementById('syf-playlist-panel-reverse');
    assert.equal(panelToggle(), null);
    document.body.append(panel);

    const nativeClicks = [];
    const loop = '<button aria-label="Loop playlist" aria-pressed="false"></button>';
    const shuffle = '<button aria-label="Shuffle playlist" aria-pressed="false"></button>';
    function nativeButtons(group) {
      const buttons = [...group.querySelectorAll('button:not(#syf-playlist-panel-reverse)')];
      for (const b of buttons) b.addEventListener('click', () => nativeClicks.push(b.getAttribute('aria-label')));
      return buttons;
    }
    function renderControls(renderer, attributes) {
      panel.innerHTML = `<${renderer}><div ${attributes}>${loop}${shuffle}</div></${renderer}>`;
      return nativeButtons(panel);
    }
    let native;
    function checkButtons(enabled) {
      assert.equal(document.querySelectorAll('#syf-playlist-panel-reverse').length, 1);
      assert.equal(document.querySelectorAll('#syf-bar button[data-action="reverse"]').length, 1);
      const toggle = panelToggle();
      const shuffleControl = native[1].closest('ytd-toggle-button-renderer') ?? native[1];
      assert.ok(toggle.previousElementSibling === shuffleControl, 'Reverse follows the native Shuffle control');
      assert.ok(toggle.querySelector('svg'));
      assert.match(toggle.getAttribute('aria-label'), /reverse/i);
      assert.ok(toggle.title);
      for (const button of [panelToggle(), page.reverse()]) {
        assert.equal(button.getAttribute('aria-pressed'), String(enabled));
      }
      assert.ok(native.every(b => panel.contains(b) && b.getAttribute('aria-pressed') === 'false'));
    }

    if (safari) {
      native = renderControls('ytm-playlist-engagement-panel-header', 'class="playlist-engagement-panel-top-level-buttons"');
      const opener = document.createElement('ytm-playlist-panel-entry-point');
      document.body.append(opener);
      opener.click();
      await page.render();
    } else {
      // YouTube repeats this ID across menus. The first is CSS-hidden and has no hidden attribute.
      const overflow = '<ytd-menu-renderer><div id="top-level-buttons-computed"><button aria-label="More"></button></div></ytd-menu-renderer>';
      panel.innerHTML = `<ytd-playlist-panel-renderer>
        <div id="header-contents">
          <div id="header-top-row"><div id="overflow-menu-top-row">
            <ytd-menu-renderer style="display:none"><div id="top-level-buttons-computed"></div></ytd-menu-renderer>
          </div></div>
          <div id="playlist-actions">
            <div id="start-actions"><div id="playlist-action-menu"></div></div>
            <div id="overflow-menu">${overflow}</div>
          </div>
        </div>
        <ytd-playlist-panel-video-renderer>${overflow}</ytd-playlist-panel-video-renderer>
      </ytd-playlist-panel-renderer>`;
      await page.render('yt-navigate-finish');
      assert.ok(!panelToggle(), 'wait for the playlist controls instead of using an overflow or video menu');
      const menu = panel.querySelector('#playlist-action-menu');
      menu.innerHTML = `<ytd-menu-renderer><div id="top-level-buttons-computed">
        <ytd-playlist-loop-button-renderer>${loop}</ytd-playlist-loop-button-renderer>
      </div></ytd-menu-renderer>`;
      await page.render('yt-navigate-finish');
      const toggle = document.createElement('ytd-toggle-button-renderer');
      toggle.innerHTML = shuffle;
      menu.querySelector('#top-level-buttons-computed').append(toggle);
      native = nativeButtons(menu);
      await page.render('yt-navigate-finish');
    }
    checkButtons(false);
    panelToggle().click();
    assert.ok(panelToggle().disabled && page.reverse().disabled);
    page.reverse().click(); // A second tap while saving must not undo the first.
    await page.render();
    assert.ok(!panelToggle().disabled && !page.reverse().disabled);
    checkButtons(true);
    if (!safari) {
      native[1].setAttribute('aria-pressed', 'true');
      assert.equal(page.shortcut('N').defaultPrevented, false, 'native shuffle takes precedence');
      assert.deepEqual(page.assignments, []);
      native[1].setAttribute('aria-pressed', 'false');
    }
    // YouTube can replace the panel without changing the current URL.
    native = safari
      ? renderControls('ytm-playlist-panel-renderer', 'class="playlist-panel-controls"')
      : renderControls('ytd-playlist-panel-renderer', 'id="playlist-actions"');
    await page.render('yt-navigate-finish');
    await page.render('yt-navigate-finish');
    checkButtons(true);
    page.reverse().click();
    await page.render();
    checkButtons(false);
    panelToggle().click();
    await page.render();
    checkButtons(true);
    assert.deepEqual(nativeClicks, []);
    for (const button of native) button.click();
    assert.deepEqual(nativeClicks, ['Loop playlist', 'Shuffle playlist']);
    assert.deepEqual(page.preferences, [true, false, true].map(reverse => ({
      type: 'SYF_SET_PLAYLIST_REVERSE', ...reversed[0], reverse,
    })));
    page.end();
    assertDestination(page, 2);
    await page.navigate('/watch?v=' + second);
    assert.equal(panelToggle(), null);
    assert.equal(page.reverse(), null);
    assert.ok(native.every(b => panel.contains(b)));
  });

  test(`${browser} enabling Reverse on the overview or first video starts at the verified last entry`, async () => {
    const overview = await open(list, { positions: [] });
    await overview.overview();
    const toggle = overview.document.querySelector('#syf-playlist-reverse');
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    toggle.click();
    await overview.render();
    assert.equal(overview.preferences[0].reverse, true);
    assertDestination(overview, 3);

    const page = await open(watch(first, 1), { positions: [] });
    await page.play(1);
    page.reverse().click();
    await page.render();
    assertDestination(page, 3);
  });

  test(`${browser} Reverse never treats the final visible row of a partial playlist as the last video`, async () => {
    const page = await open(list, { positions: [] });
    page.row(watch(first, 1));
    page.row(watch(second, 2));
    await page.navigate(list);
    const toggle = page.document.getElementById('syf-playlist-reverse');
    toggle.click();
    await page.render();
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(page.assignments, []);
    assert.deepEqual(page.redirects, []);
    page.row(watch(later, 3)).querySelector('a').click();
    await page.navigate(watch(later, 3));
    await page.play(3);
    page.end();
    assertDestination(page, 2);
  });

  test(`${browser} Reverse pauses for a selection if the position or previous video is unknown`, async () => {
    for (const index of [undefined, 3]) {
      const page = await open(watch(later, index), { directions: reversed });
      await page.context(later);
      let advanced = false;
      page.document.addEventListener('ended', () => { advanced = true; }, true);
      page.end();
      assert.equal(advanced, false);
      assert.match(page.document.getElementById('syf-toast').textContent, /Pick a/);
      assert.deepEqual(page.assignments, []);
    }
  });

  test(`${browser} Reverse follows a native panel row when the player has no neighbor data`, async () => {
    const page = await open(watch(later, 3), { directions: reversed });
    const clicks = [];
    function addRow(path) {
      const row = page.document.createElement((safari ? 'ytm' : 'ytd') + '-playlist-panel-video-renderer');
      row.innerHTML = `<a href="${path}">Watch</a>`;
      row.querySelector('a').addEventListener('click', () => clicks.push(path));
      page.document.body.append(row);
      return row;
    }
    addRow(watch(first, 2)).hidden = true;
    addRow(watch(first, 2, 'PLother'));
    addRow(watch(second, 2));
    await page.context(later);
    page.fire('playing');
    page.end();
    assert.deepEqual(clicks, [watch(second, 2)]);
    assert.deepEqual(page.assignments, []);
    assert.deepEqual(page.redirects, []);
  });

  test(`${browser} reversed player controls and shortcuts work with position memory off and ignore typing`, async () => {
    for (const [button, key, destination] of [['next', 'N', 1], ['prev', 'P', 3]]) {
      for (const useKey of [true, false]) {
        const page = await open(watch(second, 2), { settings: { rememberPlaylists: false }, directions: reversed });
        await page.play(2);
        assert.deepEqual(page.saves, []);
        const typing = page.shortcut(key, page.document.querySelector('input'));
        assert.equal(typing.defaultPrevented, false);
        assert.deepEqual(page.assignments, []);
        const event = useKey ? page.shortcut(key)
          : page.fire('click', page.player.querySelector('.ytp-' + button + '-button'), { button: 0 });
        assert.equal(event.defaultPrevented, true);
        assertDestination(page, destination);
      }
    }
  });

  if (safari) test('Mobile Reverse respects Shuffle and recognizes paired Previous and Next buttons', async () => {
    for (const [index, destination] of [[0, 3], [1, 1]]) {
      const page = await open(watch(second, 2), { directions: reversed });
      await page.play(2);
      const controls = page.document.createElement('ytm-watch-player-controls');
      const step = '<button class="player-middle-controls-prev-next-button"><span></span></button>';
      controls.innerHTML = step;
      page.player.append(controls);
      assert.equal(page.fire('click', controls.firstElementChild).defaultPrevented, false);
      controls.innerHTML = step + '<button>Play</button>' + step;
      const button = controls.querySelectorAll('span')[index];
      const header = page.document.createElement('ytm-playlist-engagement-panel-header');
      header.innerHTML = `<div class="playlist-engagement-panel-top-level-buttons">
        <ytm-toggle-button-renderer><button aria-pressed="true">Shuffle</button></ytm-toggle-button-renderer>
      </div>`;
      page.document.body.append(header);
      assert.equal(page.fire('click', button).defaultPrevented, false);
      assert.deepEqual(page.assignments, []);
      header.querySelector('button').setAttribute('aria-pressed', 'false');
      assert.equal(page.fire('click', button).defaultPrevented, true);
      assertDestination(page, destination);
    }
  });

  test(`${browser} a remembered direction starts Play all at the end unless a video was chosen`, async () => {
    for (const rememberPlaylists of [true, false]) {
      const options = { directions: reversed, positions: [], settings: { rememberPlaylists } };
      const page = await open(watch(first, 1), options);
      await page.play(1);
      assert.deepEqual(page.redirects, [page.origin + watch(later, 3)]);
      assert.deepEqual(page.saves, []);
      const direct = await open(list, options);
      direct.row(watch(first, 1)).querySelector('a').click();
      await direct.navigate(watch(first, 1));
      await direct.play(1);
      assert.deepEqual(direct.redirects, []);
      assert.deepEqual(direct.assignments, []);
    }
  });

  test(`${browser} a saved position still resumes in reverse order`, async () => {
    const positions = [{ ...saved, videoId: second, index: 2 }];
    const page = await open(watch(first, 1), { directions: reversed, positions });
    await page.play(1);
    assert.deepEqual(page.redirects, [page.origin + watch(second, 2)]);
    assert.deepEqual(page.assignments, []);
    const resumed = await open(page.redirects[0], { directions: reversed, positions });
    await resumed.play(2);
    resumed.end();
    assertDestination(resumed, 1);
  });

  test(`${browser} Reverse follows the active account, list and live preference changes`, async () => {
    const page = await open(watch(second, 2), { directions: [...reversed, { account: 'two', listId: 'PLother' }] });
    await page.play(2);
    assert.equal(page.reverse().getAttribute('aria-pressed'), 'true');
    await page.account('two');
    assert.equal(page.reverse().getAttribute('aria-pressed'), 'false');
    page.change(directionKey, [{ account: 'two', listId }]);
    await page.render();
    assert.equal(page.reverse().getAttribute('aria-pressed'), 'true');
    page.reverse().click();
    await page.render();
    assert.deepEqual(page.preferences, [{ type: 'SYF_SET_PLAYLIST_REVERSE', account: 'two', listId, reverse: false }]);
    assert.equal(page.reverse().getAttribute('aria-pressed'), 'false');
    page.end();
    assert.deepEqual(page.assignments, []);
  });

  test(`${browser} a delayed Reverse response cannot move a new video or leave controls on unrelated pages`, async () => {
    let finish;
    const directionWrite = new Promise((resolve) => { finish = resolve; });
    const page = await open(list, { positions: [], directionWrite });
    await page.overview();
    page.document.getElementById('syf-playlist-reverse').click();
    assert.equal(page.preferences.length, 1);
    await page.navigate(watch(first, 1));
    await page.play(1);
    assert.equal(page.document.getElementById('syf-playlist-reverse'), null);
    finish();
    await page.render();
    assert.equal(page.reverse().getAttribute('aria-pressed'), 'true');
    assert.deepEqual(page.assignments, []);
    await page.navigate('/watch?v=' + second);
    assert.equal(page.reverse(), null);
    assert.equal(page.shortcut('P').defaultPrevented, false);
    assert.deepEqual(page.assignments, []);
  });

  test(`${browser} Reverse ignores ads, preview endings and non-playlist or shuffled routes`, async () => {
    const page = await open(watch(second, 2), { directions: reversed });
    await page.play(2);
    page.end(page.document.querySelector('#preview'));
    page.video.loop = true;
    page.end();
    page.video.loop = false;
    const shuffle = page.document.createElement('button');
    shuffle.className = 'ytp-shuffle-button';
    shuffle.setAttribute('aria-pressed', 'true');
    page.player.append(shuffle);
    page.end();
    shuffle.remove();
    page.player.classList.add('ad-showing');
    page.end();
    assert.deepEqual(page.assignments, []);
    page.player.classList.remove('ad-showing');
    page.end();
    assertDestination(page, 1);
    for (const path of ['/watch?v=' + second, watch(second, 2) + '&shuffle=1', watch(second, 2, 'RDmix')]) {
      const ordinary = await open(path, { directions: reversed });
      await ordinary.play(2);
      assert.equal(ordinary.reverse(), null, path);
      ordinary.end();
      assert.deepEqual(ordinary.assignments, [], path);
      assert.equal(ordinary.shortcut('N').defaultPrevented, false, path);
      assert.deepEqual(ordinary.assignments, [], path);
    }
  });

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

  if (safari) test('Mobile Safari reads a missing index only from an aria-selected playlist row', async () => {
    const page = await open(watch(second), { positions: [] });
    const row = page.document.createElement('ytm-playlist-panel-video-renderer');
    row.innerHTML = `<a href="${watch(second, 2)}">Watch</a>`;
    row.setAttribute('aria-selected', 'false');
    page.document.body.append(row);
    await page.context(second);
    page.fire('playing');
    assert.deepEqual(page.saves, []);
    row.setAttribute('aria-selected', 'true');
    await page.context(second);
    page.fire('playing');
    assert.deepEqual(page.saves, [{ ...saved, videoId: second, index: 2 }]);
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
