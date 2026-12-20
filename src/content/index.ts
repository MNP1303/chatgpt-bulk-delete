// Content-script entry point (runs on https://chatgpt.com/* only).
// No storage or extension APIs are used. The only network requests go to
// chatgpt.com itself (see api.ts): the same ones ChatGPT's Delete button sends.

import { BulkDeleteApp, DEFAULT_CONFIG, type AppConfig } from './app.ts';

/** Replaced with package.json's version at build time. */
declare const __CGBD_VERSION__: string;
const VERSION = typeof __CGBD_VERSION__ === 'string' ? __CGBD_VERSION__ : 'dev';

interface ConfigOverride {
  delayBetweenMs?: number;
  apiOrigin?: string;
  bootDelayMs?: number;
}

declare global {
  interface Window {
    __cgbdApp?: BulkDeleteApp;
    /**
     * Test-only timing overrides, read by the mock sidebar. In Chrome the
     * content script runs in an isolated world, so pages can't set this.
     */
    __CGBD_CONFIG__?: ConfigOverride;
  }
}

function resolveConfig(override: ConfigOverride | undefined): AppConfig {
  return {
    delayBetweenMs: override?.delayBetweenMs ?? DEFAULT_CONFIG.delayBetweenMs,
    apiOrigin: override?.apiOrigin,
  };
}

function boot(): void {
  if (window.__cgbdApp || !document.body) return;
  const app = new BulkDeleteApp(resolveConfig(window.__CGBD_CONFIG__));
  window.__cgbdApp = app;
  app.start();
  document.documentElement.setAttribute('data-cgbd-version', VERSION);
  console.info(`[ChatGPT Bulk Delete] v${VERSION} loaded`);
}

// Wait until ChatGPT has fully loaded and started up before touching its
// sidebar: changing the page while React is still attaching to the
// server-rendered HTML makes it throw a hydration error (#418).
const BOOT_DELAY_MS = window.__CGBD_CONFIG__?.bootDelayMs ?? 1500;
const scheduleBoot = () => setTimeout(boot, BOOT_DELAY_MS);
if (document.readyState === 'complete') scheduleBoot();
else window.addEventListener('load', scheduleBoot, { once: true });
