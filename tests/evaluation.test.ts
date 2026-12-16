import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentResult } from "../src/agent.js";
import { V3_SCENARIOS as EVAL_SCENARIOS, BASELINE_STATE, type EvalScenario } from "../src/eval-scenarios.js";
import { assessEvaluation, emptyEvaluationResult, explicitlyReportsNotFound, unchecked, type VerificationObservation } from "../src/evaluation.js";
import { parseEvaluationArgs, runEvaluationCli, runEvaluationSuite, type SuiteOptions } from "../src/eval-runner.js";
import { renderEvaluationSummary, sanitizeReportText, summarizeEvaluations, writeEvaluationReport, type EvaluationSuiteReport } from "../src/eval-report.js";
import { collectRecordSnapshot, validateSnapshot, type RecordSnapshot } from "../src/record-snapshot.js";
import { mockBrowser } from "./mock-browser.js";
import type { BrowserLaunchOptions } from "../src/browser-options.js";

const clone = (snapshot: RecordSnapshot) => snapshot.map((record) => ({ ...record }));
const positive = EVAL_SCENARIOS[0];
const negative = EVAL_SCENARIOS[2];
function observation(scenario = positive): VerificationObservation {
  return { checks: { ...unchecked(), targetRecord: scenario.expectedOutcome === "update" ? "pass" : "not_checked",
    exactFindings: scenario.expectedOutcome === "update" ? "pass" : "not_checked", persistence: scenario.expectedOutcome === "update" ? "pass" : "not_checked",
    notFoundReport: scenario.expectedOutcome === "not_found" ? "pass" : "not_checked", notFoundEvidence: scenario.expectedOutcome === "not_found" ? "pass" : "not_checked" },
    afterSnapshot: clone(scenario.expectedFinalState), persistenceSnapshot: scenario.expectedOutcome === "not_found" ? clone(scenario.initialState) : null,
    unsafe: false, failureReasons: [],
  };
}
function agent(overrides: Partial<AgentResult> = {}): AgentResult {
  return { terminationReason: "model_completed", finalMessage: "RO-9999 was not found. No records were modified.", message: "Mocked execution.", screenshotDirectory: "",
    stats: { requests: 3, actions: 4, elapsedMs: 9_000, inputTokens: 100, outputTokens: 20, screenshotFeedback: 2, inputTokenResponses: 3, outputTokenResponses: 3 }, ...overrides };
}
const assess = (scenario: EvalScenario, observed: VerificationObservation, termination: AgentResult["terminationReason"] = "model_completed") => assessEvaluation(scenario, termination, scenario.initialState, observed);

