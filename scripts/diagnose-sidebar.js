// Read-only diagnostic for ChatGPT Bulk Delete.
// Paste into DevTools (Console) on chatgpt.com. It clicks nothing and changes
// nothing. It prints the outline of ONE unpinned sidebar row with every chat
// title, class and style removed, before and while you hover it.
//
// When it says "Hover the highlighted row now", move your mouse over that row
// (don't click) and keep it there for a few seconds. Then run:
//   copy(window.__cgbdOut)
// and paste the result into the chat.

(async () => {
  const idOf = (a) => (a.getAttribute('href') || '').match(/\/c\/([A-Za-z0-9][A-Za-z0-9_-]{5,})\/?$/)?.[1];
  const links = [...document.querySelectorAll('nav a[href*="/c/"]')].filter(idOf);
  const inPinned = (a) => !!a.closest('[data-sidebar-project-container-id="pinned"]');
  const link = links.find((a) => !inPinned(a)) || links[0];
  if (!link) return console.log('No chat links found in the sidebar. Open the sidebar first.');

  // Climb to the list item (or 8 levels) that still holds only this one link.
  let row = link;
  for (let n = link.parentElement, d = 0; n && d < 8; d++, n = n.parentElement) {
    if (n.matches('nav, section, ul, ol, [role="list"]')) break;
    if ([...n.querySelectorAll('a[href*="/c/"]')].filter(idOf).length !== 1) break;
    row = n;
    if (n.matches('[role="listitem"], li')) break;
  }

  const scrub = (el) => {
    const c = el.cloneNode(true);
    const walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walk.nextNode()) texts.push(walk.currentNode);
    texts.forEach((t) => { if (t.textContent.trim()) t.textContent = 'TITLE'; });
    [c, ...c.querySelectorAll('*')].forEach((e) => {
      e.removeAttribute('class');
      e.removeAttribute('style');
      e.querySelectorAll?.('svg').forEach((s) => s.replaceChildren());
      if (e.tagName !== 'BUTTON' && e.hasAttribute('aria-label')) e.setAttribute('aria-label', 'TITLE');
      for (const a of [...e.attributes]) if (/^[0-9a-f-]{20,}$/i.test(a.value)) e.setAttribute(a.name, 'ID');
      if (e.hasAttribute('href')) e.setAttribute('href', e.getAttribute('href').replace(/[0-9a-f-]{20,}/gi, 'ID'));
    });
    return c.outerHTML;
  };
  const buttons = () => [...row.querySelectorAll('button, [role="button"]')]
    .map((b) => `<button aria-label="${b.getAttribute('aria-label')}" aria-haspopup="${b.getAttribute('aria-haspopup')}">`)
    .join('\n') || 'none';

  let depth = 0;
  for (let e = link; e && e !== row; e = e.parentElement) depth++;
  const out = [`ROW is ${depth} levels above the link (pinned: ${inPinned(link)})`, '--- BEFORE HOVER ---', scrub(row), 'BUTTONS: ' + buttons()];

  const seen = new Set();
  const obs = new MutationObserver(() => {
    const now = buttons();
    if (!seen.has(now)) { seen.add(now); out.push('BUTTONS APPEARED: ' + now); }
  });
  obs.observe(row, { childList: true, subtree: true, attributes: true });

  row.scrollIntoView({ block: 'center' });
  const old = row.style.outline;
  row.style.outline = '2px solid orange';
  console.log('%cHover the highlighted (orange) row now and keep the mouse there for 6 seconds. Do not click.', 'font-size:14px;color:orange');
  await new Promise((r) => setTimeout(r, 6000));
  row.style.outline = old;
  obs.disconnect();

  out.push('--- WHILE HOVERED ---', scrub(row), 'BUTTONS: ' + buttons());
  window.__cgbdOut = out.join('\n');
  console.log('%cDone. Now run:  copy(window.__cgbdOut)  and paste the result into the chat.', 'font-size:14px;color:green');
})();
