// Review dialog (modal) and progress/report panel (non-modal).

import { h, ICONS, icon, OWN_ATTR, uniqueId } from './dom.ts';
import type { ChatRef, QueueProgress, QueueReport } from './queue.ts';
import { plural, shortId } from './text.ts';

function chatTitle(chat: ChatRef): string {
  return chat.title || 'Untitled chat';
}

/** Keeps ChatGPT's page-level shortcuts from reacting to keys typed in our UI. */
function isolateKeys(el: HTMLElement): void {
  el.addEventListener('keydown', (event) => event.stopPropagation());
}

// ---------------------------------------------------------------------------
// Review dialog

export interface ReviewHandlers {
  onRemove: (id: string) => void;
  onConfirm: (chats: ChatRef[], options: { deleteFiles: boolean }) => void;
  onCancel: () => void;
}

export function openReviewDialog(initial: readonly ChatRef[], handlers: ReviewHandlers): HTMLDialogElement {
  let chats = [...initial];

  const titleCounts = new Map<string, number>();
  for (const c of chats) titleCounts.set(chatTitle(c), (titleCounts.get(chatTitle(c)) ?? 0) + 1);

  const headingId = uniqueId('cgbd-review-title');
  const descId = uniqueId('cgbd-review-desc');
  const ackId = uniqueId('cgbd-review-ack');

  const heading = h('h2', { id: headingId, class: 'cgbd-dialog-title' });
  const desc = h(
    'p',
    { id: descId, class: 'cgbd-dialog-desc' },
    'Deleted chats can’t be recovered. Remove anything you want to keep, then confirm.',
  );
  const list = h('ul', { class: 'cgbd-list', 'aria-label': 'Chats to delete' });
  const empty = h('p', { class: 'cgbd-empty', hidden: true }, 'No chats left to delete.');
  const ack = h('input', { type: 'checkbox', id: ackId, class: 'cgbd-checkbox' });
  const ackText = h('span');
  const cancelBtn = h('button', { type: 'button', class: 'cgbd-btn cgbd-cancel' }, 'Cancel');
  // Not `disabled`: page styles can make disabled buttons invisible. It stays a
  // visible red button, marked aria-disabled until the box is ticked.
  const confirmBtn = h('button', { type: 'button', class: 'cgbd-btn cgbd-btn-danger cgbd-confirm', 'aria-disabled': 'true' });
  const ackLabel = h('label', { class: 'cgbd-ack', for: ackId }, ack, ackText);
  // Same option, and same default, as ChatGPT's own delete dialog.
  const filesId = uniqueId('cgbd-review-files');
  const files = h('input', { type: 'checkbox', id: filesId, class: 'cgbd-checkbox cgbd-files' });
  files.checked = true;
  const filesText = h('span');
  const filesLabel = h('label', { class: 'cgbd-option cgbd-files-label', for: filesId }, files, filesText);

  const dialog = h(
    'dialog',
    { class: 'cgbd-dialog cgbd-review', [OWN_ATTR]: true, 'aria-labelledby': headingId, 'aria-describedby': descId },
    heading,
    desc,
    list,
    empty,
    filesLabel,
    ackLabel,
    h('div', { class: 'cgbd-actions' }, cancelBtn, confirmBtn),
  );

  const refresh = () => {
    const n = chats.length;
    heading.textContent = n === 1 ? 'Delete 1 chat?' : `Delete ${n} chats?`;
    ackText.textContent =
      n === 1 ? 'I understand this chat will be permanently deleted.' : `I understand these ${n} chats will be permanently deleted.`;
    confirmBtn.textContent = n === 1 ? 'Delete 1 chat' : `Delete ${n} chats`;
    filesText.textContent = n === 1 ? 'Also delete files uploaded or created in this chat' : 'Also delete files uploaded or created in these chats';
    files.disabled = n === 0;
    confirmBtn.setAttribute('aria-disabled', ack.checked && n > 0 ? 'false' : 'true');
    if (ack.checked) ackLabel.classList.remove('cgbd-ack-attention');
    ack.disabled = n === 0;
    list.hidden = n === 0;
    empty.hidden = n > 0;
  };

  for (const chat of chats) {
    const title = chatTitle(chat);
    const duplicate = (titleCounts.get(title) ?? 0) > 1;
    const removeBtn = h(
      'button',
      { type: 'button', class: 'cgbd-icon-btn cgbd-remove', 'aria-label': `Remove “${title}” (ID ${shortId(chat.id)}) from the list` },
      icon(ICONS.close, 16),
    );
    const item = h(
      'li',
      { class: 'cgbd-list-item', 'data-id': chat.id },
      h(
        'div',
        { class: 'cgbd-list-text' },
        h('span', { class: 'cgbd-list-title' }, title),
        h(
          'span',
          { class: 'cgbd-list-meta', title: chat.id },
          `ID ${shortId(chat.id)}`,
          duplicate ? ' · same title as another selected chat' : '',
        ),
      ),
      removeBtn,
    );
    removeBtn.addEventListener('click', () => {
      const buttons = [...list.querySelectorAll<HTMLButtonElement>('.cgbd-remove')];
      const index = buttons.indexOf(removeBtn);
      chats = chats.filter((c) => c.id !== chat.id);
      item.remove();
      handlers.onRemove(chat.id);
      refresh();
      const remaining = [...list.querySelectorAll<HTMLButtonElement>('.cgbd-remove')];
      (remaining[Math.min(index, remaining.length - 1)] ?? cancelBtn).focus();
    });
    list.append(item);
  }

  // Finish synchronously: the native `close` event is async, which would leave
  // a short window where the page still thinks the review is open.
  let finished = false;
  const finish = (confirmed: boolean) => {
    if (finished) return;
    finished = true;
    if (dialog.open) dialog.close();
    dialog.remove();
    if (confirmed) handlers.onConfirm(chats, { deleteFiles: files.checked });
    else handlers.onCancel();
  };
  ack.addEventListener('change', refresh);
  cancelBtn.addEventListener('click', () => finish(false));
  confirmBtn.addEventListener('click', () => {
    if (ack.checked && chats.length > 0) {
      finish(true);
    } else if (chats.length > 0) {
      // Point at what's missing instead of silently ignoring the click.
      ackLabel.classList.remove('cgbd-ack-attention');
      void ackLabel.offsetWidth;
      ackLabel.classList.add('cgbd-ack-attention');
      ack.focus();
    }
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    finish(false);
  });
  dialog.addEventListener('close', () => finish(false));
  isolateKeys(dialog);

  refresh();
  document.body.append(dialog);
  dialog.showModal();
  cancelBtn.focus();
  return dialog;
}

