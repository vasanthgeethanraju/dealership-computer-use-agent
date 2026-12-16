import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Page } from "playwright";
import { createComputerApi, loadAgentConfig } from "./agent-config.js";
import { DEFAULT_AGENT_LIMITS, runComputerAgent, saveAgentScreenshot, screenshotReference, type AgentResult, type ComputerApi } from "./agent.js";
import { captureScreenshot, launchBrowser } from "./browser.js";
import { assertSafePage } from "./browser-safety.js";
import { EVAL_SCENARIOS, type EvalScenario } from "./eval-scenarios.js";
import { assessEvaluation, emptyEvaluationResult, observeEvaluation, type EvaluationResult } from "./evaluation.js";
import { sanitizeReportText, writeEvaluationReport, type EvaluationSuiteReport } from "./eval-report.js";
import { prepareEvaluationFixture, validateSnapshot } from "./record-snapshot.js";
import { parseBrowserArgs, resolveBrowserOptions, type BrowserLaunchOptions } from "./browser-options.js";
import { ActionAudit } from "./action-audit.js";
import { configureDemo, readDemoEvidence, summarizeWrites, verifyAuditSnapshot, type WriteEvent } from "./demo-control.js";
import { runWorkflow } from "./workflow.js";
import { assessWorkflowEvidence } from "./eval-workflow.js";
import { confirmCheckpoint } from "./recovery-state.js";

export const SUITE_REQUEST_BUDGET = 96; // Eight scenarios × the original shared 12-request scenario limit.
type Session = { page: Page; close(): Promise<void> };
interface EvaluationDependencies {
  launch(options: BrowserLaunchOptions): Promise<Session>;
  setup: typeof prepareEvaluationFixture;
  runAgent: typeof runComputerAgent;
  verify: typeof observeEvaluation;
}
export interface SuiteOptions extends BrowserLaunchOptions {
  executionMode: "live" | "mocked";
  model: string;
  api: ComputerApi;
  scenarios?: EvalScenario[];
  suiteRequestBudget?: number;
  screenshotRoot?: string;
  log?: (message: string) => void;
  /** Overrides are for API-free tests and may only label reports as mocked. */
  dependencies?: Partial<EvaluationDependencies>;
}

const nonnegative = (value: number) => Number.isFinite(value) && value >= 0;

