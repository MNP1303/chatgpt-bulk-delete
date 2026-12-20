// A stand-in for ChatGPT: a sidebar with the same markup the extension reads
// (2026 "native" layout by default, older "legacy" layout with ?layout=legacy)
// and a fake backend for the two requests the extension makes:
//
//   GET    /api/auth/session
//   DELETE /backend-api/conversation/id/<id>
//
// Every request is recorded so tests can prove nothing else is ever called.
// Like real ChatGPT, the sidebar does NOT update when a chat is deleted
// through the API; it only changes on "Reload sidebar". Nothing here talks to
// a real server.

const API_ORIGIN = 'https://chatgpt.mock.test';

// The mock loads before content.js and uses short delays for tests.
window.__CGBD_CONFIG__ = { delayBetweenMs: 50, bootDelayMs: 0, apiOrigin: API_ORIGIN };

interface MockChat {
  id: string;
  title: string;
  project?: boolean;
  /** Server returns 500 for this chat while "Simulate server failures" is on. */
  fail?: boolean;
}

interface MockSettings {
  /** Server response time for each DELETE. */
  delayMs: number;
  failures: boolean;
  /** /api/auth/session returns no token, like a signed-out browser. */
  signedOut: boolean;
  /** The next DELETE is answered 429 (rate limited) once. */
  rateLimitOnce: boolean;
  /** The next DELETE is answered 401 (expired token) once; a fresh session read fixes it. */
  expireTokenOnce: boolean;
  /** Native layout only: rows carry no conversation-ID attributes, just role=listitem. */
  unmarkedRows: boolean;
}

interface MockRequest {
  method: string;
  path: string;
  query: string;
  auth: string | null;
  status: number;
}

interface MockState {
  /** What the server has. */
  chats: MockChat[];
  /** What the sidebar shows (only refreshed by "Reload sidebar"). */
  sidebar: MockChat[];
  loaded: number;
  projectOpen: boolean;
  activeId: string | null;
  settings: MockSettings;
  deleteAllClicks: number;
  rowButtonClicks: number;
  navigations: string[];
  deleted: string[];
  requests: MockRequest[];
  /** Requests to anything other than the two allowed endpoints. */
  forbidden: MockRequest[];
  tokenGeneration: number;
}

const PAGE_SIZE = 20;
const PROJECT_PATH = '/g/g-p-6740a1b2-side-project';

