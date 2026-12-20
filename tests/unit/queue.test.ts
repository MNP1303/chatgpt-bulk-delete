import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeletionQueue, type ChatRef, type QueueProgress, type StepResult } from '../../src/content/queue.ts';

const chats: ChatRef[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: `Chat ${id}` }));
const ok: StepResult = { ok: true };
const noSleep = async () => undefined;

test('deletes every chat in order when all succeed', async () => {
  const seen: string[] = [];
  const progress: QueueProgress[] = [];
  const report = await new DeletionQueue(chats, async (c) => (seen.push(c.id), ok), {
    sleep: noSleep,
    delayMs: 10,
    onProgress: (p) => progress.push(p),
  }).run();
  assert.deepEqual(seen, ['a', 'b', 'c', 'd']);
  assert.deepEqual(report.deleted.map((c) => c.id), ['a', 'b', 'c', 'd']);
  assert.equal(report.stopReason, 'completed');
  assert.equal(progress.at(-1)?.completed, 4);
});

test('a non-fatal failure is reported and the queue continues', async () => {
  const report = await new DeletionQueue(chats, async (c) =>
    c.id === 'b' ? { ok: false, reason: 'server said no', fatal: false } : ok,
  ).run();
  assert.deepEqual(report.deleted.map((c) => c.id), ['a', 'c', 'd']);
  assert.deepEqual(report.failed, [{ chat: chats[1], reason: 'server said no' }]);
  assert.equal(report.stopReason, 'completed');
  assert.deepEqual(report.notAttempted, []);
});

test('a fatal failure stops the queue and leaves the rest untouched', async () => {
  const seen: string[] = [];
  const report = await new DeletionQueue(chats, async (c) => {
    seen.push(c.id);
    return c.id === 'b' ? { ok: false, reason: 'menu mismatch', fatal: true } : ok;
  }).run();
  assert.deepEqual(seen, ['a', 'b']);
  assert.equal(report.stopReason, 'fatal');
  assert.equal(report.fatalReason, 'menu mismatch');
  assert.deepEqual(report.notAttempted.map((c) => c.id), ['c', 'd']);
});

test('a thrown error is treated as fatal', async () => {
  const report = await new DeletionQueue(chats, async (c) => {
    if (c.id === 'a') throw new Error('boom');
    return ok;
  }).run();
  assert.equal(report.stopReason, 'fatal');
  assert.match(report.failed[0]!.reason, /boom/);
  assert.equal(report.notAttempted.length, 3);
});

test('stop() lets the current chat finish and skips the rest', async () => {
  let queue: DeletionQueue;
  const progress: QueueProgress[] = [];
  queue = new DeletionQueue(
    chats,
    async (c) => {
      if (c.id === 'b') queue.stop();
      return ok;
    },
    { onProgress: (p) => progress.push(p) },
  );
  const report = await queue.run();
  assert.deepEqual(report.deleted.map((c) => c.id), ['a', 'b']);
  assert.deepEqual(report.notAttempted.map((c) => c.id), ['c', 'd']);
  assert.equal(report.stopReason, 'user');
  assert.ok(progress.some((p) => p.stopping));
});

test('stop() during the last chat still counts as completed', async () => {
  let queue: DeletionQueue;
  queue = new DeletionQueue(chats, async (c) => {
    if (c.id === 'd') queue.stop();
    return ok;
  });
  const report = await queue.run();
  assert.equal(report.stopReason, 'completed');
  assert.equal(report.deleted.length, 4);
});

test('duplicate IDs are only processed once', async () => {
  const seen: string[] = [];
  const dupes = [chats[0]!, { id: 'a', title: 'Same id, other title' }, chats[1]!];
  const report = await new DeletionQueue(dupes, async (c) => (seen.push(c.id), ok)).run();
  assert.deepEqual(seen, ['a', 'b']);
  assert.equal(report.total, 2);
});

test('a queue cannot run twice', async () => {
  const queue = new DeletionQueue(chats, async () => ok);
  await queue.run();
  await assert.rejects(() => queue.run());
});
