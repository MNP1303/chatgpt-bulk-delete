// Selection mode: the "Select chats" entry, row checkboxes, the floating action
// bar, and the hand-off to the review dialog and deletion queue.

import { findChatRows, findSidebarRoot, rowScope, type ChatRow } from './chatgpt.ts';
import { ChatGptApi } from './api.ts';
import { deleteConversation } from './deleter.ts';
import { openReviewDialog, ProgressPanel } from './dialogs.ts';
import { h, ICONS, icon, OWN_ATTR } from './dom.ts';
import { DeletionQueue, type ChatRef } from './queue.ts';
import { conversationIdFromHref } from './text.ts';

export interface AppConfig {
  /** Pause between chats so ChatGPT isn't hammered. */
  delayBetweenMs: number;
  /** Test-only: where the API requests go. Defaults to the page's own origin (chatgpt.com). */
  apiOrigin?: string;
}

export const DEFAULT_CONFIG: AppConfig = {
  delayBetweenMs: 400,
};

const SELECTING_FLAG = 'data-cgbd-selecting';
const ROW_ATTR = 'data-cgbd-row';
const ORIGINAL_ROLE_ATTR = 'data-cgbd-orig-role';
const BOX_ATTR = 'data-cgbd-box';
/** Set on the row container (2026 sidebar) so its own buttons can be hidden while selecting. */
const HOST_ATTR = 'data-cgbd-row-host';
/** Set on rows of chats this extension deleted: ChatGPT's sidebar only drops them after a reload. */
const DELETED_ATTR = 'data-cgbd-deleted';
const BAR_GAP = 24;

export class BulkDeleteApp {
  readonly #config: AppConfig;
  readonly #selected = new Map<string, ChatRef>();
  /** Chats deleted in this tab, hidden from the sidebar until ChatGPT reloads its list. */
  readonly #deleted = new Set<string>();
  #selecting = false;
  /** True while the review dialog is open or the queue is running. */
  #busy = false;
  #rangeAnchorId: string | null = null;
  #root: HTMLElement | null = null;
  #syncTimer: number | null = null;
  /** Sidebar scroll container, padded while selecting so rows can scroll above the bar. */
  #scroller: { el: HTMLElement; scrollPaddingBottom: string } | null = null;

  readonly #entry: HTMLDivElement;
  readonly #entryBtn: HTMLButtonElement;
  readonly #entryLabel: HTMLSpanElement;
  readonly #bar: HTMLDivElement;
  readonly #count: HTMLSpanElement;
  readonly #deleteBtn: HTMLButtonElement;
  readonly #spacer: HTMLDivElement;

  constructor(config: AppConfig = DEFAULT_CONFIG) {
    this.#config = config;

    this.#entryLabel = h('span', {}, 'Select chats');
    this.#entryBtn = h(
      'button',
      { type: 'button', class: 'cgbd-entry-btn', 'aria-pressed': 'false' },
      icon(ICONS.selectChats, 16),
      this.#entryLabel,
    );
    this.#entry = h('div', { class: 'cgbd-entry', [OWN_ATTR]: true }, this.#entryBtn);
    this.#spacer = h('div', { class: 'cgbd-spacer', [OWN_ATTR]: true, 'aria-hidden': 'true' });

