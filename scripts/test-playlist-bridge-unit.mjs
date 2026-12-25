// Offline MAIN-world bridge fixtures. Page data, player and fetch responses are local.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';

const listId = 'PLgarden';
const [a, b, c] = ['abcdefghijk', '01234567890', 'lmnopqrstuv'];
const watch = '/watch?v=' + b + '&list=' + listId;
const overview = '/playlist?list=' + listId;
const item = (videoId, index) => ({ videoId, index });
const panelRow = videoId => ({ playlistPanelVideoRenderer: { videoId } });

for (const mobile of [false, true]) {
  const browser = mobile ? 'Mobile Safari' : 'Chromium';
  const { outputFiles } = await build({ entryPoints: ['src/content/page-bridge.ts'], bundle: true,
    write: false, format: 'iife', platform: 'browser', target: mobile ? 'safari18' : 'chrome120',
    define: { __SYF_DEV__: 'false', __SYF_SAFARI__: String(mobile) } });
  const key = mobile ? 'singleColumnWatchNextResults' : 'twoColumnWatchNextResults';
  const payload = (options = {}, current = b) => ({
    currentVideoEndpoint: { watchEndpoint: { videoId: current, playlistId: listId } },
    contents: { [key]: { playlist: { playlist: {
      playlistId: listId, currentIndex: 1, totalVideos: 3, contents: [a, b, c].map(panelRow), ...options,
    } } } },
  });
  function open(path = watch) {
    const origin = mobile ? 'https://m.youtube.com' : 'https://www.youtube.com';
    const location = new URL(path, origin);
    const layout = mobile ? '<ytm-app><ytm-watch></ytm-watch><ytm-browse></ytm-browse></ytm-app>' :
      '<ytd-watch-flexy></ytd-watch-flexy><ytd-browse></ytd-browse>';
    const { document } = parseHTML(`<html><body>${layout}<div id="movie_player"></div></body></html>`);
    const player = document.getElementById('movie_player');
    player.getPlayerResponse = () => ({ videoDetails: { videoId: b } });
    const listeners = {}, messages = [];
    const window = {
      addEventListener(name, fn) { listeners[name] = fn; },
      postMessage(data) { messages.push(structuredClone(data)); },
      async fetch() { return { clone: () => ({ text: async () => JSON.stringify([{ response: payload() }]) }) }; },
    };
    vm.runInNewContext(outputFiles[0].text, { window, document, location, URL, URLSearchParams,
      setInterval() {}, clearInterval() {} });
    const context = () => messages.find(msg => msg.type === 'WATCH_CONTEXT');
    return {
      player, window, location, context,
      show(data) {
        document.querySelector(path === watch ? 'ytm-watch,ytd-watch-flexy' : 'ytm-browse,ytd-browse').data = data;
        messages.length = 0;
        listeners['yt-navigate-finish']();
        return path === watch ? context() : messages.find(msg => msg.type === 'PLAYLIST_END');
      },
      clear() { messages.length = 0; },
      captured: () => messages.filter(msg => msg.type === 'CAPTURE').flatMap(msg => msg.items),
    };
  }

  test(`${browser} capture index keeps recently seen videos when it is full`, () => {
    const page = open(overview);
    const card = (videoId) => ({ videoId, menu: { items: [{ icon: { iconType: 'HIDE' }, feedbackEndpoint: { feedbackToken: 't' + videoId } }] } });
    const id = (n) => 'v' + String(n).padStart(10, '0');
    const captured = (cards) => { page.show(cards); return page.captured(); };
    assert.equal(captured([a, ...Array.from({ length: 4999 }, (_, n) => id(n))].map(card)).length, 5000);
    assert.equal(captured([card(a)]).length, 0);
    assert.equal(captured([card(id(5000))]).length, 1);
    assert.equal(captured([card(a)]).length, 0, 'still on screen, so not evicted and re-sent');
  });

  test(`${browser} reads both neighbors from the player without assuming its length is the total`, () => {
    const page = open();
    page.player.getPlaylistId = () => listId;
    page.player.getPlaylistIndex = () => 1;
    page.player.getPlaylist = () => [a, b, c];
    const context = page.show();
    assert.equal(context.playlistId, listId);
    assert.equal(context.playlistIndex, 2);
    assert.deepEqual(context.playlistPrevious, item(a, 1));
    assert.deepEqual(context.playlistNext, item(c, 3));
    assert.equal(context.playlistLast, undefined);
    assert.deepEqual(page.show(payload({ contents: [] })).playlistLast, item(c, 3));
    page.location.searchParams.set('index', '47');
    assert.equal(page.show().playlistIndex, undefined, 'a local player index conflicts with the known URL position');
    page.location.searchParams.delete('index');
    page.player.getPlaylistId = () => 'PLother';
    assert.equal(page.show().playlistPrevious, undefined);
    page.player.getPlaylistId = () => listId;
    page.player.getPlaylistIndex = () => 0;
    assert.equal(page.show().playlistIndex, undefined);
  });

  test(`${browser} maps local panel positions to global indices and never wraps a partial window`, () => {
    const page = open();
    const offset = { currentIndex: 50, localCurrentIndex: 1 };
    const part = page.show(payload({ ...offset, totalVideos: 90 }));
    assert.equal(part.playlistIndex, 51);
    assert.deepEqual(part.playlistPrevious, item(a, 50));
    assert.deepEqual(part.playlistNext, item(c, 52));
    assert.equal(part.playlistLast, undefined);
    assert.equal(page.show(payload({ ...offset, totalVideos: undefined })).playlistLast, undefined);
    assert.equal(page.show(payload({ ...offset, totalVideos: 51 })).playlistLast, undefined, 'a row exceeds the claimed total');
    assert.deepEqual(page.show(payload({ ...offset, totalVideos: '52' })).playlistLast, item(c, 52));
    const edge = page.show(payload({ currentIndex: 7, localCurrentIndex: 0, totalVideos: 20, contents: [b, c].map(panelRow) }));
    assert.equal(edge.playlistPrevious, undefined);
    assert.deepEqual(edge.playlistNext, item(c, 9));
  });

  test(`${browser} rejects stale watch responses, misaligned rows and invalid or unavailable neighbors`, () => {
    const page = open();
    assert.equal(page.show(payload({}, a)).playlistId, undefined);
    assert.equal(page.show(payload({ playlistId: 'PLother' })).playlistId, undefined);
    assert.equal(page.show(payload({ localCurrentIndex: 0 })).playlistIndex, undefined);
    const rows = [a, b, c].map(panelRow);
    rows[0].playlistPanelVideoRenderer.navigationEndpoint = { watchEndpoint: { playlistId: 'PLother' } };
    rows[2].playlistPanelVideoRenderer.isPlayable = false;
    const context = page.show(payload({ contents: rows }));
    assert.equal(context.playlistPrevious, undefined);
    assert.equal(context.playlistNext, undefined);
    assert.equal(context.playlistLast, undefined);
    rows[0] = panelRow('malformed');
    rows[2] = { continuationItemRenderer: {} };
    assert.equal(page.show(payload({ contents: rows })).playlistPrevious, undefined);
    assert.equal(page.show(payload({ contents: rows })).playlistLast, undefined);
    page.window.ytInitialData = payload();
    page.location.searchParams.set('t', '10');
    assert.equal(page.show().playlistId, undefined, 'ignore the frozen boot payload after SPA navigation');
  });

  test(`${browser} also reads watch data observed in YouTube's navigation response`, async () => {
    const page = open();
    page.clear();
    await page.window.fetch('/watch?pbj=1');
    await new Promise(setImmediate);
    assert.deepEqual(page.context().playlistLast, item(c, 3));
  });

  test(`${browser} publishes the playlist overview end only for a complete matching list`, () => {
    const page = open(overview);
    const rows = [a, b, c].map((videoId, index) => ({ playlistVideoRenderer: { videoId,
      navigationEndpoint: { watchEndpoint: { playlistId: listId, index, videoId } } } }));
    const list = { playlistId: listId, contents: rows };
    const header = { playlistId: listId, numVideosText: { runs: [{ text: '3' }, { text: ' videos' }] } };
    const data = { header: { playlistHeaderRenderer: header }, contents: { playlistVideoListRenderer: list } };
    const end = page.show(data);
    assert.deepEqual([end.listId, end.videoId, end.index], [listId, c, 3]);
    assert.equal(page.show({ contents: data.contents }), undefined);
    list.playlistId = 'PLother';
    assert.equal(page.show(data), undefined);
    list.playlistId = listId;
    list.continuations = [{}];
    assert.equal(page.show(data), undefined);
    list.continuations = [];
    header.numVideosText.runs[0].text = '300';
    assert.equal(page.show(data), undefined);
    list.totalVideos = 3;
    assert.equal(page.show(data), undefined, 'disagreeing counts');
    header.numVideosText.runs[0].text = '3';
    rows[2].playlistVideoRenderer.navigationEndpoint.watchEndpoint.index = 10;
    assert.equal(page.show(data), undefined);
  });
}
