// Offline worker tests. Snapshot each asynchronous read as the browser would,
// so overlapping reads cannot accidentally share the same mutable object.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/background/service-worker.ts'], bundle: true, write: false, format: 'iife',
  define: { __SYF_SAFARI__: 'false', __SYF_DEV__: 'false' }, logLevel: 'silent',
});

function worker(initial = {}, sendMessage) {
  const data = structuredClone(initial);
  let receive, failKey, nextId = 0;
  const event = { addListener() {} };
  const chrome = {
    runtime: { id: 'test', getURL: (path) => 'chrome-extension://test/' + path,
      onInstalled: event, onStartup: event, onMessage: { addListener(fn) { receive = fn; } } },
    tabs: { onRemoved: event, sendMessage, async query(q) { return sendMessage && q.url ? [{ id: 1 }, { id: 2 }] : []; } },
    declarativeNetRequest: { async updateEnabledRulesets() {} },
    storage: { local: {
      async get(key) {
        const result = structuredClone({ [key]: data[key] });
        await new Promise(setImmediate);
        return result;
      },
      async set(values) {
        if (failKey && Object.hasOwn(values, failKey)) {
          failKey = undefined;
          throw new Error('fixture storage failure');
        }
        Object.assign(data, structuredClone(values));
      },
      async remove(keys) { for (const key of keys) delete data[key]; },
    } },
  };
  vm.runInNewContext(outputFiles[0].text, {
    chrome, console: { log() {}, error() {} }, crypto: { randomUUID: () => String(++nextId) },
    setTimeout() { return 1; }, clearTimeout() {},
  });
  return {
    data,
    failNextWrite(key) { failKey = key; },
    send(type, fields = {}) {
      return new Promise((resolve) => {
        const pending = receive({ type, ...fields }, { id: 'test' }, (reply) => resolve(structuredClone(reply)));
        if (!pending) resolve(undefined);
      });
    },
  };
}

const videoId = 'abcdefghijk';
const capture = { items: [{ videoId, notInterestedToken: 'fixture' }] };
const action = { entry: { videoId, type: 'notInterested', source: 'app' } };

test('Log replay rejects legacy and stale actions, and moves on only after explicit pre-submit mismatch', async () => {
  const owner = { accountId: 'fixture', authUser: '2', pageId: '123' };
  const entry = { id: 'logged', owner, undone: false, undoToken: 'undo' };
  const initial = { 'syf.actionlog': [entry, { ...entry, id: 'legacy', owner: undefined }] };
  const request = { id: entry.id, kind: 'undo' };
  const attempts = [];
  let firstReply;
  const { send } = worker(initial, async (tab, msg) => {
    attempts.push([tab, structuredClone(msg)]);
    return tab === 1 ? firstReply() : { ok: true };
  });
  const replay = (fields = request) => send('SYF_RELAY_REPLAY', fields);
  assert.equal((await replay({ ...request, id: 'legacy' })).error, 'unknown-account');
  assert.equal((await replay({ ...request, kind: 'redo' })).error, 'stale-action');
  assert.equal((await replay({ token: 'undo' })).error, 'stale-action');
  assert.equal(attempts.length, 0);
  firstReply = () => ({ ok: false, error: 'account-mismatch', attemptedSubmit: false });
  assert.equal((await replay()).ok, true);
  assert.deepEqual(attempts.map(([tab]) => tab), [1, 2]);
  assert.deepEqual(attempts[1][1], { type: 'SYF_DO_REPLAY', ...request, owner });
  attempts.length = 0;
  firstReply = () => { throw Error('Could not establish connection. Receiving end does not exist.'); };
  assert.equal((await replay()).ok, true, 'a sleeping tab cannot block one that is awake');
  assert.deepEqual(attempts.map(([tab]) => tab), [1, 2]);
  for (firstReply of [() => undefined, () => { throw Error('lost reply'); },
    () => ({ ok: false, error: 'timeout' }), () => ({ ok: false, error: 'account-mismatch' })]) {
    attempts.length = 0;
    assert.equal((await replay()).ok, false);
    assert.deepEqual(attempts.map(([tab]) => tab), [1]);
  }
});

test('A cold lookup waits for the preceding capture and keeps the captured entry', async () => {
  const { send } = worker();
  const [saved, lookup] = await Promise.all([send('SYF_CAPTURE', capture), send('SYF_LOOKUP', { videoId })]);
  assert.equal(saved.ok, true);
  assert.equal(lookup.nahToken, 'fixture');
  assert.equal((await send('SYF_STATS')).stats.videosTracked, 1);
});

test('An immediate lookup after an account switch cannot use the previous account’s feedback or log', async () => {
  const { send } = worker({ 'syf.account': { id: 'first' } });
  await send('SYF_CAPTURE', capture);
  const logged = await send('SYF_LOG_ACTION', action);
  const before = await send('SYF_LOOKUP', { videoId });
  assert.equal(before.nahToken, 'fixture');
  assert.equal(before.nahActive.id, logged.id);
  const [switched, lookup] = await Promise.all([
    send('SYF_ACCOUNT', { accountId: 'second' }), send('SYF_LOOKUP', { videoId }),
  ]);
  assert.equal(switched.ok, true);
  assert.equal(lookup.videoKnown, false);
  assert.equal(lookup.nahToken, undefined);
  assert.equal(lookup.nahActive, undefined);
  assert.deepEqual((await send('SYF_GET_LOG')).log, []);
});

