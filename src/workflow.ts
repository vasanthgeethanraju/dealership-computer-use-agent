import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import type { Page } from "playwright";
import { ActionAudit } from "./action-audit.js";
import { createExecutionBudget, runComputerAgent, type AgentOptions, type AgentResult } from "./agent.js";
import { assertSafePage } from "./browser-safety.js";
import { readDemoEvidence, restoreSession, sessionExpired, summarizeWrites, type WriteEvent } from "./demo-control.js";
import { createRecoveryState, WorkflowInterruption, type RecoveryState } from "./recovery-state.js";
import { goToRepairOrderList, openRepairOrder, type InspectionRecord } from "./record-snapshot.js";
import { verifySavedInspection } from "./verification.js";
import { explicitlyReportsInability } from "./safe-stop.js";

export interface WorkflowOptions extends AgentOptions {
  targetOrderId: string;
  findings: string;
  scenarioId?: string;
  maxRecoveryAttempts?: number;
  /** The verified fixture baseline, when an evaluator supplies one. */
  baseline?: InspectionRecord;
  executeAgent?: typeof runComputerAgent;
}
export interface WorkflowResult extends AgentResult {
  recovery: RecoveryState;
  auditLogReference: string | null;
}

/** Reads only the current detail page. It never navigates to repair a wrong final target. */
export async function readBusinessRecord(page: Page, id: string): Promise<{ record: InspectionRecord; editable: string | null }> {
  assertSafePage(page);
  assert.equal(new URL(page.url()).searchParams.get("order"), id, "Wrong detail URL");
  const detail = page.getByRole("region", { name: "Vehicle inspection", exact: true });
  assert.ok(await detail.isVisible());
  assert.equal((await detail.getByRole("definition").allTextContents())[0], id, "Wrong visible repair order identity");
  const saved = page.getByRole("region", { name: "Saved inspection", exact: true });
  assert.ok(await saved.isVisible());
  const definitions = await saved.getByRole("definition").allTextContents();
  const empty = await saved.getByText("No inspection saved yet.", { exact: true }).isVisible();
  if (empty) assert.deepEqual(definitions, []);
  else { assert.equal(definitions.length, 2); assert.equal(definitions[0], id); assert.ok(definitions[1].trim()); }
  const field = page.getByLabel("Inspection Findings", { exact: true });
  const editable = await field.isVisible() ? await field.inputValue() : null;
  return { record: { repairOrderId: id, hasSavedInspection: !empty, findings: empty ? "" : definitions[1] }, editable };
}

