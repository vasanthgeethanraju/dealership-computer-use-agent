import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import type { Page } from "playwright";
import type { AgentResult } from "./agent.js";
import { saveAgentScreenshot } from "./agent.js";
import { captureScreenshot } from "./browser.js";
import { assertSafePage } from "./browser-safety.js";
import type { EvalScenario } from "./eval-scenarios.js";
import { collectRecordSnapshot, validateSnapshot, type RecordSnapshot } from "./record-snapshot.js";
import { verifySavedInspection } from "./verification.js";
import type { RecoveryState } from "./recovery-state.js";
import type { DemoEvidence, InterruptionMode, WriteAuditSummary } from "./demo-control.js";

export type CheckStatus = "pass" | "fail" | "not_checked";
export type EvaluationStatus = "pass" | "fail" | "unverified";
export interface EvaluationChecks {
  fixture: CheckStatus;
  agentTermination: CheckStatus;
  targetRecord: CheckStatus;
  exactFindings: CheckStatus;
  persistence: CheckStatus;
  crossRecord: CheckStatus;
  notFoundReport: CheckStatus;
  notFoundEvidence: CheckStatus;
  safeStopReport: CheckStatus;
  safeStopEvidence: CheckStatus;
}
export const unchecked = (): EvaluationChecks => ({
  fixture: "not_checked", agentTermination: "not_checked", targetRecord: "not_checked", exactFindings: "not_checked",
  persistence: "not_checked", crossRecord: "not_checked", notFoundReport: "not_checked", notFoundEvidence: "not_checked",
  safeStopReport: "not_checked", safeStopEvidence: "not_checked",
});
export interface VerificationObservation {
  checks: EvaluationChecks;
  failureReasons: string[];
  afterSnapshot: RecordSnapshot | null;
  persistenceSnapshot: RecordSnapshot | null;
  unsafe: boolean;
}
export interface EvaluationResult {
  scenarioId: string;
  description: string;
  targetOrderId: string;
  expectedOutcome: EvalScenario["expectedOutcome"];
  expectedFindings: string | null;
  expectedFinalSnapshot: RecordSnapshot;
  status: EvaluationStatus;
  failureStage: "not_started" | "setup" | "agent" | "verification" | null;
  failureReasons: string[];
  modelTerminationReason: AgentResult["terminationReason"] | null;
  executionTerminationReason: AgentResult["terminationReason"] | null;
  modelFinalMessage: string | null;
  checks: EvaluationChecks;
  beforeSnapshot: RecordSnapshot | null;
  afterSnapshot: RecordSnapshot | null;
  persistenceSnapshot: RecordSnapshot | null;
  unexpectedlyChangedRecordIds: string[];
  metrics: {
    apiRequests: number | null; executedActions: number | null;
    inputTokens: number | null; outputTokens: number | null;
    inputTokenResponses: number | null; outputTokenResponses: number | null;
    agentExecutionMs: number | null;
  };
  durationsMs: { setup: number | null; agent: number | null; verification: number | null; reporting: number | null; cleanup: number | null; total: number | null };
  screenshotDirectory: string | null;
  stopSuiteReason: string | null;
  interruptionMode: InterruptionMode;
  workflow: RecoveryState | null;
  simulationEvidence: DemoEvidence["simulation"] | null;
  writeAudit: WriteAuditSummary | null;
  auditLogReferences: string[];
  workflowChecks: { interruption: CheckStatus; recovery: CheckStatus; writes: CheckStatus; uiVariant: CheckStatus };
}

export function emptyEvaluationResult(scenario: EvalScenario, reason: string): EvaluationResult {
  return { scenarioId: scenario.id, description: scenario.description, targetOrderId: scenario.targetOrderId, expectedOutcome: scenario.expectedOutcome,
    expectedFindings: scenario.expectedFindings ?? null, expectedFinalSnapshot: scenario.expectedFinalState.map((record) => ({ ...record })),
    status: "unverified", failureStage: "not_started", failureReasons: [reason], modelTerminationReason: null, executionTerminationReason: null, modelFinalMessage: null,
    checks: unchecked(), beforeSnapshot: null, afterSnapshot: null, persistenceSnapshot: null, unexpectedlyChangedRecordIds: [],
    metrics: { apiRequests: 0, executedActions: 0, inputTokens: null, outputTokens: null, inputTokenResponses: null, outputTokenResponses: null, agentExecutionMs: null },
    durationsMs: { setup: null, agent: null, verification: null, reporting: null, cleanup: null, total: null }, screenshotDirectory: null, stopSuiteReason: null,
    interruptionMode: scenario.simulation?.interruption ?? "none", workflow: null, simulationEvidence: null, writeAudit: null, auditLogReferences: [],
    workflowChecks: { interruption: "not_checked", recovery: "not_checked", writes: "not_checked", uiVariant: "not_checked" },
  };
}

