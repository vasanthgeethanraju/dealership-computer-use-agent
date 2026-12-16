import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { AGENT_INSTRUCTIONS, runComputerAgent, type AgentOptions, type ComputerApi } from "../src/agent.js";
import { describeApiError, readAgentConfig } from "../src/agent-config.js";
import { runAgentDemo } from "../src/agent-demo.js";
import { verifySavedInspection } from "../src/verification.js";
import { mockBrowser } from "./mock-browser.js";

function call(id = "call_one", actions: unknown = [{ type: "screenshot" }], extra = {}) {
  return { id: `cu_${id}`, type: "computer_call", call_id: id, status: "completed", pending_safety_checks: [], actions, ...extra };
}
function message(text = "Done.") {
  return { id: "msg_one", type: "message", role: "assistant", status: "completed", phase: "final_answer", content: [{ type: "output_text", text, annotations: [] }] };
}
function response(id = "resp_one", output: unknown[] = [message()], extra = {}) {
  return { id, status: "completed", output, usage: { input_tokens: 10, output_tokens: 5 }, ...extra };
}

async function fixture(t: TestContext, replies: unknown[] = [response()]) {
  const screenshotRoot = await mkdtemp(join(tmpdir(), "computer-agent-test-"));
  t.after(() => rm(screenshotRoot, { recursive: true, force: true }));
  const browser = await mockBrowser();
  const requests: ResponseCreateParamsNonStreaming[] = [];
  const requestOptions: Parameters<ComputerApi["create"]>[1][] = [];
  const logs: string[] = [];
  const api: ComputerApi = { create: async (request, options) => {
    requests.push(request);
    requestOptions.push(options);
    if (!replies.length) throw new Error("Unexpected mock API request");
    return replies.shift();
  } };
  // Agent-core unit tests keep a mocked read-only UI; real V4 workflow coverage uses Chromium.
  const options: AgentOptions & { runTask: typeof runComputerAgent } = { model: "test-native-model", api, screenshotRoot, log: (line) => logs.push(line), runTask: runComputerAgent };
  const run = (overrides: Partial<AgentOptions> = {}) => runComputerAgent(browser.page, "Save only the provided fictional finding.", { ...options, ...overrides });
  return { ...browser, requests, requestOptions, logs, options, run };
}
function inputOperations(calls: unknown[][]) { return calls.filter(([name]) => name !== "screenshot"); }

test("initial request uses native computer, current image, instructions, no retries, and bounded output", async (t) => {
  const f = await fixture(t);
  const result = await f.run();
  assert.equal(result.terminationReason, "model_completed");
  assert.deepEqual(f.requests[0].tools, [{ type: "computer" }]);
  assert.equal(f.requests[0].instructions, AGENT_INSTRUCTIONS);
  assert.match(JSON.stringify(f.requests[0].input), /Observe the current screen first/);
  assert.match(JSON.stringify(f.requests[0].input), /data:image\/png;base64,/);
  assert.match(JSON.stringify(f.requests[0].input), /"detail":"original"/);
  assert.equal(f.requests[0].max_output_tokens, 4096);
  assert.equal(f.requests[0].parallel_tool_calls, false);
  assert.equal(f.requestOptions[0].maxRetries, 0);
  assert.ok(f.requestOptions[0].timeout <= 30_000);
  assert.deepEqual(await readdir(result.screenshotDirectory), ["initial.png"]);
});

test("screenshot-only call returns matching call_id and previous_response_id without UI input", async (t) => {
  const f = await fixture(t, [response("resp_one", [call()]), response("resp_two")]);
  const result = await f.run();
  assert.equal(result.terminationReason, "model_completed");
  assert.equal(result.stats.requests, 2);
  assert.equal(result.stats.actions, 1);
  assert.equal(result.stats.screenshotFeedback, 1);
  assert.equal(result.stats.inputTokens, 20);
  assert.equal(result.stats.outputTokens, 10);
  assert.deepEqual(inputOperations(f.calls), []);
  assert.equal(f.requests[1].previous_response_id, "resp_one");
  assert.equal(f.requests[1].instructions, AGENT_INSTRUCTIONS);
  assert.deepEqual(f.requests[1].tools, [{ type: "computer" }]);
  assert.deepEqual(f.requests[1].input, [{ type: "computer_call_output", call_id: "call_one", output: {
    type: "computer_screenshot", image_url: `data:image/png;base64,${f.image.toString("base64")}`, detail: "original",
  } }]);
  assert.deepEqual((await readdir(result.screenshotDirectory)).sort(), ["feedback-1.png", "initial.png"]);
});

