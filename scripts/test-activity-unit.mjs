// Offline review → worker → My Activity tests with synthetic HTML and no network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { build } from 'esbuild';
import { NodeFilter, parseHTML } from 'linkedom';

async function compile(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, format: 'iife',
    define: { __SYF_SAFARI__: 'false', __SYF_DEV__: 'false' }, logLevel: 'silent' });
  return result.outputFiles[0].text;
}
const [review, worker, activity] = await Promise.all([
  'src/wipe/wipe.ts', 'src/background/service-worker.ts', 'src/content/myactivity.ts',
].map(compile));
const html = await readFile('src/wipe/wipe.html', 'utf8');
const settle = () => new Promise(setImmediate);
const now = new Date(2026, 6, 1, 14, 45).getTime();
const Clock = class extends Date { static now() { return now; } };
const params = '<script>WIZ_global_data={"SNlM0e":"fixture","FdrFJe":"fixture","cfb2h":"fixture"}</script>';
const row = (id, time = '2:41 PM', date = '20260701') =>
  `<c-wiz data-token="${id}" data-date="${date}"><button aria-label="Delete activity item ${id}"></button>
    <a>14:40</a><span>${time}</span></c-wiz>`;

function harness(rows) {
  let onMessage, onActivity;
  const opens = [], posts = [], messages = [], toasts = [];
  const location = new URL('https://myactivity.google.com/product/youtube');
  const { window, document } = parseHTML(`<html><head>${params}</head><body>${rows}</body></html>`);
  const event = { addListener() {}, removeListener() {} };
  const options = { fail: null, disconnect: false };
  async function fetch(_url, request) {
    if (request.method !== 'POST') return { ok: true, text: async () => params };
    const [[[, inner]]] = JSON.parse(new URLSearchParams(request.body).get('f.req'));
    const [, [token]] = JSON.parse(inner);
    posts.push(token);
    return { ok: token !== options.fail, text: async () => '[["wrb.fr","TmdDAd","[]"]]' };
  }
  const context = { fetch, Date: Clock, URL, URLSearchParams, setTimeout: queueMicrotask,
    console: { log() {}, warn() {}, error: console.error } };
  vm.runInNewContext(activity, { ...context, document, location, NodeFilter, Node: window.Node,
    chrome: { runtime: { onMessage: { addListener(fn) { onActivity = fn; } } } } });
  const deliver = (msg) => new Promise((resolve) => onActivity(structuredClone(msg), { id: 'test' }, resolve));
  const chrome = {
    runtime: { id: 'test', getURL: (path) => `chrome-extension://test/${path}`,
      onInstalled: event, onStartup: event, onMessage: { addListener(fn) { onMessage = fn; } } },
    storage: { local: { async get() { return { 'syf.account': { id: 'old', authUser: '1', pageId: '12345' } }; } } },
    tabs: { onRemoved: event, onUpdated: event, async query() { return []; }, async remove() {},
      async create({ url }) { options.onOpen?.(opens.length); opens.push(new URL(url)); location.href = url; return { id: opens.length }; },
      async sendMessage(_id, msg) {
        if (msg.type === 'SYF_TOAST') { toasts.push([_id, msg.message]); return { ok: true }; }
        messages.push(msg);
        const result = await deliver(msg);
        if (options.disconnect && msg.type === 'SYF_MA_DELETE') throw Error('reply lost');
        return result;
      } },
    declarativeNetRequest: { async updateEnabledRulesets() {} },
  };
  vm.runInNewContext(worker, { ...context, chrome });
  function openReview(minutes = 15) {
    const { document } = parseHTML(html);
    const location = new URL(`chrome-extension://test/wipe/wipe.html?minutes=${minutes}&authuser=2`);
    const sendMessage = (msg) => new Promise((resolve) => onMessage(structuredClone(msg),
      { id: 'test', url: location.href }, (res) => resolve(structuredClone(res))));
    vm.runInNewContext(review, { ...context, document, location, chrome: { runtime: { sendMessage } } });
    return document;
  }
  const forget = (videoId, since = new Date(2026, 0, 1, 14, 41, 30).getTime()) => new Promise((resolve) => onMessage(
    { type: 'SYF_FORGET_VIDEO', videoId, since, authUser: '2', pageId: '' }, { id: 'test', tab: { id: 77 } }, resolve));
  return { document, opens, posts, messages, toasts, options, deliver, openReview, forget };
}

