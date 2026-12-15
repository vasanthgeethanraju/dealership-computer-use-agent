import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { launchBrowser } from "../src/browser.js";
import { parseBrowserArgs, resolveBrowserOptions } from "../src/browser-options.js";
import { parseAgentDemoArgs } from "../src/demo-options.js";
import { parseEvaluationArgs } from "../src/eval-runner.js";
import { mockBrowser } from "./mock-browser.js";

test("viewing options preserve headed defaults and disable delays in headless mode", () => {
  assert.deepEqual(resolveBrowserOptions(), { headless: false, slowMo: 0, holdOpenMs: 0 });
  assert.deepEqual(parseBrowserArgs([]).browserOptions, { headless: false });
  assert.deepEqual(resolveBrowserOptions({ headless: true, slowMo: 300, holdOpenMs: 3000 }), { headless: true, slowMo: 0, holdOpenMs: 0 });
});

test("all demo CLIs accept the same visual controls without changing task/scenario selection", () => {
  const args = ["--slow-mo", "300", "--hold-open-ms", "3000"];
  assert.deepEqual(parseBrowserArgs(args).browserOptions, { headless: false, slowMo: 300, holdOpenMs: 3000 });
  const agent = parseAgentDemoArgs(["--order", "RO-1043", ...args, "--findings", "Replace cabin air filter."]);
  assert.equal(agent.orderId, "RO-1043"); assert.equal(agent.findings, "Replace cabin air filter.");
  assert.equal(agent.slowMo, 300); assert.equal(agent.holdOpenMs, 3000);
  const evaluation = parseEvaluationArgs(["--scenario", "EVAL-03", ...args, "--dry-run"]);
  assert.deepEqual(evaluation.scenarios.map((scenario) => scenario.id), ["EVAL-03"]);
  assert.equal(evaluation.slowMo, 300); assert.equal(evaluation.holdOpenMs, 3000); assert.equal(evaluation.dryRun, true);
});

for (const [flag, value] of [
  ["--slow-mo", "-1"], ["--slow-mo", "1.5"], ["--slow-mo", "NaN"], ["--slow-mo", "Infinity"],
  ["--slow-mo", "300abc"], ["--slow-mo", "2001"], ["--hold-open-ms", "-1"],
  ["--hold-open-ms", "1e3"], ["--hold-open-ms", "30001"], ["--hold-open-ms", ""],
]) {
  test(`rejects invalid ${flag} value ${JSON.stringify(value)} in every CLI`, () => {
    for (const parse of [parseBrowserArgs, parseAgentDemoArgs, parseEvaluationArgs]) assert.throws(() => parse([flag, value]));
  });
}

test("rejects duplicate/missing observation flags before launching a browser or API", () => {
  for (const parse of [parseBrowserArgs, parseAgentDemoArgs, parseEvaluationArgs]) {
    assert.throws(() => parse(["--slow-mo"]));
    assert.throws(() => parse(["--hold-open-ms", "--headless"]));
    assert.throws(() => parse(["--slow-mo", "300", "--slow-mo", "300"]));
    assert.throws(() => parse(["--hold-open-ms", "0", "--hold-open-ms", "0"]));
  }
  assert.throws(() => resolveBrowserOptions({ slowMo: NaN }));
  assert.throws(() => resolveBrowserOptions({ holdOpenMs: Infinity }));
});

async function fakeChromium(t: TestContext) {
  const f = await mockBrowser();
  const calls: string[] = [];
  const logs: string[] = [];
  let launchOptions: Parameters<typeof chromium.launch>[0];
  let contextOptions: Parameters<Browser["newContext"]>[0];
  let contextFailure = false;
  const rawPage = Object.assign(f.rawPage, { goto: async () => ({ ok: () => true }) });
  const context = Object.assign(f.context, {
    newPage: async () => f.page,
    setDefaultTimeout: () => {}, setDefaultNavigationTimeout: () => {},
    close: async () => { calls.push("context.close"); if (contextFailure) throw new Error("Context close failed"); await f.page.close(); },
  });
  const browser = {
    newContext: async (options: Parameters<Browser["newContext"]>[0]) => { contextOptions = options; return context as unknown as BrowserContext; },
    close: async () => { calls.push("browser.close"); },
  };
  t.mock.method(chromium, "launch", async (options: Parameters<typeof chromium.launch>[0]) => { launchOptions = options; return browser as unknown as Browser; });
  t.mock.method(console, "log", (message: string) => { logs.push(message); });
  return { ...f, rawPage, calls, logs, options: () => launchOptions, contextOptions: () => contextOptions, failContext: () => { contextFailure = true; } };
}