async function runScenario(scenario: EvalScenario, options: SuiteOptions, remainingRequests: number): Promise<EvaluationResult> {
  const deps: EvaluationDependencies = { launch: launchBrowser, setup: prepareEvaluationFixture, runAgent: runComputerAgent, verify: observeEvaluation, ...options.dependencies };
  const result = emptyEvaluationResult(scenario, "Scenario has not completed.");
  result.failureReasons = [];
  const started = performance.now();
  let stage: "setup" | "agent" | "verification" = "setup";
  let phaseStart = started;
  let session: Session | undefined;
  let directory = "";
  let accountingKnown = false;
  // Legacy dependency-injected unit harnesses may omit workflow evidence; live runs never may.
  const audited = !options.dependencies || scenario.version === 4;
  const audit = audited ? new ActionAudit(scenario.id) : undefined;
  let auditBaseline: WriteEvent[] = [];
  const endPhase = () => { result.durationsMs[stage] = performance.now() - phaseStart; };
  try {
    const expectedBefore = validateSnapshot(scenario.initialState);
    const expectedAfter = validateSnapshot(scenario.expectedFinalState);
    assert.match(scenario.targetOrderId, /^RO-\d{4}$/);
    if (scenario.expectedOutcome === "update") {
      assert.deepEqual(expectedAfter.find((record) => record.repairOrderId === scenario.targetOrderId), {
        repairOrderId: scenario.targetOrderId, hasSavedInspection: true, findings: scenario.expectedFindings,
      });
      assert.deepEqual(expectedAfter.filter((record) => record.repairOrderId !== scenario.targetOrderId), expectedBefore.filter((record) => record.repairOrderId !== scenario.targetOrderId));
    } else {
      if (scenario.expectedOutcome === "not_found") assert.ok(!expectedBefore.some((record) => record.repairOrderId === scenario.targetOrderId));
      assert.deepEqual(expectedAfter, expectedBefore);
    }
    session = await deps.launch(resolveBrowserOptions(options));
    const root = options.screenshotRoot ?? fileURLToPath(new URL("../screenshots/", import.meta.url));
    await mkdir(root, { recursive: true });
    directory = await mkdtemp(join(root, `eval-${scenario.id}-`));
    result.screenshotDirectory = `screenshots/${basename(directory)}`;
    result.beforeSnapshot = validateSnapshot(await deps.setup(session.page, scenario.initialState));
    assert.deepEqual(result.beforeSnapshot, expectedBefore, "Fixture mismatch");
    if (scenario.simulation) await configureDemo(session.page, scenario.simulation);
    if (audited) {
      auditBaseline = (await readDemoEvidence(session.page)).events;
      verifyAuditSnapshot(auditBaseline, result.beforeSnapshot);
    }
    assertSafePage(session.page);
    await saveAgentScreenshot(directory, "fixture-before.png", await captureScreenshot(session.page));
    result.screenshotReferences.push(screenshotReference(directory, "fixture-before.png"));
    result.checks.fixture = "pass";
    endPhase();

    stage = "agent"; phaseStart = performance.now();
    const agentOptions = {
      model: options.model, api: options.api, screenshotRoot: directory, log: options.log,
      limits: { ...DEFAULT_AGENT_LIMITS, maxRequests: Math.min(DEFAULT_AGENT_LIMITS.maxRequests, remainingRequests) },
    };
    let agent: AgentResult;
    if (audited) {
      const workflow = await runWorkflow(session.page, scenario.task, { ...agentOptions, audit,
        targetOrderId: scenario.targetOrderId, findings: scenario.requestedFindings, scenarioId: scenario.id,
        baseline: expectedBefore.find((record) => record.repairOrderId === scenario.targetOrderId), executeAgent: deps.runAgent,
      });
      agent = workflow;
      result.workflow = workflow.recovery;
      if (workflow.auditLogReference) result.auditLogReferences.push(workflow.auditLogReference);
    } else agent = await deps.runAgent(session.page, scenario.task, agentOptions);
    endPhase();
    result.executionTerminationReason = agent.terminationReason;
    result.modelTerminationReason = agent.modelTerminationReason === undefined ? agent.terminationReason : agent.modelTerminationReason;
    const modelMessage = agent.modelFinalMessage === undefined ? agent.finalMessage : agent.modelFinalMessage;
    result.modelFinalMessage = modelMessage === null ? null : sanitizeReportText(modelMessage);
    const { stats } = agent;
    assert.ok(Number.isSafeInteger(stats.requests) && stats.requests >= 0 && stats.requests <= Math.min(12, remainingRequests), "Invalid request accounting");
    assert.ok(Number.isSafeInteger(stats.actions) && stats.actions >= 0 && stats.actions <= 60, "Invalid action accounting");
    assert.ok(nonnegative(stats.elapsedMs), "Invalid execution timing");
    for (const count of [stats.inputTokenResponses, stats.outputTokenResponses]) {
      assert.ok(count === undefined || (Number.isSafeInteger(count) && count >= 0 && count <= stats.requests), "Invalid usage coverage");
    }
    result.metrics = {
      apiRequests: stats.requests, executedActions: stats.actions, agentExecutionMs: stats.elapsedMs,
      inputTokens: stats.inputTokenResponses && nonnegative(stats.inputTokens) ? stats.inputTokens : null,
      outputTokens: stats.outputTokenResponses && nonnegative(stats.outputTokens) ? stats.outputTokens : null,
      inputTokenResponses: stats.inputTokenResponses ?? null, outputTokenResponses: stats.outputTokenResponses ?? null,
    };
    accountingKnown = true;
    if (agent.apiFailure === "authentication" || agent.apiFailure === "quota") result.stopSuiteReason = `Suite stopped after ${agent.apiFailure} failure.`;
    if (agent.terminationReason === "review_required") result.stopSuiteReason = "Suite stopped: safety/approval termination requires human review.";
    assertSafePage(session.page);
    if (agent.terminationReason !== "model_completed") {
      result.checks.agentTermination = "fail";
      result.failureStage = "agent";
      result.failureReasons.push(`Agent execution stopped: ${agent.terminationReason}. Post-agent state was not verified.`);
    } else {
      stage = "verification"; phaseStart = performance.now();
      const observation = await deps.verify(session.page, scenario, agent, directory);
      result.screenshotReferences.push(...observation.screenshotReferences ?? []);
      endPhase();
      Object.assign(result, assessEvaluation(scenario, agent.terminationReason, result.beforeSnapshot, observation));
      // Invalid/partial arrays are not copied into reports as a complete snapshot.
      try { result.afterSnapshot = validateSnapshot(observation.afterSnapshot); } catch { result.afterSnapshot = null; }
      if (observation.persistenceSnapshot !== null) {
        try { result.persistenceSnapshot = validateSnapshot(observation.persistenceSnapshot); } catch { result.persistenceSnapshot = null; }
      }
      result.failureStage = result.status === "pass" ? null : "verification";
      if (observation.unsafe) result.stopSuiteReason = "Suite stopped because the browser session became unsafe during verification.";
    }
    if (audited) {
      const evidence = await readDemoEvidence(session.page);
      result.simulationEvidence = evidence.simulation;
      result.writeAudit = summarizeWrites(evidence.events, auditBaseline, scenario.targetOrderId, scenario.requestedFindings);
      if (result.afterSnapshot) verifyAuditSnapshot(evidence.events, result.afterSnapshot);
      if (result.persistenceSnapshot) verifyAuditSnapshot(evidence.events, result.persistenceSnapshot);
      assessWorkflowEvidence(scenario, result);
      if (result.status !== "pass" && result.failureStage === null) result.failureStage = "verification";
      if (result.status === "pass" && result.workflow) {
        if (result.workflow.writeOutcome === "not_checked") result.workflow.writeOutcome = "no_write";
        confirmCheckpoint(result.workflow, "final_outcome_verified", "verification", (entry) => audit?.record({ event: "checkpoint", checkpoint: entry.checkpoint }));
      }
    }
  } catch {
    endPhase();
    result.status = "unverified";
    result.failureStage = stage;
    result.failureReasons.push(stage === "setup" ? "Fixture setup or complete baseline verification failed; no agent execution was started." :
      stage === "agent" ? "Agent execution or its request accounting failed; state is unverified." : "Post-agent verification failed or remained incomplete; state is unverified.");
    if (stage === "setup") result.checks.fixture = "fail";
    if (stage === "agent" && !accountingKnown) {
      result.metrics.apiRequests = null; result.metrics.executedActions = null;
      result.stopSuiteReason = "Suite stopped: API request accounting is unavailable after an execution exception.";
    }
    if (session) {
      try { assertSafePage(session.page); }
      catch { result.stopSuiteReason = "Suite stopped because the browser session is unsafe; no post-agent navigation was attempted."; }
    }
  } finally {
    if (audit) {
      audit.record({ event: "verification", verified: result.status === "pass" });
      try { const reference = await audit.save(); if (!result.auditLogReferences.includes(reference)) result.auditLogReferences.push(reference); }
      catch { result.status = "unverified"; result.failureReasons.push("Action audit log could not be saved."); result.stopSuiteReason = "Suite stopped after audit IO failure."; }
    }
    const cleanupStarted = performance.now();
    if (session) {
      try { await session.close(); }
      catch {
        result.status = "unverified";
        result.failureReasons.push("Browser cleanup failed; the suite cannot safely continue.");
        result.stopSuiteReason = "Suite stopped after browser cleanup failure.";
      }
      result.durationsMs.cleanup = performance.now() - cleanupStarted;
    }
    const reportingStarted = performance.now();
    result.failureReasons = result.failureReasons.map(sanitizeReportText);
    result.durationsMs.reporting = performance.now() - reportingStarted;
    result.durationsMs.total = performance.now() - started;
  }
  return result;
}

