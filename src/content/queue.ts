// Sequential deletion queue. Pure logic: the actual DOM work is injected as
// `deleteOne`, which keeps this module testable without a browser.

export interface ChatRef {
  /** ChatGPT conversation ID (the `/c/<id>` part of the URL). */
  id: string;
  /** Title as last seen in the sidebar (titles are not unique). */
  title: string;
}

export type StepResult =
  | { ok: true }
  | {
      ok: false;
      reason: string;
      /** Fatal = the interface changed or the target was ambiguous; stop the whole queue. */
      fatal: boolean;
    };

export interface FailedChat {
  chat: ChatRef;
  reason: string;
}

export interface QueueProgress {
  total: number;
  /** Number of chats processed so far (deleted + failed). */
  completed: number;
  /** Chat currently being deleted, or null when idle/finished. */
  current: ChatRef | null;
  deleted: number;
  failed: number;
  stopping: boolean;
}

export type StopReason = 'completed' | 'user' | 'fatal';

export interface QueueReport {
  total: number;
  deleted: ChatRef[];
  failed: FailedChat[];
  notAttempted: ChatRef[];
  stopReason: StopReason;
  fatalReason?: string;
}

export interface QueueOptions {
  /** Pause between chats, in ms. */
  delayMs?: number;
  onProgress?: (progress: QueueProgress) => void;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class DeletionQueue {
  readonly #items: ChatRef[];
  readonly #deleteOne: (chat: ChatRef) => Promise<StepResult>;
  readonly #options: QueueOptions;
  #stopRequested = false;
  #started = false;
  #progress: QueueProgress;

  constructor(items: readonly ChatRef[], deleteOne: (chat: ChatRef) => Promise<StepResult>, options: QueueOptions = {}) {
    const seen = new Set<string>();
    this.#items = items.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
    this.#deleteOne = deleteOne;
    this.#options = options;
    this.#progress = {
      total: this.#items.length,
      completed: 0,
      current: null,
      deleted: 0,
      failed: 0,
      stopping: false,
    };
  }

  get items(): readonly ChatRef[] {
    return this.#items;
  }

  /** Lets the current chat finish, then skips everything after it. */
  stop(): void {
    if (this.#stopRequested) return;
    this.#stopRequested = true;
    this.#emit({ stopping: true });
  }

  async run(): Promise<QueueReport> {
    if (this.#started) throw new Error('A DeletionQueue can only run once.');
    this.#started = true;

    const sleep = this.#options.sleep ?? defaultSleep;
    const deleted: ChatRef[] = [];
    const failed: FailedChat[] = [];
    let notAttempted: ChatRef[] = [];
    let stopReason: StopReason = 'completed';
    let fatalReason: string | undefined;

    for (let i = 0; i < this.#items.length; i++) {
      if (this.#stopRequested) {
        notAttempted = this.#items.slice(i);
        stopReason = 'user';
        break;
      }
      const chat = this.#items[i]!;
      this.#emit({ current: chat });

      let result: StepResult;
      try {
        result = await this.#deleteOne(chat);
      } catch (error) {
        result = { ok: false, reason: `Unexpected error: ${errorMessage(error)}`, fatal: true };
      }

      if (result.ok) deleted.push(chat);
      else failed.push({ chat, reason: result.reason });
      this.#emit({ completed: i + 1, deleted: deleted.length, failed: failed.length, current: null });

      if (!result.ok && result.fatal) {
        stopReason = 'fatal';
        fatalReason = result.reason;
        notAttempted = this.#items.slice(i + 1);
        break;
      }

      const delay = this.#options.delayMs ?? 0;
      if (delay > 0 && i < this.#items.length - 1 && !this.#stopRequested) await sleep(delay);
    }

    // If Stop was pressed during the last chat nothing was skipped, so the
    // run still counts as completed.
    return {
      total: this.#items.length,
      deleted,
      failed,
      notAttempted,
      stopReason,
      ...(fatalReason !== undefined ? { fatalReason } : {}),
    };
  }

  #emit(patch: Partial<QueueProgress>): void {
    this.#progress = { ...this.#progress, ...patch };
    this.#options.onProgress?.({ ...this.#progress });
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