test('bulk deletion sends exactly the remaining reviewed items through the worker', async () => {
  const h = harness(row('one') + row('two') + row('three'));
  const page = h.openReview();
  await settle();
  assert.equal(page.querySelectorAll('.item').length, 3);
  assert.deepEqual(h.posts, []);
  page.querySelector('.item-delete[data-index="1"]').click();
  await settle();
  assert.equal(page.querySelectorAll('.item').length, 2);
  // The new helper can have different rows, including a previously deleted item.
  h.document.body.innerHTML = row('new') + row('two') + row('three');
  page.querySelector('#del').click();
  await settle();
  assert.deepEqual(h.posts, ['two', 'one', 'three']);
  assert.match(page.querySelector('.done').textContent, /Deleted 2/);
  assert.deepEqual(h.opens.map((url) => url.pathname + url.search),
    ['/product/youtube?authuser=2', '/product/youtube?authuser=2'], 'never borrow another account’s Brand route');
});

test('bulk deletion refuses missing, empty, partial or duplicate snapshots', async () => {
  const h = harness(row('one'));
  for (const tokens of [undefined, [], ['one', ''], ['one', 'one'], 'one']) {
    const result = await h.deliver({ type: 'SYF_MA_DELETE', startMs: 0, endMs: now, tokens });
    assert.equal(result.ok, false);
    assert.equal(result.deleted, 0);
  }
  assert.deepEqual(h.posts, []);
});

test('an unconfirmed deletion stops the batch and shows the confirmed count', async () => {
  const h = harness(row('one') + row('two') + row('three'));
  h.options.fail = 'two';
  const page = h.openReview();
  await settle();
  page.querySelector('#del').click();
  await settle();
  assert.deepEqual(h.posts, ['one', 'two']);
  assert.match(page.querySelector('.error').textContent, /Confirmed 1 of 3/);
});

test('a failed single-row deletion cannot be retried as part of a bulk action', async () => {
  const h = harness(row('one') + row('two'));
  h.options.fail = 'one';
  const page = h.openReview();
  await settle();
  page.querySelector('.item-delete').click();
  await settle();
  assert.deepEqual(h.posts, ['one']);
  assert.match(page.querySelector('.error').textContent, /scan again/);
  assert.equal(page.querySelector('#del'), null);
});

test('the worker never retries a bulk deletion after losing the response', async () => {
  const h = harness(row('one'));
  h.options.disconnect = true;
  const page = h.openReview();
  await settle();
  page.querySelector('#del').click();
  await settle();
  assert.deepEqual(h.posts, ['one']);
  assert.ok(page.querySelector('.error'));
});

test('scans respect calendar dates and never borrow a neighboring card’s timestamp', async () => {
  const h = harness(row('one', '오후 2:41') + row('no-time', '') +
    row('yesterday', '14:43', '2026-06-30') + row('invalid-date', '14:40', '20260631') +
    row('today', '午後2:39', '2026-07-01') + '<h3>14:33</h3>' + row('shared', ''));
  const result = await h.deliver({ type: 'SYF_MA_SCAN', startMs: now - 15 * 60000, endMs: now });
  assert.deepEqual(Array.from(result.matched, (item) => [item.token, item.timeText]),
    [['one', '오후 2:41'], ['today', '午後2:39'], ['shared', '14:33']]);
});

test('custom windows outside the 1–1440 minute range never start a scan', async () => {
  const h = harness(row('one'));
  for (const minutes of [1441, 1.5]) {
    const page = h.openReview(minutes);
    await settle();
    assert.ok(page.querySelector('.error'));
  }
  assert.equal(h.messages.length, 0);
});