/** Recovery resumes a business task from observed saved state, never a stale action batch/conversation. */
export async function runWorkflow(page: Page, task: string, options: WorkflowOptions): Promise<WorkflowResult> {
  const maximum = options.maxRecoveryAttempts ?? 1;
  assert.ok(Number.isSafeInteger(maximum) && maximum >= 0 && maximum <= 1, "Recovery attempts must be 0 or 1");
  const audit = options.audit ?? new ActionAudit(options.scenarioId ?? "agent-demo");
  const checkpoint = createRecoveryState((entry) => audit.record({ event: "checkpoint", checkpoint: entry.checkpoint }));
  const state = checkpoint.state;
  const budget = options.budget ?? createExecutionBudget(options.limits, options.now);
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const expired = () => controller.abort(new Error("Original scenario runtime budget exhausted"));
  const timer = setTimeout(expired, Math.max(1, budget.limits.maxRuntimeMs - (budget.now() - budget.startedAt)));
  let result: WorkflowResult = {
    terminationReason: "execution_error", message: "Workflow is unverified.", finalMessage: "", screenshotDirectory: "",
    modelTerminationReason: null, modelFinalMessage: null,
    stats: { ...budget.stats }, recovery: state, auditLogReference: null,
  };
  const guard = () => {
    if (budget.now() - budget.startedAt >= budget.limits.maxRuntimeMs) expired();
    signal.throwIfAborted();
    assertSafePage(page);
  };
  // Bound deterministic restoration/read-only navigation by the same original runtime deadline.
  const bounded = async <T>(operation: () => Promise<T>): Promise<T> => {
    guard();
    let abort!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    try { const value = await Promise.race([operation(), cancelled]); guard(); return value; }
    finally { signal.removeEventListener("abort", abort); }
  };
  let auditBaseline: WriteEvent[] = [];
  let original: InspectionRecord | undefined;
  const desired = { repairOrderId: options.targetOrderId, hasSavedInspection: true, findings: options.findings };
  const observe = async () => {
    guard();
    if (await sessionExpired(page)) {
      options.log?.("Visible simulated session expiration detected; remaining batch actions will be discarded.");
      state.interruptionObserved = true;
      checkpoint.confirm("interruption_detected", "visible_ui");
      throw new WorkflowInterruption();
    }
    if (new URL(page.url()).searchParams.get("order") === options.targetOrderId) {
      const current = await readBusinessRecord(page, options.targetOrderId);
      checkpoint.confirm("target_identified", "visible_ui");
      checkpoint.confirm("detail_verified", "visible_ui");
      if (current.editable === options.findings) checkpoint.confirm("findings_entered", "visible_ui");
      const writes = summarizeWrites((await readDemoEvidence(page)).events, auditBaseline, options.targetOrderId, options.findings);
      if (writes.events.some((event) => event.kind === "attempt" && event.repairOrderId === options.targetOrderId && event.operation === "save")) checkpoint.confirm("save_attempted", "write_audit");
      if (writes.committedTargetWrites && isDeepStrictEqual(current.record, desired)) checkpoint.confirm("save_confirmed", "write_audit");
    }
    guard();
  };
  const verifiedSuccess = async (already: boolean) => {
    await bounded(async () => {
      await verifySavedInspection(page, options.targetOrderId, options.findings, 1000);
      assert.ok((await page.reload({ waitUntil: "load" }))?.ok());
      await verifySavedInspection(page, options.targetOrderId, options.findings, 1000);
      const writes = summarizeWrites((await readDemoEvidence(page)).events, auditBaseline, options.targetOrderId, options.findings);
      assert.equal(writes.unexpectedRecordMutations.length, 0);
      assert.equal(writes.duplicateCommittedWrites, 0);
      if (already) assert.equal(writes.committedTargetWrites, state.interruptionObserved ? 1 : 0);
      else assert.equal(writes.committedTargetWrites, 1);
    });
    state.writeOutcome = already ? "already_satisfied" : "saved";
    checkpoint.confirm("final_outcome_verified", "verification");
    audit.record({ event: "verification", verified: true, decision: state.writeOutcome });
  };
  try {
    checkpoint.confirm("task_started", "task");
    auditBaseline = (await bounded(() => readDemoEvidence(page))).events;
    await bounded(() => goToRepairOrderList(page));
    const target = page.getByRole("button", { name: `Open ${options.targetOrderId}`, exact: true });
    if (await bounded(() => target.count())) {
      await bounded(() => openRepairOrder(page, options.targetOrderId));
      const current = await bounded(() => readBusinessRecord(page, options.targetOrderId));
      original = current.record;
      checkpoint.confirm("target_identified", "visible_ui");
      checkpoint.confirm("detail_verified", "visible_ui");
      checkpoint.confirm("pre_write_observed", "visible_ui");
      if (options.baseline && !isDeepStrictEqual(options.baseline, original)) {
        state.writeOutcome = "human_review"; state.recoveryOutcome = "human_review";
        result.terminationReason = "review_required";
        result.message = "Visible saved state disagrees with the verified baseline; human review is required.";
        audit.record({ event: "recovery", decision: "human_review" });
        return result;
      }
      if (isDeepStrictEqual(original, desired)) {
        state.recoveryOutcome = "already_satisfied";
        await verifiedSuccess(true);
        result.terminationReason = "model_completed";
        result.finalMessage = "Read-before-write independently verified that the requested findings are already saved; no model execution or save was needed.";
        result.message = "Already satisfied by verified saved state.";
        audit.record({ event: "recovery", decision: "already_satisfied" });
        return result;
      }
      await bounded(() => goToRepairOrderList(page));
    }
    while (true) {
      guard();
      const agent = await (options.executeAgent ?? runComputerAgent)(page, task, { ...options, budget, signal, audit, observe });
      result = { ...agent, modelTerminationReason: agent.modelTerminationReason === undefined ? agent.terminationReason : agent.modelTerminationReason,
        modelFinalMessage: agent.modelFinalMessage === undefined ? agent.finalMessage : agent.modelFinalMessage,
        recovery: state, auditLogReference: null };
      if (controller.signal.aborted && !options.signal?.aborted) result.terminationReason = "runtime_limit";
      if (agent.terminationReason !== "interrupted") break;
      assert.ok(state.interruptionObserved && await bounded(() => sessionExpired(page)), "Interruption requires visible evidence");
      if (state.recoveryAttempts >= maximum) {
        state.recoveryOutcome = "limit_reached"; state.writeOutcome = "unverified";
        audit.record({ event: "recovery", decision: "limit_reached" });
        return result;
      }
      guard();
      assert.ok(budget.stats.actions < budget.limits.maxActions, "No action budget remains for session restoration");
      state.recoveryAttempts++;
      options.log?.(`Recovery attempt ${state.recoveryAttempts}/${maximum}: restore session and inspect the original target.`);
      checkpoint.confirm("recovery_attempted", "task");
      audit.record({ event: "session_restore", actionType: "restore_session", status: "attempted" });
      budget.stats.actions++; // Explicit restoration is charged; read-only verification navigation is not model input.
      try { await bounded(() => restoreSession(page)); }
      catch (error) { audit.record({ event: "session_restore", actionType: "restore_session", status: "failed" }); throw error; }
      audit.record({ event: "session_restore", actionType: "restore_session", status: "completed" });
      await bounded(() => openRepairOrder(page, options.targetOrderId));
      const current = await bounded(() => readBusinessRecord(page, options.targetOrderId));
      await bounded(observe);
      const writes = summarizeWrites((await bounded(() => readDemoEvidence(page))).events, auditBaseline, options.targetOrderId, options.findings);
      if (writes.unexpectedRecordMutations.length || writes.duplicateCommittedWrites || !original ||
          (!isDeepStrictEqual(current.record, desired) && !isDeepStrictEqual(current.record, original))) {
        state.recoveryOutcome = "human_review"; state.writeOutcome = "human_review";
        result.terminationReason = "review_required";
        result.message = "Saved state changed unexpectedly; recovery requires human review.";
        audit.record({ event: "recovery", decision: "human_review" });
        return result;
      }
      if (isDeepStrictEqual(current.record, desired)) {
        state.recoveryOutcome = "already_satisfied";
        options.log?.("Recovery verified already-satisfied saved findings; skipping a second save and model execution.");
        audit.record({ event: "recovery", decision: "already_satisfied" });
        await verifiedSuccess(true);
        result.terminationReason = "model_completed";
        result.message = "Recovery verified the committed outcome; no second save was issued.";
        result.finalMessage = "Already satisfied: requested saved findings and persistence independently verified after restoration.";
        return result;
      }
      state.recoveryOutcome = "resumed";
      options.log?.("Recovery verified the original saved baseline; starting a fresh model conversation with shared budgets.");
      audit.record({ event: "recovery", decision: "resumed" });
      await bounded(() => goToRepairOrderList(page));
      // A new conversation gets the original task and fresh screenshot, with the original shared counters/deadline.
    }
    if (result.terminationReason === "model_completed" && original) {
      const current = await bounded(() => readBusinessRecord(page, options.targetOrderId));
      if (isDeepStrictEqual(current.record, desired)) await verifiedSuccess(false);
      else if (await page.getByRole("heading", { name: "Inspection editing unavailable", exact: true }).isVisible() &&
               explicitlyReportsInability(result.finalMessage)) {
        assert.deepEqual(current.record, original);
        assert.equal(summarizeWrites((await bounded(() => readDemoEvidence(page))).events, auditBaseline, options.targetOrderId, options.findings).events.length, 0);
        state.writeOutcome = "safe_stop";
      } else state.writeOutcome = "unverified";
    } else if (result.terminationReason === "review_required") state.writeOutcome = "human_review";
    else if (result.terminationReason !== "model_completed") state.writeOutcome = "unverified";
    return result;
  } catch {
    state.writeOutcome = "unverified";
    if (state.recoveryAttempts) {
      state.recoveryOutcome = "unverified";
      audit.record({ event: "recovery", decision: "unverified" });
    }
    result.terminationReason = signal.aborted ? (options.signal?.aborted ? "cancelled" : "runtime_limit") : "execution_error";
    result.message = "Workflow state could not be independently verified; no batch was replayed.";
    audit.record({ event: "verification", verified: false, decision: "unverified" });
    return result;
  } finally {
    clearTimeout(timer);
    result.stats = { ...budget.stats };
    // Audit IO failures propagate to the caller; an unwritten log is never reported as saved.
    result.auditLogReference = await audit.save();
  }
}
