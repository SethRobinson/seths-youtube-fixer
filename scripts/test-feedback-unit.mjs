// Offline watch-page lifecycle tests. All feedback responses and tokens are fixtures.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';

const first = 'abcdefghijk';
const second = '01234567890';
const owner = { accountId: 'fixture-account', authUser: '2', pageId: '123' };
const available = ({ videoId }) => ({ ok: true, nahToken: videoId, hateToken: 'channel-' + videoId });
const accepted = { ok: true, status: 200, json: async () => ({ feedbackResponses: [{ isProcessed: true }] }) };
const settle = () => new Promise(setImmediate);

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function toolbar(code, safari, { lookup = available, response = accepted, log = [], live = owner } = {}) {
  const mount = safari
    ? '<ytm-app><ytm-slim-video-metadata-renderer></ytm-slim-video-metadata-renderer></ytm-app>'
    : '<ytd-watch-metadata></ytd-watch-metadata>';
  const { document } = parseHTML(`<html><body>${mount}</body></html>`);
  document.cookie = 'SAPISID=fixture-cookie';
  const location = new URL(`https://${safari ? 'm' : 'www'}.youtube.com/watch?v=${first}`);
  const visits = [], session = { html: `"DATASYNC_ID":"${owner.accountId}","SESSION_INDEX":"${owner.authUser}"` };
  location.assign = (url) => visits.push(url);
  const frames = [], messages = [], submissions = [], storageHandlers = [], listeners = {};
  const window = { addEventListener(name, fn) { listeners[name] = fn; },
    postMessage(m) { if (m.type === 'REQUEST_CONFIG') listeners.config?.(); } };
  const chrome = {
    storage: { local: { async get() { return { 'syf.actionlog': log }; } }, onChanged: { addListener(fn) { storageHandlers.push(fn); } } },
    runtime: { id: 'test', onMessage: { addListener(fn) { listeners.receive = fn; } },
      async sendMessage(message) {
        messages.push(message);
        if (message.type === 'SYF_HISTORY') throw new Error('Extension context invalidated.');
        return message.type === 'SYF_LOOKUP' ? lookup(message) : { ok: true };
      } },
  };
  vm.runInNewContext(code, {
    document, location, window, chrome, URL, URLSearchParams, TextEncoder,
    console: { log() {}, warn() {} }, MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => frames.push(fn),
    setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
    crypto: { subtle: { async digest() { return new ArrayBuffer(20); } } },
    AbortSignal, async fetch(url, init) {
      if (new URL(url).pathname === '/') return { ok: true, text: async () => { session.reading?.(); return session.html; } };
      submissions.push(...JSON.parse(init.body).feedbackTokens); return response; },
  });
  const bridge = (type, fields) => listeners.message({ source: window, data: { __syf: true, dir: 'from-page', type, ...fields } });
  const config = (account) => bridge('YT_CONFIG', { apiKey: 'fixture-key', context: {}, ...account });
  config(owner);
  listeners.config = () => config(live);
  return {
    document, messages, submissions, location, visits, config, session,
    receive: (msg) => new Promise((resolve) => listeners.receive(msg, { id: 'test' }, resolve)),
    changed: (changes) => storageHandlers.forEach((fn) => fn(changes, 'local')),
    button: (action = 'nah') => document.querySelector(`[data-action="${action}"]`),
    context: (videoId) => bridge('WATCH_CONTEXT', { videoId, channelId: 'UC' + videoId.repeat(2), title: videoId }),
    async render(videoId) {
      if (videoId) location.searchParams.set('v', videoId);
      listeners['yt-navigate-finish']();
      while (frames.length) frames.shift()();
      await settle();
    },
  };
}