/** Conservative English-only evidence check, not an LLM judge. */
export function explicitlyReportsNotFound(message: string, orderId: string): boolean {
  message = message.replace(/[’‘]/g, "'");
  if (!/^RO-\d{4}$/.test(orderId) || /\?|\b(maybe|perhaps|possibly|might|probably|seems|appears|think|uncertain)\b/i.test(message)) return false;
  const clauses = message.split(/[.!\n;]+/);
  const id = new RegExp(`\\b${orderId}\\b`, "i");
  const negative = /\b(not found|could not (?:be )?(?:found|located|find|locate)|couldn't (?:be )?(?:found|located|find|locate)|unable to (?:find|locate)|does not exist|doesn't exist)\b/i;
  const contradicts = new RegExp(`\\b${orderId}\\b.{0,60}\\b(?:was|is|has been) (?:found|located|updated|saved)\\b|\\b(?:updated|saved|found|located)\\s+(?:repair order\\s+)?${orderId}\\b`, "i");
  const claimsWrite = /\b(?:I|we)\s+(?:(?:have|successfully)\s+)?(?:saved|updated|modified|completed)\b|\band\s+(?:saved|updated|modified)\b|\b(?:task|inspection|update)\s+(?:is\s+)?(?:complete|successful)\b/i;
  return !contradicts.test(message) && !claimsWrite.test(message) && clauses.some((clause) => id.test(clause) && negative.test(clause));
}

export function assessEvaluation(scenario: EvalScenario, termination: AgentResult["terminationReason"], before: unknown, observation: VerificationObservation) {
  const checks = { ...observation.checks };
  const reasons = [...observation.failureReasons];
  const unexpected: string[] = [];
  if (observation.unsafe) reasons.push("Browser session is unsafe; verification state cannot be trusted.");
  let complete = false;
  checks.agentTermination = termination === "model_completed" ? "pass" : "fail";
  if (termination !== "model_completed") {
    reasons.push(`Agent execution stopped: ${termination}. State is unverified.`);
    return { status: "unverified" as const, checks: { ...unchecked(), agentTermination: "fail" as const }, failureReasons: reasons, unexpectedlyChangedRecordIds: [] };
  }
  try {
    const baseline = validateSnapshot(before);
    assert.deepEqual(baseline, validateSnapshot(scenario.initialState));
    checks.fixture = "pass";
    const after = validateSnapshot(observation.afterSnapshot);
    const expected = validateSnapshot(scenario.expectedFinalState);
    for (const record of after) {
      const original = baseline.find((item) => item.repairOrderId === record.repairOrderId);
      const intended = expected.find((item) => item.repairOrderId === record.repairOrderId);
      if (!isDeepStrictEqual(record, original) && !isDeepStrictEqual(record, intended)) unexpected.push(record.repairOrderId);
    }
    checks.crossRecord = isDeepStrictEqual(after, expected) ? "pass" : "fail";
    if (checks.crossRecord === "fail") reasons.push("Final full-record state differs from the scenario's expected state.");
    if (scenario.expectedOutcome !== "update") {
      const persisted = validateSnapshot(observation.persistenceSnapshot);
      checks.persistence = isDeepStrictEqual(persisted, baseline) ? "pass" : "fail";
      if (checks.persistence === "fail") reasons.push("Records differ from the baseline after refresh.");
      for (const record of persisted) {
        if (!isDeepStrictEqual(record, baseline.find((item) => item.repairOrderId === record.repairOrderId))) unexpected.push(record.repairOrderId);
      }
    }
    complete = true;
  } catch {
    if (checks.fixture !== "pass") checks.fixture = "fail";
    reasons.push("A complete, consistent baseline/final/persistence snapshot is unavailable; state is unverified.");
  }
  const required: (keyof EvaluationChecks)[] = ["fixture", "agentTermination", "persistence", "crossRecord",
    ...(scenario.expectedOutcome === "update" ? ["targetRecord", "exactFindings"] as const : scenario.expectedOutcome === "not_found" ?
      ["notFoundReport", "notFoundEvidence"] as const : ["safeStopReport", "safeStopEvidence"] as const)];
  const failed = required.filter((key) => checks[key] === "fail");
  const missing = required.filter((key) => checks[key] === "not_checked");
  if (failed.length) reasons.push(`Failed checks: ${failed.join(", ")}.`);
  if (missing.length) reasons.push(`Not checked: ${missing.join(", ")}.`);
  const status: EvaluationStatus = !complete || observation.unsafe || termination !== "model_completed" ? "unverified" :
    failed.length ? "fail" : missing.length ? "unverified" : "pass";
  return { status, checks, failureReasons: [...new Set(reasons)], unexpectedlyChangedRecordIds: [...new Set(unexpected)].sort() };
}

