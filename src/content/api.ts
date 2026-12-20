// The only module that talks to the network. It sends exactly two kinds of
// request, both to chatgpt.com (the page's own origin), and nothing else:
//
//   GET    /api/auth/session                       read your session token
//   DELETE /backend-api/conversation/id/<uuid>     delete ONE conversation
//
// These are the same requests ChatGPT's own "Delete" button makes from your
// signed-in tab. The token stays in memory for one batch, is never stored or
// logged, and is only ever sent back to chatgpt.com. There is deliberately no
// way to build any other URL here, in particular nothing that could delete
// every chat at once.

const SESSION_PATH = '/api/auth/session';
const DELETE_PATH = '/backend-api/conversation/id/';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Session {
  token: string;
  accountId: string | null;
}

export interface DeleteFlags {
  /** Matches ChatGPT's "Also delete files uploaded or created in this chat". */
  deleteFiles: boolean;
}

/** What one DELETE attempt means for the batch. */
export type DeleteOutcome =
  | { kind: 'deleted'; alreadyGone: boolean }
  | { kind: 'retry'; reason: string; afterMs: number }
  | { kind: 'reauth' }
  | { kind: 'failed'; reason: string }
  | { kind: 'fatal'; reason: string };

export function isConversationId(id: string): boolean {
  return UUID.test(id);
}

/** The one URL this extension deletes through. Throws for anything that isn't a single conversation ID. */
export function deleteUrl(origin: string, id: string, flags: DeleteFlags): string {
  if (!isConversationId(id)) throw new Error(`Refusing to delete: "${id}" is not a conversation ID.`);
  const url = new URL(DELETE_PATH + id, origin);
  if (flags.deleteFiles) {
    url.searchParams.set('delete_generated_artifacts', 'true');
    url.searchParams.set('delete_uploaded_artifacts', 'true');
  }
  return url.toString();
}

/**
 * Classifies a DELETE response. Pure, so it can be unit-tested.
 * `attempt` counts from 0; `bodyCode` is `detail.code` from a JSON error body.
 */
export function classifyDeleteResponse(
  status: number,
  bodyCode: string | null,
  attempt: number,
  retryAfterSeconds: number | null,
): DeleteOutcome {
  if (status >= 200 && status < 300) return { kind: 'deleted', alreadyGone: false };
  if (status === 404) {
    // ChatGPT itself treats this as "already deleted".
    if (bodyCode === 'conversation_deleted') return { kind: 'deleted', alreadyGone: true };
    return { kind: 'failed', reason: "ChatGPT couldn't find this chat (404). It may belong to another account or workspace." };
  }
  if (status === 401) {
    return attempt === 0
      ? { kind: 'reauth' }
      : { kind: 'fatal', reason: 'ChatGPT says you are signed out (401). Reload chatgpt.com, sign in, and retry.' };
  }
  if (status === 403) {
    return { kind: 'fatal', reason: 'ChatGPT refused the request (403). Reload chatgpt.com (it may ask you to verify you are human), then retry.' };
  }
  if (status === 429) {
    if (attempt < 2) {
      const wait = retryAfterSeconds !== null ? Math.min(Math.max(retryAfterSeconds, 1), 60) * 1000 : 5000 * (attempt + 1);
      return { kind: 'retry', reason: 'rate limited', afterMs: wait };
    }
    return { kind: 'fatal', reason: 'ChatGPT is rate-limiting deletions (429). Wait a minute, then retry the remaining chats.' };
  }
  if (status === 0 || status === 408 || status >= 500) {
    const what = status === 0 ? 'a network error' : `a server error (${status})`;
    if (attempt < 2) return { kind: 'retry', reason: what, afterMs: 1000 * 2 ** attempt };
    return { kind: 'failed', reason: `ChatGPT returned ${what}. Try again later.` };
  }
  return { kind: 'failed', reason: `ChatGPT rejected the request (${status}).` };
}

export class ChatGptApi {
  readonly #origin: string;
  #session: Session | null = null;

  constructor(origin?: string) {
    this.#origin = origin ?? location.origin;
  }

  /** Reads the live session from the page's own session endpoint. */
  async #loadSession(): Promise<Session> {
    let res: Response;
    try {
      res = await fetch(new URL(SESSION_PATH, this.#origin), { credentials: 'include', headers: { accept: 'application/json' } });
    } catch {
      throw new FatalApiError("Couldn't reach ChatGPT to read your session. Check your connection and reload chatgpt.com.");
    }
    if (!res.ok) throw new FatalApiError(`Couldn't read your ChatGPT session (HTTP ${res.status}). Reload chatgpt.com and sign in.`);
    const data = (await res.json().catch(() => null)) as { accessToken?: unknown; account?: { id?: unknown } } | null;
    const token = typeof data?.accessToken === 'string' ? data.accessToken : '';
    if (!token) throw new FatalApiError('You don’t seem to be signed in to ChatGPT. Sign in, reload the page, and retry.');
    const accountId = typeof data?.account?.id === 'string' ? data.account.id : null;
    return { token, accountId };
  }

  async #headers(): Promise<Record<string, string>> {
    this.#session ??= await this.#loadSession();
    const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${this.#session.token}` };
    if (this.#session.accountId) headers['chatgpt-account-id'] = this.#session.accountId;
    const deviceId = /(?:^|;\s*)oai-did=([^;]+)/.exec(document.cookie)?.[1];
    if (deviceId) headers['oai-device-id'] = decodeURIComponent(deviceId);
    return headers;
  }

  /** Deletes one conversation. Resolves with the final outcome (never 'retry' or 'reauth'). */
  async deleteConversation(id: string, flags: DeleteFlags): Promise<Exclude<DeleteOutcome, { kind: 'retry' } | { kind: 'reauth' }>> {
    const url = deleteUrl(this.#origin, id, flags);
    for (let attempt = 0; attempt < 4; attempt++) {
      let status = 0;
      let code: string | null = null;
      let retryAfter: number | null = null;
      try {
        const res = await fetch(url, { method: 'DELETE', credentials: 'include', headers: await this.#headers() });
        status = res.status;
        retryAfter = Number.parseInt(res.headers.get('retry-after') ?? '', 10);
        if (Number.isNaN(retryAfter)) retryAfter = null;
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { detail?: { code?: unknown } } | null;
          code = typeof body?.detail?.code === 'string' ? body.detail.code : null;
        }
      } catch (error) {
        if (error instanceof FatalApiError) return { kind: 'fatal', reason: error.message };
        status = 0;
      }
      const outcome = classifyDeleteResponse(status, code, attempt, retryAfter);
      if (outcome.kind === 'retry') {
        await new Promise((r) => setTimeout(r, outcome.afterMs));
        continue;
      }
      if (outcome.kind === 'reauth') {
        this.#session = null; // the token may have expired: read it again once
        continue;
      }
      return outcome;
    }
    return { kind: 'failed', reason: 'ChatGPT kept failing for this chat. Try again later.' };
  }

  /** Drops the token from memory. */
  forget(): void {
    this.#session = null;
  }
}

class FatalApiError extends Error {}
