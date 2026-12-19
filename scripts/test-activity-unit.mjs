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
  const opens = [], posts = [], messages = [];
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
      async create({ url }) { opens.push(new URL(url)); location.href = url; return { id: opens.length }; },
      async sendMessage(_id, msg) {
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
  return { document, opens, posts, messages, options, deliver, openReview };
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