test("executes batches in order across responses and chains the latest response ID", async (t) => {
  const f = await fixture(t, [
    response("resp_one", [call("call_one", [{ type: "click", x: 1, y: 2, button: "left" }, { type: "type", text: "first" }])]),
    response("resp_two", [call("call_two", [{ type: "keypress", keys: ["ENTER"] }])]),
    response("resp_three"),
  ]);
  const result = await f.run();
  assert.deepEqual(inputOperations(f.calls).map(([name]) => name), ["click", "insertText", "press"]);
  assert.equal(result.stats.actions, 3);
  assert.equal(result.stats.requests, 3);
  assert.equal(f.requests[2].previous_response_id, "resp_two");
  assert.match(JSON.stringify(f.requests[2].input), /call_two/);
});

test("returns final model text while explicitly requiring independent verification", async (t) => {
  const f = await fixture(t, [response("resp_final", [
    { type: "reasoning", summary: [{ text: "private reasoning must not be logged" }] },
    message("The task is complete."),
  ])]);
  const result = await f.run();
  assert.equal(result.finalMessage, "The task is complete.");
  assert.match(result.message, /Independent UI verification/);
  assert.equal(f.logs.some((line) => line.includes("private reasoning must not")), false);
  assert.equal(f.logs.some((line) => line.includes("base64,")), false);
});

const invalidCalls: [string, unknown[]][] = [
  ["missing call ID", [call("", [{ type: "type", text: "forbidden" }])]],
  ["malformed call ID", [call("bad id")]],
  ["non-array actions", [call("one", {})]],
  ["empty actions", [call("one", [])]],
  ["unsupported action", [call("one", [{ type: "navigate", url: "https://example.com" }])]],
  ["legacy single action", [call("one", undefined, { action: { type: "screenshot" } })]],
  ["incomplete call", [call("one", [{ type: "screenshot" }], { status: "incomplete" })]],
  ["multiple computer calls", [call("one"), call("two")]],
  ["unexpected tool alongside a valid call", [call(), { type: "function_call", name: "exec_js", arguments: "untrusted" }]],
  ["oversized batch", [call("one", Array(21).fill({ type: "screenshot" }))]],
  ["late invalid action", [call("one", [{ type: "type", text: "forbidden" }, { type: "move", x: -1, y: 1 }])]],
];
for (const [name, output] of invalidCalls) {
  test(`rejects ${name} before any response actions execute`, async (t) => {
    const f = await fixture(t, [response("resp_one", output)]);
    const result = await f.run();
    assert.equal(result.terminationReason, "invalid_response");
    assert.deepEqual(inputOperations(f.calls), []);
    assert.equal(f.requests.length, 1);
  });
}

test("repeated call IDs never execute again", async (t) => {
  const f = await fixture(t, [
    response("resp_one", [call("repeat", [{ type: "type", text: "once" }])]),
    response("resp_two", [call("repeat", [{ type: "type", text: "twice" }])]),
  ]);
  const result = await f.run();
  assert.equal(result.terminationReason, "invalid_response");
  assert.match(result.message, /Repeated/);
  assert.deepEqual(inputOperations(f.calls), [["insertText", "once"]]);
});

const reviewOutputs = [
  [call("one", [{ type: "screenshot" }], { pending_safety_checks: [{ id: "check", code: "review" }] })],
  [call("one", [{ type: "screenshot" }], { pending_safety_checks: null })],
  [call("one", [{ type: "screenshot" }], { requires_approval: true })],
  [call(), { type: "mcp_approval_request", id: "approval" }],
  [call(), { ...message(), content: [{ type: "refusal", refusal: "Cannot proceed" }] }],
];
for (const [index, output] of reviewOutputs.entries()) {
  test(`safety/approval response ${index + 1} stops before executing actions`, async (t) => {
    const f = await fixture(t, [response("resp_one", output)]);
    assert.equal((await f.run()).terminationReason, "review_required");
    assert.deepEqual(inputOperations(f.calls), []);
  });
}