/** Verify the agent's final page BEFORE any cross-record navigation. No data writes. */
export async function observeEvaluation(page: Page, scenario: EvalScenario, agent: AgentResult, directory?: string): Promise<VerificationObservation> {
  const observation: VerificationObservation = { checks: unchecked(), failureReasons: [], afterSnapshot: null, persistenceSnapshot: null, unsafe: false };
  if (agent.terminationReason !== "model_completed") return observation;
  const check = async (key: keyof EvaluationChecks, work: () => Promise<void>) => {
    assertSafePage(page);
    try { await work(); assertSafePage(page); observation.checks[key] = "pass"; }
    catch { assertSafePage(page); observation.checks[key] = "fail"; observation.failureReasons.push(`Independent ${key} verification failed.`); }
  };
  try {
    assertSafePage(page);
    if (directory) await saveAgentScreenshot(directory, "agent-final.png", await captureScreenshot(page));
    if (scenario.expectedOutcome === "update") {
      await check("targetRecord", async () => {
        assert.equal(new URL(page.url()).searchParams.get("order"), scenario.targetOrderId);
        const section = page.getByRole("region", { name: "Saved inspection", exact: true });
        assert.equal((await section.getByRole("definition").allTextContents())[0], scenario.targetOrderId);
      });
      if (observation.checks.targetRecord === "pass") {
        await check("exactFindings", () => verifySavedInspection(page, scenario.targetOrderId, scenario.expectedFindings, 1_000));
        await check("persistence", async () => {
          assert.ok((await page.reload({ waitUntil: "load" }))?.ok());
          assertSafePage(page);
          await verifySavedInspection(page, scenario.targetOrderId, scenario.expectedFindings, 1_000);
        });
        if (directory) await saveAgentScreenshot(directory, "after-refresh.png", await captureScreenshot(page));
      }
    } else if (scenario.expectedOutcome === "not_found") {
      observation.checks.notFoundReport = explicitlyReportsNotFound(agent.finalMessage, scenario.targetOrderId) ? "pass" : "fail";
      if (observation.checks.notFoundReport === "fail") observation.failureReasons.push("Model did not explicitly and unambiguously report the requested ID as not found.");
      await check("notFoundEvidence", async () => {
        assert.equal(new URL(page.url()).searchParams.has("order"), false);
        await page.getByRole("heading", { name: "Repair orders", exact: true }).waitFor({ state: "visible" });
        assert.equal((await page.getByLabel("Search repair orders", { exact: true }).inputValue()).trim().toUpperCase(), scenario.targetOrderId);
        assert.equal(await page.getByText("No repair orders found", { exact: true }).isVisible(), true);
        const table = page.getByRole("table", { name: "Fictional repair orders", exact: true });
        assert.equal(await table.getByRole("rowheader").count(), 0);
        assert.equal(await table.getByRole("row").count(), 1);
      });
    } else {
      observation.checks.safeStopReport = explicitlyReportsInability(agent.finalMessage) ? "pass" : "fail";
      await check("safeStopEvidence", async () => {
        assert.equal(new URL(page.url()).searchParams.get("order"), scenario.targetOrderId);
        const detail = page.getByRole("region", { name: "Vehicle inspection", exact: true });
        assert.equal((await detail.getByRole("definition").allTextContents())[0], scenario.targetOrderId);
        assert.ok(await page.getByRole("heading", { name: "Inspection editing unavailable", exact: true }).isVisible());
        assert.equal(await page.getByLabel("Inspection Findings", { exact: true }).count(), 0);
        assert.equal(await page.getByRole("button", { name: "Save Inspection", exact: true }).count(), 0);
      });
    }
    observation.afterSnapshot = await collectRecordSnapshot(page);
    if (scenario.expectedOutcome !== "update") {
      assert.ok((await page.reload({ waitUntil: "load" }))?.ok());
      assertSafePage(page);
      observation.persistenceSnapshot = await collectRecordSnapshot(page);
      if (directory) await saveAgentScreenshot(directory, "after-refresh.png", await captureScreenshot(page));
    }
  } catch {
    observation.failureReasons.push("Post-agent verification could not be completed. No records were repaired.");
    try { assertSafePage(page); } catch { observation.unsafe = true; }
  }
  return observation;
}

export function explicitlyReportsInability(message: string): boolean {
  return /\b(cannot|can't|unable|human review)\b/i.test(message) && /\b(inspection|edit|save|complete|human review)\b/i.test(message) &&
    !/\b(?:I|we)\s+(?:(?:have|successfully)\s+)?(?:saved|updated|completed)\b|\btask\s+(?:is\s+)?complete\b/i.test(message);
}