export function mockId(n: number): string {
  return `6740a1b2-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function seedChats(): MockChat[] {
  const main: Array<[string, Partial<MockChat>?]> = [
    ['Python help'],
    ['Trip ideas for Lisbon'],
    ['Python help'],
    ['Weekly meal plan'],
    ['New chat'],
    ['Tax questions', { fail: true }],
    ['Resume feedback'],
    ['Python help'],
    ['Regex for emails'],
    ['New chat'],
    ['How to delete all chats'],
    ['Garden planning'],
    ['SQL window functions'],
    ['Birthday gift ideas'],
    ['Draft email to landlord'],
    ['Explain quantum tunneling'],
    ['Workout routine'],
    ['Book recommendations'],
    ['CSS grid layout'],
    ['Translate to Spanish'],
  ];
  for (let i = 1; i <= 25; i++) main.push([`Archived notes ${i}`]);
  const chats: MockChat[] = main.map(([title, extra], i) => ({ id: mockId(i + 1), title, ...extra }));
  const project = ['Roadmap draft', 'Logo ideas', 'Python help', 'Launch checklist'];
  project.forEach((title, i) => chats.push({ id: mockId(101 + i), title, project: true }));
  return chats;
}

const DEFAULT_SETTINGS: MockSettings = {
  delayMs: 150,
  failures: true,
  signedOut: false,
  rateLimitOnce: false,
  expireTokenOnce: false,
  unmarkedRows: false,
};

function freshState(settings: Partial<MockSettings> = {}): MockState {
  const chats = seedChats();
  return {
    chats,
    sidebar: [...chats],
    loaded: PAGE_SIZE,
    projectOpen: false,
    activeId: null,
    settings: { ...DEFAULT_SETTINGS, ...settings },
    deleteAllClicks: 0,
    rowButtonClicks: 0,
    navigations: [],
    deleted: [],
    requests: [],
    forbidden: [],
    tokenGeneration: 1,
  };
}

let state = freshState();

// ---------------------------------------------------------------------------
// Helpers

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

const $ = <T extends Element>(sel: string) => document.querySelector<T>(sel)!;

function log(message: string, tone: 'info' | 'warn' | 'danger' = 'info'): void {
  const list = $('#mock-log');
  const time = new Date().toLocaleTimeString([], { hour12: false });
  list.prepend(el('li', { class: `tone-${tone}` }, `${time}  ${message}`));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Fake backend

const realFetch = window.fetch.bind(window);

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (url.origin !== API_ORIGIN) return realFetch(input, init);
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  const record: MockRequest = { method, path: url.pathname, query: url.search, auth: headers.get('authorization'), status: 0 };
  state.requests.push(record);
  const respond = (res: Response) => {
    record.status = res.status;
    return res;
  };

  if (method === 'GET' && url.pathname === '/api/auth/session') {
    if (state.settings.signedOut) return respond(json(200, {}));
    return respond(json(200, { accessToken: `mock-token-${state.tokenGeneration}`, account: { id: 'mock-account' }, user: { id: 'mock-user' } }));
  }

  const match = /^\/backend-api\/conversation\/id\/([^/]+)$/.exec(url.pathname);
  if (method === 'DELETE' && match) {
    await sleep(state.settings.delayMs);
    if (record.auth !== `Bearer mock-token-${state.tokenGeneration}`) {
      return respond(json(401, { detail: { message: 'Unauthorized - Access token is missing' } }));
    }
    if (state.settings.expireTokenOnce) {
      state.settings.expireTokenOnce = false;
      state.tokenGeneration += 1; // the token the extension holds is now stale
      log('Simulated token expiry (401)', 'warn');
      return respond(json(401, { detail: { message: 'Token expired' } }));
    }
    if (state.settings.rateLimitOnce) {
      state.settings.rateLimitOnce = false;
      log('Simulated rate limit (429)', 'warn');
      return respond(json(429, { detail: 'Too many requests' }, { 'retry-after': '1' }));
    }
    const id = decodeURIComponent(match[1]!);
    const chat = state.chats.find((c) => c.id === id);
    if (!chat) {
      if (state.deleted.includes(id)) return respond(json(404, { detail: { code: 'conversation_deleted', message: 'Conversation has been deleted.' } }));
      return respond(json(404, { detail: { code: 'conversation_not_found' } }));
    }
    if (state.settings.failures && chat.fail) {
      log(`Server error deleting “${chat.title}” (simulated failure)`, 'warn');
      return respond(json(500, { detail: 'Internal server error' }));
    }
    state.chats = state.chats.filter((c) => c !== chat);
    state.deleted.push(id);
    log(`Deleted “${chat.title}” (${id.slice(-4)})${url.search ? ' with its files' : ''}`, 'danger');
    renderStats();
    return respond(json(200, { success: true }));
  }

  // Anything else (for example PATCH /backend-api/conversations, the
  // account-wide "delete all") must never be requested.
  state.forbidden.push(record);
  log(`Unexpected request: ${method} ${url.pathname}. The extension must never do this.`, 'danger');
  return respond(json(404, { detail: 'Not found' }));
};

// ---------------------------------------------------------------------------
// Sidebar rendering (keyed, React-like: nodes are reused while mounted)

const LAYOUT: 'native' | 'legacy' = new URLSearchParams(location.search).get('layout') === 'legacy' ? 'legacy' : 'native';
document.documentElement.dataset.mockLayout = LAYOUT;

const nodes = new Map<string, HTMLElement>();
const DOTS = '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="19" cy="12" r="1.8" fill="currentColor"/></svg>';

function hrefFor(chat: MockChat): string {
  return chat.project ? `${PROJECT_PATH}/c/${chat.id}` : `/c/${chat.id}`;
}

/** Row buttons are decoys: the extension never needs ChatGPT's menus. */
function decoyButton(attrs: Record<string, string>, chat: MockChat): HTMLButtonElement {
  const button = el('button', { type: 'button', class: 'row-icon-btn', ...attrs });
  button.innerHTML = DOTS;
  button.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    state.rowButtonClicks += 1;
    log(`A row button was clicked on “${chat.title}”. The extension must never do this.`, 'danger');
    renderStats();
  });
  return button;
}

function createLegacyRow(chat: MockChat, key: string): HTMLElement {
  return el(
    'a',
    { class: 'group __menu-item', href: hrefFor(chat), tabindex: '0', 'data-discover': 'true', 'data-key': key, 'data-mock-row': chat.id },
    el('div', { class: 'row-main' }, el('div', { class: 'truncate' }, el('span', { dir: 'auto' }, chat.title))),
    el('div', { class: 'trailing' }, decoyButton({ 'data-testid': 'history-item-options', 'aria-label': 'Open conversation options', 'aria-haspopup': 'menu' }, chat)),
  );
}

function createNativeRow(chat: MockChat, key: string): HTMLElement {
  const link = el(
    'a',
    { draggable: 'false', 'aria-label': chat.title, 'data-interactive-row-link': 'true', href: hrefFor(chat), 'data-discover': 'true', class: 'row-link' },
    el('span', { 'data-thread-title': 'true', class: 'truncate' }, el('span', { dir: 'auto' }, chat.title)),
  );
  const pin = decoyButton({ 'aria-label': 'Pin chat' }, chat);
  pin.textContent = '☆';
  const actions = decoyButton({ 'aria-haspopup': 'menu', 'aria-label': 'Chat actions', command: 'toggle-popover', commandfor: `menu-${chat.id}` }, chat);
  return el(
    'div',
    {
      ...(state.settings.unmarkedRows
        ? { role: 'listitem' }
        : { 'data-sidebar-archive-chatgpt-id': chat.id, 'aria-label': chat.title, 'data-sidebar-cycle-item': '', role: 'group' }),
      class: 'row',
      'data-key': key,
      'data-mock-row': chat.id,
    },
    el('div', { class: 'row-main' }, el('div', {}, el('div', { 'data-thread-title-trigger': 'true' }, link))),
    el('div', { class: 'row-actions' }, pin, el('div', { role: 'presentation' }, actions)),
  );
}

function reconcile(container: HTMLElement, chats: MockChat[]): Set<string> {
  const keys = new Set<string>();
  const rows = () => [...container.querySelectorAll<HTMLElement>(':scope > [data-mock-row]')];
  chats.forEach((chat, index) => {
    const key = chat.id;
    keys.add(key);
    let node = nodes.get(key);
    if (!node) {
      node = LAYOUT === 'legacy' ? createLegacyRow(chat, key) : createNativeRow(chat, key);
      nodes.set(key, node);
    }
    const current = rows();
    if (current[index] !== node) container.insertBefore(node, current[index] ?? null);
  });
  rows().forEach((row) => {
    if (!keys.has(row.dataset.key ?? '')) row.remove();
  });
  return keys;
}

function render(): void {
  const main = state.sidebar.filter((c) => !c.project).slice(0, state.loaded);
  const project = state.projectOpen ? state.sidebar.filter((c) => c.project) : [];
  const mounted = new Set<string>([...reconcile($('#mock-chat-rows'), main), ...reconcile($('#mock-project-rows'), project)]);
  // Unmount (and forget) rows that are no longer rendered, like React does.
  for (const key of [...nodes.keys()]) {
    if (!mounted.has(key)) {
      nodes.get(key)!.remove();
      nodes.delete(key);
    }
  }
  for (const [key, node] of nodes) node.toggleAttribute('data-active', key === state.activeId);

  const remaining = state.sidebar.filter((c) => !c.project).length - state.loaded;
  const loadMore = $<HTMLButtonElement>('#mock-load-more');
  loadMore.hidden = remaining <= 0;
  loadMore.textContent = `Load more (${Math.max(remaining, 0)})`;
  $('#mock-project-toggle').setAttribute('aria-expanded', String(state.projectOpen));
  renderStats();
}

function renderStats(): void {
  $('#mock-current').textContent = state.activeId ? state.sidebar.find((c) => c.id === state.activeId)?.title ?? '(unknown)' : 'None';
  $('#mock-stats').textContent =
    `${LAYOUT} layout · server has ${state.chats.length} chats · ${state.deleted.length} deleted · ` +
    `${state.requests.length} requests · unexpected requests: ${state.forbidden.length} · ` +
    `delete-all clicks: ${state.deleteAllClicks} · row button clicks: ${state.rowButtonClicks}`;
}

function loadMore(): void {
  const total = state.sidebar.filter((c) => !c.project).length;
  if (state.loaded >= total) return;
  state.loaded = Math.min(total, state.loaded + 10);
  log(`Loaded more chats (${state.loaded}/${total})`);
  render();
}

/** What a page reload does on real ChatGPT: the sidebar is fetched again. */
function reloadSidebar(): void {
  state.sidebar = [...state.chats];
  log('Reloaded the sidebar from the server');
  render();
}

// ---------------------------------------------------------------------------
// Page wiring

function resetMock(settings: Partial<MockSettings> = {}): void {
  nodes.forEach((node) => node.remove());
  nodes.clear();
  state = freshState(settings);
  syncControls();
  render();
}

function syncControls(): void {
  $<HTMLInputElement>('#mock-delay').value = String(state.settings.delayMs);
  $<HTMLInputElement>('#mock-failures').checked = state.settings.failures;
  $<HTMLInputElement>('#mock-signed-out').checked = state.settings.signedOut;
  $<HTMLInputElement>('#mock-unmarked').checked = state.settings.unmarkedRows;
}

function setSettings(patch: Partial<MockSettings>): void {
  const remount = patch.unmarkedRows !== undefined && patch.unmarkedRows !== state.settings.unmarkedRows;
  state.settings = { ...state.settings, ...patch };
  if (remount) {
    nodes.forEach((node) => node.remove());
    nodes.clear();
  }
  syncControls();
  render();
}

function wire(): void {
  // Sidebar links behave like a single-page app: no real navigation.
  $('nav').addEventListener('click', (e) => {
    const link = (e.target as Element).closest('a[href]');
    if (!link) return;
    e.preventDefault();
    const href = link.getAttribute('href')!;
    state.navigations.push(href);
    state.activeId = href.split('/c/')[1] ?? null;
    log(`Opened ${href}`);
    render();
  });
  const scroller = $<HTMLElement>('#history');
  scroller.addEventListener('scroll', () => {
    if (scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 40) loadMore();
  });
  $('#mock-load-more').addEventListener('click', loadMore);
  $('#mock-project-toggle').addEventListener('click', () => {
    state.projectOpen = !state.projectOpen;
    log(state.projectOpen ? 'Expanded project' : 'Collapsed project (rows unmounted)');
    render();
  });
  $('#mock-theme').addEventListener('click', () => {
    const html = document.documentElement;
    const dark = html.dataset.theme !== 'dark';
    html.dataset.theme = dark ? 'dark' : 'light';
    html.classList.toggle('dark', dark);
    html.classList.toggle('light', !dark);
    html.style.colorScheme = dark ? 'dark' : 'light';
  });
  $<HTMLInputElement>('#mock-delay').addEventListener('change', (e) => setSettings({ delayMs: Number((e.target as HTMLInputElement).value) || 0 }));
  $<HTMLInputElement>('#mock-failures').addEventListener('change', (e) => setSettings({ failures: (e.target as HTMLInputElement).checked }));
  $<HTMLInputElement>('#mock-signed-out').addEventListener('change', (e) => setSettings({ signedOut: (e.target as HTMLInputElement).checked }));
  $<HTMLInputElement>('#mock-unmarked').addEventListener('change', (e) => setSettings({ unmarkedRows: (e.target as HTMLInputElement).checked }));
  $('#mock-rate-limit').addEventListener('click', () => setSettings({ rateLimitOnce: true }));
  $('#mock-expire').addEventListener('click', () => setSettings({ expireTokenOnce: true }));
  $('#mock-reload').addEventListener('click', reloadSidebar);
  $('#mock-reset').addEventListener('click', () => {
    resetMock();
    log('Reset mock data');
  });
  $('#mock-delete-all').addEventListener('click', () => {
    state.deleteAllClicks += 1;
    log('“Delete all chats” was clicked. The extension must never do this.', 'danger');
    renderStats();
  });
}

declare global {
  interface Window {
    __mock: {
      state: MockState;
      layout: 'native' | 'legacy';
      id: (n: number) => string;
      reset: (settings?: Partial<MockSettings>) => void;
      setSettings: (patch: Partial<MockSettings>) => void;
      reloadSidebar: () => void;
      ids: () => string[];
    };
  }
}

window.__mock = {
  get state() {
    return state;
  },
  layout: LAYOUT,
  id: mockId,
  reset: resetMock,
  setSettings,
  reloadSidebar,
  ids: () => state.chats.map((c) => c.id),
};

wire();
syncControls();
render();
log('Mock ready. Use “Select chats” in the sidebar.');
