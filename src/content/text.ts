// Pure helpers (no DOM) so they can be unit-tested in Node.

/**
 * Extracts a ChatGPT conversation ID from a sidebar link.
 * Handles `/c/<id>`, project chats (`/g/g-p-…/c/<id>`), custom-GPT chats and
 * absolute URLs. Returns null for anything that is not a single conversation.
 */
export function conversationIdFromHref(href: string | null | undefined): string | null {
  if (!href) return null;
  let path: string;
  try {
    path = new URL(href, 'https://chatgpt.com').pathname;
  } catch {
    return null;
  }
  const match = /\/c\/([A-Za-z0-9][A-Za-z0-9_-]{5,})\/?$/.exec(path);
  return match?.[1] ?? null;
}

/** Collapses runs of whitespace and trims. */
export function normalizeText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

/** Short, human-readable suffix used to tell apart chats with the same title. */
export function shortId(id: string): string {
  return id.length <= 8 ? id : `…${id.slice(-6)}`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
