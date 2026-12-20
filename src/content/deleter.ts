// Deletes one selected conversation by its ID, with the same request
// ChatGPT's own "Delete" button sends. Turns the API's answer into a queue
// step: deleted, failed (this chat only), or fatal (stop the whole batch).

import { isConversationId, type ChatGptApi, type DeleteFlags } from './api.ts';
import type { ChatRef, StepResult } from './queue.ts';

export async function deleteConversation(api: ChatGptApi, chat: ChatRef, flags: DeleteFlags): Promise<StepResult> {
  // IDs come from the sidebar's /c/<id> links; anything else is never sent.
  if (!isConversationId(chat.id)) {
    return { ok: false, reason: `“${chat.title || 'Untitled chat'}” has an ID ChatGPT doesn't use for chats, so it was skipped.`, fatal: false };
  }
  try {
    const outcome = await api.deleteConversation(chat.id, flags);
    switch (outcome.kind) {
      case 'deleted':
        return { ok: true };
      case 'failed':
        return { ok: false, reason: outcome.reason, fatal: false };
      case 'fatal':
        return { ok: false, reason: outcome.reason, fatal: true };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `Unexpected error: ${message}`, fatal: true };
  }
}
