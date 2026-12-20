import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyDeleteResponse, deleteUrl, isConversationId } from '../../src/content/api.ts';

const ID = '6740a1b2-0000-4000-8000-000000000001';
const ORIGIN = 'https://chatgpt.com';

test('only single conversation IDs (UUIDs) are accepted', () => {
  assert.ok(isConversationId(ID));
  for (const bad of ['', 'abc', `${ID}/x`, `../${ID}`, `${ID}?all=1`, 'conversations', '*', `${ID} `]) {
    assert.ok(!isConversationId(bad), bad);
  }
});

test('the delete URL targets exactly one conversation on the given origin', () => {
  assert.equal(deleteUrl(ORIGIN, ID, { deleteFiles: false }), `${ORIGIN}/backend-api/conversation/id/${ID}`);
  assert.equal(
    deleteUrl(ORIGIN, ID, { deleteFiles: true }),
    `${ORIGIN}/backend-api/conversation/id/${ID}?delete_generated_artifacts=true&delete_uploaded_artifacts=true`,
  );
});

test('the delete URL can never be built for anything but one ID', () => {
  for (const bad of ['', '../conversations', 'all', `${ID}/../../conversations`]) {
    assert.throws(() => deleteUrl(ORIGIN, bad, { deleteFiles: false }), /not a conversation ID/, bad);
  }
});

test('response classification', () => {
  assert.deepEqual(classifyDeleteResponse(200, null, 0, null), { kind: 'deleted', alreadyGone: false });
  assert.deepEqual(classifyDeleteResponse(404, 'conversation_deleted', 0, null), { kind: 'deleted', alreadyGone: true });
  assert.equal(classifyDeleteResponse(404, 'conversation_not_found', 0, null).kind, 'failed');
  assert.equal(classifyDeleteResponse(401, null, 0, null).kind, 'reauth');
  assert.equal(classifyDeleteResponse(401, null, 1, null).kind, 'fatal');
  assert.equal(classifyDeleteResponse(403, null, 0, null).kind, 'fatal');
  assert.deepEqual(classifyDeleteResponse(429, null, 0, 3), { kind: 'retry', reason: 'rate limited', afterMs: 3000 });
  assert.equal(classifyDeleteResponse(429, null, 2, null).kind, 'fatal');
  assert.deepEqual(classifyDeleteResponse(502, null, 0, null), { kind: 'retry', reason: 'a server error (502)', afterMs: 1000 });
  assert.equal(classifyDeleteResponse(502, null, 2, null).kind, 'failed');
  assert.equal(classifyDeleteResponse(0, null, 1, null).kind, 'retry');
  assert.equal(classifyDeleteResponse(422, null, 0, null).kind, 'failed');
});
