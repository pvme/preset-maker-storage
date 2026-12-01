import test from 'node:test';
import assert from 'node:assert/strict';
import { readPublisher } from '../utility/publisher-config.mjs';
import { publicationVersion } from '../utility/source-version.mjs';
import path from 'node:path';

test('old backend 404 remains Pages-compatible; GCP disables builds and operational errors fail closed', async () => {
  assert.equal(await readPublisher('https://config.test', async () => new Response(null, { status: 404 })), 'pages');
  assert.equal(await readPublisher('https://config.test', async () => Response.json({ publisher: 'gcp' })), 'gcp');
  assert.equal(await readPublisher('https://config.test', async () => Response.json({ publisher: 'filesystem' })), 'filesystem');
  await assert.rejects(readPublisher('https://config.test', async () => new Response(null, { status: 500 })), /unavailable/);
  await assert.rejects(readPublisher('https://config.test', async () => Response.json({ publisher: 'typo' })), /Invalid/);
});
test('Pages snapshot ordering uses commit ancestry count, including direct source edits', () => {
  const calls = [];
  const record = publicationVersion(path.resolve(import.meta.dirname, '..'), args => {
    calls.push(args); return args[0] === 'rev-parse' ? 'b'.repeat(40) : args[0] === 'rev-list' ? '17' : '';
  });
  assert.equal(record.sourceOrder, 17); assert.equal(record.sourceCommit, 'b'.repeat(40));
  assert.ok(calls.some(args => args[0] === 'merge-base' && args[1] === '--is-ancestor'));
});
