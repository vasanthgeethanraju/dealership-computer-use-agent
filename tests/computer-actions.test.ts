import assert from "node:assert/strict";
import test from "node:test";
import { ACTION_LIMITS, executeAction, executeActions, normalizeKey } from "../src/computer-actions.js";
import { mockBrowser } from "./mock-browser.js";

test("dispatches click and type sequentially and returns shared screenshot feedback", async () => {
  const { page, calls, image } = await mockBrowser();
  const result = await executeActions(page, [
    { type: "click", x: 25, y: 40, button: "left" },
    { type: "type", text: "Inspection text" },
  ]);
  assert.equal(result, image);
  assert.deepEqual(calls, [
    ["click", 25, 40, { button: "left" }], ["insertText", "Inspection text"],
    ["screenshot", { type: "png", fullPage: false, scale: "css", path: undefined, timeout: 10_000 }],
  ]);
});

test("awaits each action before starting the next", async () => {
  const { page, rawPage, calls } = await mockBrowser();
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const firstStarted = new Promise<void>((resolve) => { started = resolve; });
  rawPage.mouse.click = async () => { calls.push(["click started"]); started(); await gate; };
  const batch = executeActions(page, [
    { type: "click", x: 1, y: 1, button: "left" }, { type: "type", text: "next" },
  ]);
  await firstStarted;
  assert.deepEqual(calls, [["click started"]]);
  release();
  await batch;
  assert.deepEqual(calls.map(([name]) => name), ["click started", "insertText", "screenshot"]);
});

test("screenshot-only actions observe without input operations", async () => {
  const { page, calls, image } = await mockBrowser();
  assert.equal(await executeAction(page, { type: "screenshot" }), image);
  assert.deepEqual(calls.map(([name]) => name), ["screenshot"]);
});

test("maps wheel to middle and dispatches double-click, move and scroll", async () => {
  const { page, calls } = await mockBrowser();
  await executeActions(page, [
    { type: "click", x: 1, y: 2, button: "wheel" },
    { type: "double_click", x: 3, y: 4 },
    { type: "move", x: 5, y: 6 },
    { type: "scroll", x: 7, y: 8, scroll_x: -100, scroll_y: 200 },
  ]);
  assert.deepEqual(calls.slice(0, -1), [
    ["click", 1, 2, { button: "middle" }], ["dblclick", 3, 4], ["move", 5, 6],
    ["move", 7, 8], ["wheel", -100, 200],
  ]);
});

test("normalizes native key names and presses a Playwright chord", async () => {
  for (const [input, expected] of [
    ["CTRL", "Control"], ["CMD", "Meta"], ["OPTION", "Alt"], ["SHIFT", "Shift"],
    ["RETURN", "Enter"], ["ESC", "Escape"], ["ARROWLEFT", "ArrowLeft"], ["SPACE", "Space"],
  ]) assert.equal(normalizeKey(input), expected);
  const { page, calls } = await mockBrowser();
  await executeAction(page, { type: "keypress", keys: ["CTRL", "A"] });
  assert.deepEqual(calls[0], ["press", "Control+A"]);
});

test("holds safe mouse modifiers and releases them after the action", async () => {
  const { page, calls } = await mockBrowser();
  await executeAction(page, { type: "click", x: 1, y: 2, button: "left", keys: ["SHIFT"] });
  assert.deepEqual(calls.slice(0, -1), [
    ["key.down", "Shift"], ["click", 1, 2, { button: "left" }], ["key.up", "Shift"],
  ]);
});

test("releases modifiers on mouse failure and stops the batch", async () => {
  const { page, calls, fail } = await mockBrowser();
  fail("click");
  await assert.rejects(executeActions(page, [
    { type: "click", x: 1, y: 2, button: "left", keys: ["SHIFT"] },
    { type: "type", text: "must not run" },
  ]), /Simulated click failure/);
  assert.deepEqual(calls.map(([name]) => name), ["key.down", "click", "key.up"]);
});

test("follows the complete drag path and releases the mouse", async () => {
  const { page, calls } = await mockBrowser();
  await executeAction(page, { type: "drag", path: [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }] });
  assert.deepEqual(calls.slice(0, -1), [
    ["move", 1, 2], ["mouse.down"], ["move", 3, 4], ["move", 5, 6], ["mouse.up"],
  ]);
});

test("releases the mouse and modifiers even when drag mouse-down fails", async () => {
  const { page, calls, fail } = await mockBrowser();
  fail("mouse.down");
  await assert.rejects(executeAction(page, {
    type: "drag", path: [{ x: 1, y: 2 }, { x: 3, y: 4 }], keys: ["SHIFT"],
  }), /Simulated mouse.down failure/);
  assert.deepEqual(calls.map(([name]) => name), ["key.down", "move", "mouse.down", "mouse.up", "key.up"]);
});

test("releases the mouse if the initial drag move fails", async () => {
  const { page, calls, fail } = await mockBrowser();
  fail("move");
  await assert.rejects(executeAction(page, {
    type: "drag", path: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
  }), /Simulated move failure/);
  assert.deepEqual(calls.map(([name]) => name), ["move", "mouse.up"]);
});

