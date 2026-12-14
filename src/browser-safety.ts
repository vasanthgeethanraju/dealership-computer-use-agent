import type { BrowserContext, Page } from "playwright";

export const MOCK_ORIGIN = "http://127.0.0.1:3000";
const sessions = new WeakMap<Page, { violation?: Error }>();

export function isAllowedBrowserUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === MOCK_ORIGIN && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function assertSafePage(page: Page): void {
  const session = sessions.get(page);
  if (!session) throw new Error("Page has no local safety policy. Use launchBrowser().");
  if (session.violation) throw session.violation;
  if (page.isClosed() || !isAllowedBrowserUrl(page.url())) {
    throw new Error(`Browser page must remain at ${MOCK_ORIGIN}.`);
  }
  if (page.context().pages().some((other) => other !== page)) {
    throw new Error("Unexpected browser page; only one page is supported.");
  }
}

export async function restrictBrowser(context: BrowserContext, page: Page): Promise<void> {
  const session: { violation?: Error } = {};
  sessions.set(page, session);
  const block = (message: string) => {
    session.violation ??= new Error(`Browser safety restriction: ${message}`);
  };

  context.on("page", (other) => {
    if (other !== page) {
      block("unexpected page or popup");
      void other.close().catch(() => block("unable to close unexpected page"));
    }
  });
  page.on("download", (download) => {
    block("downloads are unsupported");
    void download.cancel().catch(() => block("unable to cancel download"));
  });
  page.on("filechooser", () => block("file uploads are unsupported"));
  page.on("dialog", (dialog) => {
    block("browser dialogs are unsupported");
    void dialog.dismiss().catch(() => block("unable to dismiss dialog"));
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame() && !isAllowedBrowserUrl(frame.url())) {
      block("navigation outside the mock origin");
      void page.close().catch(() => block("unable to close unsafe page"));
    }
  });

  await context.route("**/*", async (route) => {
    const request = route.request();
    if (!isAllowedBrowserUrl(request.url()) || request.frame().page() !== page) {
      block("request outside the mock page and origin");
      await route.abort("blockedbyclient");
      return;
    }
    try {
      // Check redirects before the browser can follow them to another origin.
      const response = await route.fetch({ maxRedirects: 0, timeout: 10_000 });
      const location = response.headers()["location"];
      if (response.status() >= 300 && response.status() < 400 && location &&
          !isAllowedBrowserUrl(new URL(location, request.url()).href)) {
        block("redirect outside the mock origin");
        await route.abort("blockedbyclient");
        return;
      }
      await route.fulfill({ response });
    } catch {
      block("unable to serve an allowed local request");
      await route.abort("failed");
    }
  });
  await context.routeWebSocket("**/*", (socket) => {
    block("WebSockets are unsupported");
    socket.close();
  });
}