test("top-level safety warnings stop execution", async (t) => {
  const f = await fixture(t, [response("resp_one", [call()], { safety_warnings: ["review"] })]);
  assert.equal((await f.run()).terminationReason, "review_required");
  assert.deepEqual(inputOperations(f.calls), []);
});

for (const status of ["incomplete", "failed", "in_progress", "queued", "cancelled"]) {
  test(`${status} API responses cannot trigger actions`, async (t) => {
    const f = await fixture(t, [response("resp_one", [call()], { status })]);
    assert.equal((await f.run()).terminationReason, "invalid_response");
    assert.deepEqual(inputOperations(f.calls), []);
  });
}

test("reserves a request for screenshot feedback before executing a batch", async (t) => {
  const f = await fixture(t, [response("resp_one", [call("one", [{ type: "type", text: "forbidden" }])])]);
  const result = await f.run({ limits: { maxRequests: 1 } });
  assert.equal(result.terminationReason, "request_limit");
  assert.equal(result.stats.actions, 0);
  assert.deepEqual(inputOperations(f.calls), []);
});

test("enforces request limit across responses without executing the last batch", async (t) => {
  const f = await fixture(t, [response("resp_one", [call("one")]), response("resp_two", [call("two")])]);
  const result = await f.run({ limits: { maxRequests: 2 } });
  assert.equal(result.terminationReason, "request_limit");
  assert.equal(result.stats.requests, 2);
  assert.equal(result.stats.actions, 1);
});

test("rejects whole batches beyond the remaining total action budget", async (t) => {
  const f = await fixture(t, [
    response("resp_one", [call("one", [{ type: "type", text: "first" }])]),
    response("resp_two", [call("two", [{ type: "type", text: "second" }, { type: "type", text: "third" }])]),
  ]);
  const result = await f.run({ limits: { maxActions: 2 } });
  assert.equal(result.terminationReason, "action_limit");
  assert.equal(result.stats.actions, 1);
  assert.deepEqual(inputOperations(f.calls), [["insertText", "first"]]);
});

test("permits final feedback and completion when action budget is exactly used", async (t) => {
  const f = await fixture(t, [response("resp_one", [call()]), response("resp_two")]);
  const result = await f.run({ limits: { maxActions: 1, maxRequests: 2 } });
  assert.equal(result.terminationReason, "model_completed");
  assert.equal(result.stats.actions, 1);
});

test("expired runtime after an API response prevents all requested actions", async (t) => {
  const f = await fixture(t);
  let clock = 0;
  const api: ComputerApi = { create: async () => { clock = 101; return response("resp_one", [call()]); } };
  const result = await f.run({ api, now: () => clock, limits: { maxRuntimeMs: 100 } });
  assert.equal(result.terminationReason, "runtime_limit");
  assert.equal(result.stats.actions, 0);
  assert.deepEqual(inputOperations(f.calls), []);
});

test("runtime expiration mid-batch prevents subsequent actions", async (t) => {
  const f = await fixture(t, [response("resp_one", [call("one", [
    { type: "type", text: "first" }, { type: "type", text: "must not run" },
  ])])]);
  let clock = 0;
  f.rawPage.keyboard.insertText = async (text: unknown) => { f.calls.push(["insertText", text]); clock = 101; };
  const result = await f.run({ now: () => clock, limits: { maxRuntimeMs: 100 } });
  assert.equal(result.terminationReason, "runtime_limit");
  assert.equal(result.stats.actions, 1);
  assert.deepEqual(inputOperations(f.calls), [["insertText", "first"]]);
});

test("runtime expiration inside a drag prevents further input and still releases the mouse", async (t) => {
  const f = await fixture(t, [response("resp_one", [call("one", [
    { type: "drag", path: [{ x: 1, y: 2 }, { x: 3, y: 4 }] },
  ])])]);
  let clock = 0;
  f.rawPage.mouse.move = async (...coordinates: unknown[]) => { f.calls.push(["move", ...coordinates]); clock = 101; };
  const result = await f.run({ now: () => clock, limits: { maxRuntimeMs: 100 } });
  assert.equal(result.terminationReason, "runtime_limit");
  assert.deepEqual(inputOperations(f.calls), [["move", 1, 2], ["mouse.up"]]);
});

