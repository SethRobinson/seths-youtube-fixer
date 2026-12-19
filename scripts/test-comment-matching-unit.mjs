// Offline matching and search-page regression tests; no browser or network access.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';

async function compile(entry, safari = false, format = 'iife') {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, format,
    platform: 'browser', target: safari ? 'safari18' : 'chrome120',
    define: { __SYF_SAFARI__: String(safari), __SYF_DEV__: 'false' }, logLevel: 'silent' });
  return result.outputFiles[0].text;
}
const { createCommentMatcher } = await import(`data:text/javascript;base64,${Buffer.from(
  await compile('src/comments/matching.ts', false, 'esm')).toString('base64')}`);

test('whole words accepts punctuation, whitespace and text edges without matching inside words', () => {
  const matcher = createCommentMatcher('ai', true);
  for (const text of ['AI', 'ai is here', 'use AI', ' AI ', '(AI)', 'AI,AI', 'AI-powered', "AI's", 'AI\nnews', '😀AI😀', 'AI\u00a0news']) {
    assert.ok(matcher.test(text), text);
  }
  for (const text of ['gain', 'said', 'chair', 'OpenAI', 'AI2', '2AI', '_AI', 'AI_', 'éAI', 'AIé', 'AI\u0301', '𐐀AI', 'AI\u200dword', '']) {
    assert.equal(matcher.test(text), false, text);
  }
});

test('substring mode remains the default and regex characters are literal', () => {
  assert.ok(createCommentMatcher('AI').test('gain'));
  for (const wholeWords of [false, true]) {
    for (const term of ['C++', '[ai]', 'a.b', '(AI)', 'a*b?', '$5', '\\bAI\\b']) {
      assert.ok(createCommentMatcher(term, wholeWords).test(`Here: ${term}!`), term);
      assert.equal(createCommentMatcher(term, wholeWords).test('just AI, axb and 5'), false, term);
    }
    assert.equal(createCommentMatcher('', wholeWords).test('anything'), false);
    assert.deepEqual([...createCommentMatcher('', wholeWords).ranges('anything')], []);
  }
});

test('phrases and non-ASCII words use boundaries at the outside of the complete query', () => {
  const phrase = createCommentMatcher('"machine learning"', true);
  assert.ok(phrase.test('(Machine Learning)'));
  assert.equal(phrase.test('machine learnings'), false);
  const accented = createCommentMatcher('café', true);
  assert.ok(accented.test('CAFÉ!'));
  assert.equal(accented.test('caféteria'), false);
});

test('ranges retain original offsets and repeated matches do not leak regex state', () => {
  const text = 'İ😀 gain AI,ai AI\u0301 éai _AI AI2 <AI>';
  const matcher = createCommentMatcher('ai', true);
  const expected = [
    { start: text.indexOf('AI,'), end: text.indexOf('AI,') + 2 },
    { start: text.indexOf(',ai') + 1, end: text.indexOf(',ai') + 3 },
    { start: text.indexOf('<AI>') + 1, end: text.indexOf('<AI>') + 3 },
  ];
  for (let i = 0; i < 3; i++) {
    assert.ok(matcher.test(text));
    assert.deepEqual([...matcher.ranges(text)], expected);
    assert.equal(matcher.test('gain'), false);
  }
});

test('all required words can appear in either order and excluded words reject the comment', () => {
  const matcher = createCommentMatcher('AI jobs -crypto -spam', true);
  for (const text of ['AI brings new jobs.', 'Jobs might change because of ai.', 'AI jobs and cryptography']) {
    assert.ok(matcher.test(text), text);
  }
  for (const text of ['AI alone', 'jobs alone', 'paid jobs', 'AI jobs crypto', 'spam about AI jobs']) {
    assert.equal(matcher.test(text), false, text);
  }
  assert.equal(createCommentMatcher('AI jobs -crypto').test('AI jobs and cryptography'), false, 'whole-word mode also applies to exclusions');
});

test('quoted phrases stay together and can be excluded; ordinary hyphens and apostrophes stay literal', () => {
  const matcher = createCommentMatcher('"machine learning" jobs -"stock market"', true);
  assert.ok(matcher.test('Jobs using machine learning'));
  assert.equal(matcher.test('jobs learning a machine'), false);
  assert.equal(matcher.test('machine learning jobs in the stock market'), false);
  assert.ok(createCommentMatcher("AI-powered jobs aren't", true).test("These jobs aren't all AI-powered."));
  assert.ok(createCommentMatcher('"-crypto"').test('use -crypto to exclude'));
  assert.ok(createCommentMatcher(String.raw`\"AI\"`).test('say "AI"'));
});