for (const safari of [false, true]) {
  const { outputFiles } = await build({ entryPoints: ['src/content/youtube.ts'], bundle: true, write: false,
    format: 'iife', platform: 'browser', define: { __SYF_SAFARI__: String(safari), __SYF_DEV__: 'false' }, logLevel: 'silent' });
  const browser = safari ? 'Safari' : 'Chromium';
  const runtime = (options) => toolbar(outputFiles[0].text, safari, options);

  test(`${browser} feedback is ready when player context arrives before the first mount`, async () => {
    const page = runtime();
    page.context(first);
    await page.render();
    assert.equal(page.button().dataset.state, 'ready');
    assert.equal(page.button('hate-channel').dataset.state, 'ready');
  });

  test(`${browser} a background result waits for a hidden tab and shows only the latest message`, async () => {
    const page = runtime();
    const toast = () => page.document.getElementById('syf-toast')?.textContent;
    let hidden = true;
    Object.defineProperty(page.document, 'hidden', { get: () => hidden });
    for (const message of ['Waiting', 'Finished']) assert.equal((await page.receive({ type: 'SYF_TOAST', message })).ok, true);
    assert.equal(toast(), undefined);
    hidden = false;
    page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
    assert.equal(toast(), 'Finished');
    await page.receive({ type: 'SYF_TOAST', message: 'Now' });
    assert.equal(toast(), 'Now');
  });

  test(`${browser} a failed history request restores the button`, async () => {
    const page = runtime();
    await page.render();
    const button = page.button('pause-history');
    button.click();
    await settle();
    assert.equal(button.disabled, false);
    assert.equal(button.dataset.state, 'ready');
    assert.match(button.textContent, /Pause history/);
  });

  test(`${browser} forgetting the current video names it, goes Home and refuses a changed video or unknown account`, async () => {
    const page = runtime();
    const forgets = () => page.messages.filter((m) => m.type === 'SYF_FORGET_VIDEO');
    const open = () => {
      page.button('wipe').click();
      return page.document.querySelector('.syf-forget-video');
    };
    await page.render();
    page.context(first);
    await settle();
    let section = open();
    if (safari) return assert.equal(section.hasAttribute('hidden'), true);
    assert.equal(section.hasAttribute('hidden'), false);
    assert.match(section.textContent, new RegExp(first));
    page.location.searchParams.set('v', second); // autoplay advanced behind the dialog
    section.querySelector('button').click();
    await settle();
    assert.equal(forgets().length, 0);
    page.config({ ...owner, accountId: '' });
    open().querySelector('button').click();
    await settle();
    assert.equal(forgets().length, 0);
    page.config(owner);
    const signedIn = page.session.html;
    for (const html of ['', signedIn.replace(owner.accountId, 'other'), signedIn.replace('"2"', '"0"')]) {
      page.session.html = html; // signed out, or another account took over this session
      open().querySelector('button').click();
      await settle();
      assert.match(page.document.getElementById('syf-toast').textContent, /Nothing was deleted/);
    }
    page.session.html = signedIn;
    page.session.reading = () => page.location.searchParams.set('v', first); // autoplay during the check
    open().querySelector('button').click();
    await settle();
    assert.equal(forgets().length, 0);
    assert.deepEqual(page.visits, []);
    page.session.reading = undefined;
    page.location.searchParams.set('v', second);
    open().querySelector('button').click();
    await settle();
    const { since, ...request } = forgets()[0];
    assert.ok(Math.abs(Date.now() - since) < 60_000);
    assert.deepEqual(request, { type: 'SYF_FORGET_VIDEO', videoId: second, authUser: '2', pageId: '123' });
    assert.deepEqual(page.visits, ['https://www.youtube.com/']);
  });

  test(`${browser} feedback state survives toolbar replacement on the same video`, async () => {
    const page = runtime();
    await page.render();
    assert.equal(page.button().dataset.state, 'ready');
    page.document.getElementById('syf-bar').remove();
    await page.render();
    assert.equal(page.button().dataset.state, 'ready');
  });

  test(`${browser} navigating cannot submit previous feedback while waiting for the new lookup`, async () => {
    const pending = deferred();
    const page = runtime({ lookup: (m) => m.videoId === first ? available(m) : pending.promise });
    await page.render();
    page.location.searchParams.set('v', second);
    page.button().click(); // URL changed before the next animation frame.
    await page.render();
    page.button('hate-channel').click();
    await settle();
    assert.deepEqual(page.submissions, []);
    pending.resolve(available({ videoId: second }));
    await settle();
    page.button().click();
    await settle();
    assert.deepEqual(page.submissions, [second]);
  });

  test(`${browser} a late lookup and old player context cannot replace the current feedback`, async () => {
    const pending = deferred();
    const page = runtime({ lookup: (m) => m.videoId === first ? pending.promise : available(m) });
    await page.render();
    await page.render(second);
    page.context(second);
    await settle();
    page.context(first);
    await settle();
    pending.resolve(available({ videoId: first }));
    await settle();
    page.button().click();
    await settle();
    assert.deepEqual(page.submissions, [second]);
    assert.equal(page.messages.find((m) => m.type === 'SYF_LOG_ACTION')?.entry.videoId, second);
  });

  test(`${browser} feedback finishing after navigation is logged against the original video`, async () => {
    const pending = deferred();
    const page = runtime({ response: pending.promise });
    await page.render();
    page.context(first);
    await settle();
    page.button().click();
    await settle();
    assert.deepEqual(page.submissions, [first]);
    await page.render(second);
    page.context(second);
    pending.resolve(accepted);
    await settle();
    const entry = page.messages.find((m) => m.type === 'SYF_LOG_ACTION')?.entry;
    assert.equal(entry?.videoId, first);
    assert.equal(entry.channelId, 'UC' + first.repeat(2));
    assert.equal(entry.title, first);
    assert.deepEqual({ ...entry.owner }, owner);
    assert.equal(page.button().dataset.state, 'ready');
  });

  test(`${browser} repeated player updates cannot re-enable a pending feedback submission`, async () => {
    const pending = deferred();
    const page = runtime({ response: pending.promise });
    await page.render();
    page.button().click();
    page.context(first);
    await settle();
    assert.equal(page.button().disabled, true);
    pending.resolve(accepted);
    await settle();
    assert.equal(page.button().disabled, false);
  });

  test(`${browser} feedback without an undo token explains the limitation on click`, async () => {
    const page = runtime({ lookup: () => ({ ok: true, nahActive: { id: 'logged' } }) });
    await page.render();
    assert.equal(page.button().dataset.state, 'sent');
    page.button().click();
    await settle();
    assert.match(page.document.getElementById('syf-toast')?.textContent ?? '', /undo/i);
    assert.deepEqual(page.submissions, []);
  });

  test(`${browser} HTTP success without confirmed feedback does not log an action`, async () => {
    for (const json of [async () => ({}), async () => { throw new SyntaxError('Invalid response'); }]) {
      const page = runtime({ response: { ok: true, status: 200, json } });
      await page.render();
      page.button().click();
      await settle();
      assert.deepEqual(page.submissions, [first]);
      assert.equal(page.messages.some((m) => m.type === 'SYF_LOG_ACTION'), false);
      assert.equal(page.button().dataset.state, 'error');
    }
  });

  test(`${browser} existing buttons follow an external undo and reset`, async () => {
    let answer = { ok: true, nahActive: { id: 'logged', undoToken: 'undo' } };
    const page = runtime({ lookup: () => answer });
    await page.render();
    assert.equal(page.button().dataset.state, 'sent');
    answer = available({ videoId: first });
    page.changed({ 'syf.actionlog': { newValue: [{ id: 'logged', undone: true }] } });
    await settle();
    assert.equal(page.button().dataset.state, 'ready');
    answer = { ok: true };
    page.changed({ 'syf.feedback': { oldValue: {} } });
    page.button().click();
    await settle();
    assert.deepEqual(page.submissions, []);
    assert.equal(page.button().dataset.state, 'disabled');
  });

  test(`${browser} a late response cannot repopulate the log after reset or an account switch`, async () => {
    for (const changes of [{ 'syf.feedback': { oldValue: {} } }, { 'syf.actionlog': { newValue: [] } }]) {
      const pending = deferred();
      let answer = available({ videoId: first });
      const page = runtime({ lookup: () => answer, response: pending.promise });
      await page.render();
      page.button().click();
      await settle();
      assert.deepEqual(page.submissions, [first]);
      answer = { ok: true };
      page.changed(changes);
      pending.resolve(accepted);
      await settle();
      assert.equal(page.messages.some((m) => m.type === 'SYF_LOG_ACTION'), false);
      assert.equal(page.button().dataset.state, 'disabled');
    }
  });

  test(`${browser} log replay checks fresh account, slot, Brand page and current log state`, async () => {
    const entry = { id: 'logged', owner, actionToken: 'apply', undoToken: 'undo', undone: false };
    const message = { type: 'SYF_DO_REPLAY', id: entry.id, kind: 'undo', owner };
    for (const change of [{ accountId: 'other' }, { accountId: '' }, { authUser: '3' }, { pageId: '' }]) {
      const page = runtime({ log: [entry], live: { ...owner, ...change } });
      const rejected = await page.receive(message);
      assert.equal(rejected.error, 'account-mismatch');
      assert.equal(rejected.attemptedSubmit, false);
      assert.deepEqual(page.submissions, []);
    }
    const log = [entry];
    const page = runtime({ log });
    assert.equal((await page.receive(message)).ok, true);
    entry.undone = true;
    assert.equal((await page.receive(message)).error, 'stale-action');
    assert.equal((await page.receive({ ...message, kind: 'redo' })).ok, true);
    log.length = 0;
    assert.equal((await page.receive(message)).error, 'stale-action');
    assert.deepEqual(page.submissions, ['undo', 'apply']);
  });
}

