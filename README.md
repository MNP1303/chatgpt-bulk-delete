# ChatGPT Bulk Delete

A Chrome extension (Manifest V3, TypeScript) for chatgpt.com. Tick several chats in the sidebar, review the list, and delete them in one batch.

Each chat is deleted with **the same request ChatGPT's own Delete button sends**, from your signed-in tab. The extension asks for no permissions, stores nothing, and never uses ChatGPT's account-wide "Delete all chats".

> **Unofficial.** This project is not affiliated with or endorsed by OpenAI. It relies on undocumented ChatGPT endpoints, and deletion is permanent. Try it on one throwaway chat first.

![Reviewing two selected chats before deleting them, shown on the included mock sidebar](docs/screenshot.png)

## Install

1. Download `chatgpt-bulk-delete-v<version>.zip` from the [latest release](https://github.com/MNP1303/chatgpt-bulk-delete/releases/latest) and unzip it somewhere you'll keep it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the unzipped folder.
4. Open or reload https://chatgpt.com. **Select chats** appears in the sidebar above your chat list.

Chrome doesn't update extensions installed this way. To update, download the new release, replace the folder's contents, and click the reload icon on the extension's card.

## How it works

1. **Select chats.** A **Select chats** button appears above your chat list in the sidebar. Click it to turn on selection mode.
2. **Tick rows.** Clicking a row ticks it instead of opening the chat. A floating bar shows a running count. Selections are kept by conversation ID, so they survive scrolling, loading older chats, and collapsing or expanding sections.
   - **Shift-click** ticks or unticks a range.
   - **Select all loaded** ticks every chat currently loaded in the sidebar. **Clear** unticks everything.
3. **Delete selected.** A review dialog lists every selected title with a short ID suffix, so chats with the same title can be told apart. You can remove chats from the list.
   - **Also delete files uploaded or created in these chats** is ticked by default, matching ChatGPT's own delete dialog.
   - **Delete** stays disabled until you tick "I understand … will be permanently deleted."
4. **Batch deletion.** Chats are deleted one at a time while a progress panel shows where it is. **Stop after this chat** lets the current chat finish and skips the rest.
   - Deleted chats disappear from the sidebar straight away. ChatGPT's own list catches up the next time you reload.
   - The final report shows which chats were **deleted**, which **failed**, and which were **not attempted**. Chats that failed or were skipped stay ticked, and **Retry** runs them again.

## What it sends, and why this is safe

ChatGPT's 2026 sidebar opens its menus through native popovers, and those ignore script clicks. Clicking through the menus therefore can't work reliably. Instead, the extension makes the request those menus would make. All network code is in [`src/content/api.ts`](src/content/api.ts), and it can only send two requests, both to `chatgpt.com`:

| Request                                       | Purpose                                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/auth/session`                       | Read your current session token, the same way the ChatGPT page does.                                                      |
| `DELETE /backend-api/conversation/id/<uuid>`  | Delete **one** conversation. Adds `delete_generated_artifacts` and `delete_uploaded_artifacts` when "Also delete files" is ticked. |

- **Same origin, no permissions.** The content script runs on chatgpt.com, so these requests go to ChatGPT with your existing sign-in. The manifest declares no `permissions`, no `host_permissions` and no background worker. Nothing bypasses ChatGPT's security. A 401, 403 or captcha challenge stops the batch.
- **One chat per request.** The URL is built only from a strict UUID taken from the chat's `/c/<id>` link. Anything else is refused before a request is made. The code has no bulk endpoint, no `PATCH /backend-api/conversations`, and no other path.
- **The token stays in memory.** It is held only for one batch, then dropped. It is never stored or logged, and only ever sent back to chatgpt.com.
- **Gentle pacing.** There is a short pause between chats.
  - Rate limits (429) are waited out up to twice, honouring `Retry-After`. If ChatGPT keeps rate-limiting, the batch stops.
  - Server and network errors are retried twice, then that chat is reported as failed.
  - An expired token (401) is re-read once. A second 401 stops the batch, and so does a 403.
  - A chat ChatGPT reports as already deleted counts as deleted.

These are ChatGPT's internal endpoints. OpenAI doesn't document them, and they may change. If they do, deletions fail with the HTTP status in the report and nothing else is touched.

## Build

Requirements: Node.js 22.18 or newer. Chrome is also needed for the end-to-end tests.

```bash
npm install
```

```bash
npm run build
```

This writes the unpacked extension to **`dist/extension/`** and the mock test bench to `dist/mock/`.

## Load your own build in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the **`dist/extension`** folder.
4. Open or reload https://chatgpt.com. **Select chats** appears in the sidebar above your chat list.

After rebuilding, click the reload icon on the extension's card in `chrome://extensions`, then reload the ChatGPT tab. The DevTools console prints `[ChatGPT Bulk Delete] v<version> loaded`, so you can confirm Chrome is running the new build.

## Keyboard

| Where                | Key                 | Action                                                 |
| -------------------- | ------------------- | ------------------------------------------------------ |
| Sidebar              | Tab                 | Move to **Select chats** and to each chat row          |
| Row (selection mode) | Space / Enter       | Tick or untick (rows are announced as checkboxes)      |
| Row (selection mode) | Shift + Space/Enter | Tick or untick the range from the last row you toggled |
| Row or action bar    | Escape              | Leave selection mode                                   |
| Review dialog        | Escape              | Cancel (focus starts on **Cancel**)                    |
| Report panel         | Escape              | Close                                                  |

## Testing without touching real chats

### Mock sidebar (manual)

```bash
npm run mock
```

Then open http://localhost:5179. It loads the **same** `content.js` and `content.css` as the extension, and stands in a fake backend for ChatGPT's two endpoints. Deleting only removes items from an in-memory list, and the page logs each deletion and flags any request outside those two endpoints.

The page imitates ChatGPT's sidebar in two layouts: **current** (the default, matching chatgpt.com's markup as of late 2026) and **legacy** (`?layout=legacy`).