test("launch passes slowMo only to Playwright and preserves viewport/safety setup", async (t) => {
  const f = await fakeChromium(t);
  const session = await launchBrowser({ slowMo: 300 });
  assert.equal(f.options()?.slowMo, 300);
  assert.equal(f.options()?.headless, false);
  assert.equal(Object.keys(f.options()?.env ?? {}).some((key) => key.startsWith("OPENAI_")), false);
  assert.deepEqual(f.contextOptions()?.viewport, { width: 1280, height: 1000 });
  assert.equal(f.contextOptions()?.deviceScaleFactor, 1);
  assert.equal(f.contextOptions()?.acceptDownloads, false);
  assert.equal(f.contextOptions()?.serviceWorkers, "block");
  await session.close();
  assert.deepEqual(f.calls, ["context.close", "browser.close"]);
});

test("hold-open occurs at close, once, and keeps the headed page alive until its deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fakeChromium(t);
  const session = await launchBrowser({ holdOpenMs: 2000 });
  assert.deepEqual(f.calls, []);
  assert.equal(f.logs.length, 0, "No hold occurs during setup or business operations");
  const closing = session.close();
  assert.equal(session.close(), closing);
  t.mock.timers.tick(1999);
  await Promise.resolve();
  assert.equal(f.page.isClosed(), false);
  assert.equal(f.calls.length, 0);
  t.mock.timers.tick(1);
  await closing;
  assert.equal(f.page.isClosed(), true);
  assert.deepEqual(f.calls, ["context.close", "browser.close"]);
});

test("headless runs ignore both observation delays", async (t) => {
  const f = await fakeChromium(t);
  const session = await launchBrowser({ headless: true, slowMo: 300, holdOpenMs: 3000 });
  assert.equal(f.options()?.slowMo, 0);
  await session.close();
  assert.equal(f.logs.length, 0);
  assert.deepEqual(f.calls, ["context.close", "browser.close"]);
});

test("manually closing a headed window ends its hold early and still disposes the session", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fakeChromium(t);
  const session = await launchBrowser({ holdOpenMs: 3000 });
  const closing = session.close();
  await f.page.close(); f.rawPage.emit("close");
  await closing;
  t.mock.timers.tick(3000);
  assert.deepEqual(f.calls, ["context.close", "browser.close"]);
});

test("unsafe sessions skip the hold and close immediately", async (t) => {
  const f = await fakeChromium(t);
  const session = await launchBrowser({ holdOpenMs: 3000 });
  f.setUrl("https://example.invalid/");
  await session.close();
  assert.equal(f.logs.length, 0);
  assert.deepEqual(f.calls, ["context.close", "browser.close"]);
});

test("setup failures bypass the hold and dispose both context and browser", async (t) => {
  const f = await fakeChromium(t);
  f.rawPage.goto = async () => { throw new Error("Server unavailable"); };
  await assert.rejects(launchBrowser({ holdOpenMs: 3000 }), /Start the local server/);
  assert.equal(f.logs.length, 0);
  assert.deepEqual(f.calls, ["context.close", "browser.close"]);
});

test("browser disposal still runs if context cleanup fails after a hold", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fakeChromium(t);
  const session = await launchBrowser({ holdOpenMs: 2000 });
  f.failContext();
  const closing = session.close();
  const rejected = assert.rejects(closing, /Context close failed/);
  t.mock.timers.tick(2000);
  await rejected;
  assert.deepEqual(f.calls, ["context.close", "browser.close"]);
});