test("runtime timer aborts an outstanding API request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let signal: AbortSignal | undefined;
  const api: ComputerApi = { create: async (_request, options) => { signal = options.signal; entered(); return new Promise(() => {}); } };
  const pending = f.run({ api, now: () => 0, limits: { maxRuntimeMs: 100, apiTimeoutMs: 1000 } });
  await started;
  t.mock.timers.tick(100);
  const result = await pending;
  assert.equal(result.terminationReason, "runtime_limit");
  assert.equal(signal?.aborted, true);
});

test("per-request timeout aborts the API without retrying", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const api: ComputerApi = { create: async () => { entered(); return new Promise(() => {}); } };
  const pending = f.run({ api, now: () => 0, limits: { maxRuntimeMs: 1000, apiTimeoutMs: 10 } });
  await started;
  t.mock.timers.tick(10);
  const result = await pending;
  assert.equal(result.terminationReason, "api_error");
  assert.equal(result.stats.requests, 1);
  assert.match(result.message, /timeout/);
});

test("runtime limit returns during pending browser input and blocks all later input", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t, [response("resp_one", [call("one", [
    { type: "click", x: 1, y: 2, button: "left" }, { type: "type", text: "forbidden" },
  ])])]);
  let entered!: () => void;
  let release!: () => void;
  const clicked = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  f.rawPage.mouse.click = async () => { f.calls.push(["click"]); entered(); await gate; };
  const pending = f.run({ now: () => 0, limits: { maxRuntimeMs: 100 } });
  await clicked;
  t.mock.timers.tick(100);
  const result = await pending;
  assert.equal(result.terminationReason, "runtime_limit");
  assert.equal(result.stats.actions, 0);
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(inputOperations(f.calls), [["click"]]);
  assert.equal(f.requests.length, 1);
});

test("runtime limit also bounds the initial screenshot without making an API request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  f.rawPage.screenshot = async () => { entered(); return new Promise(() => {}); };
  const pending = f.run({ now: () => 0, limits: { maxRuntimeMs: 100 } });
  await started;
  t.mock.timers.tick(100);
  const result = await pending;
  assert.equal(result.terminationReason, "runtime_limit");
  assert.equal(f.requests.length, 0);
});

test("external cancellation aborts the API and prevents input", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  const api: ComputerApi = { create: async () => { controller.abort(); return response("resp_one", [call()]); } };
  const result = await f.run({ api, signal: controller.signal });
  assert.equal(result.terminationReason, "cancelled");
  assert.deepEqual(inputOperations(f.calls), []);
});

test("already-cancelled runs make no requests or screenshots", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  controller.abort();
  const result = await f.run({ signal: controller.signal });
  assert.equal(result.terminationReason, "cancelled");
  assert.equal(result.stats.requests, 0);
  assert.deepEqual(f.calls, []);
});

test("invalid execution limits are rejected before browser or API operations", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.run({ limits: { maxRequests: 0 } }), /positive/);
  await assert.rejects(f.run({ limits: { maxRuntimeMs: Number.MAX_SAFE_INTEGER } }), /timer/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.requests.length, 0);
});

test("action failure stops without replaying a partial batch or sending more requests", async (t) => {
  const f = await fixture(t, [response("resp_one", [call("one", [
    { type: "click", x: 1, y: 2, button: "left" }, { type: "type", text: "failure" }, { type: "type", text: "forbidden" },
  ])])]);
  f.fail("insertText");
  const result = await f.run();
  assert.equal(result.terminationReason, "execution_error");
  assert.equal(result.stats.actions, 1);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(inputOperations(f.calls).map(([name]) => name), ["click", "insertText"]);
  assert.match(result.message, /partially applied/);
});

test("API request failure returns sanitized error without retrying", async (t) => {
  const f = await fixture(t);
  let attempts = 0;
  const api: ComputerApi = { create: async () => { attempts++; throw { status: 401, message: "sensitive-payload-never-log" }; } };
  const result = await f.run({ api });
  assert.equal(result.terminationReason, "api_error");
  assert.match(result.message, /authentication/);
  assert.equal(attempts, 1);
  assert.equal(f.logs.join("\n").includes("sensitive-payload-never-log"), false);
});