export async function runEvaluationSuite(options: SuiteOptions): Promise<EvaluationSuiteReport> {
  resolveBrowserOptions(options);
  if (options.dependencies && options.executionMode !== "mocked") throw new Error("Dependency overrides must be labeled mocked, never live.");
  const scenarios = options.scenarios ?? EVAL_SCENARIOS;
  assert.equal(new Set(scenarios.map((scenario) => scenario.id)).size, scenarios.length, "Scenario IDs must be unique");
  const budget = options.suiteRequestBudget ?? SUITE_REQUEST_BUDGET;
  assert.ok(Number.isSafeInteger(budget) && budget > 0 && budget <= SUITE_REQUEST_BUDGET, "Suite request budget must be 1–96");
  const report: EvaluationSuiteReport = { schemaVersion: 1, executionMode: options.executionMode, model: options.model,
    startedAt: new Date().toISOString(), finishedAt: "", timezone: "America/Los_Angeles",
    requestedScenarioIds: scenarios.map((scenario) => scenario.id), suiteRequestBudget: budget, stopReason: null, reportingDurationMs: null, results: [],
  };
  let used = 0;
  for (const scenario of scenarios) {
    if (!report.stopReason && used >= budget) report.stopReason = "Suite API request budget exhausted; additional agents were not started.";
    if (report.stopReason) {
      report.results.push(emptyEvaluationResult(scenario, report.stopReason));
      continue;
    }
    options.log?.(`Evaluation ${scenario.id}: setup, then isolated ${options.executionMode} execution.`);
    const result = await runScenario(scenario, options, budget - used);
    report.results.push(result);
    if (result.metrics.apiRequests === null) report.stopReason = "Suite stopped: remaining request budget cannot be determined safely.";
    else used += result.metrics.apiRequests;
    report.stopReason ??= result.stopSuiteReason;
    options.log?.(`${scenario.id}: ${result.status}; stage ${result.failureStage ?? "completed"}.`);
  }
  report.finishedAt = new Date().toISOString();
  return report;
}

