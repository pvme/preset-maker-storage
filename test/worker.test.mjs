import test from 'node:test';
import assert from 'node:assert/strict';
import { routeEmbed } from '../worker/embed-router.mjs';

const env = { GCS_EMBED_ORIGIN: 'https://storage.test/embeds/', PAGES_EMBED_ORIGIN: 'https://pages.test/preset-maker-storage/embeds/' };
const hash = 'a'.repeat(64);
const url = suffix => `https://pvme.io/preset-maker-storage/embeds/${suffix}`;
function origin(files, calls = []) {
  return async (input, options) => {
    const value = String(input); calls.push({ url: value, ...options });
    const result = files[value];
    if (result instanceof Error) throw result;
    return new Response(options.method === 'HEAD' ? null : (typeof result === 'object' ? JSON.stringify(result) : result || null), { status: result === undefined ? 404 : 200 });
  };
}

test('untouched IDs fall back to Pages; both layouts and status route through immutable releases', async () => {
  const calls = [];
  let response = await routeEmbed(new Request(url('old/4x7/')), env, origin({ 'https://pages.test/preset-maker-storage/embeds/old/4x7/': 'old preview' }, calls));
  assert.equal(await response.text(), 'old preview');
  assert.equal(calls.length, 2); assert.ok(calls.every(call => !call.url.includes('run.app')));
  for (const [suffix, file] of [['new/', 'index.html'], ['new/index.html', 'index.html'], ['new/7x4/', '7x4/index.html'], ['new/4x7/index.html', '4x7/index.html'], ['new/status.json', 'status.json']]) {
    response = await routeEmbed(new Request(url(suffix)), env, origin({
      'https://storage.test/embeds/pointers/new.json': { revision: hash, sourceOrder: 5, sourceCommit: 'a'.repeat(40), sourceRevision: 'b'.repeat(64) },
      [`https://storage.test/embeds/releases/${hash}/new/${file}`]: file === 'status.json' ? { current: true, sourceRevision: 'b'.repeat(64), revision: hash } : 'new preview',
    }));
    if (file === 'status.json') assert.equal((await response.json()).revision, hash); else assert.equal(await response.text(), 'new preview'); assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});

test('rollback serves a newer Pages preview; older, failed or malformed Pages status preserves GCP', async () => {
  for (const status of [{ current: true, sourceOrder: 6 }, { current: true, sourceOrder: 4 }, { current: false, sourceOrder: 7 }, 'bad json', new Error('Pages offline')]) {
    const response = await routeEmbed(new Request(url('preset/')), env, origin({
      'https://storage.test/embeds/pointers/preset.json': { revision: hash, sourceOrder: 5, sourceCommit: 'a'.repeat(40), sourceRevision: 'b'.repeat(64) },
      'https://pages.test/preset-maker-storage/embeds/preset/status.json': status,
      'https://pages.test/preset-maker-storage/embeds/preset/': 'pages',
      [`https://storage.test/embeds/releases/${hash}/preset/index.html`]: 'gcp',
    }));
    assert.equal(await response.text(), status.sourceOrder === 6 ? 'pages' : 'gcp');
  }
});

test('content addressed images use GCS then Pages on 404; HEAD has no body and ignores cache-busting queries', async () => {
  const calls = [], image = `images/${hash}.webp`;
  const response = await routeEmbed(new Request(url(`${image}?v=anything`), { method: 'HEAD' }), env,
    origin({ [`https://pages.test/preset-maker-storage/embeds/${image}`]: 'image' }, calls));
  assert.equal(response.status, 200); assert.equal(await response.text(), '');
  assert.match(response.headers.get('cache-control'), /immutable/); assert.ok(calls.every(call => !call.url.includes('?')));
});

test('invalid paths and methods never contact origins; malformed pointers fail safely', async () => {
  for (const suffix of ['', 'x/evil/', 'x/status.json/extra', 'images/not-a-hash.webp', 'x/%2f', '%252e%252e/']) {
    const response = await routeEmbed(new Request(url(suffix)), env, () => { throw new Error('Unexpected origin request'); });
    assert.equal(response.status, 404);
  }
  assert.equal((await routeEmbed(new Request(url('x/'), { method: 'POST' }), env)).status, 405);
  assert.equal((await routeEmbed(new Request(url('x/')), env, origin({ 'https://storage.test/embeds/pointers/x.json': { revision: '../unsafe', sequence: 1 } }))).status, 503);
});

test('direct edits and rollback use Git ancestry order, never equal embedSequence timestamps', async () => {
  const pointer = { schema: 2, revision: hash, sourceOrder: 5, sourceCommit: 'a'.repeat(40), sourceRevision: 'a'.repeat(64) };
  for (const record of [
    { current: true, sequence: 0, sourceRevision: 'old' },
    { current: true, sourceOrder: 5, sourceCommit: 'b'.repeat(40), sourceRevision: 'b'.repeat(64) },
    { current: true, sourceOrder: 6, sourceCommit: 'b'.repeat(40), sourceRevision: 'b'.repeat(64) },
  ]) {
    const response = await routeEmbed(new Request(url('test/')), env, origin({
      'https://storage.test/embeds/pointers/test.json': pointer,
      'https://pages.test/preset-maker-storage/embeds/test/status.json': record,
      'https://pages.test/preset-maker-storage/embeds/test/': 'Pages after rollback',
      [`https://storage.test/embeds/releases/test/${hash}/index.html`]: 'New direct Git edit',
    }));
    assert.equal(await response.text(), record.sourceOrder === 6 ? 'Pages after rollback' : 'New direct Git edit');
  }
});

test('GCP errors preserve working Pages HTML/images, and broken newer Pages does not hide the GCP release', async () => {
  for (const suffix of ['old/', `images/${hash}.webp`]) {
    const fetcher = async input => String(input).includes('storage.test') ? new Response('GCP unavailable', { status: 503 }) : new Response('Pages last good');
    const response = await routeEmbed(new Request(url(suffix)), env, fetcher);
    assert.equal(response.status, 200); assert.equal(await response.text(), 'Pages last good');
  }
  const response = await routeEmbed(new Request(url('test/')), env, origin({
    'https://storage.test/embeds/pointers/test.json': { schema: 2, revision: hash, sourceOrder: 1 },
    'https://pages.test/preset-maker-storage/embeds/test/status.json': { current: true, sourceOrder: 2 },
    [`https://storage.test/embeds/releases/test/${hash}/index.html`]: 'GCP last good',
  }));
  assert.equal(await response.text(), 'GCP last good');
});

test('misses and errors are never cached; a newly uploaded image is immediately reachable', async () => {
  let uploaded = false; const cached = new Map(), requests = [];
  const fetcher = async (input, options) => {
    const key = String(input); requests.push(options);
    if (cached.has(key)) return cached.get(key).clone();
    const response = key.includes('storage.test') && uploaded ? new Response('new image') : new Response(null, { status: 404 });
    const policy = options.cf.cacheTtlByStatus;
    if (response.ok && policy['200-299'] > 0) cached.set(key, response.clone());
    if (!response.ok) assert.equal(policy['300-599'], -1);
    return response;
  };
  assert.equal((await routeEmbed(new Request(url(`images/${hash}.webp`)), env, fetcher)).status, 404);
  uploaded = true;
  assert.equal(await (await routeEmbed(new Request(url(`images/${hash}.webp`)), env, fetcher)).text(), 'new image');
  assert.ok(requests.every(options => options.cf.cacheTtl === undefined));
});

test('deletion tombstones prevent stale Pages resurrection and block owned images; a newer recreation can use Pages', async () => {
  const files = {
    'https://storage.test/embeds/pointers/deleted.json': { schema: 2, deleted: true, sourceOrder: 10, sourceCommit: 'a'.repeat(40) },
    'https://pages.test/preset-maker-storage/embeds/deleted/status.json': { current: true, sourceOrder: 9 },
    'https://pages.test/preset-maker-storage/embeds/deleted/': 'Old deleted content',
  };
  for (const suffix of ['deleted/', `images/deleted/${hash}.webp`]) assert.equal((await routeEmbed(new Request(url(suffix)), env, origin(files))).status, 410);
  files['https://pages.test/preset-maker-storage/embeds/deleted/status.json'] = { current: true, sourceOrder: 11 };
  assert.equal((await routeEmbed(new Request(url('deleted/')), env, origin(files))).status, 200);
  files['https://storage.test/embeds/states/deleted.json'] = { state: 'pending', sourceOrder: 12 };
  for (const suffix of ['deleted/status.json', 'deleted/']) assert.equal((await routeEmbed(new Request(url(suffix)), env, origin(files))).status, 202);
});

test('terminal failures are visible in readiness while a previous preview stays available', async () => {
  const files = {
    'https://storage.test/embeds/pointers/test.json': { schema: 2, revision: hash, sourceOrder: 1 },
    'https://storage.test/embeds/states/test.json': { state: 'failed', sourceOrder: 3, error: 'Retry exhausted' },
    [`https://storage.test/embeds/releases/test/${hash}/index.html`]: 'Last good preview',
  };
  const status = await routeEmbed(new Request(url('test/status.json')), env, origin(files));
  assert.equal(status.status, 503); assert.equal((await status.json()).state, 'failed');
  assert.equal(await (await routeEmbed(new Request(url('test/')), env, origin(files))).text(), 'Last good preview');
  files['https://pages.test/preset-maker-storage/embeds/test/status.json'] = { current: true, sourceOrder: 2 };
  assert.equal((await routeEmbed(new Request(url('test/status.json')), env, origin(files))).status, 503);
  files['https://storage.test/embeds/states/test.json'] = { state: 'pending', sourceOrder: 3, deadlineAt: 0 };
  assert.equal((await routeEmbed(new Request(url('test/status.json')), env, origin(files))).status, 503);
});