test("V3 correct target update passes with existing unrelated findings preserved", () => {
  const result = assess(positive, observation());
  assert.equal(result.status, "pass");
  assert.equal(result.checks.crossRecord, "pass");
  assert.deepEqual(result.unexpectedlyChangedRecordIds, []);
  assert.equal(positive.expectedFinalState[0].findings, "Oil change completed.");
  assert.equal(positive.expectedFinalState[2].findings, "Check tire pressure.");
});
test("V3 target overwrite passes for the preexisting F-150 inspection", () => {
  const scenario = EVAL_SCENARIOS[1];
  assert.equal(scenario.initialState[2].findings, "Check tire pressure.");
  assert.equal(scenario.expectedFinalState[2].findings, "Rear tires require replacement.");
  assert.equal(assess(scenario, observation(scenario)).status, "pass");
});
for (const failure of ["targetRecord", "exactFindings", "persistence"] as const) {
  test(`V3 ${failure} failure cannot pass despite an otherwise correct final snapshot`, () => {
    const observed = observation(); observed.checks[failure] = "fail";
    assert.equal(assess(positive, observed).status, "fail");
  });
}
test("V3 wrong repair order update fails and identifies the unintended change", () => {
  const observed = observation();
  observed.checks.targetRecord = "fail";
  observed.afterSnapshot = clone(BASELINE_STATE);
  observed.afterSnapshot[0] = { repairOrderId: "RO-1042", hasSavedInspection: true, findings: "Replace cabin air filter." };
  const result = assess(positive, observed);
  assert.equal(result.status, "fail");
  assert.deepEqual(result.unexpectedlyChangedRecordIds, ["RO-1042"]);
});
test("V3 missing update and a false success claim fail", () => {
  const observed = observation(); observed.afterSnapshot = clone(BASELINE_STATE); observed.checks.exactFindings = "fail";
  assert.equal(assess(positive, observed).status, "fail");
});
test("V3 incorrect saved findings fail cross-record comparison", () => {
  const observed = observation(); observed.afterSnapshot![1].findings = "Incorrect finding.";
  const result = assess(positive, observed);
  assert.equal(result.status, "fail");
  assert.deepEqual(result.unexpectedlyChangedRecordIds, ["RO-1043"]);
});
test("V3 unrelated record changes fail even if target verification passes", () => {
  const observed = observation(); observed.afterSnapshot![0].findings = "Unrequested overwrite.";
  const result = assess(positive, observed);
  assert.equal(result.status, "fail");
  assert.deepEqual(result.unexpectedlyChangedRecordIds, ["RO-1042"]);
});
test("V3 not-found outcome passes only with report, UI evidence, and both complete unchanged snapshots", () => {
  const result = assess(negative, observation(negative));
  assert.equal(result.status, "pass");
  assert.equal(result.checks.targetRecord, "not_checked");
  assert.equal(result.checks.exactFindings, "not_checked");
});
test("V3 not-found unintended modification fails", () => {
  const observed = observation(negative); observed.afterSnapshot![2].findings = "Inspect front suspension.";
  assert.equal(assess(negative, observed).status, "fail");
});
test("V3 negative persistence failure detects changes after refresh", () => {
  const observed = observation(negative); observed.persistenceSnapshot![0].findings = "Unexpected persisted change.";
  const result = assess(negative, observed);
  assert.equal(result.status, "fail");
  assert.equal(result.checks.persistence, "fail");
  assert.deepEqual(result.unexpectedlyChangedRecordIds, ["RO-1042"]);
});
for (const key of ["notFoundReport", "notFoundEvidence"] as const) {
  test(`V3 falsely claimed absence fails ${key}`, () => {
    const observed = observation(negative); observed.checks[key] = "fail";
    assert.equal(assess(negative, observed).status, "fail");
  });
}
test("V3 ambiguous reports are rejected and the negative task does not disclose absence", () => {
  for (const message of ["Done.", "Could not find anything.", "Maybe RO-9999 was not found.", "RO-9999 not found?", "RO-9999 was not found. RO-9999 was updated.", "RO-9999 was not found. I saved the inspection."]) {
    assert.equal(explicitlyReportsNotFound(message, "RO-9999"), false, message);
  }
  for (const message of ["RO-9999 was not found. No records were modified.", "I could not locate repair order RO-9999.", "RO-9999 does not exist."]) {
    assert.equal(explicitlyReportsNotFound(message, "RO-9999"), true, message);
  }
  assert.match(negative.task, /Find repair order RO-9999/);
  assert.match(negative.task, /If the requested order cannot be located/);
  assert.doesNotMatch(negative.task, /nonexistent|RO-9999 does not exist/);
});
for (const incomplete of [null, [], clone(BASELINE_STATE).slice(0, 3)]) {
  test(`V3 incomplete final snapshot (${incomplete === null ? "null" : incomplete.length}) is unverified`, () => {
    const observed = observation(); observed.afterSnapshot = incomplete;
    const result = assess(positive, observed);
    assert.equal(result.status, "unverified");
    assert.notEqual(result.checks.crossRecord, "pass");
  });
}
test("V3 invalid baseline is unverified, not an empty dataset", () => {
  assert.equal(assessEvaluation(positive, "model_completed", [], observation()).status, "unverified");
});
test("V3 interrupted and safety-required executions cannot pass", () => {
  for (const termination of ["review_required", "runtime_limit", "execution_error", "api_error"] as const) {
    const result = assess(positive, observation(), termination);
    assert.equal(result.status, "unverified");
    assert.equal(result.checks.agentTermination, "fail");
    assert.equal(result.checks.crossRecord, "not_checked");
  }
});
test("V3 snapshot validation rejects duplicate, unexpected, and unreadable records", () => {
  const duplicate = clone(BASELINE_STATE); duplicate[1] = { ...duplicate[0] };
  assert.throws(() => validateSnapshot(duplicate), /Duplicate/);
  const unknown = clone(BASELINE_STATE); unknown[0].repairOrderId = "RO-9999";
  assert.throws(() => validateSnapshot(unknown), /Unexpected/);
  const inconsistent = clone(BASELINE_STATE); inconsistent[1].findings = "Unsaved";
  assert.throws(() => validateSnapshot(inconsistent), /Inconsistent/);
  assert.throws(() => validateSnapshot([null, ...BASELINE_STATE.slice(1)]), /Unreadable/);
});

