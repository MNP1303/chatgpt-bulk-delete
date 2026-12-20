// End-to-end checks: drives the built content script against the mock sidebar
// in headless Chrome (puppeteer-core + your installed Chrome; nothing is
// downloaded and no real ChatGPT account is touched).
//
// Run `npm run build` first. Set CHROME_PATH if Chrome isn't in a standard place.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '../..');
const MOCK_URL = pathToFileURL(path.join(root, 'dist/mock/index.html')).href;
const SHOTS = path.join(root, 'dist/screenshots');

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter((p): p is string => !!p);
const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));

const id = (n: number) => `6740a1b2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rowSel = (n: number) => `nav a[href$="/c/${id(n)}"]`;

let browser: Browser;
let page: Page;
let pageErrors: Error[] = [];
let currentLayout = 'native';
const shot = (name: string): string => path.join(SHOTS, `${currentLayout}-${name}`);

before(async () => {
  assert.ok(existsSync(path.join(root, 'dist/mock/content.js')), 'Run `npm run build` first.');
  assert.ok(chromePath, 'Chrome not found. Set CHROME_PATH to your Chrome/Chromium binary.');
  mkdirSync(SHOTS, { recursive: true });
  browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check', '--allow-file-access-from-files'],
  });
});

after(async () => {
  await browser?.close();
});

async function openMock(layout: string) {
  currentLayout = layout;
  pageErrors = [];
  page = await browser.newPage();
  page.on('pageerror', (error) => pageErrors.push(error as Error));
  await page.setViewport({ width: 1200, height: 860 });
  await page.goto(layout === 'legacy' ? `${MOCK_URL}?layout=legacy` : MOCK_URL);
  await page.waitForSelector('.cgbd-entry-btn');
}

afterEach(async () => {
  const { deleteAllClicks, rowButtonClicks, forbidden, requests } = await page.evaluate(() => window.__mock.state);
  await page.close();
  assert.equal(deleteAllClicks, 0, '"Delete all chats" must never be clicked');
  assert.equal(rowButtonClicks, 0, "ChatGPT's row buttons and menus are never used");
  assert.deepEqual(forbidden, [], 'only the session and single-chat delete endpoints are ever requested');
  for (const r of requests) {
    const allowed =
      (r.method === 'GET' && r.path === '/api/auth/session') ||
      (r.method === 'DELETE' && /^\/backend-api\/conversation\/id\/[0-9a-f-]{36}$/.test(r.path) && /^Bearer /.test(r.auth ?? ''));
    assert.ok(allowed, `unexpected request ${r.method} ${r.path}`);
  }
  assert.deepEqual(pageErrors.map((e) => e.message), [], 'no uncaught page errors');
});

// --- helpers ---------------------------------------------------------------

async function enterSelection() {
  await page.click('.cgbd-entry-btn');
  await page.waitForSelector('html[data-cgbd-selecting]');
  await page.waitForSelector('a[data-cgbd-row]');
}

const countText = () => page.$eval('.cgbd-count', (el) => el.textContent);
const isChecked = (n: number) => page.$eval(rowSel(n), (el) => el.getAttribute('aria-checked'));
const mockIds = () => page.evaluate(() => window.__mock.ids());
const deletedIds = () => page.evaluate(() => [...window.__mock.state.deleted]);
const navigations = () => page.evaluate(() => [...window.__mock.state.navigations]);
const deleteRequests = () =>
  page.evaluate(() => window.__mock.state.requests.filter((r) => r.method === 'DELETE').map((r) => `${r.path}${r.query}`));
const sessionReads = () => page.evaluate(() => window.__mock.state.requests.filter((r) => r.path === '/api/auth/session').length);
/** The extension hides rows of chats it deleted (ChatGPT's list only updates on reload). */
const isHidden = (n: number) => page.$eval(rowSel(n), (a) => a.closest('[data-cgbd-deleted]') !== null && a.getClientRects().length === 0);

async function select(...ns: number[]) {
  for (const n of ns) {
    // Like a user, scroll the row clear of the floating bar before clicking it.
    await page.$eval(rowSel(n), (el) => el.scrollIntoView({ block: 'center' }));
    await page.click(rowSel(n));
    assert.equal(await isChecked(n), 'true', `row ${n} should be ticked`);
  }
}

async function openReview() {
  await page.click('.cgbd-bar .cgbd-delete');
  await page.waitForSelector('dialog.cgbd-review[open]');
}

async function confirmAndRun() {
  await page.click('dialog.cgbd-review .cgbd-ack input');
  await page.click('dialog.cgbd-review .cgbd-confirm');
  await page.waitForSelector('.cgbd-panel[open]');
}

interface Report {
  heading: string;
  stopReason: string;
  deleted: string[];
  failed: string[];
  skipped: string[];
  reasons: string[];
  alert: string | null;
}

async function waitForReport(): Promise<Report> {
  await page.waitForSelector('.cgbd-panel[data-state="report"]', { timeout: 30_000 });
  return page.evaluate(() => {
    const panel = document.querySelector('.cgbd-panel')!;
    const ids = (kind: string) => [...panel.querySelectorAll(`[data-list="${kind}"] li`)].map((li) => li.getAttribute('data-id')!);
    return {
      heading: panel.querySelector('h2')!.textContent!,
      stopReason: panel.getAttribute('data-stop-reason')!,
      deleted: ids('deleted'),
      failed: ids('failed'),
      skipped: ids('skipped'),
      reasons: [...panel.querySelectorAll('.cgbd-reason')].map((r) => r.textContent!),
      alert: panel.querySelector('.cgbd-alert')?.textContent ?? null,
    };
  });
}

// --- tests -------------------------------------------------------------------

for (const layout of ['native', 'legacy']) {
  describe(`${layout} sidebar layout`, () => {
    beforeEach(() => openMock(layout));


    test('selection mode ticks rows instead of opening chats and keeps a running count', async () => {
      await enterSelection();
      assert.equal(await countText(), '0 selected');
      assert.equal(await page.$eval('.cgbd-bar .cgbd-delete', (b) => (b as HTMLButtonElement).disabled), true);

      await select(1, 2);
      assert.equal(await countText(), '2 selected');
      await page.click(rowSel(1));
      assert.equal(await isChecked(1), 'false');
      assert.equal(await countText(), '1 selected');

      // Shift-click selects a range.
      await page.click(rowSel(4));
      await page.keyboard.down('Shift');
      await page.click(rowSel(7));
      await page.keyboard.up('Shift');
      assert.equal(await countText(), '5 selected');
      assert.deepEqual(await navigations(), [], 'no chat was opened');

      await page.screenshot({ path: shot('selection-light.png') });

      // Cancel clears the selection and restores the normal sidebar.
      await page.click('.cgbd-bar-cancel');
      assert.equal(await page.$('html[data-cgbd-selecting]'), null);
      assert.equal(await page.$('[data-cgbd-row], [data-cgbd-box]'), null);
      assert.equal(await page.$eval(rowSel(1), (a) => a.getAttribute('role')), null);
      await page.click(rowSel(3));
      assert.deepEqual(await navigations(), [`/c/${id(3)}`], 'links work normally after exiting');
    });

    test('everything is reachable from the keyboard', async () => {
      await page.focus('.cgbd-entry-btn');
      await page.keyboard.press('Enter');
      await page.waitForSelector('a[data-cgbd-row]');
      assert.equal(await page.$eval('.cgbd-entry-btn', (b) => b.getAttribute('aria-pressed')), 'true');

      await page.focus(rowSel(2));
      await page.keyboard.press('Space');
      await page.focus(rowSel(3));
      await page.keyboard.press('Enter');
      assert.equal(await countText(), '2 selected');
      assert.equal(await page.$eval(rowSel(2), (a) => a.getAttribute('role')), 'checkbox');
      assert.deepEqual(await navigations(), []);

      await page.focus('.cgbd-bar .cgbd-delete');
      await page.keyboard.press('Enter');
      await page.waitForSelector('dialog.cgbd-review[open]');
      assert.equal(await page.evaluate(() => document.activeElement?.className), 'cgbd-btn cgbd-cancel', 'focus starts on Cancel');
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog.cgbd-review', { hidden: true });
      assert.equal(await countText(), '2 selected', 'Escape cancels without deleting');
      assert.deepEqual(await deletedIds(), []);

      await page.focus(rowSel(2));
      await page.keyboard.press('Escape');
      assert.equal(await page.$('html[data-cgbd-selecting]'), null, 'Escape on a row exits selection mode');
    });

    test('selections persist while scrolling, loading more and expanding sections', async () => {
      await enterSelection();
      await select(2);

      await page.click('#mock-project-toggle');
      await page.waitForSelector(rowSel(102));
      await select(102);

      // Collapse (rows unmount) and load more chats by scrolling.
      await page.click('#mock-project-toggle');
      await page.waitForSelector(rowSel(102), { hidden: true });
      await page.$eval('#history', (el) => el.scrollTo(0, el.scrollHeight));
      await page.waitForSelector(rowSel(25));
      await page.waitForSelector(`${rowSel(25)}[data-cgbd-row]`);
      await select(25);
      assert.equal(await countText(), '3 selected');

      // Re-expand: the re-created row is ticked again.
      await page.click('#mock-project-toggle');
      await page.waitForSelector(`${rowSel(102)}[aria-checked="true"]`);
      assert.equal(await isChecked(2), 'true');
      assert.equal(await countText(), '3 selected');
    });

    test('duplicate titles: only the selected conversation ID is deleted', async () => {
      await enterSelection();
      await select(3); // the second of several "Python help" chats
      await openReview();
      const items = await page.$$eval('dialog.cgbd-review li', (lis) => lis.map((li) => [li.getAttribute('data-id'), li.textContent]));
      assert.deepEqual(items.map(([i]) => i), [id(3)]);
      assert.match(items[0]![1]!, /Python help/);
      assert.match(items[0]![1]!, /…000003/, 'review shows an ID suffix to tell duplicates apart');

      await confirmAndRun();
      const report = await waitForReport();
      assert.deepEqual(report.deleted, [id(3)]);
      assert.deepEqual(report.failed, []);
      const remaining = await mockIds();
      for (const other of [1, 8, 28, 103]) assert.ok(remaining.includes(id(other)), `other "Python help" ${other} survives`);
      assert.deepEqual(await deletedIds(), [id(3)]);

      await page.screenshot({ path: shot('report-light.png') });
      await page.click('.cgbd-panel .cgbd-close');
      assert.equal(await page.$('html[data-cgbd-selecting]'), null, 'selection mode ends when nothing is left');
    });

    test('review dialog: remove items, explicit confirmation required, cancel keeps the selection', async () => {
      await enterSelection();
      await select(2, 4, 7);
      await openReview();
      const confirmDisabled = () => page.$eval('dialog.cgbd-review .cgbd-confirm', (b) => b.getAttribute('aria-disabled'));
      assert.equal(await confirmDisabled(), 'true', 'confirm is disabled until the box is ticked');
      await page.click('dialog.cgbd-review .cgbd-confirm');
      assert.ok(await page.$('dialog.cgbd-review[open]'), 'clicking confirm before ticking does nothing');
      assert.ok(await page.$('dialog.cgbd-review .cgbd-ack-attention'), 'and points at the checkbox');
      assert.equal(await page.evaluate(() => document.activeElement?.matches('.cgbd-ack input') ?? false), true);
      assert.deepEqual(await deletedIds(), []);
      await page.click('dialog.cgbd-review .cgbd-ack input');
      assert.equal(await confirmDisabled(), 'false');

      await page.click(`dialog.cgbd-review li[data-id="${id(4)}"] .cgbd-remove`);
      assert.equal(await page.$$eval('dialog.cgbd-review li', (l) => l.length), 2);
      assert.equal(await page.$eval('dialog.cgbd-review h2', (h) => h.textContent), 'Delete 2 chats?');
      assert.equal(await isChecked(4), 'false', 'removed chat is unticked in the sidebar');
      assert.equal(await countText(), '2 selected');

      await page.screenshot({ path: shot('review-light.png') });
      await page.click('dialog.cgbd-review .cgbd-cancel');
      await page.waitForSelector('dialog.cgbd-review', { hidden: true });
      assert.deepEqual(await deletedIds(), []);
      assert.equal(await countText(), '2 selected');
      assert.ok(await page.$('html[data-cgbd-selecting]'));
    });

    test('partial failure: other chats are deleted, failures are listed and can be retried', async () => {
      await enterSelection();
      await select(1, 6, 7, 11); // 6 = server rejects; 11 = "How to delete all chats"
      await openReview();
      await confirmAndRun();
      let report = await waitForReport();
      assert.equal(report.stopReason, 'completed');
      assert.deepEqual(report.deleted.sort(), [id(1), id(7), id(11)].sort());
      assert.deepEqual(report.failed, [id(6)]);
      assert.match(report.reasons[0]!, /server error \(500\)/);
      assert.equal(
        (await deleteRequests()).filter((r) => r.includes(id(6))).length,
        3,
        'a server error is retried twice before the chat is reported as failed',
      );
      assert.equal(await page.$eval('.cgbd-panel .cgbd-retry', (b) => b.textContent), 'Retry 1 failed chat');
      await page.screenshot({ path: shot('partial-failure.png') });

      // Server recovers, retry succeeds.
      await page.evaluate(() => window.__mock.setSettings({ failures: false }));
      await page.click('.cgbd-panel .cgbd-retry');
      report = await waitForReport();
      assert.deepEqual(report.deleted, [id(6)]);
      assert.deepEqual((await deletedIds()).sort(), [id(1), id(6), id(7), id(11)].sort());
    });

    test('stop: the current chat finishes and the rest stay selected', async () => {
      await page.evaluate(() => window.__mock.setSettings({ delayMs: 700 }));
      await enterSelection();
      await select(12, 13, 14, 15, 16);
      await openReview();
      await confirmAndRun();
      // Press Stop while the second chat is being deleted.
      await page.waitForFunction(() => document.querySelector('.cgbd-panel .cgbd-status')?.textContent?.startsWith('Deleting 2 of 5'), {
        timeout: 10_000,
      });
      await page.click('.cgbd-panel .cgbd-stop');
      assert.equal(await page.$eval('.cgbd-panel .cgbd-stop', (b) => b.textContent), 'Stopping…');

      const report = await waitForReport();
      assert.equal(report.stopReason, 'user', report.alert ?? '');
      assert.equal(report.deleted.length, 2, 'the chat in progress when Stop was pressed still finishes');
      assert.equal(report.skipped.length, 3);
      const deleted = await deletedIds();
      assert.deepEqual(deleted, report.deleted);

      await page.click('.cgbd-panel .cgbd-close');
      assert.equal(await countText(), '3 selected');
      for (const skipped of report.skipped) {
        assert.equal(await page.$eval(`nav a[href$="/c/${skipped}"]`, (a) => a.getAttribute('aria-checked')), 'true');
      }
    });

    test('deletes through ChatGPT’s own endpoint, one request per chat, and hides the deleted rows', async () => {
      await enterSelection();
      await select(2, 4);
      await openReview();
      assert.equal(await page.$eval('dialog.cgbd-review .cgbd-files', (i) => (i as HTMLInputElement).checked), true, '"Also delete files" starts ticked, as in ChatGPT');
      await confirmAndRun();
      const report = await waitForReport();
      assert.deepEqual(report.deleted, [id(2), id(4)]);
      const files = '?delete_generated_artifacts=true&delete_uploaded_artifacts=true';
      assert.deepEqual(await deleteRequests(), [`/backend-api/conversation/id/${id(2)}${files}`, `/backend-api/conversation/id/${id(4)}${files}`]);
      assert.equal(await sessionReads(), 1, 'the session is read once per batch');

      // ChatGPT's sidebar still lists them until it reloads; the extension hides them.
      assert.ok(await page.$(rowSel(2)), 'the stale row is still in the page');
      assert.equal(await isHidden(2), true);
      assert.equal(await isHidden(4), true);
      assert.equal(await isHidden(3), false);
      await page.click('.cgbd-panel .cgbd-close');

      // Deleted chats can't be selected again.
      await enterSelection();
      await page.click('.cgbd-select-loaded');
      assert.equal(await countText(), '18 selected', '20 loaded rows minus the 2 deleted ones');
      await page.click('.cgbd-bar-cancel');

      // After a reload, ChatGPT's own list no longer has them.
      await page.evaluate(() => window.__mock.reloadSidebar());
      assert.equal(await page.$(rowSel(2)), null);
    });

    test('unticking "Also delete files" deletes the chats only', async () => {
      await enterSelection();
      await select(2);
      await openReview();
      await page.click('dialog.cgbd-review .cgbd-files');
      await confirmAndRun();
      const report = await waitForReport();
      assert.deepEqual(report.deleted, [id(2)]);
      assert.deepEqual(await deleteRequests(), [`/backend-api/conversation/id/${id(2)}`]);
    });

    test('signed out: the batch stops before anything is deleted', async () => {
      await page.evaluate(() => window.__mock.setSettings({ signedOut: true }));
      await enterSelection();
      await select(2, 9, 12);
      await openReview();
      await confirmAndRun();
      const report = await waitForReport();
      assert.equal(report.stopReason, 'fatal');
      assert.equal(report.heading, 'Deletion stopped for safety');
      assert.deepEqual(report.deleted, []);
      assert.deepEqual(report.failed, [id(2)]);
      assert.deepEqual(report.skipped, [id(9), id(12)]);
      assert.match(report.alert ?? '', /signed in/);
      assert.deepEqual(await deleteRequests(), [], 'no delete request is sent without a session');
      assert.deepEqual(await deletedIds(), []);
      await page.screenshot({ path: shot('fatal-stop.png') });
    });

    test('an expired token is refreshed once and the batch continues', async () => {
      await page.evaluate(() => window.__mock.setSettings({ expireTokenOnce: true }));
      await enterSelection();
      await select(2, 4);
      await openReview();
      await confirmAndRun();
      const report = await waitForReport();
      assert.equal(report.stopReason, 'completed', report.alert ?? '');
      assert.deepEqual(report.deleted, [id(2), id(4)]);
      assert.equal(await sessionReads(), 2, 'the session is read again after the 401');
    });

    test('a rate limit is waited out and the batch continues', async () => {
      await page.evaluate(() => window.__mock.setSettings({ rateLimitOnce: true }));
      await enterSelection();
      await select(2, 4);
      await openReview();
      await confirmAndRun();
      const report = await waitForReport();
      assert.equal(report.stopReason, 'completed', report.alert ?? '');
      assert.deepEqual(report.deleted, [id(2), id(4)]);
      assert.equal((await deleteRequests()).filter((r) => r.includes(id(2))).length, 2, 'retried after Retry-After');
    });

    test('a chat already deleted elsewhere counts as deleted', async () => {
      await enterSelection();
      await select(2, 4);
      // Another tab deletes chat 4 first.
      await page.evaluate((gone) => {
        const s = window.__mock.state;
        s.chats = s.chats.filter((c) => c.id !== gone);
        s.deleted.push(gone);
      }, id(4));
      await openReview();
      await confirmAndRun();
      const report = await waitForReport();
      assert.deepEqual(report.deleted, [id(2), id(4)]);
      assert.deepEqual(report.failed, []);
    });

    test('a selected chat that is no longer loaded is still deleted by its ID', async () => {
      await enterSelection();
      await page.click('#mock-project-toggle');
      await page.waitForSelector(`${rowSel(101)}[data-cgbd-row]`);
      await select(101, 4);
      await page.click('#mock-project-toggle'); // unmount the project chat
      await page.waitForSelector(rowSel(101), { hidden: true });
      await openReview();
      await confirmAndRun();
      const report = await waitForReport();
      assert.equal(report.stopReason, 'completed');
      assert.deepEqual(report.deleted, [id(101), id(4)]);
      assert.deepEqual(report.failed, []);
      // Re-expanded later, the deleted project chat stays hidden.
      await page.click('.cgbd-panel .cgbd-close');
      await page.click('#mock-project-toggle');
      await page.waitForSelector(rowSel(101));
      await page.waitForFunction((sel) => document.querySelector(sel)?.closest('[data-cgbd-deleted]') !== null, {}, rowSel(101));
    });

    test('fits light and dark themes', async () => {
      await enterSelection();
      await select(2);
      const colors = () =>
        page.evaluate(() => {
          const bar = getComputedStyle(document.querySelector('.cgbd-bar')!);
          const box = getComputedStyle(document.querySelector('a[aria-checked="true"] > [data-cgbd-box]')!);
          return { bar: bar.backgroundColor, text: bar.color, box: box.backgroundColor };
        });
      const light = await colors();
      assert.deepEqual(light, { bar: 'rgb(255, 255, 255)', text: 'rgb(13, 13, 13)', box: 'rgb(13, 13, 13)' });

      await page.click('#mock-theme');
      const dark = await colors();
      assert.deepEqual(dark, { bar: 'rgb(33, 33, 33)', text: 'rgb(236, 236, 236)', box: 'rgb(236, 236, 236)' });
      await page.screenshot({ path: shot('selection-dark.png') });
      await openReview();
      await page.screenshot({ path: shot('review-dark.png') });
    });

    test('the disabled confirm button is clearly visible before the box is ticked', async () => {
      await enterSelection();
      await select(2);
      await openReview();
      const style = await page.$eval('dialog.cgbd-review .cgbd-confirm', (b) => {
        const cs = getComputedStyle(b);
        const r = b.getBoundingClientRect();
        return {
          ariaDisabled: b.getAttribute('aria-disabled'),
          opacity: cs.opacity,
          visibility: cs.visibility,
          color: cs.color,
          redBackground: /^(rgb|color)/.test(cs.backgroundColor) && cs.backgroundColor !== 'rgba(0, 0, 0, 0)',
          inView: r.width > 0 && r.top >= 0 && r.bottom <= innerHeight,
        };
      });
      assert.deepEqual(style, { ariaDisabled: 'true', opacity: '1', visibility: 'visible', color: 'rgb(255, 255, 255)', redBackground: true, inView: true });
      // Page CSS that hides checkboxes (as ChatGPT's does) can't hide the box.
      await page.addStyleTag({ content: 'input[type="checkbox"] { appearance: none; opacity: 0; position: absolute; width: 0; height: 0; border: 0; }' });
      const box = await page.$eval('dialog.cgbd-review .cgbd-ack input', (i) => {
        const cs = getComputedStyle(i);
        const r = i.getBoundingClientRect();
        return { w: r.width, h: r.height, opacity: cs.opacity, border: cs.borderTopStyle, position: cs.position };
      });
      assert.deepEqual(box, { w: 20, h: 20, opacity: '1', border: 'solid', position: 'static' });
      // Even page CSS that hides disabled buttons can't hide it.
      await page.addStyleTag({ content: 'button:disabled, button[aria-disabled="true"] { opacity: 0 !important; visibility: hidden !important; background: transparent !important; }' });
      assert.equal(await page.$eval('dialog.cgbd-review .cgbd-confirm', (b) => getComputedStyle(b).visibility + ' ' + getComputedStyle(b).opacity), 'visible 1');
      await page.click('dialog.cgbd-review .cgbd-ack input');
      assert.equal(await page.$eval('dialog.cgbd-review .cgbd-confirm', (b) => getComputedStyle(b).backgroundColor), 'rgb(217, 45, 32)');
    });

    test('reads rows that carry no ID attributes by climbing from the link', { skip: layout !== 'native' }, async () => {
      await page.evaluate(() => window.__mock.setSettings({ unmarkedRows: true }));
      assert.equal(await page.$('[data-sidebar-archive-chatgpt-id]'), null);
      await enterSelection();
      await select(3, 8);
      await openReview();
      await confirmAndRun();
      const report = await waitForReport();
      assert.deepEqual(report.deleted, [id(3), id(8)]);
      assert.deepEqual(report.failed, []);
      assert.equal(await isHidden(3), true);
      assert.equal(
        await page.$eval(rowSel(3), (a) => a.closest('[data-cgbd-deleted]')?.getAttribute('role')),
        'listitem',
        'the whole row is hidden, not just its link',
      );
    });

    test('the review dialog keeps its buttons in view with a long list', async () => {
      await page.setViewport({ width: 1200, height: 560 });
      await enterSelection();
      await page.click('.cgbd-select-loaded');
      await openReview();
      const inView = await page.$eval('dialog.cgbd-review .cgbd-confirm', (b) => {
        const r = b.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight;
      });
      assert.ok(inView, 'confirm button is visible without scrolling the dialog');
    });
  });
}
