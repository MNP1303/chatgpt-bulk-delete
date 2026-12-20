import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conversationIdFromHref, normalizeText, shortId } from '../../src/content/text.ts';

const ID = '6740a1b2-0000-4000-8000-000000000001';

test('conversationIdFromHref handles plain, project, GPT and absolute links', () => {
  assert.equal(conversationIdFromHref(`/c/${ID}`), ID);
  assert.equal(conversationIdFromHref(`/c/${ID}/`), ID);
  assert.equal(conversationIdFromHref(`/g/g-p-abc123-side-project/c/${ID}`), ID);
  assert.equal(conversationIdFromHref(`/g/g-xyz-my-gpt/c/${ID}`), ID);
  assert.equal(conversationIdFromHref(`https://chatgpt.com/c/${ID}?model=x#top`), ID);
});

test('conversationIdFromHref rejects non-conversation links', () => {
  for (const href of [null, undefined, '', '/', '/gpts', '/c/', '/c/abc', `/c/${ID}/share`, '/g/g-p-abc/project', 'javascript:void(0)']) {
    assert.equal(conversationIdFromHref(href), null, String(href));
  }
});

test('text helpers', () => {
  assert.equal(normalizeText('  a \n\t b  '), 'a b');
  assert.equal(shortId(ID), '…000001');
  assert.equal(shortId('abc'), 'abc');
});
