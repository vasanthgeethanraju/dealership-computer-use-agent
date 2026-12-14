import { EventEmitter } from "node:events";
import type { BrowserContext, Page, Route, WebSocketRoute } from "playwright";
import { restrictBrowser } from "../src/browser-safety.js";

export async function mockBrowser() {
  const calls: unknown[][] = [];
  const image = Buffer.from("mock PNG");
  let currentUrl = "http://127.0.0.1:3000/";
  let closed = false;
  let failure = "";
  let routeHandler!: (route: Route) => Promise<void>;
  let socketHandler!: (socket: WebSocketRoute) => void;
  const operation = (name: string) => async (...args: unknown[]) => {
    calls.push([name, ...args]);
    if (name === failure) throw new Error(`Simulated ${name} failure`);
  };
  const context = Object.assign(new EventEmitter(), {
    pages: () => [page],
    route: async (_pattern: string, handler: typeof routeHandler) => { routeHandler = handler; },
    routeWebSocket: async (_pattern: string, handler: typeof socketHandler) => { socketHandler = handler; },
  });
  const frame = { url: () => currentUrl, page: () => page };
  const rawPage = Object.assign(new EventEmitter(), {
    url: () => currentUrl,
    isClosed: () => closed,
    close: async () => { closed = true; calls.push(["close"]); },
    mainFrame: () => frame,
    context: () => context,
    viewportSize: () => ({ width: 1280, height: 1000 }),
    screenshot: async (...args: unknown[]) => { await operation("screenshot")(...args); return image; },
    mouse: {
      click: operation("click"), dblclick: operation("dblclick"), move: operation("move"),
      wheel: operation("wheel"), down: operation("mouse.down"), up: operation("mouse.up"),
    },
    keyboard: {
      insertText: operation("insertText"), press: operation("press"),
      down: operation("key.down"), up: operation("key.up"),
    },
  });
  const page = rawPage as unknown as Page;
  await restrictBrowser(context as unknown as BrowserContext, page);
  return {
    page, rawPage, context, calls, image,
    fail: (name: string) => { failure = name; },
    setUrl: (url: string) => { currentUrl = url; },
    navigate: (url: string) => { currentUrl = url; rawPage.emit("framenavigated", frame); },
    request: async (url: string, location?: string, owner: Page = page) => {
      const route = {
        request: () => ({ url: () => url, frame: () => ({ page: () => owner }) }),
        fetch: async (options: unknown) => {
          calls.push(["fetch", options]);
          return { status: () => location ? 302 : 200, headers: () => ({ location }) };
        },
        fulfill: operation("fulfill"), abort: operation("abort"),
      };
      await routeHandler(route as unknown as Route);
    },
    websocket: () => socketHandler({ close: () => calls.push(["socket.close"]) } as unknown as WebSocketRoute),
  };
}