test('exclusion-only searches work and highlights merge overlapping required terms', () => {
  const negative = createCommentMatcher('-crypto', true);
  assert.ok(negative.test('AI jobs'));
  assert.equal(negative.test('crypto'), false);
  assert.deepEqual([...negative.ranges('AI jobs')], []);
  const query = createCommentMatcher('AI "AI tools" AI -crypto', true);
  const text = 'AI tools help. AI tools.';
  assert.deepEqual([...query.ranges(text)], [{ start: 0, end: 8 }, { start: 15, end: 23 }]);
});

test('unfinished or empty quotes show a useful query error', () => {
  for (const query of ['"unfinished', 'AI -"unfinished']) {
    assert.throws(() => createCommentMatcher(query), /Close the double quote/);
  }
  for (const query of ['""', '-"   "']) {
    assert.throws(() => createCommentMatcher(query), /Enter a word or phrase/);
  }
});

const html = await readFile('src/comments/search.html', 'utf8');
const compiled = await Promise.all([false, true].map((safari) => compile('src/comments/search.ts', safari)));
const settle = () => new Promise(setImmediate);
const comment = (id, text, isReply = false) => ({ id, text, isReply, author: 'Viewer',
  publishedAt: '2026-11-06T00:00:00Z', likeCount: 0 });
const thread = (id, text, replies = []) => ({ top: comment(id, text), replies, totalReplyCount: replies.length });
const threads = [
  thread('gain', 'gain'),
  thread('mixed', 'AI, and gain'),
  thread('said', 'said', [comment('reply', 'ai-powered (AI)', true)]),
  thread('escaped', '<script>AI</script> & "ai" gain'),
];
async function searchRuntime(safari, settings = {}, pages = [{ ok: true, threads }]) {
  const { document, window } = parseHTML(html);
  const messages = [];
  const chrome = {
    storage: { local: { async get() { return { 'syf.settings': structuredClone(settings) }; } } },
    runtime: { async sendMessage(message) {
      messages.push(message);
      if (message.type === 'SYF_COMMENTS_PAGE' || message.type === 'SYF_COMMENT_REPLIES') {
        assert.ok(pages.length, 'Unexpected API request');
        const page = pages.shift();
        if (page instanceof Error) throw page;
        return structuredClone(await page);
      }
      if (message.type === 'SYF_PATCH_SETTINGS') Object.assign(settings, message.patch);
      return { ok: true, used: 1, limit: 10000 };
    } },
  };
  vm.runInNewContext(compiled[Number(safari)], { document, window: { addEventListener() {} },
    chrome, URLSearchParams, location: { search: '?v=abcdefghijk' }, console });
  await settle();
  const query = document.querySelector('#cs-q');
  const wholeWords = document.querySelector('#cs-whole-words');
  return {
    document, query, wholeWords, settings, messages,
    calls: () => messages.filter((m) => m.type === 'SYF_COMMENTS_PAGE' || m.type === 'SYF_COMMENT_REPLIES').length,
    status: () => document.querySelector('#cs-status').textContent,
    async more() { document.querySelector('#cs-more').click(); await settle(); },
    texts: () => [...document.querySelectorAll('.cs-text')].map((node) => node.textContent),
    async search(text = query.value) { query.value = text; document.querySelector('#cs-go').click(); await settle(); },
    changeWholeWords(value) { wholeWords.checked = value; wholeWords.dispatchEvent(new window.Event('change')); },
  };
}