Scenarios and controls:

- **Duplicate titles:** "Python help" appears 4 times and "New chat" twice. Only the selected IDs are deleted.
- **Partial failure:** "Tax questions" returns a server error while _Simulate server failures_ is on.
- **Not loaded:** select a project chat, collapse the project, then delete. It is still deleted by its ID.
- **Stop:** raise _Server delay_, start a batch, and press **Stop after this chat**.
- **Signed out**, **Rate-limit next request**, **Expire token once:** exercise the stop, wait and re-read paths.
- **Rows without ID attributes:** rows carry only the link, as in some ChatGPT builds.
- **Reload sidebar:** shows the list as the server now has it.
- **Decoys:** the "Delete all chats" button and every row's own buttons count clicks. The extension must never press them.

### Automated checks

```bash
npm run check
```

This runs:

- `tsc` (strict type check);
- the build;
- unit tests (`node --test`) for conversation-ID parsing, the delete URL guard, response handling, queue stop/fatal/retry logic, manifest restrictions, and a source check that only `api.ts` makes requests, and only to the two endpoints above;
- end-to-end tests that drive the mock in headless Chrome, once per layout, with `puppeteer-core`.
  - They use your installed Chrome and download nothing. Set `CHROME_PATH` if Chrome isn't in a standard location.
  - After every test they assert that only the two allowed requests were made, each DELETE carried a Bearer token and one UUID, and no decoy was clicked.
  - Screenshots go to `dist/screenshots/`.

## Limitations and troubleshooting

- **Deletion is permanent.** The review dialog is the last chance to remove a chat from the batch.
- **Keep the tab open** while a batch runs. Reloading the page or closing the tab ends the batch, and the report lists what was done.
- **The sidebar must be open** to tick chats. Only chats loaded in the sidebar can be ticked, so scroll down to load older history first.
- **The chat you have open** can be deleted too. When it is, the report tells you to open another chat or reload.
- **Interface changes.** If ChatGPT's sidebar markup changes and rows can't be ticked, the selectors are all in [`src/content/chatgpt.ts`](src/content/chatgpt.ts). `scripts/diagnose-sidebar.js` is a read-only DevTools snippet that prints one row's markup with titles and IDs removed.
- **Endpoint changes.** If every deletion fails with the same HTTP status, ChatGPT has probably changed its API. Check the status in the report against [`src/content/api.ts`](src/content/api.ts).

## Project layout

```
src/
  manifest.json          MV3 manifest (content script on https://chatgpt.com/* only, no permissions)
  content/
    index.ts             entry point
    app.ts               selection mode, entry button, floating bar, orchestration
    chatgpt.ts           every ChatGPT sidebar selector in one place
    api.ts               the only network code: session read and single-chat DELETE
    deleter.ts           turns one API result into a queue step
    queue.ts             sequential queue: progress, stop, fatal stop, report
    dialogs.ts           review dialog and progress/report panel
    dom.ts, text.ts      helpers
    styles.css           theme-aware styles (uses ChatGPT's CSS variables)
mock/                    mock ChatGPT sidebar and fake backend
tests/unit/              node:test unit tests
tests/e2e/               puppeteer-core tests against the mock
scripts/build.mjs        esbuild bundle, manifest version, generated icons
scripts/serve-mock.mjs   localhost static server for the mock
```

## License

Copyright (C) 2026 MNP1303. Licensed under the [GNU General Public License v3.0](LICENSE) only. You may use, change and share it, but if you distribute a modified version, you must release its source under the same license. It comes with no warranty.