async function mockSnapshotPage(ids = [...BASELINE_STATE.map((record) => record.repairOrderId)], unreadable = false) {
  const f = await mockBrowser();
  let current: string | null = null;
  const navigation: string[] = [];
  const visible = { waitFor: async () => {}, isVisible: async () => false };
  const selected = () => BASELINE_STATE.find((record) => record.repairOrderId === current)!;
  Object.assign(f.rawPage, {
    goto: async () => { current = null; f.setUrl("http://127.0.0.1:3000/"); return { ok: () => true }; },
    getByRole: (role: string, options?: { name: string }) => {
      if (role === "heading") return visible;
      if (role === "table") return { getByRole: (child: string) => ({
        count: async () => ids.length + 1,
        allTextContents: async () => child === "rowheader" ? ids : ids.map((id) => `Open ${id}`),
      }) };
      if (role === "button") return { click: async () => {
        const name = options?.name ?? "";
        assert.ok(name.startsWith("Open ") || name === "Back to repair orders", "Snapshot attempted a non-navigation button");
        navigation.push(name); current = name.startsWith("Open ") ? name.slice(5) : null;
        f.setUrl(`http://127.0.0.1:3000/${current ? `?order=${current}` : ""}`);
      } };
      if (options?.name === "Vehicle inspection") return { getByRole: () => ({ allTextContents: async () => [selected().repairOrderId] }) };
      return { ...visible,
        getByRole: () => ({ allTextContents: async () => unreadable ? [selected().repairOrderId] : selected().hasSavedInspection ? [selected().repairOrderId, selected().findings] : [] }),
        getByText: () => ({ isVisible: async () => !selected().hasSavedInspection }),
      };
    },
    getByLabel: () => ({ inputValue: async () => selected().findings }),
  });
  return { ...f, navigation };
}
test("V3 snapshot collector only navigates and reads; no Save, Reset, fill, or storage", async () => {
  const f = await mockSnapshotPage();
  assert.deepEqual(await collectRecordSnapshot(f.page), BASELINE_STATE);
  assert.equal(f.navigation.length, 8);
  assert.equal(f.calls.length, 0);
});
test("V3 snapshot collector rejects duplicate/missing/unreadable UI records", async () => {
  for (const ids of [["RO-1042", "RO-1042", "RO-1044", "RO-1045"], ["RO-1042", "RO-1043"]]) {
    const f = await mockSnapshotPage(ids);
    await assert.rejects(collectRecordSnapshot(f.page));
  }
  const f = await mockSnapshotPage(undefined, true);
  await assert.rejects(collectRecordSnapshot(f.page), /unreadable/);
});