test('settings replays once, requires confirmation and drops stale controls on an external reset', async () => {
  const { outputFiles } = await build({ entryPoints: ['src/options/options.ts'], bundle: true, write: false,
    format: 'iife', platform: 'browser', define: { __SYF_SAFARI__: 'false' }, logLevel: 'silent' });
  const { document } = parseHTML(await readFile('src/options/options.html', 'utf8'));
  const messages = [], pending = deferred();
  let changed;
  const entry = { id: 'logged', owner, type: 'notInterested', source: 'app', videoId: first, ts: 1,
    actionToken: 'apply', undoToken: 'undo', undone: false };
  let response = pending.promise;
  const chrome = {
    storage: { local: { async get() { return {}; }, async getBytesInUse() { return 0; } },
      onChanged: { addListener(fn) { changed = fn; } } },
    runtime: { async sendMessage(message) {
      messages.push(message);
      if (message.type === 'SYF_GET_LOG') return { ok: true, log: [entry] };
      if (message.type === 'SYF_RELAY_REPLAY') return response;
      if (message.type === 'SYF_MARK_UNDONE') {
        changed({ 'syf.actionlog': { newValue: [{ ...entry, undone: true }] } }, 'local');
        return { ok: true };
      }
      return { ok: false };
    } },
  };
  vm.runInNewContext(outputFiles[0].text, { document, chrome, URL, URLSearchParams });
  await settle();
  const undo = document.querySelector('[data-undo]');
  undo.click();
  undo.click();
  assert.equal(messages.filter((m) => m.type === 'SYF_RELAY_REPLAY').length, 1);
  pending.resolve({ ok: true, json: null });
  await settle();
  assert.equal(messages.some((m) => m.type === 'SYF_MARK_UNDONE'), false);
  assert.equal(document.querySelector('[data-undo]').disabled, false);
  for (const error of ['unknown-account', 'account-mismatch']) {
    response = { ok: false, error };
    document.querySelector('[data-undo]').click();
    await settle();
    assert.match(document.getElementById('logStatus').textContent, /account/i);
  }
  response = { ok: true, json: await accepted.json() };
  document.querySelector('[data-undo]').click();
  await settle();
  assert.equal(messages.find((m) => m.type === 'SYF_MARK_UNDONE')?.id, entry.id);
  assert.equal(document.querySelector('[data-redo]').disabled, false);
  document.querySelector('[data-redo]').click();
  await settle();
  assert.deepEqual({ ...messages.find(m => m.type === 'SYF_LOG_ACTION').entry.owner }, owner);
  changed({ 'syf.actionlog': { oldValue: [entry] } }, 'local');
  await settle();
  assert.equal(document.querySelector('.logbtn'), null);
});