for (const safari of [false, true]) {
  test(`${safari ? 'Safari' : 'Chromium'} search remembers whole words and re-filters cached comments and replies without API calls`, async () => {
    const runtime = await searchRuntime(safari);
    await runtime.search(' ai ');
    assert.equal(runtime.texts().length, 5, 'substring search still trims surrounding spaces');
    runtime.changeWholeWords(true);
    await runtime.search();
    assert.equal(runtime.settings.commentSearchWholeWords, true);
    assert.equal(runtime.calls(), 1);
    assert.deepEqual(runtime.texts(), ['AI, and gain', 'ai-powered (AI)', '<script>AI</script> & "ai" gain']);
    assert.deepEqual([...runtime.document.querySelectorAll('mark')].map((node) => node.textContent), ['AI', 'ai', 'AI', 'AI', 'ai']);
    assert.equal(runtime.document.querySelector('.cs-text script'), null, 'comment HTML remains escaped');
    assert.match(runtime.document.querySelector('#cs-status').textContent, /reused cached comments · 0 new API calls/);

    const reopened = await searchRuntime(safari, runtime.settings);
    assert.equal(reopened.wholeWords.checked, true);
    await reopened.search('AI');
    assert.equal(reopened.texts().length, 3);
    reopened.changeWholeWords(false);
    await reopened.search();
    assert.equal(reopened.texts().length, 5);
    assert.equal(reopened.calls(), 1);
    assert.equal(reopened.settings.commentSearchWholeWords, false);
  });
}

for (const safari of [false, true]) {
  test(`${safari ? 'Safari' : 'Chromium'} advanced queries filter each comment separately and reuse the cache`, async () => {
    const runtime = await searchRuntime(safari, { commentSearchWholeWords: true }, [{ ok: true, threads: [
      thread('reverse', 'Jobs created with AI.'),
      thread('excluded', 'AI jobs crypto'),
      thread('partial', 'paid jobs'),
      thread('split', 'AI', [comment('split-reply', 'jobs', true)]),
      thread('top', 'AI jobs', [comment('excluded-reply', 'crypto', true)]),
      thread('reply-parent', 'Other discussion', [comment('good-reply', 'Jobs & AI', true)]),
      thread('phrase', 'Jobs using artificial intelligence'),
    ] }]);
    await runtime.search('AI jobs -crypto');
    assert.deepEqual(runtime.texts(), ['Jobs created with AI.', 'AI jobs', 'Jobs & AI']);
    assert.deepEqual([...runtime.document.querySelectorAll('mark')].map((node) => node.textContent), ['Jobs', 'AI', 'AI', 'jobs', 'Jobs', 'AI']);
    await runtime.search('"artificial intelligence" jobs -crypto');
    assert.deepEqual(runtime.texts(), ['Jobs using artificial intelligence']);
    assert.equal(runtime.calls(), 1);
    await runtime.search('"unfinished');
    assert.equal(runtime.calls(), 1, 'invalid queries do not fetch comments');
    assert.match(runtime.document.querySelector('#cs-status').textContent, /Close the double quote/);
    assert.deepEqual(runtime.texts(), ['Jobs using artificial intelligence'], 'invalid queries retain the previous results');
  });
}

test('Load more keeps whole-word matching after a cached search with no results', async () => {
  const runtime = await searchRuntime(false, { commentScanCap: 1000 }, [
    { ok: true, threads: Array.from({ length: 1000 }, (_, i) => thread(`gain-${i}`, 'gain')), nextPageToken: 'page-2' },
    { ok: true, threads: [thread('new-match', '(AI) gain')] },
  ]);
  await runtime.search('unmatched');
  assert.equal(runtime.calls(), 1);
  runtime.changeWholeWords(true);
  await runtime.search('ai');
  assert.equal(runtime.texts().length, 0);
  runtime.document.querySelector('#cs-more').click();
  await settle();
  assert.equal(runtime.calls(), 2);
  assert.deepEqual(runtime.texts(), ['(AI) gain']);
  assert.deepEqual([...runtime.document.querySelectorAll('mark')].map((node) => node.textContent), ['AI']);
  assert.equal(runtime.document.querySelector('.cs-empty'), null, 'stale no-match notice is removed when more results arrive');
});

test('Stop while the last page is arriving preserves all its threads for Load more', async () => {
  let deliver;
  const runtime = await searchRuntime(false, {}, [new Promise((resolve) => { deliver = resolve; })]);
  await runtime.search('garden');
  runtime.document.querySelector('#cs-stop').click();
  deliver({ ok: true, threads: [thread('t', 'garden')] });
  await settle();
  assert.match(runtime.status(), /Stopped/);
  await runtime.more();
  assert.match(runtime.status(), /Done/);
  assert.deepEqual(runtime.texts(), ['garden']);
  assert.equal(runtime.calls(), 1);
});