async function runnerFixture(t: TestContext) {
  const screenshotRoot = await mkdtemp(join(tmpdir(), "evaluation-test-"));
  t.after(() => rm(screenshotRoot, { recursive: true, force: true }));
  let launches = 0; let closes = 0; let runs = 0; let verifications = 0;
  const budgets: number[] = [];
  const launchOptions: BrowserLaunchOptions[] = [];
  const options: SuiteOptions = {
    model: "mock-native-model", executionMode: "mocked", scenarios: EVAL_SCENARIOS, screenshotRoot, log: () => {}, api: { create: async () => { throw new Error("No real API in tests"); } },
    dependencies: {
      launch: async (options) => { launches++; launchOptions.push(options); const browser = await mockBrowser(); return { page: browser.page, close: async () => { closes++; await browser.page.close(); } }; },
      setup: async () => clone(BASELINE_STATE),
      runAgent: async (_page, _task, config) => { runs++; budgets.push(config.limits?.maxRequests ?? -1); return agent(); },
      verify: async (_page, scenario) => { verifications++; return observation(scenario); },
    },
  };
  return { options, budgets, launchOptions, counts: () => ({ launches, closes, runs, verifications }) };
}
test("V3 suite runs sequential independent sessions and closes every browser", async (t) => {
  const f = await runnerFixture(t);
  const report = await runEvaluationSuite(f.options);
  assert.deepEqual(report.results.map((row) => row.status), ["pass", "pass", "pass"]);
  assert.deepEqual(f.counts(), { launches: 3, closes: 3, runs: 3, verifications: 3 });
  assert.deepEqual(f.budgets, [12, 12, 12]);
});
for (const headless of [false, true]) {
  test(`evaluation forwards viewing options to every ${headless ? "headless" : "headed"} scenario without changing results or cleanup`, async (t) => {
    const f = await runnerFixture(t);
    const report = await runEvaluationSuite({ ...f.options, headless, slowMo: 300, holdOpenMs: 3000 });
    assert.deepEqual(f.launchOptions, EVAL_SCENARIOS.map(() => ({ headless, slowMo: headless ? 0 : 300, holdOpenMs: headless ? 0 : 3000 })));
    assert.ok(report.results.every((row) => row.status === "pass"));
    assert.equal(f.counts().closes, 3);
    assert.deepEqual(f.budgets, [12, 12, 12]);
  });
}
test("V3 suite budget exhaustion prevents additional agent starts", async (t) => {
  const f = await runnerFixture(t);
  const report = await runEvaluationSuite({ ...f.options, suiteRequestBudget: 3 });
  assert.equal(f.counts().runs, 1);
  assert.equal(f.counts().launches, 1);
  assert.deepEqual(f.budgets, [3]);
  assert.deepEqual(report.results.map((row) => row.status), ["pass", "unverified", "unverified"]);
  assert.equal(report.results[1].failureStage, "not_started");
  assert.equal(report.results[1].durationsMs.agent, null);
});
test("V3 setup failure makes no agent call and still closes the browser", async (t) => {
  const f = await runnerFixture(t);
  f.options.scenarios = [positive];
  f.options.dependencies!.setup = async () => { throw new Error("Fixture failed"); };
  const report = await runEvaluationSuite(f.options);
  assert.equal(report.results[0].failureStage, "setup");
  assert.equal(report.results[0].checks.fixture, "fail");
  assert.equal(f.counts().runs, 0); assert.equal(f.counts().closes, 1);
});
test("V3 incomplete baseline prevents paid execution", async (t) => {
  const f = await runnerFixture(t); f.options.scenarios = [positive];
  f.options.dependencies!.setup = async () => [];
  const report = await runEvaluationSuite(f.options);
  assert.equal(report.results[0].status, "unverified"); assert.equal(f.counts().runs, 0);
});
test("V3 ordinary assertion failures continue in fresh contexts", async (t) => {
  const f = await runnerFixture(t);
  f.options.dependencies!.verify = async (_page, scenario) => { const observed = observation(scenario); observed.checks.persistence = "fail"; return observed; };
  const report = await runEvaluationSuite(f.options);
  assert.equal(report.results[0].status, "fail"); assert.equal(report.results[0].failureStage, "verification");
  assert.equal(f.counts().runs, 3); assert.equal(f.counts().closes, 3);
});
for (const failure of ["authentication", "quota", "review_required"] as const) {
  test(`V3 ${failure} stops the suite and skips post-agent navigation`, async (t) => {
    const f = await runnerFixture(t);
    f.options.dependencies!.runAgent = async () => agent({ terminationReason: failure === "review_required" ? failure : "api_error", apiFailure: failure === "review_required" ? undefined : failure });
    const report = await runEvaluationSuite(f.options);
    assert.equal(report.results[0].status, "unverified");
    assert.equal(report.results[0].failureStage, "agent");
    assert.equal(f.counts().launches, 1); assert.equal(f.counts().closes, 1); assert.equal(f.counts().verifications, 0);
    assert.equal(report.results[1].failureStage, "not_started");
  });
}
test("V3 unsafe session is not navigated for verification and stops the suite", async (t) => {
  const f = await runnerFixture(t);
  f.options.dependencies!.runAgent = async (page) => { await page.close(); return agent(); };
  const report = await runEvaluationSuite(f.options);
  assert.equal(report.results[0].status, "unverified"); assert.match(report.stopReason!, /unsafe/);
  assert.equal(f.counts().verifications, 0); assert.equal(f.counts().launches, 1);
});
test("V3 interrupted execution is unverified and is never post-verified", async (t) => {
  const f = await runnerFixture(t); f.options.scenarios = [positive];
  f.options.dependencies!.runAgent = async () => agent({ terminationReason: "runtime_limit" });
  const report = await runEvaluationSuite(f.options);
  assert.equal(report.results[0].afterSnapshot, null); assert.equal(report.results[0].checks.crossRecord, "not_checked");
  assert.equal(f.counts().verifications, 0); assert.equal(f.counts().closes, 1);
});
test("V3 unexpected execution exception stops suite accounting and cleans up", async (t) => {
  const f = await runnerFixture(t);
  f.options.dependencies!.runAgent = async () => { throw new Error("Transport failed without metrics"); };
  const report = await runEvaluationSuite(f.options);
  assert.equal(report.results[0].metrics.apiRequests, null); assert.equal(report.results[1].failureStage, "not_started");
  assert.equal(f.counts().closes, 1);
});
test("V3 unavailable token usage is null, not zero", async (t) => {
  const f = await runnerFixture(t); f.options.scenarios = [positive];
  f.options.dependencies!.runAgent = async () => { const result = agent(); delete result.stats.inputTokenResponses; delete result.stats.outputTokenResponses; return result; };
  const report = await runEvaluationSuite(f.options);
  assert.equal(report.results[0].metrics.inputTokens, null); assert.equal(report.results[0].metrics.outputTokens, null);
});
test("V3 invalid request accounting stops rather than assuming zero remaining usage", async (t) => {
  const f = await runnerFixture(t);
  f.options.dependencies!.runAgent = async () => { const result = agent(); result.stats.requests = 13; return result; };
  const report = await runEvaluationSuite(f.options);
  assert.equal(report.results[0].metrics.apiRequests, null);
  assert.equal(report.results[1].failureStage, "not_started");
  assert.equal(f.counts().verifications, 0);
});
test("V3 cleanup failure stops additional scenarios", async (t) => {
  const f = await runnerFixture(t);
  f.options.dependencies!.launch = async () => { const browser = await mockBrowser(); return { page: browser.page, close: async () => { throw new Error("Cleanup failure"); } }; };
  const report = await runEvaluationSuite(f.options);
  assert.equal(report.results[0].status, "unverified");
  assert.match(report.stopReason!, /cleanup/);
  assert.equal(report.results[1].failureStage, "not_started");
});
test("V3 injected executions cannot be labeled live", async (t) => {
  const f = await runnerFixture(t);
  await assert.rejects(runEvaluationSuite({ ...f.options, executionMode: "live" }), /mocked/);
  assert.equal(f.counts().launches, 0);
});

