import assert from "node:assert/strict";
import test from "node:test";
import { buildInspectionTask, DEFAULT_INSPECTION_TASK, parseAgentDemoArgs, REPAIR_ORDER_IDS } from "../src/demo-options.js";
import { runAgentDemo } from "../src/agent-demo.js";

test("V2 CLI preserves the default RO-1042 task and headed mode", () => {
  assert.deepEqual(parseAgentDemoArgs([]), { ...DEFAULT_INSPECTION_TASK, headless: false });
});

test("V2 CLI accepts a custom repair order, exact findings, and headless mode", () => {
  assert.deepEqual(parseAgentDemoArgs(["--headless", "--findings", "Replace cabin air filter.", "--order", "RO-1043"]), {
    orderId: "RO-1043", findings: "Replace cabin air filter.", headless: true,
  });
});

test("V2 task construction uses the requested ID and preserves quoted multiline findings", () => {
  const findings = 'Check driver\'s "front" tire.\nReplace if worn.';
  for (const orderId of REPAIR_ORDER_IDS) {
    const task = buildInspectionTask({ orderId, findings });
    assert.ok(task.startsWith(`For repair order ${orderId},`));
    const quoted = /exact inspection finding (.+)\. Save the inspection/s.exec(task);
    assert.ok(quoted);
    assert.equal(JSON.parse(quoted[1]), findings);
    assert.match(task, /repair order list/);
    assert.match(task, /visually confirm the saved repair order ID and findings/);
    assert.match(task, /Do not modify anything else/);
  }
});

const invalidArgs: [string, string[]][] = [
  ["unknown order", ["--order", "RO-9999"]],
  ["missing order", ["--order"]],
  ["missing findings", ["--findings"]],
  ["option replacing findings", ["--findings", "--headless"]],
  ["empty findings", ["--findings", ""]],
  ["whitespace findings", ["--findings", " \n\t "]],
  ["oversized findings", ["--findings", "x".repeat(10_001)]],
  ["duplicate order", ["--order", "RO-1042", "--order", "RO-1043"]],
  ["duplicate findings", ["--findings", "First.", "--findings", "Second."]],
  ["duplicate headless", ["--headless", "--headless"]],
  ["unknown flag", ["--retry"]],
  ["positional argument", ["RO-1043"]],
  ["carriage return", ["--findings", "Check\r\nfilter."]],
  ["null character", ["--findings", "Check\0filter."]],
];
for (const [name, args] of invalidArgs) {
  test(`V2 CLI rejects ${name}`, () => { assert.throws(() => parseAgentDemoArgs(args)); });
}

test("V2 programmatic invalid task fails before browser launch or API calls", async () => {
  let launches = 0;
  let requests = 0;
  await assert.rejects(runAgentDemo({
    model: "test-native-model", orderId: "RO-9999",
    api: { create: async () => { requests++; return undefined; } },
    launch: async () => { launches++; throw new Error("Must not launch"); },
  }), /--order/);
  assert.equal(launches, 0);
  assert.equal(requests, 0);
});