// ---------------------------------------------------------------------------
// Progress + report panel

export interface ReportHandlers {
  /** The chat open in this tab was deleted. */
  openChatDeleted?: boolean;
  onRetry?: () => void;
  onClose: () => void;
}

export class ProgressPanel {
  readonly #dialog: HTMLDialogElement;
  readonly #heading: HTMLHeadingElement;
  readonly #body: HTMLDivElement;
  readonly #status: HTMLParagraphElement;
  readonly #bar: HTMLProgressElement;
  readonly #stopBtn: HTMLButtonElement;
  #onStop: () => void;

  constructor(total: number, onStop: () => void) {
    this.#onStop = onStop;
    const headingId = uniqueId('cgbd-progress-title');
    this.#heading = h('h2', { id: headingId, class: 'cgbd-dialog-title', tabindex: -1 }, 'Deleting chats');
    this.#status = h('p', { class: 'cgbd-status', role: 'status' }, `Starting… 0 of ${total}`);
    this.#bar = h('progress', { class: 'cgbd-progress', max: total, value: 0, 'aria-labelledby': headingId });
    this.#stopBtn = h('button', { type: 'button', class: 'cgbd-btn cgbd-stop' }, 'Stop after this chat');
    this.#body = h(
      'div',
      { class: 'cgbd-panel-body' },
      this.#status,
      this.#bar,
      h('p', { class: 'cgbd-hint' }, 'Keep this tab open until this finishes.'),
      h('div', { class: 'cgbd-actions' }, this.#stopBtn),
    );
    this.#dialog = h(
      'dialog',
      { class: 'cgbd-dialog cgbd-panel', [OWN_ATTR]: true, 'aria-labelledby': headingId, 'data-state': 'running' },
      this.#heading,
      this.#body,
    );
    this.#stopBtn.addEventListener('click', () => this.#onStop());
    isolateKeys(this.#dialog);
    document.body.append(this.#dialog);
    this.#dialog.show();
    this.#stopBtn.focus();
  }

  update(p: QueueProgress): void {
    this.#bar.value = p.completed;
    if (p.stopping) {
      this.#stopBtn.disabled = true;
      this.#stopBtn.textContent = 'Stopping…';
    }
    const position = Math.min(p.completed + 1, p.total);
    const current = p.current ? `: “${chatTitle(p.current)}”` : '';
    const prefix = p.stopping ? 'Finishing the current chat, then stopping' : `Deleting ${position} of ${p.total}`;
    this.#status.textContent = p.current ? `${prefix}${current}` : `${p.completed} of ${p.total} processed`;
  }

  showReport(report: QueueReport, handlers: ReportHandlers): void {
    const { deleted, failed, notAttempted, stopReason } = report;
    this.#dialog.setAttribute('data-state', 'report');
    this.#dialog.setAttribute('data-stop-reason', stopReason);
    this.#heading.textContent =
      stopReason === 'completed' ? 'Deletion finished' : stopReason === 'user' ? 'Deletion stopped' : 'Deletion stopped for safety';

    const summary = h(
      'p',
      { class: 'cgbd-summary', role: 'status' },
      `Deleted ${deleted.length} of ${report.total}.`,
      failed.length ? ` ${plural(failed.length, 'chat')} failed.` : '',
      notAttempted.length ? ` ${notAttempted.length} not attempted.` : '',
    );
    const notices: HTMLElement[] = [];
    if (stopReason === 'fatal' && report.fatalReason) {
      notices.push(
        h(
          'div',
          { class: 'cgbd-alert', role: 'alert' },
          h('strong', {}, 'Stopped: '),
          report.fatalReason,
          ' No further chats were touched.',
        ),
      );
    } else if (stopReason === 'user') {
      notices.push(h('p', { class: 'cgbd-hint' }, 'You stopped the queue. Chats that weren’t attempted are still selected.'));
    }
    if (handlers.openChatDeleted) {
      notices.push(h('p', { class: 'cgbd-hint cgbd-open-deleted' }, 'The chat open in this tab was deleted. Open another chat or reload the page.'));
    }

    const section = (kind: string, title: string, chats: ChatRef[], reasons?: Map<string, string>) => {
      if (chats.length === 0) return null;
      const headingId = uniqueId(`cgbd-${kind}`);
      return h(
        'section',
        { class: `cgbd-section cgbd-section-${kind}`, 'aria-labelledby': headingId },
        h('h3', { id: headingId }, `${title} (${chats.length})`),
        h(
          'ul',
          { class: 'cgbd-list cgbd-list-compact', 'data-list': kind },
          ...chats.map((chat) =>
            h(
              'li',
              { class: 'cgbd-list-item', 'data-id': chat.id },
              h(
                'div',
                { class: 'cgbd-list-text' },
                h('span', { class: 'cgbd-list-title' }, chatTitle(chat)),
                h('span', { class: 'cgbd-list-meta', title: chat.id }, `ID ${shortId(chat.id)}`),
                reasons?.get(chat.id) ? h('span', { class: 'cgbd-reason' }, reasons.get(chat.id)!) : null,
              ),
            ),
          ),
        ),
      );
    };

    const closeBtn = h('button', { type: 'button', class: 'cgbd-btn cgbd-close' }, 'Close');
    const retryBtn = handlers.onRetry
      ? h('button', { type: 'button', class: 'cgbd-btn cgbd-btn-danger cgbd-retry' }, `Retry ${plural(failed.length, 'failed chat')}`)
      : null;

    this.#body.replaceChildren(
      summary,
      ...notices,
      section('failed', 'Failed', failed.map((f) => f.chat), new Map(failed.map((f) => [f.chat.id, f.reason]))) ?? '',
      section('skipped', 'Not attempted', notAttempted) ?? '',
      section('deleted', 'Deleted', deleted) ?? '',
      h('div', { class: 'cgbd-actions' }, closeBtn, retryBtn),
    );

    const close = () => {
      this.close();
      handlers.onClose();
    };
    closeBtn.addEventListener('click', close);
    retryBtn?.addEventListener('click', () => {
      this.close();
      handlers.onRetry?.();
    });
    this.#dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.#dialog.getAttribute('data-state') === 'report') {
        event.preventDefault();
        close();
      }
    });
    this.#heading.focus();
  }

  close(): void {
    this.#dialog.close();
    this.#dialog.remove();
  }
}