test('Failed log and undo writes report failure, leave memory intact and allow the next write', async () => {
  const { send, failNextWrite } = worker();
  failNextWrite('syf.actionlog');
  assert.equal((await send('SYF_LOG_ACTION', action)).ok, false);
  assert.deepEqual((await send('SYF_GET_LOG')).log, []);
  const { id } = await send('SYF_LOG_ACTION', action);
  assert.ok(id);
  failNextWrite('syf.actionlog');
  assert.equal((await send('SYF_MARK_UNDONE', { id })).ok, false);
  assert.equal((await send('SYF_LOOKUP', { videoId })).nahActive.id, id);
  assert.equal((await send('SYF_MARK_UNDONE', { id })).ok, true);
  assert.equal((await send('SYF_GET_LOG')).log[0].undone, true);
});

const position = (n, account = 'first', index = 2) => ({ account, listId: 'PL' + n, videoId, index });
const toggle = (rememberPlaylists) => ({ patch: { rememberPlaylists } });

test('Concurrent playlist saves keep the 200 most recent account/list pairs and refresh repeats', async () => {
  const initial = Array.from({ length: 200 }, (_, i) => position(i));
  const { data, send } = worker({ 'syf.playlists': initial });
  const changes = [position(199, 'first', 8), position(199, 'second'), position(200)];
  const replies = await Promise.all(changes.map((p) => send('SYF_SAVE_PLAYLIST', { position: p })));
  assert.ok(replies.every((result) => result.ok));
  assert.deepEqual(data['syf.playlists'], [...changes.reverse(), ...initial.slice(0, 197)]);
});

test('Rejected settings and playlist writes leave the worker ready for a later save', async () => {
  const { data, send, failNextWrite } = worker();
  failNextWrite('syf.settings');
  assert.equal((await send('SYF_PATCH_SETTINGS', toggle(false))).ok, false);
  failNextWrite('syf.playlists');
  assert.equal((await send('SYF_SAVE_PLAYLIST', { position: position(1) })).ok, false);
  assert.equal((await send('SYF_SAVE_PLAYLIST', { position: position(2) })).ok, true);
  assert.deepEqual(data['syf.playlists'], [position(2)]);
});

test('Playlist memory respects a queued toggle, clears independently and resets to enabled', async () => {
  const { data, send } = worker();
  const save = (n) => send('SYF_SAVE_PLAYLIST', { position: position(n) });
  await save(1);
  await Promise.all([send('SYF_PATCH_SETTINGS', toggle(false)), save(2)]);
  assert.deepEqual(data['syf.playlists'], [position(1)]);
  await send('SYF_CLEAR_PLAYLISTS');
  assert.equal(data['syf.playlists'], undefined);
  assert.equal(data['syf.settings'].rememberPlaylists, false);
  await Promise.all([send('SYF_PATCH_SETTINGS', toggle(true)), save(3)]);
  assert.deepEqual(data['syf.playlists'], [position(3)]);
  await send('SYF_PATCH_SETTINGS', toggle(false));
  await send('SYF_RESET');
  assert.equal(data['syf.playlists'], undefined);
  assert.equal(data['syf.settings'], undefined);
  await save(4);
  assert.deepEqual(data['syf.playlists'], [position(4)]);
});

const key = (n, account = 'first') => ({ account, listId: 'PL' + n });
const direction = 'SYF_SET_PLAYLIST_REVERSE';
const reversed = 'syf.reversedPlaylists';

test('Reverse preferences are independent of playback memory and clearing positions, but reset removes them', async () => {
  const { data, send } = worker({ 'syf.playlists': [position(1)], 'syf.settings': { rememberPlaylists: false } });
  assert.deepEqual(await send(direction, { ...key(1), reverse: true }), { ok: true });
  assert.deepEqual(data['syf.playlists'], [position(1)]);
  await send('SYF_CLEAR_PLAYLISTS');
  assert.deepEqual(data[reversed], [key(1)]);
  await send('SYF_RESET');
  assert.equal(data[reversed], undefined);
});

test('Concurrent direction changes keep at most 200 unique account/list pairs and remove only the requested pair', async () => {
  const initial = Array.from({ length: 200 }, (_, i) => key(i));
  const { data, send } = worker({ [reversed]: initial });
  const first = key(199), second = key(199, 'second');
  const results = await Promise.all([first, second, first, key(200)].map(p => send(direction, { ...p, reverse: true })));
  assert.ok(results.every(r => r.ok));
  assert.deepEqual(data[reversed], [key(200), first, second, ...initial.slice(0, 197)]);
  await send(direction, { ...first, reverse: false });
  assert.deepEqual(data[reversed], [key(200), second, ...initial.slice(0, 197)]);
});

test('Direction changes validate identifiers, discard unrelated fields and recover from a failed write', async () => {
  const { data, send, failNextWrite } = worker({ [reversed]: [null, {}, key(1, ''), position(2)] });
  const request = { ...key(3), reverse: true };
  for (const invalid of [{ account: '' }, { account: 'a'.repeat(257) }, { listId: 'RDmix' }, { reverse: 'false' }]) {
    assert.equal((await send(direction, { ...request, ...invalid })).ok, false);
  }
  failNextWrite(reversed);
  assert.equal((await send(direction, request)).ok, false);
  assert.equal((await send(direction, { ...request, videoId })).ok, true);
  assert.deepEqual(data[reversed], [key(3), key(2)]);
});