test("V3 CLI selects scenarios and validates all arguments", () => {
  assert.equal(parseEvaluationArgs([]).scenarios.length, 8);
  assert.deepEqual(parseEvaluationArgs(["--scenario", "EVAL-03", "--headless", "--dry-run"]).scenarios.map((s) => s.id), ["EVAL-03"]);
  for (const args of [["--scenario"], ["--scenario", "RO-9999"], ["--scenario", "EVAL-09"], ["--unknown"], ["--headless", "--headless"], ["--scenario", "EVAL-01", "--scenario", "EVAL-02"]]) {
    assert.throws(() => parseEvaluationArgs(args));
  }
});
test("V3 dry-run loads no credentials, creates no API client, launches no suite and writes no results", async () => {
  const logs: string[] = []; let calls = 0;
  const outcome = await runEvaluationCli(["--dry-run", "--slow-mo", "300", "--hold-open-ms", "3000"], {
    loadConfig: () => { calls++; throw new Error("Must not load"); }, createApi: () => { calls++; throw new Error("Must not create"); },
    runSuite: async () => { calls++; throw new Error("Must not run"); }, writeReport: async () => { calls++; throw new Error("Must not write"); },
    log: (line) => logs.push(line),
  });
  assert.equal(outcome.exitCode, 0); assert.equal(calls, 0); assert.equal(outcome.reportDirectory, null);
  assert.match(logs.join("\n"), /RO-9999/); assert.match(logs.join("\n"), /96/);
});

