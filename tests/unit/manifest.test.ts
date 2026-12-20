import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');
const manifest = JSON.parse(readFileSync(path.join(root, 'src/manifest.json'), 'utf8'));
const contentDir = path.join(root, 'src/content');
const sources = Object.fromEntries(
  readdirSync(contentDir)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => [name, readFileSync(path.join(contentDir, name), 'utf8')]),
);

test('manifest is MV3 and limited to chatgpt.com', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'ChatGPT Bulk Delete');
  assert.deepEqual(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://chatgpt.com/*']);
  assert.equal(manifest.content_scripts[0].all_frames, false);
});

test('manifest requests no permissions, host access, background worker or remote resources', () => {
  for (const key of ['permissions', 'optional_permissions', 'host_permissions', 'optional_host_permissions', 'background', 'externally_connectable', 'web_accessible_resources']) {
    assert.equal(manifest[key], undefined, `${key} should not be declared`);
  }
});

test('only api.ts touches the network, and only through fetch', () => {
  assert.ok(sources['api.ts'], 'api.ts exists');
  for (const [name, source] of Object.entries(sources)) {
    assert.doesNotMatch(source, /XMLHttpRequest|sendBeacon|WebSocket|EventSource|chrome\.runtime/, `${name} must not open other channels`);
    if (name !== 'api.ts') assert.doesNotMatch(source, /\bfetch\(/, `${name} must not call fetch`);
  }
});

test('api.ts only knows the session and single-conversation delete endpoints', () => {
  const api = sources['api.ts'];
  const paths = [...api.matchAll(/'(\/(?:api|backend-api)\/[^']*)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(paths, ['/api/auth/session', '/backend-api/conversation/id/']);
  // No bulk endpoint (PATCH /backend-api/conversations) and no other HTTP verbs.
  assert.doesNotMatch(api, /conversations\b|'PATCH'|'POST'|'PUT'/);
  assert.match(api, /method: 'DELETE'/);
});

test('nothing targets settings or "delete all"', () => {
  for (const [name, source] of Object.entries(sources)) {
    assert.doesNotMatch(source, /data-controls|delete-all|deleteAll/i, name);
  }
});