    this.#count = h('span', { class: 'cgbd-count', 'aria-live': 'polite' }, '0 selected');
    const selectLoadedBtn = h('button', { type: 'button', class: 'cgbd-link-btn cgbd-select-loaded' }, 'Select all loaded');
    const clearBtn = h('button', { type: 'button', class: 'cgbd-link-btn cgbd-clear' }, 'Clear');
    const cancelBtn = h('button', { type: 'button', class: 'cgbd-btn cgbd-bar-cancel' }, 'Cancel');
    this.#deleteBtn = h(
      'button',
      { type: 'button', class: 'cgbd-btn cgbd-btn-danger cgbd-delete', disabled: true },
      icon(ICONS.trash, 15),
      h('span', {}, 'Delete selected'),
    );
    this.#bar = h(
      'div',
      { class: 'cgbd-bar', role: 'group', 'aria-label': 'Bulk delete chats', [OWN_ATTR]: true, hidden: true },
      h('div', { class: 'cgbd-bar-row' }, this.#count),
      h('div', { class: 'cgbd-bar-row cgbd-bar-links' }, selectLoadedBtn, clearBtn),
      h('div', { class: 'cgbd-bar-row cgbd-bar-actions' }, cancelBtn, this.#deleteBtn),
    );

    this.#entryBtn.addEventListener('click', () => (this.#selecting ? this.exitSelection() : this.enterSelection()));
    selectLoadedBtn.addEventListener('click', () => this.#selectAllLoaded());
    clearBtn.addEventListener('click', () => this.#clear());
    cancelBtn.addEventListener('click', () => {
      this.exitSelection();
      this.#entryBtn.focus();
    });
    this.#deleteBtn.addEventListener('click', () => this.#openReview());
    this.#bar.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        this.exitSelection();
        this.#entryBtn.focus();
      }
    });
  }

  start(): void {
    document.body.append(this.#bar);
    document.addEventListener('click', this.#onClick, true);
    document.addEventListener('keydown', this.#onKeyDown, true);
    window.addEventListener('resize', () => this.#positionBar());
    new MutationObserver((records) => {
      // Ignore churn in the conversation pane (e.g. streaming replies).
      if (records.every((r) => r.target instanceof Element && r.target.closest('main'))) return;
      this.#scheduleSync();
    }).observe(document.body, { childList: true, subtree: true });
    this.#sync();
  }

  get selectedIds(): string[] {
    return [...this.#selected.keys()];
  }

  enterSelection(): void {
    if (this.#busy) return;
    this.#selecting = true;
    this.#showSelectionUi(true);
    this.#sync();
  }

  exitSelection(): void {
    if (this.#busy) return;
    this.#selecting = false;
    this.#selected.clear();
    this.#rangeAnchorId = null;
    this.#showSelectionUi(false);
    this.#updateCount();
  }

  // -------------------------------------------------------------------------
  // Syncing with ChatGPT's (re-rendering) sidebar

  #scheduleSync(): void {
    if (this.#syncTimer !== null) return;
    this.#syncTimer = window.setTimeout(() => {
      this.#syncTimer = null;
      this.#sync();
    }, this.#selecting ? 50 : 250);
  }

  #sync(): void {
    const root = findSidebarRoot();
    this.#root = root;
    if (root) {
      this.#hideDeleted(root);
      const rows = this.#rows(root);
      if (rows.length > 0 && !root.contains(this.#entry)) this.#placeEntry(root, rows);
      if (this.#selectionVisible()) {
        rows.forEach((row) => this.#decorate(row));
        if (rows.length > 0) this.#padScroller(rows[0]!.el);
      }
    }
    this.#positionBar();
  }

  /** Sidebar rows, minus chats already deleted in this tab. */
  #rows(root: ParentNode): ChatRow[] {
    return findChatRows(root).filter((row) => !this.#deleted.has(row.id));
  }

  #hideDeleted(root: ParentNode): void {
    if (this.#deleted.size === 0) return;
    for (const row of findChatRows(root)) {
      if (this.#deleted.has(row.id)) setAttr(rowScope(row.el), DELETED_ATTR, '');
    }
  }

  /**
   * The floating bar covers the bottom of the sidebar, so while selecting the
   * list gets extra room at the end and focus scrolling keeps rows above it.
   */
  #padScroller(row: HTMLElement): void {
    const scroller = findScrollContainer(row);
    if (!scroller) return;
    if (this.#scroller?.el !== scroller) {
      this.#unpadScroller();
      this.#scroller = { el: scroller, scrollPaddingBottom: scroller.style.scrollPaddingBottom };
    }
    const room = `${this.#bar.offsetHeight + BAR_GAP}px`;
    if (scroller.style.scrollPaddingBottom !== room) scroller.style.scrollPaddingBottom = room;
    if (this.#spacer.style.height !== room) this.#spacer.style.height = room;
    if (this.#spacer.parentElement !== scroller || scroller.lastElementChild !== this.#spacer) scroller.append(this.#spacer);
  }

  #unpadScroller(): void {
    if (this.#scroller) this.#scroller.el.style.scrollPaddingBottom = this.#scroller.scrollPaddingBottom;
    this.#scroller = null;
    this.#spacer.remove();
  }

  /** Puts the entry button just above the block that contains the chat rows. */
  #placeEntry(root: HTMLElement, rows: ChatRow[]): void {
    const last = rows[rows.length - 1]!.el;
    let container: Element | null = rows[0]!.el.parentElement;
    while (container && container !== root && !container.contains(last)) container = container.parentElement;
    if (!container || container === root || !root.contains(container)) root.prepend(this.#entry);
    else container.before(this.#entry);
  }

  #positionBar(): void {
    const rect = this.#root?.getBoundingClientRect();
    if (rect && rect.width >= 200 && rect.right > 0) {
      this.#bar.style.left = `${Math.max(rect.left, 0) + 8}px`;
      this.#bar.style.width = `${Math.min(rect.width, rect.right) - 16}px`;
    } else {
      this.#bar.style.left = '16px';
      this.#bar.style.width = '280px';
    }
  }

  #showSelectionUi(on: boolean): void {
    const html = document.documentElement;
    if (on) html.setAttribute(SELECTING_FLAG, '');
    else html.removeAttribute(SELECTING_FLAG);
    this.#bar.hidden = !on;
    this.#entryBtn.setAttribute('aria-pressed', String(on));
    this.#entryLabel.textContent = on ? 'Exit selection' : 'Select chats';
    if (!on) {
      this.#undecorateAll();
      this.#unpadScroller();
    }
    this.#updateCount();
  }

  /** Selection UI is on screen (also while the review dialog is open, but not during a run). */
  #selectionVisible(): boolean {
    return this.#selecting && document.documentElement.hasAttribute(SELECTING_FLAG);
  }

  #decorate(row: ChatRow): void {
    const link = row.el;
    const checked = this.#selected.has(row.id);
    if (!link.hasAttribute(ROW_ATTR)) {
      const role = link.getAttribute('role');
      if (role !== null) link.setAttribute(ORIGINAL_ROLE_ATTR, role);
      link.setAttribute(ROW_ATTR, '');
    }
    setAttr(link, 'role', 'checkbox');
    setAttr(link, 'aria-checked', checked ? 'true' : 'false');
    const host = rowScope(link);
    if (host !== link) setAttr(host, HOST_ATTR, checked ? 'checked' : 'unchecked');
    if (!link.querySelector(`:scope > [${BOX_ATTR}]`)) {
      const box = h('span', { [BOX_ATTR]: true, 'aria-hidden': 'true' }, icon(ICONS.check, 12));
      link.prepend(box);
    }
    const ref = this.#selected.get(row.id);
    if (ref && row.title && ref.title !== row.title) ref.title = row.title;
  }

  #undecorateAll(): void {
    document.querySelectorAll(`[${ROW_ATTR}]`).forEach((link) => {
      link.removeAttribute('aria-checked');
      const role = link.getAttribute(ORIGINAL_ROLE_ATTR);
      if (role !== null) {
        link.setAttribute('role', role);
        link.removeAttribute(ORIGINAL_ROLE_ATTR);
      } else {
        link.removeAttribute('role');
      }
      link.removeAttribute(ROW_ATTR);
    });
    document.querySelectorAll(`[${BOX_ATTR}]`).forEach((box) => box.remove());
    document.querySelectorAll(`[${HOST_ATTR}]`).forEach((host) => host.removeAttribute(HOST_ATTR));
  }

  #refreshDecorations(): void {
    if (!this.#root || !this.#selectionVisible()) return;
    this.#rows(this.#root).forEach((row) => this.#decorate(row));
  }

  #updateCount(): void {
    const n = this.#selected.size;
    this.#count.textContent = `${n} selected`;
    this.#deleteBtn.disabled = n === 0;
  }

  // -------------------------------------------------------------------------
  // Selecting rows

  /** The sidebar chat link an event landed on, including rows rendered since the last sync. */
  #rowFromEvent(event: Event): HTMLAnchorElement | null {
    if (!this.#selecting || this.#busy) return null;
    const target = event.target;
    if (!(target instanceof Element) || target.closest(`[${OWN_ATTR}]`)) return null;
    // A click anywhere on a decorated row (not just its link) toggles it.
    const host = target.closest(`[${HOST_ATTR}]`);
    const link = target.closest<HTMLAnchorElement>('a[href]') ?? host?.querySelector<HTMLAnchorElement>(`a[${ROW_ATTR}]`) ?? null;
    if (!link || conversationIdFromHref(link.getAttribute('href')) === null) return null;
    const root = this.#root?.isConnected ? this.#root : findSidebarRoot();
    return root?.contains(link) ? link : null;
  }

  readonly #onClick = (event: MouseEvent): void => {
    const link = this.#rowFromEvent(event);
    if (!link) return;
    // In selection mode a click ticks the row instead of opening the chat.
    event.preventDefault();
    event.stopImmediatePropagation();
    this.#toggle(link, event.shiftKey);
  };

  readonly #onKeyDown = (event: KeyboardEvent): void => {
    const link = this.#rowFromEvent(event);
    if (!link) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.#toggle(link, event.shiftKey);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.exitSelection();
      this.#entryBtn.focus();
    }
  };

  #toggle(link: HTMLAnchorElement, extendRange: boolean): void {
    const root = this.#root ?? findSidebarRoot();
    if (!root) return;
    const rows = this.#rows(root);
    const index = rows.findIndex((r) => r.el === link);
    if (index < 0) return;
    const target = rows[index]!;
    const select = !this.#selected.has(target.id);

    let affected = [target];
    const anchorIndex = extendRange && this.#rangeAnchorId ? rows.findIndex((r) => r.id === this.#rangeAnchorId) : -1;
    if (anchorIndex >= 0) affected = rows.slice(Math.min(anchorIndex, index), Math.max(anchorIndex, index) + 1);

    for (const row of affected) {
      if (select) this.#selected.set(row.id, { id: row.id, title: row.title });
      else this.#selected.delete(row.id);
    }
    this.#rangeAnchorId = target.id;
    this.#refreshDecorations();
    this.#updateCount();
  }

  #selectAllLoaded(): void {
    if (!this.#root) return;
    for (const row of this.#rows(this.#root)) {
      if (!this.#selected.has(row.id)) this.#selected.set(row.id, { id: row.id, title: row.title });
    }
    this.#refreshDecorations();
    this.#updateCount();
  }

  #clear(): void {
    this.#selected.clear();
    this.#rangeAnchorId = null;
    this.#refreshDecorations();
    this.#updateCount();
  }

  // -------------------------------------------------------------------------
  // Review and delete

  #openReview(): void {
    if (this.#selected.size === 0 || this.#busy) return;
    this.#busy = true;
    openReviewDialog([...this.#selected.values()], {
      onRemove: (id) => {
        this.#selected.delete(id);
        this.#refreshDecorations();
        this.#updateCount();
      },
      onCancel: () => {
        this.#busy = false;
        this.#sync();
        (this.#selected.size > 0 ? this.#deleteBtn : this.#entryBtn).focus();
      },
      onConfirm: (chats, options) => void this.#run(chats, options.deleteFiles),
    });
  }

  async #run(chats: ChatRef[], deleteFiles: boolean): Promise<void> {
    this.#busy = true;
    this.#showSelectionUi(false);
    this.#entryBtn.disabled = true;

    // One API client per batch: the session token lives only until the batch ends.
    const api = new ChatGptApi(this.#config.apiOrigin);
    let queue: DeletionQueue | null = null;
    const panel = new ProgressPanel(chats.length, () => queue?.stop());
    queue = new DeletionQueue(
      chats,
      async (chat) => {
        const result = await deleteConversation(api, chat, { deleteFiles });
        if (result.ok) {
          this.#deleted.add(chat.id);
          if (this.#root) this.#hideDeleted(this.#root);
        }
        return result;
      },
      { delayMs: this.#config.delayBetweenMs, onProgress: (progress) => panel.update(progress) },
    );
    const report = await queue.run();
    api.forget();
    for (const chat of report.deleted) this.#selected.delete(chat.id);

    const openId = conversationIdFromHref(location.pathname);
    panel.showReport(report, {
      openChatDeleted: openId !== null && report.deleted.some((c) => c.id === openId),
      onRetry: report.failed.length > 0 ? () => void this.#run(report.failed.map((f) => f.chat), deleteFiles) : undefined,
      onClose: () => this.#finishRun(),
    });
  }

  #finishRun(): void {
    this.#busy = false;
    this.#entryBtn.disabled = false;
    if (this.#selected.size > 0) {
      // Keep failed / skipped chats ticked so they can be retried or reviewed.
      this.#selecting = true;
      this.#showSelectionUi(true);
      this.#sync();
      this.#deleteBtn.focus();
    } else {
      this.#selecting = false;
      this.#rangeAnchorId = null;
      this.#showSelectionUi(false);
      this.#sync();
      this.#entryBtn.focus();
    }
  }
}

function findScrollContainer(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return node;
  }
  return null;
}

function setAttr(el: Element, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}