const deepThread = {
  ...thread('parent', 'garden', [comment('preview', 'garden preview', true)]),
  totalReplyCount: 3, hasMoreReplies: true,
};
const deepPage = { ok: true, threads: [deepThread, thread('other', 'garden again')] };
const firstReplies = { ok: true, replies: [...deepThread.replies, comment('extra', 'garden extra', true)], nextPageToken: 'rest' };
const lastReplies = { ok: true, replies: [comment('last', 'garden last', true)] };

test('Stop inside a reply thread and change query without skipping replies or later parents', async () => {
  let deliver;
  const runtime = await searchRuntime(true, { commentSearchReplies: true }, [
    deepPage, new Promise((resolve) => { deliver = resolve; }), lastReplies,
  ]);
  await runtime.search('preview');
  assert.equal(runtime.calls(), 2);
  runtime.document.querySelector('#cs-stop').click();
  deliver(firstReplies);
  await settle();
  assert.match(runtime.status(), /Stopped/);
  await runtime.search('garden');
  assert.equal(runtime.calls(), 2);
  await runtime.more();
  assert.match(runtime.status(), /Done.*5 scanned/);
  assert.deepEqual(runtime.texts(), ['garden', 'garden preview', 'garden extra', 'garden last', 'garden again']);
  assert.deepEqual(runtime.messages.filter((m) => m.type === 'SYF_COMMENT_REPLIES').map((m) => m.pageToken), [undefined, 'rest']);
});

test('Failed first page is not cached, and a failed reply page retries in place', async () => {
  const runtime = await searchRuntime(false, { commentSearchReplies: true }, [
    { ok: false, error: 'Network error' }, deepPage, firstReplies, { ok: false, error: 'Rate limit' }, lastReplies,
  ]);
  await runtime.search('garden');
  assert.match(runtime.status(), /Network error/);
  await runtime.search();
  assert.match(runtime.status(), /Rate limit.*Retry/);
  assert.deepEqual(runtime.texts(), ['garden', 'garden preview', 'garden extra']);
  await runtime.more();
  assert.match(runtime.status(), /Done.*5 scanned/);
  assert.deepEqual(runtime.texts(), ['garden', 'garden preview', 'garden extra', 'garden last', 'garden again']);
  assert.deepEqual(runtime.messages.filter((m) => m.type === 'SYF_COMMENT_REPLIES').map((m) => m.pageToken), [undefined, 'rest', 'rest']);
  await runtime.search('last');
  assert.deepEqual(runtime.texts(), ['garden last']);
  assert.equal(runtime.calls(), 5);
});

test('A dropped extension message restores search controls and lets the user retry', async () => {
  const runtime = await searchRuntime(false, {}, [new Error('Disconnected'), { ok: true, threads: [thread('t', 'garden')] }]);
  await runtime.search('garden');
  assert.ok(runtime.document.querySelector('#cs-status .cs-err'));
  assert.notEqual(runtime.document.querySelector('#cs-go').style.display, 'none');
  await runtime.search();
  assert.deepEqual(runtime.texts(), ['garden']);
});

test('The cap pauses inside a thread and Load more gets a fresh allowance across pages', async () => {
  const runtime = await searchRuntime(false, { commentSearchReplies: true, commentScanCap: 1000 }, [
    { ok: true, threads: [{ ...deepThread, totalReplyCount: 1001 }], nextPageToken: 'second' },
    ...Array.from({ length: 10 }, (_, i) => ({
      ok: true,
      replies: Array.from({ length: 100 }, (_, j) => comment(`${i}-${j}`, i === 9 && j >= 98 ? 'garden late' : 'roses', true)),
      nextPageToken: i < 9 ? String(i + 1) : undefined,
    })),
    { ok: true, threads: [thread('next', 'garden next')], nextPageToken: 'third' },
    { ok: true, threads: [thread('end', 'garden end')] },
  ]);
  await runtime.search('garden');
  assert.match(runtime.status(), /Paused.*1,?000 scanned/);
  assert.deepEqual(runtime.texts(), ['garden', 'garden preview']);
  assert.equal(runtime.calls(), 11);
  await runtime.more();
  assert.match(runtime.status(), /Done.*1,?004 scanned/);
  assert.deepEqual(runtime.texts(), ['garden', 'garden preview', 'garden late', 'garden late', 'garden next', 'garden end']);
  assert.equal(runtime.calls(), 13);
});