test("wait uses a fixed bounded duration", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { page, calls } = await mockBrowser();
  const pending = executeAction(page, { type: "wait" });
  t.mock.timers.tick(ACTION_LIMITS.waitMs - 1);
  await Promise.resolve();
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  await pending;
  assert.deepEqual(calls.map(([name]) => name), ["screenshot"]);
});

const invalidInputs: [string, unknown][] = [
  ["negative coordinates", { type: "click", x: -1, y: 2, button: "left" }],
  ["viewport boundary", { type: "move", x: 1280, y: 0 }],
  ["vertical viewport boundary", { type: "move", x: 0, y: 1000 }],
  ["non-finite coordinates", { type: "move", x: Infinity, y: NaN }],
  ["non-numeric coordinates", { type: "move", x: "10", y: 0 }],
  ["unknown action type", { type: "navigate", url: "https://example.com" }],
  ["missing click button", { type: "click", x: 1, y: 2 }],
  ["unsupported mouse button", { type: "click", x: 1, y: 2, button: "back" }],
  ["empty keypress", { type: "keypress", keys: [] }],
  ["unknown key", { type: "keypress", keys: ["NotAKey"] }],
  ["browser shortcut", { type: "keypress", keys: ["CTRL", "L"] }],
  ["shifted browser shortcut", { type: "keypress", keys: ["CTRL", "SHIFT", "A"] }],
  ["browser history shortcut", { type: "keypress", keys: ["META", "Y"] }],
  ["browser task manager shortcut", { type: "keypress", keys: ["SHIFT", "ESC"] }],
  ["clipboard shortcut", { type: "keypress", keys: ["META", "V"] }],
  ["unsafe mouse modifier", { type: "click", x: 1, y: 2, button: "left", keys: ["CTRL"] }],
  ["non-modifier mouse key", { type: "move", x: 1, y: 2, keys: ["A"] }],
  ["duplicate modifiers", { type: "move", x: 1, y: 2, keys: ["SHIFT", "Shift"] }],
  ["sparse modifier array", { type: "move", x: 1, y: 2, keys: Array(1) }],
  ["non-array drag path", { type: "drag", path: "1,2" }],
  ["short drag path", { type: "drag", path: [{ x: 1, y: 2 }] }],
  ["long drag path", { type: "drag", path: Array(101).fill({ x: 1, y: 2 }) }],
  ["invalid drag point", { type: "drag", path: [{ x: 1, y: 2 }, { x: -1, y: 2 }] }],
  ["tuple drag point", { type: "drag", path: [[1, 2], [3, 4]] }],
  ["sparse drag path", { type: "drag", path: [{ x: 1, y: 2 }, ,] }],
  ["oversized text", { type: "type", text: "a".repeat(ACTION_LIMITS.text + 1) }],
  ["missing text", { type: "type" }],
  ["large scroll", { type: "scroll", x: 1, y: 2, scroll_x: 0, scroll_y: 2001 }],
  ["non-finite scroll", { type: "scroll", x: 1, y: 2, scroll_x: NaN, scroll_y: 0 }],
  ["unbounded wait field", { type: "wait", duration: 100_000 }],
  ["unknown action field", { type: "screenshot", code: "arbitrary code" }],
  ["non-object action", null],
];
for (const [name, invalid] of invalidInputs) {
  test(`rejects ${name} before any browser state changes`, async () => {
    const { page, calls } = await mockBrowser();
    await assert.rejects(executeActions(page, [{ type: "type", text: "must not run" }, invalid]));
    assert.deepEqual(calls, []);
  });
}

test("rejects oversized and non-array batches without acting", async () => {
  const { page, calls } = await mockBrowser();
  await assert.rejects(executeActions(page, Array(21).fill({ type: "screenshot" })), /at most 20/);
  await assert.rejects(executeActions(page, { actions: [] }), /action array/);
  assert.deepEqual(calls, []);
});

test("copies validated actions so callers cannot change a pending batch", async () => {
  const { page, rawPage, calls } = await mockBrowser();
  const actions = [{ type: "type", text: "first" }, { type: "type", text: "original" }];
  rawPage.keyboard.insertText = async (text: unknown) => {
    calls.push(["insertText", text]);
    actions[1].text = "changed after validation";
  };
  await executeActions(page, actions);
  assert.deepEqual(calls.slice(0, 2), [["insertText", "first"], ["insertText", "original"]]);
});

test("rejects sparse batches before performing their first action", async () => {
  const { page, calls } = await mockBrowser();
  await assert.rejects(executeActions(page, [{ type: "type", text: "must not run" }, ,]));
  assert.deepEqual(calls, []);
});

test("propagates screenshot failures without replaying actions", async () => {
  const { page, calls, fail } = await mockBrowser();
  fail("screenshot");
  await assert.rejects(executeAction(page, { type: "type", text: "once" }), /Simulated screenshot failure/);
  assert.deepEqual(calls.map(([name]) => name), ["insertText", "screenshot"]);
});
