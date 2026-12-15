import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type BrowserContext, type Page } from "playwright";
import { assertSafePage, MOCK_ORIGIN, restrictBrowser } from "./browser-safety.js";
import { resolveBrowserOptions, type BrowserLaunchOptions } from "./browser-options.js";

const DEMO_URL = MOCK_ORIGIN;
const screenshotsDirectory = fileURLToPath(new URL("../screenshots/", import.meta.url));

export async function launchBrowser(options: BrowserLaunchOptions = {}) {
  const { headless, slowMo, holdOpenMs } = resolveBrowserOptions(options);
  // The API client stays in Node; do not pass its configuration to Chromium.
  const browserEnvironment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !name.startsWith("OPENAI_")) browserEnvironment[name] = value;
  }
  const browser = await chromium.launch({
    env: browserEnvironment,
    headless,
    slowMo,
    timeout: 15_000,
  });
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  let closePromise: Promise<void> | undefined;

  async function dispose() {
    try {
      await context?.close();
    } finally {
      await browser.close();
    }
  }

  async function finish() {
    try {
      let safe = false;
      if (page && !page.isClosed()) {
        try { assertSafePage(page); safe = true; } catch { /* Unsafe sessions close immediately. */ }
      }
      if (!headless && holdOpenMs > 0 && safe && page) {
        const observedPage = page;
        const started = performance.now();
        console.log(`Holding headed browser open for ${holdOpenMs} ms before cleanup.`);
        await new Promise<void>((resolve) => {
          const done = () => { clearTimeout(timer); observedPage.off("close", done); resolve(); };
          const timer = setTimeout(done, holdOpenMs);
          observedPage.once("close", done);
          if (observedPage.isClosed()) done();
        });
        console.log(`Browser observation hold finished after ${Math.round(performance.now() - started)} ms.`);
      }
    } finally {
      await dispose();
    }
  }

  // Repeated cleanup calls share one hold and the same disposal promise.
  const close = () => closePromise ??= finish();

  try {
    context = await browser.newContext({
      viewport: { width: 1280, height: 1000 },
      deviceScaleFactor: 1,
      acceptDownloads: false,
      serviceWorkers: "block",
    });
    context.setDefaultTimeout(10_000);
    context.setDefaultNavigationTimeout(15_000);
    page = await context.newPage();
    await restrictBrowser(context, page);

    try {
      const response = await page.goto(DEMO_URL, { waitUntil: "load" });
      if (!response?.ok()) {
        throw new Error(`Unexpected HTTP status: ${response?.status() ?? "no response"}`);
      }
      assertSafePage(page);
    } catch (error) {
      throw new Error(
        `Unable to load ${DEMO_URL}. Start the local server with "npm run demo" in another terminal and try again.`,
        { cause: error },
      );
    }

    if (slowMo > 0) console.log(`Headed Chromium launched with slowMo=${slowMo} ms for visual observation.`);
    return { browser, context, page, close };
  } catch (error) {
    // Also clean up if context creation or initial navigation fails.
    await dispose();
    throw error;
  }
}

export async function captureScreenshot(page: Page, filename?: string): Promise<Buffer> {
  assertSafePage(page);
  if (filename !== undefined) {
    if (basename(filename) !== filename || !filename.endsWith(".png")) {
      throw new Error("Use a .png screenshot filename without directories.");
    }
    await mkdir(screenshotsDirectory, { recursive: true });
  }

  assertSafePage(page);
  const screenshot = await page.screenshot({
    type: "png",
    fullPage: false,
    scale: "css",
    path: filename === undefined ? undefined : join(screenshotsDirectory, filename),
    timeout: 10_000,
  });
  assertSafePage(page);
  return screenshot;
}
