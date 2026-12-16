import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionAudit } from "../src/action-audit.js";
import { createExecutionBudget, runComputerAgent, type ComputerApi } from "../src/agent.js";
import { executeActions } from "../src/computer-actions.js";
import { summarizeWrites, validateWriteEvents, verifyAuditSnapshot, type WriteEvent } from "../src/demo-control.js";
import { EVAL_SCENARIOS } from "../src/eval-scenarios.js";
import { assessWorkflowEvidence } from "../src/eval-workflow.js";
import { emptyEvaluationResult } from "../src/evaluation.js";
import { createRecoveryState, WorkflowInterruption } from "../src/recovery-state.js";
import { mockBrowser } from "./mock-browser.js";
import { runWorkflow } from "../src/workflow.js";

async function directory(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "v4-recovery-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const completed = (output: unknown[], id = randomUUID()) => ({ id, status: "completed", output });
const nativeCall = (actions: unknown[]) => ({ type: "computer_call", call_id: randomUUID(), status: "completed", pending_safety_checks: [], actions });
const finalMessage = { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Done." }] };

test("checkpoints begin empty and require explicit evidence; repeated observations retain the original confirmation", () => {
  const events: unknown[] = [];
  const recovery = createRecoveryState((entry) => events.push(entry));
  assert.equal(recovery.state.checkpoints.length, 0);
  recovery.confirm("task_started", "task");
  recovery.confirm("pre_write_observed", "visible_ui");
  recovery.confirm("pre_write_observed", "visible_ui");
  assert.equal(events.length, 2);
  assert.equal(recovery.state.checkpoints.some((entry) => entry.checkpoint === "save_confirmed"), false);
});

test("invalid recovery limits are rejected before observations or model requests", async () => {
  const f = await mockBrowser(); let requests = 0;
  for (const maximum of [-1, 2, Infinity]) await assert.rejects(runWorkflow(f.page, "Original task.", {
    model: "mock-model", api: { create: async () => { requests++; throw new Error("Never called"); } },
    targetOrderId: "RO-1043", findings: "Fictional finding.", maxRecoveryAttempts: maximum,
  }), /Recovery attempts/);
  assert.equal(requests, 0); assert.equal(f.calls.length, 0);
});

test("an observed interruption stops a stale batch after the completed action without clicking or replaying", async () => {
  const f = await mockBrowser();
  let interrupted = false; let executed = 0;
  f.rawPage.keyboard.insertText = async () => { interrupted = true; };
  await assert.rejects(executeActions(f.page, [
    { type: "type", text: "Fictional finding." }, { type: "click", x: 10, y: 10, button: "left" },
  ], { observe: async () => { if (interrupted) throw new WorkflowInterruption(); }, onActionExecuted: () => { executed++; } }), WorkflowInterruption);
  assert.equal(executed, 1);
  assert.equal(f.calls.some(([name]) => name === "click"), false);
});

test("agent stops on interruption, counts completed actions, captures its screen and links batch audit events", async (t) => {
  const f = await mockBrowser();
  let interrupted = false; let requests = 0;
  f.rawPage.keyboard.insertText = async () => { interrupted = true; };
  const audit = new ActionAudit("test-interrupted");
  const result = await runComputerAgent(f.page, "Original fictional task.", {
    model: "mock-model", screenshotRoot: await directory(t), log: () => {}, audit,
    api: { create: async () => { requests++; return completed([nativeCall([
      { type: "type", text: "Fictional finding." }, { type: "click", x: 10, y: 10, button: "left" },
    ])]); } },
    observe: async () => { if (interrupted) throw new WorkflowInterruption(); },
  });
  assert.equal(result.terminationReason, "interrupted");
  assert.equal(requests, 1); assert.equal(result.stats.actions, 1);
  assert.deepEqual((await readdir(result.screenshotDirectory)).sort(), ["initial.png", "interrupted.png"]);
  const actions = audit.events.filter((event) => event.event === "action");
  assert.deepEqual(actions.map((event) => [event.actionType, event.status]), [["type", "attempted"], ["type", "completed"]]);
  assert.ok(actions.every((event) => event.screenshot?.endsWith("/interrupted.png")));
  assert.equal(audit.events.filter((event) => event.event === "interruption").length, 1);
});

test("safety review takes precedence over interruption hooks and no requested action executes", async (t) => {
  const f = await mockBrowser(); let observed = 0;
  const result = await runComputerAgent(f.page, "Original task.", {
    model: "mock-model", screenshotRoot: await directory(t), log: () => {},
    api: { create: async () => ({ ...completed([nativeCall([{ type: "type", text: "Never entered" }])]), safety_warning: "review" }) },
    observe: async () => { observed++; throw new WorkflowInterruption(); },
  });
  assert.equal(result.terminationReason, "review_required");
  assert.equal(observed, 0); assert.equal(result.stats.actions, 0);
});

test("the original runtime deadline also bounds interrupted-screen capture without replay or another API request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await mockBrowser();
  let interrupted = false; let clock = 0; let requests = 0;
  let screenStarted!: () => void;
  const started = new Promise<void>((resolve) => { screenStarted = resolve; });
  f.rawPage.keyboard.insertText = async () => { interrupted = true; };
  f.rawPage.screenshot = async () => {
    if (interrupted) { screenStarted(); return new Promise<typeof f.image>(() => {}); }
    return f.image;
  };
  const pending = runComputerAgent(f.page, "Original task.", {
    model: "mock-model", screenshotRoot: await directory(t), log: () => {}, now: () => clock, limits: { maxRuntimeMs: 50 },
    api: { create: async () => { requests++; return completed([nativeCall([{ type: "type", text: "Fictional finding." }])]); } },
    observe: async () => { if (interrupted) throw new WorkflowInterruption(); },
  });
  await started; clock = 50; t.mock.timers.tick(50);
  const result = await pending;
  assert.equal(result.terminationReason, "runtime_limit");
  assert.equal(requests, 1); assert.equal(result.stats.actions, 1);
});

test("fresh agent conversations share request/action counters and the original monotonic runtime deadline", async (t) => {
  const f = await mockBrowser();
  const root = await directory(t);
  let clock = 0; let requests = 0; let interrupted = false;
  const budget = createExecutionBudget({ maxRequests: 3, maxActions: 2, maxRuntimeMs: 100 }, () => clock);
  const inputs: unknown[] = [];
  const api: ComputerApi = { create: async (request) => {
    inputs.push(request); requests++;
    if (requests === 1) return completed([nativeCall([{ type: "type", text: "Fictional." }])]);
    clock = 101;
    return completed([finalMessage]);
  } };
  f.rawPage.keyboard.insertText = async () => { interrupted = true; };
  const first = await runComputerAgent(f.page, "Original task.", { model: "mock-model", api, budget, screenshotRoot: root, log: () => {},
    observe: async () => { if (interrupted) throw new WorkflowInterruption(); } });
  assert.equal(first.terminationReason, "interrupted");
  clock = 70;
  const second = await runComputerAgent(f.page, "Original task.", { model: "mock-model", api, budget, screenshotRoot: root, log: () => {} });
  assert.equal(second.terminationReason, "runtime_limit");
  assert.equal(second.stats.requests, 2); assert.equal(second.stats.actions, 1);
  assert.equal((inputs[1] as { previous_response_id?: string }).previous_response_id, undefined);
});

function write(events: WriteEvent[], id: string, findings: string | null, operation: WriteEvent["operation"] = "save") {
  const previousValue = events.filter((event) => event.kind === "commit" && event.repairOrderId === id).at(-1)?.resultingValue ?? null;
  const attempt: WriteEvent = { eventId: randomUUID(), timestamp: new Date().toISOString(), repairOrderId: id, operation,
    kind: "attempt", previousValue, resultingValue: findings === null ? null : { repairOrderId: id, findings } };
  events.push(attempt, { ...attempt, eventId: randomUUID(), kind: "commit", attemptId: attempt.eventId });
}

test("identical final findings cannot conceal duplicate committed target saves", () => {
  const events: WriteEvent[] = [];
  write(events, "RO-1043", "Exact finding."); write(events, "RO-1043", "Exact finding.");
  const result = summarizeWrites(events, [], "RO-1043", "Exact finding.");
  assert.equal(result.writeAttempts, 2); assert.equal(result.committedTargetWrites, 2);
  assert.equal(result.duplicateCommittedWrites, 1);
});

test("a temporary unrelated mutation and its restoration remain visible despite an unchanged final snapshot", () => {
  const events: WriteEvent[] = [];
  write(events, "RO-1042", "Oil change completed.");
  const baseline = [...events];
  write(events, "RO-1042", "Unrequested change."); write(events, "RO-1042", "Oil change completed.");
  const summary = summarizeWrites(events, baseline, "RO-1043", "Exact finding.");
  assert.equal(summary.unexpectedRecordMutations.length, 2);
  assert.equal(events.at(-1)?.resultingValue?.findings, baseline.at(-1)?.resultingValue?.findings);
});

test("fixture commits are excluded by the captured baseline; resets remain committed mutations", () => {
  const events: WriteEvent[] = [];
  write(events, "RO-1042", "Fixture finding."); const baseline = [...events];
  write(events, "RO-1042", null, "reset");
  const summary = summarizeWrites(events, baseline, "RO-1043", "Desired.");
  assert.equal(summary.baselinePosition, 2); assert.equal(summary.writeAttempts, 1);
  assert.equal(summary.unexpectedRecordMutations[0].operation, "reset");
  assert.equal(summarizeWrites(events, baseline, "RO-1042", "Desired.").committedTargetWrites, 1, "Target resets count as committed target mutations");
});

test("uncommitted attempts do not count as committed writes", () => {
  const events: WriteEvent[] = []; write(events, "RO-1043", "Desired."); events.pop();
  const summary = summarizeWrites(events, [], "RO-1043", "Desired.");
  assert.equal(summary.writeAttempts, 1); assert.equal(summary.committedTargetWrites, 0);
});

test("missing/duplicate audit events, altered baselines and disagreement with visible state fail closed", () => {
  const events: WriteEvent[] = []; write(events, "RO-1043", "Desired.");
  assert.throws(() => validateWriteEvents(events.slice(1)));
  assert.throws(() => validateWriteEvents([...events, events[1]]));
  assert.throws(() => summarizeWrites(events, [{ ...events[0], eventId: randomUUID() }], "RO-1043", "Desired."));
  assert.throws(() => verifyAuditSnapshot(events, [{ repairOrderId: "RO-1043", hasSavedInspection: false, findings: "" }]));
});

for (const missing of ["trigger", "visible_observation", "recovery", "audit"] as const) {
  test(`a correct final record cannot pass recovery evaluation without ${missing} evidence`, () => {
    const scenario = EVAL_SCENARIOS[3];
    const result = emptyEvaluationResult(scenario, ""); result.failureReasons = []; result.status = "pass";
    result.afterSnapshot = scenario.expectedFinalState;
    result.auditLogReferences = ["action-audits/test.json"];
    result.workflow = { interruptionObserved: missing !== "visible_observation", recoveryAttempts: missing === "recovery" ? 0 : 1,
      recoveryOutcome: "resumed", writeOutcome: "saved", checkpoints: [{ checkpoint: "interruption_detected", timestamp: new Date().toISOString(), evidence: "visible_ui" }] };
    result.simulationEvidence = { interruption: "before_commit", variant: "normal", appliedVariant: "normal", targetOrderId: "RO-1043", triggered: missing !== "trigger", expired: false, restorations: 1 };
    result.writeAudit = missing === "audit" ? null : { baselinePosition: 0, writeAttempts: 1, committedTargetWrites: 1, duplicateCommittedWrites: 0, unexpectedRecordMutations: [], events: [] };
    assessWorkflowEvidence(scenario, result);
    assert.notEqual(result.status, "pass");
  });
}

test("action audits persist whitelisted metadata separately, omit action contents and reference actual batch screenshots", async (t) => {
  const root = await directory(t);
  const audit = new ActionAudit("EVAL-04");
  audit.record({ event: "action", actionType: "type", status: "completed", batch: 1,
    ...({ apiKey: "test-sensitive-value", text: "private input", reasoning: "private reasoning", image: "data:image/png;base64,AAAA" } as {}) });
  audit.attachScreenshot(1, "screenshots/test/feedback-1.png");
  const reference = await audit.save(root);
  const body = await readFile(join(root, reference.split("/").at(-1)!), "utf8");
  assert.doesNotMatch(body, /test-sensitive-value|private input|private reasoning|data:image|base64/);
  assert.match(body, /feedback-1\.png/);
  const events = JSON.parse(body).events;
  assert.equal(events.length, 1); assert.equal(events[0].runId, audit.runId);
});