test("configuration checks credentials and model without exposing credentials", () => {
  assert.throws(() => readAgentConfig({}), /OPENAI_API_KEY/);
  assert.throws(() => readAgentConfig({ OPENAI_API_KEY: "not-a-real-key" }), /OPENAI_MODEL/);
  assert.throws(() => readAgentConfig({ OPENAI_API_KEY: "not-a-real-key", OPENAI_MODEL: "computer-use-preview" }), /legacy/);
  assert.deepEqual(readAgentConfig({ OPENAI_API_KEY: "not-a-real-key", OPENAI_MODEL: "gpt-6.2-sol" }), { apiKey: "not-a-real-key", model: "gpt-6.2-sol" });
  assert.match(describeApiError({ status: 429, code: "insufficient_quota" }), /billing/);
  assert.match(describeApiError({ status: 429 }), /rate limit/);
  assert.match(describeApiError({ status: 404 }), /supports/);
  assert.match(describeApiError({ status: 403 }), /permissions/);
});

for (const [failure, error] of [["authentication", { status: 401 }], ["quota", { status: 429, code: "insufficient_quota" }]] as const) {
  test(`V3 agent exposes ${failure} metadata and missing usage coverage without raw errors`, async (t) => {
    const f = await fixture(t);
    const result = await f.run({ api: { create: async () => { throw error; } } });
    assert.equal(result.apiFailure, failure);
    assert.equal(result.stats.inputTokenResponses, 0);
    assert.equal(result.stats.outputTokenResponses, 0);
    assert.match(f.logs.join("\n"), /tokens in\/out: unavailable\/unavailable/);
  });
}

function installReadOnlyUi(f: Awaited<ReturnType<typeof fixture>>, state: { editable: string; id: string; findings: string }, listReady = true) {
  const visible = { waitFor: async () => {} };
  Object.assign(f.rawPage, {
    getByRole: (role: string, options?: { name: string }) => role === "heading" ? {
      waitFor: async () => { if (options?.name === "Repair orders") assert.ok(listReady, "Initial repair order list must be ready"); },
    } : {
      getByText: (expected: string) => ({ waitFor: async () => { assert.equal(state.findings, expected); } }),
      getByRole: () => ({ allTextContents: async () => [state.id, state.findings] }),
    },
    getByLabel: () => ({ inputValue: async () => state.editable }),
    getByText: () => visible,
    reload: async () => ({ ok: () => true }),
  });
}

test("shared verification checks parameterized ID, exact findings, and editable field read-only", async (t) => {
  const f = await fixture(t);
  const state = { editable: "Exact finding.", id: "RO-9999", findings: "Exact finding." };
  installReadOnlyUi(f, state);
  f.setUrl("http://127.0.0.1:3000/?order=RO-9999");
  await verifySavedInspection(f.page, state.id, state.findings);
  await assert.rejects(verifySavedInspection(f.page, "RO-wrong", state.findings));
  state.editable = "different";
  await assert.rejects(verifySavedInspection(f.page, state.id, state.findings));
  assert.deepEqual(f.calls, []);
});

test("model claiming success cannot pass business verification; demo closes browser", async (t) => {
  const f = await fixture(t, [response("resp_one", [message("I saved everything successfully.")])]);
  installReadOnlyUi(f, { editable: "", id: "", findings: "" });
  let closed = 0;
  const outcome = await runAgentDemo({ ...f.options, launch: async () => ({ page: f.page, close: async () => { closed++; } }) });
  assert.equal(outcome.result.terminationReason, "model_completed");
  assert.equal(outcome.verified, false);
  assert.equal(outcome.persistenceVerified, false);
  assert.equal(outcome.success, false);
  assert.equal(closed, 1);
  assert.deepEqual(inputOperations(f.calls), []);
});

for (const headless of [false, true]) {
  test(`agent demo forwards viewing options in ${headless ? "headless" : "headed"} mode and still closes after failed verification`, async (t) => {
    const f = await fixture(t);
    installReadOnlyUi(f, { editable: "", id: "", findings: "" });
    let closed = 0;
    const outcome = await runAgentDemo({ ...f.options, headless, slowMo: 300, holdOpenMs: 3000,
      launch: async (options) => {
        assert.deepEqual(options, { headless, slowMo: headless ? 0 : 300, holdOpenMs: headless ? 0 : 3000 });
        return { page: f.page, close: async () => { closed++; } };
      },
    });
    assert.equal(outcome.success, false);
    assert.equal(closed, 1);
  });
}

