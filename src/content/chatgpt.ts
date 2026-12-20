// Everything that knows about ChatGPT's sidebar markup lives here, so an
// interface change only needs updates in one file. The sidebar is only read
// (to show checkboxes and collect conversation IDs); deletion goes through
// api.ts, never through ChatGPT's menus.

import { isOwnUi, isVisible } from './dom.ts';
import { conversationIdFromHref, normalizeText } from './text.ts';

export interface ChatRow {
  el: HTMLAnchorElement;
  id: string;
  title: string;
}

export const SELECTORS = {
  /** Sidebar links to single conversations. */
  conversationLink: 'a[href*="/c/"]',
  /**
   * Elements that wrap exactly one chat row. The 2026 sidebar uses
   * `div[role=group][data-sidebar-archive-chatgpt-id="<id>"]`; older ones put
   * everything inside the link.
   */
  rowContainer: '[data-sidebar-archive-chatgpt-id], [data-sidebar-cycle-item]',
} as const;


function linksIn(scope: ParentNode): HTMLAnchorElement[] {
  return [...scope.querySelectorAll<HTMLAnchorElement>(SELECTORS.conversationLink)].filter(
    (a) => !isOwnUi(a) && conversationIdFromHref(a.getAttribute('href')) !== null,
  );
}

/** The sidebar element that holds the chat history. */
export function findSidebarRoot(doc: Document = document): HTMLElement | null {
  const navs = [...doc.querySelectorAll<HTMLElement>('nav')].filter((nav) => linksIn(nav).length > 0);
  if (navs.length > 0) return navs.find((nav) => isVisible(nav)) ?? navs[0]!;
  const history = doc.getElementById('history');
  return history && linksIn(history).length > 0 ? history : null;
}

export function getRowTitle(link: HTMLAnchorElement): string {
  const labelled = link.querySelector('[dir="auto"]') ?? link.querySelector('.truncate');
  const fromLabel = normalizeText(labelled?.textContent);
  if (fromLabel) return fromLabel;
  const clone = link.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('button, svg, [data-cgbd-box]').forEach((n) => n.remove());
  return normalizeText(clone.textContent);
}

export function findChatRows(root: ParentNode): ChatRow[] {
  return linksIn(root).map((el) => ({
    el,
    id: conversationIdFromHref(el.getAttribute('href'))!,
    title: getRowTitle(el),
  }));
}

/** Elements that end a row: a list item is the largest thing a row can be. */
const ROW_BOUNDARY = '[role="listitem"], li';
/** Elements a row never extends into. */
const SECTION = 'nav, section, ul, ol, [role="list"], [role="navigation"]';

/**
 * The element that wraps this chat's row and nothing else: a known row
 * container if there is one; otherwise the largest ancestor (up to the row's
 * list item, at most 8 levels up) that still holds only this one chat link.
 * Never climbs into a section or list that holds other rows.
 */
export function rowScope(link: HTMLAnchorElement): Element {
  const marked = link.parentElement?.closest(SELECTORS.rowContainer);
  if (marked && !marked.matches(SECTION) && linksIn(marked).length === 1) return marked;
  let scope: Element = link;
  let node = link.parentElement;
  for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
    if (node.matches(SECTION) || linksIn(node).length !== 1) break;
    scope = node;
    if (node.matches(ROW_BOUNDARY)) break;
  }
  return scope;
}