const wanted = 'abcdefghijk';
const other = '01234567890';
const card = (token, ...hrefs) => `<c-wiz data-token="${token}" data-date="20260101"><button></button>
  ${hrefs.map((href) => `<a href="${href}">link</a>`).join('')}<span>2:41 PM</span></c-wiz>`;
const watch = (id) => 'https://www.youtube.com/watch?v=' + id;
async function finished(h) {
  for (let i = 0; i < 50 && !h.toasts.some(([, text]) => /^(Forgotten|Nothing|Couldn|Removed)/.test(text)); i++) await settle();
  return h.toasts.at(-1);
}

test('forgetting a video deletes every loaded entry for exactly that video, on the right account', async () => {
  const h = harness(card('first', watch(wanted), 'https://www.youtube.com/channel/UC1', watch(wanted) + '&t=5') +
    card('other', watch(other)) + card('bundle', watch(wanted), watch(other)) +
    card('search', 'https://www.youtube.com/results?search_query=' + wanted) +
    card('elsewhere', 'https://example.com/watch?v=' + wanted) + card('again', watch(wanted)));
  assert.equal((await h.forget(wanted)).ok, true);
  const [tab, text] = await finished(h);
  assert.deepEqual(h.posts, ['first', 'again']);
  assert.equal(tab, 77);
  assert.match(text, /Removed 2 entries/);
  assert.deepEqual(h.opens.map((url) => url.pathname + url.search), ['/product/youtube?authuser=2']);
});

test('forgetting retries only while Google has not listed the video, and never deletes something else', async () => {
  const late = harness(card('other', watch(other)));
  late.options.onOpen = (n) => { if (n === 1) late.document.body.innerHTML = card('late', watch(wanted)); };
  await late.forget(wanted);
  assert.match((await finished(late))[1], /Removed 1 entry/);
  assert.deepEqual(late.posts, ['late']);

  const never = harness(card('other', watch(other)));
  await never.forget(wanted);
  assert.match((await finished(never))[1], /Nothing was deleted/);
  assert.equal(never.opens.length, 3);
  assert.deepEqual(never.posts, []);

  const empty = harness('');
  await empty.forget(wanted);
  assert.match((await finished(empty))[1], /no items/);
  assert.equal(empty.opens.length, 1);
});

test('an older viewing never passes for the current one, and a submitted token is never sent twice', async () => {
  const old = card('old', watch(wanted)).replace('2:41 PM', '9:00 AM');
  const late = harness(old);
  // The deleted card is still listed when the new viewing appears.
  late.options.onOpen = (n) => { if (n === 1) late.document.body.innerHTML = old + card('new', watch(wanted)); };
  await late.forget(wanted);
  assert.match((await finished(late))[1], /^Forgotten. Removed 2 entries/);
  assert.deepEqual(late.posts, ['old', 'new']);

  const never = harness(old);
  await never.forget(wanted);
  assert.match((await finished(never))[1], /Removed 1 entry .* hasn’t listed this latest viewing/);
  assert.deepEqual(never.posts, ['old']);
  assert.equal(never.opens.length, 3);

  const failed = harness(old);
  failed.options.fail = 'new';
  failed.options.onOpen = (n) => { if (n === 1) failed.document.body.innerHTML = card('new', watch(wanted)); };
  await failed.forget(wanted);
  assert.match((await finished(failed))[1], /Couldn’t confirm/);
});

test('an unconfirmed forget is reported and never retried', async () => {
  for (const options of [{ fail: 'one' }, { disconnect: true }]) {
    const h = harness(card('one', watch(wanted)) + card('two', watch(other)));
    Object.assign(h.options, options);
    await h.forget(wanted);
    assert.match((await finished(h))[1], /Couldn’t confirm/);
    assert.deepEqual(h.posts, ['one']);
    assert.equal(h.opens.length, 1);
  }
  const h = harness(card('one', watch(wanted)));
  assert.equal((await h.forget('bad id')).ok, false);
  assert.equal(h.opens.length, 0);
});