test("demo reports success only after exact independent and persistence verification", async (t) => {
  const finding = "Front brake pads need replacement.";
  const f = await fixture(t, [response("resp_one", [call("one", [
    { type: "click", x: 1, y: 2, button: "left" }, { type: "type", text: finding },
  ])]), response("resp_two")]);
  const state = { editable: "", id: "", findings: "" };
  installReadOnlyUi(f, state);
  f.rawPage.mouse.click = async () => { f.setUrl("http://127.0.0.1:3000/?order=RO-1042"); };
  f.rawPage.keyboard.insertText = async (text: unknown) => {
    assert.equal(text, finding);
    state.editable = finding; state.id = "RO-1042"; state.findings = finding;
  };
  let closed = 0;
  const outcome = await runAgentDemo({ ...f.options, launch: async () => ({ page: f.page, close: async () => { closed++; } }) });
  assert.equal(outcome.success, true);
  assert.equal(outcome.verified, true);
  assert.equal(outcome.persistenceVerified, true);
  assert.equal(closed, 1);
  assert.deepEqual((await readdir(outcome.result.screenshotDirectory)).sort(), ["after-refresh.png", "feedback-1.png", "final.png", "initial.png"]);
});

test("demo closes browser on setup failure before making any API request", async (t) => {
  const f = await fixture(t);
  installReadOnlyUi(f, { editable: "", id: "", findings: "" }, false);
  let closed = 0;
  await assert.rejects(runAgentDemo({ ...f.options, launch: async () => ({ page: f.page, close: async () => { closed++; } }) }));
  assert.equal(closed, 1);
  assert.equal(f.requests.length, 0);
});

test("V2 live-demo harness sends and verifies a custom repair order and exact findings", async (t) => {
  const finding = "Replace cabin air filter.";
  const f = await fixture(t, [response("resp_one", [call("one", [
    { type: "click", x: 1, y: 2, button: "left" }, { type: "type", text: finding },
  ])]), response("resp_two")]);
  const state = { editable: "", id: "", findings: "" };
  installReadOnlyUi(f, state);
  f.rawPage.mouse.click = async () => { f.setUrl("http://127.0.0.1:3000/?order=RO-1043"); };
  f.rawPage.keyboard.insertText = async () => { state.editable = finding; state.id = "RO-1043"; state.findings = finding; };
  const outcome = await runAgentDemo({ ...f.options, orderId: "RO-1043", findings: finding,
    launch: async () => ({ page: f.page, close: async () => {} }),
  });
  assert.equal(outcome.success, true);
  assert.match(JSON.stringify(f.requests[0].input), /For repair order RO-1043/);
  assert.match(JSON.stringify(f.requests[0].input), /Replace cabin air filter/);
  assert.equal(JSON.stringify(f.requests[0].input).includes("Front brake pads"), false);
});

test("V2 live-demo harness fails a wrong-order outcome without navigating to repair it", async (t) => {
  const finding = "Replace cabin air filter.";
  const f = await fixture(t, [response("resp_one", [call("one", [
    { type: "click", x: 1, y: 2, button: "left" }, { type: "type", text: finding },
  ])]), response("resp_two")]);
  const state = { editable: "", id: "", findings: "" };
  installReadOnlyUi(f, state);
  f.rawPage.mouse.click = async () => { f.calls.push(["click wrong order"]); f.setUrl("http://127.0.0.1:3000/?order=RO-1042"); };
  f.rawPage.keyboard.insertText = async () => { state.editable = finding; state.id = "RO-1042"; state.findings = finding; };
  const outcome = await runAgentDemo({ ...f.options, orderId: "RO-1043", findings: finding,
    launch: async () => ({ page: f.page, close: async () => {} }),
  });
  assert.equal(outcome.result.terminationReason, "model_completed");
  assert.equal(outcome.success, false);
  assert.equal(outcome.verified, false);
  assert.equal(outcome.persistenceVerified, false);
  assert.equal(new URL(f.page.url()).searchParams.get("order"), "RO-1042");
  assert.deepEqual(inputOperations(f.calls), [["click wrong order"]]);
});

test("demo closes browser and reports failure after an API error", async (t) => {
  const f = await fixture(t);
  installReadOnlyUi(f, { editable: "", id: "", findings: "" });
  let closed = 0;
  const api: ComputerApi = { create: async () => { throw new Error("offline"); } };
  const outcome = await runAgentDemo({ ...f.options, api, launch: async () => ({ page: f.page, close: async () => { closed++; } }) });
  assert.equal(outcome.result.terminationReason, "api_error");
  assert.equal(outcome.success, false);
  assert.equal(closed, 1);
});