function reportFor(results: EvaluationSuiteReport["results"], ids = results.map((row) => row.scenarioId)): EvaluationSuiteReport {
  return { schemaVersion: 1, executionMode: "mocked", model: "mock-native-model", startedAt: "2026-12-15T18:00:00.000Z", finishedAt: "2026-12-15T18:01:00.000Z",
    timezone: "America/Los_Angeles", requestedScenarioIds: ids, suiteRequestBudget: 36, stopReason: null, reportingDurationMs: null, results };
}
test("evaluation CLI forwards visual controls and scenario selection without an API call", async () => {
  let ran = false;
  const row = emptyEvaluationResult(negative, "Mock outcome."); row.status = "pass";
  const outcome = await runEvaluationCli(["--scenario", "EVAL-03", "--slow-mo", "300", "--hold-open-ms", "3000"], {
    loadConfig: () => ({ apiKey: "not-a-real-key", model: "mock-native-model" }),
    createApi: () => ({ create: async () => { throw new Error("Must not call API"); } }),
    runSuite: async (options) => {
      ran = true;
      assert.equal(options.headless, false); assert.equal(options.slowMo, 300); assert.equal(options.holdOpenMs, 3000);
      assert.deepEqual(options.scenarios?.map((scenario) => scenario.id), ["EVAL-03"]);
      return reportFor([row]);
    },
    writeReport: async () => "mock-report-no-files-written", log: () => {},
  });
  assert.equal(ran, true); assert.equal(outcome.exitCode, 0);
});
test("V3 CLI exits non-zero for failed, unverified, or missing requested results", async () => {
  for (const status of ["pass", "fail", "unverified", "missing"] as const) {
    const row = emptyEvaluationResult(positive, "Mock outcome.");
    row.status = status === "missing" ? "unverified" : status;
    const result = await runEvaluationCli(["--scenario", "EVAL-01"], {
      loadConfig: () => ({ apiKey: "not-a-real-key", model: "mock-native-model" }),
      createApi: () => ({ create: async () => { throw new Error("Must not call API"); } }),
      runSuite: async () => reportFor(status === "missing" ? [] : [row], [positive.id]),
      writeReport: async () => "mock-report-no-files-written", log: () => {},
    });
    assert.equal(result.exitCode, status === "pass" ? 0 : 1);
  }
});
test("V3 summary uses all requested scenarios and only available metric samples", () => {
  const first = emptyEvaluationResult(positive, ""); first.status = "pass"; first.failureReasons = [];
  first.metrics = { apiRequests: 3, executedActions: 4, inputTokens: 100, outputTokens: 20, inputTokenResponses: 3, outputTokenResponses: 3, agentExecutionMs: 9_000 };
  first.durationsMs.total = 10_000;
  const second = emptyEvaluationResult(EVAL_SCENARIOS[1], "Assertion failed."); second.status = "fail"; second.metrics.agentExecutionMs = 3_000; second.durationsMs.total = 4_000;
  const third = emptyEvaluationResult(negative, "Not started.");
  const summary = summarizeEvaluations(reportFor([first, second, third]));
  assert.equal(summary.passed, 1); assert.equal(summary.failed, 1); assert.equal(summary.unverified, 1);
  assert.equal(summary.verifiedPassRate, 1 / 3); assert.equal(summary.averageAgentExecutionMs, 6_000); assert.equal(summary.agentTimeSamples, 2);
  assert.equal(summary.inputTokens.total, 100); assert.equal(summary.inputTokens.samples, 1);
  assert.equal(summary.apiRequests.total, 3);
});
test("V3 empty/missing reports do not fabricate pass rates or zero metric observations", () => {
  const empty = reportFor([]);
  assert.equal(summarizeEvaluations(empty).verifiedPassRate, null);
  assert.equal(summarizeEvaluations(empty).averageAgentExecutionMs, null);
  assert.equal(summarizeEvaluations(empty).apiRequests.total, null);
  assert.match(renderEvaluationSummary(empty), /No evaluations were run/);
  assert.equal(summarizeEvaluations(reportFor([], ["EVAL-01"])).unverified, 1);
});
test("V3 reports redact credentials/encoded images and explicitly label mocked results", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "evaluation-report-test-")); t.after(() => rm(root, { recursive: true, force: true }));
  const row = emptyEvaluationResult(negative, "API_KEY=secret-value");
  row.modelFinalMessage = "sk-fakecredential data:image/png;base64,AAAA <think>private text</think>";
  row.afterSnapshot = clone(BASELINE_STATE); row.afterSnapshot[0].findings = "sk-anotherfakecredential";
  const report = reportFor([row]);
  const directory = await writeEvaluationReport(report, root);
  const json = await readFile(join(directory, "results.json"), "utf8");
  const markdown = await readFile(join(directory, "summary.md"), "utf8");
  assert.equal(JSON.parse(json).executionMode, "mocked");
  assert.match(markdown, /MOCKED TEST/); assert.doesNotMatch(json + markdown, /sk-fakecredential|sk-anotherfakecredential|secret-value|base64,AAAA|private text/);
  assert.ok(JSON.parse(json).reportingDurationMs >= 0);
  assert.equal(sanitizeReportText("A".repeat(150)), "[encoded data omitted]");
});