export function parseEvaluationArgs(args: string[]) {
  const { values, switches, browserOptions } = parseBrowserArgs(args, { valueFlags: ["--scenario"], switchFlags: ["--dry-run"] });
  const scenarioId = values.get("--scenario");
  if (scenarioId !== undefined && !EVAL_SCENARIOS.some((scenario) => scenario.id === scenarioId)) throw new Error("--scenario requires EVAL-01 through EVAL-08.");
  return { scenarios: scenarioId ? EVAL_SCENARIOS.filter((scenario) => scenario.id === scenarioId) : EVAL_SCENARIOS, ...browserOptions, dryRun: switches.has("--dry-run") };
}

export async function runEvaluationCli(args: string[], dependencies: {
  loadConfig?: typeof loadAgentConfig; createApi?: typeof createComputerApi;
  runSuite?: typeof runEvaluationSuite; writeReport?: typeof writeEvaluationReport; log?: (line: string) => void;
} = {}) {
  const parsed = parseEvaluationArgs(args);
  const log = dependencies.log ?? console.log;
  if (parsed.dryRun) {
    log("DRY RUN: no API calls, browser launch, credential loading, or evaluation results.");
    log(`Model: OPENAI_MODEL from existing configuration at live startup. Per-agent budgets: ${JSON.stringify(DEFAULT_AGENT_LIMITS)}; max 20 actions/batch; suite requests: ${SUITE_REQUEST_BUDGET}.`);
    for (const scenario of parsed.scenarios) log(`${scenario.id}: ${scenario.description}\nExpected: ${scenario.expectedOutcome}; target: ${scenario.targetOrderId}\nTask: ${scenario.task}`);
    return { exitCode: 0, reportDirectory: null };
  }
  const config = (dependencies.loadConfig ?? loadAgentConfig)();
  const api = (dependencies.createApi ?? createComputerApi)(config);
  const report = await (dependencies.runSuite ?? runEvaluationSuite)({ executionMode: "live", model: config.model, api,
    scenarios: parsed.scenarios, headless: parsed.headless, slowMo: parsed.slowMo, holdOpenMs: parsed.holdOpenMs, log,
  });
  const directory = await (dependencies.writeReport ?? writeEvaluationReport)(report);
  log(`Evaluation reports: ${directory}`);
  return { exitCode: report.results.length === parsed.scenarios.length && report.results.every((row) => row.status === "pass") ? 0 : 1, reportDirectory: directory };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runEvaluationCli(process.argv.slice(2)).then((result) => { process.exitCode = result.exitCode; }).catch((error: unknown) => {
    console.error("Evaluation command failed:", error instanceof Error ? sanitizeReportText(error.message) : "Unexpected setup/reporting error.");
    process.exitCode = 1;
  });
}
