import assert from "node:assert/strict";
import test from "node:test";
import { assertSafePage, isAllowedBrowserUrl } from "../src/browser-safety.js";
import { captureScreenshot } from "../src/browser.js";
import { executeAction } from "../src/computer-actions.js";
import { mockBrowser } from "./mock-browser.js";

test("allows only the exact mock origin without credentials", () => {
  assert.equal(isAllowedBrowserUrl("http://127.0.0.1:3000/styles.css"), true);
  for (const url of ["http://localhost:3000", "https://127.0.0.1:3000", "http://127.0.0.1:3001",
    "https://example.com", "http://user:password@127.0.0.1:3000", "file:///tmp/page.html", "data:text/html,test", "bad URL"]) {
    assert.equal(isAllowedBrowserUrl(url), false, url);
  }
});

test("rejects off-origin pages before input or screenshot capture", async () => {
  const { page, calls, setUrl } = await mockBrowser();
  setUrl("https://example.com/");
  await assert.rejects(executeAction(page, { type: "type", text: "must not run" }), /must remain/);
  await assert.rejects(captureScreenshot(page), /must remain/);
  assert.deepEqual(calls, []);
});

test("allows same-origin requests while disabling automatic fetch redirects", async () => {
  const { page, calls, request } = await mockBrowser();
  await request("http://127.0.0.1:3000/styles.css");
  assert.deepEqual(calls[0], ["fetch", { maxRedirects: 0, timeout: 10_000 }]);
  assert.equal(calls[1][0], "fulfill");
  assert.doesNotThrow(() => assertSafePage(page));
});

test("blocks external requests before fetching and latches the violation", async () => {
  const { page, calls, request } = await mockBrowser();
  await request("https://example.com/");
  assert.deepEqual(calls, [["abort", "blockedbyclient"]]);
  assert.throws(() => assertSafePage(page), /request outside/);
});

test("rejects external redirects before delivering them to the browser", async () => {
  const { page, calls, request } = await mockBrowser();
  await request("http://127.0.0.1:3000/redirect", "https://example.com/");
  assert.equal(calls[1][0], "abort");
  assert.equal(calls.some(([name]) => name === "fulfill"), false);
  assert.throws(() => assertSafePage(page), /redirect outside/);
});

test("closes unexpected pages and prevents further actions", async () => {
  const { page, calls, context } = await mockBrowser();
  let closed = false;
  context.emit("page", { close: async () => { closed = true; } });
  assert.equal(closed, true);
  await assert.rejects(executeAction(page, { type: "type", text: "must not run" }), /unexpected page/);
  assert.deepEqual(calls, []);
});

test("cancels downloads and rejects subsequent screenshots", async () => {
  const { page, rawPage } = await mockBrowser();
  let cancelled = false;
  rawPage.emit("download", { cancel: async () => { cancelled = true; } });
  assert.equal(cancelled, true);
  await assert.rejects(captureScreenshot(page), /downloads are unsupported/);
});

test("blocks WebSockets", async () => {
  const { page, calls, websocket } = await mockBrowser();
  websocket();
  assert.deepEqual(calls, [["socket.close"]]);
  assert.throws(() => assertSafePage(page), /WebSockets/);
});

test("closes non-HTTP main-frame navigation and stops later actions", async () => {
  const { page, calls, navigate } = await mockBrowser();
  navigate("data:text/html,unexpected");
  assert.deepEqual(calls, [["close"]]);
  await assert.rejects(executeAction(page, { type: "screenshot" }), /navigation outside/);
});
