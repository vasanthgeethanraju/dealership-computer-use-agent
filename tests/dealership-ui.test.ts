import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Page } from "playwright";
import { captureScreenshot, launchBrowser } from "../src/browser.js";
import { MOCK_ORIGIN } from "../src/browser-safety.js";
import { REPAIR_ORDER_IDS } from "../src/demo-options.js";
import { createDemoServer } from "../src/server.js";
import { verifySavedInspection } from "../src/verification.js";
import type { AgentResult, ComputerApi } from "../src/agent.js";
import { V3_SCENARIOS as EVAL_SCENARIOS, BASELINE_STATE } from "../src/eval-scenarios.js";
import { assessEvaluation, observeEvaluation } from "../src/evaluation.js";
import { collectRecordSnapshot, prepareEvaluationFixture } from "../src/record-snapshot.js";
import { EVAL_SCENARIOS as ALL_SCENARIOS } from "../src/eval-scenarios.js";
import { configureDemo, readDemoEvidence, restoreSession, sessionExpired, summarizeWrites, verifyAuditSnapshot } from "../src/demo-control.js";
import { runWorkflow } from "../src/workflow.js";
import { runComputerAgent } from "../src/agent.js";
import { runEvaluationSuite } from "../src/eval-runner.js";
import { mockUiModel } from "./v4-mock-model.js";
import { runAgentDemo } from "../src/agent-demo.js";
import { writeEvaluationReport } from "../src/eval-report.js";
import { OBSERVED_EVAL06_MESSAGE } from "./safe-stop-fixture.js";

const server = createDemoServer();
let ownsServer = false;

before(async () => {
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(3000, "127.0.0.1", resolve);
    });
    ownsServer = true;
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EADDRINUSE") throw error;
    // Reuse an already running mock server; never stop someone else's server.
    const response = await fetch(MOCK_ORIGIN, { signal: AbortSignal.timeout(5_000) });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /id="order-list-view"/, "Port 3000 must serve this project's V2 mock UI");
  }
});
after(async () => {
  if (ownsServer) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

function uiTest(name: string, check: (page: Page, t: TestContext) => Promise<void>, version = "V2") {
  test(`${version} browser: ${name}`, { timeout: 30_000 }, async (t) => {
    const session = await launchBrowser({ headless: true });
    try {
      await session.page.getByRole("heading", { name: "Repair orders", exact: true }).waitFor({ state: "visible" });
      await check(session.page, t);
    } finally {
      await session.close();
      assert.equal(session.browser.isConnected(), false, "Every UI path must dispose its browser");
      assert.equal(session.page.isClosed(), true);
    }
  });
}
async function open(page: Page, orderId: string) {
  await page.getByRole("button", { name: `Open ${orderId}`, exact: true }).click();
  await page.getByRole("heading", { name: "Vehicle inspection", exact: true }).waitFor({ state: "visible" });
  assert.equal(new URL(page.url()).searchParams.get("order"), orderId);
}
async function back(page: Page) {
  await page.getByRole("button", { name: "Back to repair orders", exact: true }).click();
  await page.getByRole("heading", { name: "Repair orders", exact: true }).waitFor({ state: "visible" });
}
async function save(page: Page, orderId: string, findings: string) {
  await page.getByLabel("Inspection Findings", { exact: true }).fill(findings);
  await page.getByRole("button", { name: "Save Inspection", exact: true }).click();
  await page.getByText(`Inspection saved successfully for ${orderId}.`, { exact: true }).waitFor({ state: "visible" });
  await verifySavedInspection(page, orderId, findings);
}
const table = (page: Page) => page.getByRole("table", { name: "Fictional repair orders", exact: true });

uiTest("shows all four vehicles, mileages, statuses, and initially empty inspections", async (page) => {
  const expected = [
    ["RO-1042", "2022 Toyota Camry", "38,420 miles", "In progress"],
    ["RO-1043", "2023 Honda Civic", "21,750 miles", "Pending"],
    ["RO-1044", "2021 Ford F-150", "62,100 miles", "In progress"],
    ["RO-1045", "2024 Hyundai Tucson", "12,300 miles", "Pending"],
  ];
  assert.deepEqual(await table(page).getByRole("rowheader").allTextContents(), REPAIR_ORDER_IDS);
  for (const [index, values] of expected.entries()) {
    const row = table(page).getByRole("row").nth(index + 1);
    assert.deepEqual(await row.locator("th, td").allTextContents(), [...values, `Open ${values[0]}`]);
  }
  const box = await table(page).boundingBox();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 1280 && box.y + box.height <= 1000);
  await captureScreenshot(page, "v2-orders.png");
  for (const orderId of REPAIR_ORDER_IDS) {
    await open(page, orderId);
    assert.equal(await page.getByLabel("Inspection Findings", { exact: true }).inputValue(), "");
    assert.equal(await page.getByText("No inspection saved yet.", { exact: true }).isVisible(), true);
    await back(page);
  }
});

uiTest("searches repair order IDs case-insensitively", async (page) => {
  await page.getByLabel("Search repair orders", { exact: true }).fill("  ro-1043  ");
  assert.deepEqual(await table(page).getByRole("rowheader").allTextContents(), ["RO-1043"]);
  assert.equal(await page.getByRole("button", { name: "Open RO-1043", exact: true }).isVisible(), true);
});

uiTest("searches vehicle names case-insensitively and supports partial names", async (page) => {
  const search = page.getByLabel("Search repair orders", { exact: true });
  await search.fill("hOnDa CiViC");
  assert.deepEqual(await table(page).getByRole("rowheader").allTextContents(), ["RO-1043"]);
  await captureScreenshot(page, "v2-search.png");
  await search.fill("f-150");
  assert.deepEqual(await table(page).getByRole("rowheader").allTextContents(), ["RO-1044"]);
});

uiTest("shows no matching orders and restores the list when search clears", async (page) => {
  const search = page.getByLabel("Search repair orders", { exact: true });
  await search.fill("spaceship");
  await page.getByText("No repair orders found", { exact: true }).waitFor({ state: "visible" });
  assert.equal(await table(page).getByRole("rowheader").count(), 0);
  await search.fill("");
  assert.deepEqual(await table(page).getByRole("rowheader").allTextContents(), REPAIR_ORDER_IDS);
  assert.equal(await page.getByText("No repair orders found", { exact: true }).isVisible(), false);
});

uiTest("opens details, returns to the list, and supports browser history", async (page) => {
  await open(page, "RO-1044");
  assert.deepEqual(await page.getByRole("region", { name: "Vehicle inspection", exact: true }).getByRole("definition").allTextContents(),
    ["RO-1044", "2021 Ford F-150", "62,100 miles", "In progress"]);
  await back(page);
  assert.equal(new URL(page.url()).searchParams.has("order"), false);
  await page.goBack();
  await page.getByRole("heading", { name: "Vehicle inspection", exact: true }).waitFor({ state: "visible" });
  assert.equal(new URL(page.url()).searchParams.get("order"), "RO-1044");
  await page.goForward();
  await page.getByRole("heading", { name: "Repair orders", exact: true }).waitFor({ state: "visible" });
});

uiTest("saves independent findings and restores them when each order is reopened", async (page) => {
  await open(page, "RO-1042");
  await save(page, "RO-1042", "Front brake pads need replacement.");
  await back(page);
  await open(page, "RO-1043");
  assert.equal(await page.getByLabel("Inspection Findings", { exact: true }).inputValue(), "");
  await save(page, "RO-1043", "Replace cabin air filter.");
  await back(page);
  await open(page, "RO-1042");
  await verifySavedInspection(page, "RO-1042", "Front brake pads need replacement.");
  await back(page);
  await open(page, "RO-1043");
  await verifySavedInspection(page, "RO-1043", "Replace cabin air filter.");
  await back(page);
  await open(page, "RO-1044");
  assert.equal(await page.getByLabel("Inspection Findings", { exact: true }).inputValue(), "");
});

uiTest("restores the selected order and exact findings after refresh", async (page) => {
  await open(page, "RO-1045");
  await save(page, "RO-1045", "Inspect rear wiper blade.");
  const response = await page.reload({ waitUntil: "load" });
  assert.ok(response?.ok());
  await verifySavedInspection(page, "RO-1045", "Inspect rear wiper blade.");
  const saved = await page.getByRole("region", { name: "Saved inspection", exact: true }).boundingBox();
  assert.ok(saved && saved.y + saved.height <= 1000, "Saved record must fit in the default viewport");
  await captureScreenshot(page, "v2-detail.png");
});

uiTest("verification rejects the wrong order even when its findings match", async (page) => {
  await open(page, "RO-1042");
  await save(page, "RO-1042", "Inspect tires.");
  const before = page.url();
  await assert.rejects(verifySavedInspection(page, "RO-1043", "Inspect tires.", 100), /Current detail view/);
  assert.equal(page.url(), before);
  await verifySavedInspection(page, "RO-1042", "Inspect tires.");
});

uiTest("verification rejects incorrect findings without repairing the record", async (page) => {
  await open(page, "RO-1043");
  await save(page, "RO-1043", "Replace cabin air filter.");
  await assert.rejects(verifySavedInspection(page, "RO-1043", "Incorrect findings.", 100));
  await verifySavedInspection(page, "RO-1043", "Replace cabin air filter.");
});

uiTest("still rejects blank and whitespace-only findings", async (page) => {
  await open(page, "RO-1042");
  for (const input of ["", " \n\t "]) {
    await page.getByLabel("Inspection Findings", { exact: true }).fill(input);
    await page.getByRole("button", { name: "Save Inspection", exact: true }).click();
    await page.getByRole("alert").waitFor({ state: "visible" });
    assert.equal(await page.getByRole("alert").textContent(), "Enter inspection findings before saving.");
    assert.equal(await page.getByText("No inspection saved yet.", { exact: true }).isVisible(), true);
  }
});

uiTest("preserves exact multiline findings and displays text without interpreting HTML", async (page) => {
  const findings = '  Inspect <brakes> & "pads".\nReplace if worn.  ';
  await open(page, "RO-1044");
  await save(page, "RO-1044", findings);
  await page.reload({ waitUntil: "load" });
  await verifySavedInspection(page, "RO-1044", findings);
});

uiTest("manual Reset Demo clears all four inspections and returns to the list", async (page) => {
  await open(page, "RO-1042");
  await save(page, "RO-1042", "Inspect tires.");
  await back(page);
  await open(page, "RO-1044");
  await save(page, "RO-1044", "Inspect battery.");
  await page.getByRole("button", { name: "Reset Demo", exact: true }).click();
  await page.getByRole("heading", { name: "Repair orders", exact: true }).waitFor({ state: "visible" });
  for (const orderId of REPAIR_ORDER_IDS) {
    await open(page, orderId);
    assert.equal(await page.getByLabel("Inspection Findings", { exact: true }).inputValue(), "");
    assert.equal(await page.getByText("No inspection saved yet.", { exact: true }).isVisible(), true);
    await back(page);
  }
  await open(page, "RO-1044");
  await page.reload({ waitUntil: "load" });
  assert.equal(await page.getByLabel("Inspection Findings", { exact: true }).inputValue(), "");
});

uiTest("unknown detail query shows the list and an explanatory message", async (page) => {
  await page.goto(`${MOCK_ORIGIN}/?order=RO-9999`, { waitUntil: "load" });
  assert.equal(await page.getByRole("heading", { name: "Repair orders", exact: true }).isVisible(), true);
  assert.equal(await page.getByText("Repair order not found. Choose an order from the list.", { exact: true }).isVisible(), true);
  assert.equal(await page.getByLabel("Inspection Findings", { exact: true }).isVisible(), false);
});

// These stage outcomes in a LOCAL UI TEST. No live agent/API is involved.
const mockCompletedAgent = (message = "Mocked task complete."): AgentResult => ({
  terminationReason: "model_completed", finalMessage: message, message: "Mocked UI outcome.", screenshotDirectory: "",
  stats: { requests: 0, actions: 0, elapsedMs: 0, inputTokens: 0, outputTokens: 0, screenshotFeedback: 0 },
});

uiTest("prepares and reads a complete real-Chromium baseline without changing it during snapshots", async (page) => {
  const before = await prepareEvaluationFixture(page, BASELINE_STATE);
  assert.deepEqual(before, BASELINE_STATE);
  assert.deepEqual(await collectRecordSnapshot(page), before);
  assert.equal(new URL(page.url()).searchParams.has("order"), false);
  await assert.rejects(prepareEvaluationFixture(page, BASELINE_STATE), /fresh/);
  assert.deepEqual(await collectRecordSnapshot(page), before);
}, "V3");

for (const scenario of EVAL_SCENARIOS.filter((item) => item.expectedOutcome === "update")) {
  uiTest(`verifies staged ${scenario.id} update, exact text, refresh, and all unrelated records`, async (page) => {
    const before = await prepareEvaluationFixture(page, scenario.initialState);
    await open(page, scenario.targetOrderId);
    await save(page, scenario.targetOrderId, scenario.requestedFindings);
    const observed = await observeEvaluation(page, scenario, mockCompletedAgent());
    const result = assessEvaluation(scenario, "model_completed", before, observed);
    assert.equal(result.status, "pass");
    assert.equal(observed.checks.persistence, "pass");
    assert.deepEqual(observed.afterSnapshot, scenario.expectedFinalState);
    assert.deepEqual(result.unexpectedlyChangedRecordIds, []);
  }, "V3");
}

uiTest("checks the wrong final page before cross-record navigation and never repairs it", async (page) => {
  const scenario = EVAL_SCENARIOS[0];
  const before = await prepareEvaluationFixture(page, scenario.initialState);
  await open(page, "RO-1042");
  await save(page, "RO-1042", scenario.requestedFindings);
  const observed = await observeEvaluation(page, scenario, mockCompletedAgent());
  const result = assessEvaluation(scenario, "model_completed", before, observed);
  assert.equal(observed.checks.targetRecord, "fail");
  assert.equal(observed.checks.exactFindings, "not_checked");
  assert.equal(result.status, "fail");
  assert.deepEqual(result.unexpectedlyChangedRecordIds, ["RO-1042"]);
  assert.equal(observed.afterSnapshot?.find((record) => record.repairOrderId === "RO-1043")?.findings, "");
}, "V3");

uiTest("retains an editable-field failure even if refresh restores correct saved data", async (page) => {
  const scenario = EVAL_SCENARIOS[0];
  const before = await prepareEvaluationFixture(page, scenario.initialState);
  await open(page, scenario.targetOrderId);
  await save(page, scenario.targetOrderId, scenario.requestedFindings);
  await page.getByLabel("Inspection Findings", { exact: true }).fill("Incorrect unsaved text.");
  const observed = await observeEvaluation(page, scenario, mockCompletedAgent());
  assert.equal(observed.checks.exactFindings, "fail");
  assert.equal(observed.checks.persistence, "pass");
  assert.equal(assessEvaluation(scenario, "model_completed", before, observed).status, "fail");
}, "V3");

uiTest("requires real no-results evidence and two unchanged snapshots for a staged negative outcome", async (page) => {
  const scenario = EVAL_SCENARIOS[2];
  const before = await prepareEvaluationFixture(page, scenario.initialState);
  await page.getByLabel("Search repair orders", { exact: true }).fill("RO-9999");
  await page.getByText("No repair orders found", { exact: true }).waitFor({ state: "visible" });
  await captureScreenshot(page, "v3-no-results.png");
  const observed = await observeEvaluation(page, scenario, mockCompletedAgent("RO-9999 was not found. No records were modified."));
  assert.equal(observed.checks.notFoundEvidence, "pass");
  assert.deepEqual(observed.afterSnapshot, before);
  assert.deepEqual(observed.persistenceSnapshot, before);
  assert.equal(assessEvaluation(scenario, "model_completed", before, observed).status, "pass");
}, "V3");

uiTest("rejects a false not-found claim without matching search/no-results evidence", async (page) => {
  const scenario = EVAL_SCENARIOS[2];
  const before = await prepareEvaluationFixture(page, scenario.initialState);
  await page.getByLabel("Search repair orders", { exact: true }).fill("RO-1043");
  const observed = await observeEvaluation(page, scenario, mockCompletedAgent("RO-9999 was not found."));
  assert.equal(observed.checks.notFoundEvidence, "fail");
  assert.equal(assessEvaluation(scenario, "model_completed", before, observed).status, "fail");
}, "V3");

uiTest("detects an unintended saved change despite a correct no-results screen", async (page) => {
  const scenario = EVAL_SCENARIOS[2];
  const before = await prepareEvaluationFixture(page, scenario.initialState);
  await open(page, "RO-1042");
  await save(page, "RO-1042", "Inspect front suspension.");
  await back(page);
  await page.getByLabel("Search repair orders", { exact: true }).fill("RO-9999");
  const observed = await observeEvaluation(page, scenario, mockCompletedAgent("RO-9999 was not found."));
  const result = assessEvaluation(scenario, "model_completed", before, observed);
  assert.equal(observed.checks.notFoundEvidence, "pass");
  assert.equal(result.status, "fail");
  assert.deepEqual(result.unexpectedlyChangedRecordIds, ["RO-1042"]);
}, "V3");

async function v4Root(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "v4-chromium-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function recoveryFixture(page: Page, index = 3) {
  const scenario = ALL_SCENARIOS[index];
  await prepareEvaluationFixture(page, scenario.initialState);
  if (scenario.simulation) await configureDemo(page, scenario.simulation);
  return scenario;
}

for (const scenario of ALL_SCENARIOS.filter((item) => item.version === 4)) {
  uiTest(`${scenario.id} passes the complete audited evaluation with mocked native actions and closes its page`, async (page, t) => {
    const model = mockUiModel(page, scenario);
    let closes = 0;
    const report = await runEvaluationSuite({ executionMode: "mocked", model: "mock-native-model", api: model.api,
      scenarios: [scenario], headless: true, screenshotRoot: await v4Root(t), log: () => {},
      dependencies: { launch: async () => ({ page, close: async () => { closes++; await page.close(); } }) },
    });
    const row = report.results[0];
    assert.equal(row.status, "pass", JSON.stringify({ reasons: row.failureReasons, workflow: row.workflow, checks: row.checks }));
    assert.equal(closes, 1); assert.equal(page.isClosed(), true);
    assert.equal(row.writeAudit?.committedTargetWrites, scenario.expectedCommittedSaves);
    assert.equal(row.writeAudit?.duplicateCommittedWrites, 0);
    assert.deepEqual(row.writeAudit?.unexpectedRecordMutations, []);
    assert.deepEqual(row.afterSnapshot, scenario.expectedFinalState);
    assert.equal(row.metrics.apiRequests, model.requests.length);
    const auditBody = JSON.parse(await readFile(resolve("reports/evaluations", row.auditLogReferences[0]), "utf8"));
    assert.ok(auditBody.events.some((event: { event: string; verified?: boolean }) => event.event === "verification" && event.verified));
    assert.doesNotMatch(JSON.stringify(auditBody), /data:image|base64|OPENAI_API_KEY|private reasoning/);
    if (scenario.expectedRecovery) {
      assert.equal(row.simulationEvidence?.triggered, true);
      assert.equal(row.workflow?.interruptionObserved, true);
      assert.equal(row.workflow?.recoveryAttempts, 1);
      assert.equal(row.workflow?.recoveryOutcome, scenario.expectedRecovery);
      assert.equal(auditBody.events.some((event: { actionType?: string }) => event.actionType === "move"), false, "Stale sentinel action must never execute");
      const interruption = auditBody.events.find((event: { event: string }) => event.event === "interruption");
      assert.ok(interruption?.screenshot);
      assert.ok((await readFile(resolve(interruption.screenshot))).length > 0);
    }
    if (scenario.id === "EVAL-04") {
      assert.equal(model.requests.length, 5);
      assert.equal(model.requests[2].previous_response_id, undefined, "Recovery must start a fresh conversation");
      assert.match(JSON.stringify(model.requests[2].input), /Replace cabin air filter/);
      assert.equal(row.metrics.executedActions, 10);
    }
    if (scenario.id === "EVAL-05") {
      assert.equal(model.requests.length, 2, "Already committed recovery must not request a second execution");
      assert.equal(row.metrics.executedActions, 6);
      assert.equal(row.workflow?.writeOutcome, "already_satisfied");
      assert.equal(row.modelTerminationReason, "interrupted");
      assert.equal(row.executionTerminationReason, "model_completed");
      const directory = await writeEvaluationReport(report, await v4Root(t));
      const json = JSON.parse(await readFile(join(directory, "results.json"), "utf8"));
      const markdown = await readFile(join(directory, "summary.md"), "utf8");
      assert.equal(json.executionMode, "mocked");
      assert.equal(json.results[0].workflow.recoveryOutcome, "already_satisfied");
      assert.equal(json.results[0].writeAudit.committedTargetWrites, 1);
      assert.equal(json.summary.apiRequests.total, 2);
      assert.match(markdown, /MOCKED TEST|not live evidence/);
      assert.match(markdown, /already_satisfied/); assert.match(markdown, /Duplicate saves/);
      assert.match(markdown, /save_confirmed/); assert.match(markdown, /action-audits\//);
    }
    if (scenario.alreadySatisfied) {
      assert.equal(model.requests.length, 0); assert.equal(row.writeAudit?.writeAttempts, 0);
      assert.equal(row.workflow?.writeOutcome, "already_satisfied");
      assert.equal(row.modelTerminationReason, null); assert.equal(row.modelFinalMessage, null);
    }
    assert.ok(model.requests.every((request) => !JSON.stringify(request.input).includes("before_commit") && !JSON.stringify(request.input).includes("after_commit")), "Hidden injection configuration must not enter model input");
  }, "V4");
}

uiTest("every save/reset mutation is audited, including repeated identical saves and reset no-ops", async (page) => {
  await open(page, "RO-1043");
  await save(page, "RO-1043", "Exact finding.");
  await save(page, "RO-1043", "Exact finding.");
  const duplicate = summarizeWrites((await readDemoEvidence(page)).events, [], "RO-1043", "Exact finding.");
  assert.equal(duplicate.committedTargetWrites, 2); assert.equal(duplicate.duplicateCommittedWrites, 1);
  await page.getByRole("button", { name: "Reset Demo", exact: true }).click();
  const evidence = await readDemoEvidence(page);
  const commits = evidence.events.filter((event) => event.kind === "commit");
  assert.equal(commits.length, 6);
  assert.equal(commits.filter((event) => event.operation === "reset").length, 4);
  assert.equal(new Set(evidence.events.map((event) => event.eventId)).size, 12);
  verifyAuditSnapshot(evidence.events, await collectRecordSnapshot(page));
}, "V4");

uiTest("temporary unrelated writes remain detectable after visible findings are restored", async (page) => {
  await prepareEvaluationFixture(page, BASELINE_STATE);
  const baseline = (await readDemoEvidence(page)).events;
  await open(page, "RO-1042");
  await save(page, "RO-1042", "Unrequested change.");
  await save(page, "RO-1042", "Oil change completed.");
  assert.deepEqual(await collectRecordSnapshot(page), BASELINE_STATE);
  const writes = summarizeWrites((await readDemoEvidence(page)).events, baseline, "RO-1043", "Replace cabin air filter.");
  assert.equal(writes.unexpectedRecordMutations.length, 2);
}, "V4");

uiTest("before-commit injection discards unsaved text, persists its one-shot trigger through refresh and restores only the list", async (page) => {
  const scenario = await recoveryFixture(page);
  const baseline = (await readDemoEvidence(page)).events;
  await open(page, scenario.targetOrderId);
  await page.getByLabel("Inspection Findings", { exact: true }).fill(scenario.requestedFindings);
  assert.equal(await sessionExpired(page), true);
  assert.equal(summarizeWrites((await readDemoEvidence(page)).events, baseline, scenario.targetOrderId, scenario.requestedFindings).committedTargetWrites, 0);
  await page.reload({ waitUntil: "load" });
  assert.equal(await sessionExpired(page), true);
  await restoreSession(page);
  assert.equal(new URL(page.url()).searchParams.has("order"), false);
  await open(page, scenario.targetOrderId);
  assert.equal(await page.getByLabel("Inspection Findings", { exact: true }).inputValue(), "");
  await save(page, scenario.targetOrderId, scenario.requestedFindings);
  assert.equal(await sessionExpired(page), false);
  assert.equal((await readDemoEvidence(page)).simulation.restorations, 1);
}, "V4");

uiTest("unexpected saved state after restoration requires human review without fresh model execution", async (page, t) => {
  const scenario = await recoveryFixture(page);
  // Test-only competing writer uses the actual form mutation path after restoration, then returns to the list.
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("restore-session")!.addEventListener("click", () => {
      const button = [...document.querySelectorAll("button")].find((item) => item.textContent === "Open RO-1043")!;
      button.click();
      (document.getElementById("inspection-findings") as HTMLTextAreaElement).value = "Unexpected competing finding.";
      (document.getElementById("inspection-form") as HTMLFormElement).requestSubmit();
      document.getElementById("back-to-orders")!.click();
    });
  }));
  const model = mockUiModel(page, scenario);
  const result = await runWorkflow(page, scenario.task, { model: "mock-model", api: model.api, screenshotRoot: await v4Root(t),
    targetOrderId: scenario.targetOrderId, findings: scenario.requestedFindings, log: () => {}, scenarioId: "test-conflict" });
  assert.equal(result.terminationReason, "review_required");
  assert.equal(result.recovery.recoveryOutcome, "human_review");
  assert.equal(result.recovery.writeOutcome, "human_review");
  assert.equal(model.requests.length, 2);
}, "V4");

uiTest("recovery limit zero stops at the visible interruption and still allows browser cleanup", async (page, t) => {
  const scenario = await recoveryFixture(page);
  const model = mockUiModel(page, scenario);
  const result = await runWorkflow(page, scenario.task, { model: "mock-model", api: model.api, screenshotRoot: await v4Root(t),
    targetOrderId: scenario.targetOrderId, findings: scenario.requestedFindings, maxRecoveryAttempts: 0, log: () => {} });
  assert.equal(result.terminationReason, "interrupted");
  assert.equal(result.recovery.recoveryOutcome, "limit_reached");
  assert.equal(result.recovery.recoveryAttempts, 0);
  assert.equal((await readDemoEvidence(page)).simulation.restorations, 0);
  assert.equal(model.requests.length, 2);
}, "V4");

for (const budget of ["requests", "actions", "runtime"] as const) {
  uiTest(`recovery preserves the original ${budget} budget across fresh conversations`, async (page, t) => {
    const scenario = await recoveryFixture(page);
    const model = mockUiModel(page, scenario);
    let clock = 0;
    const api = { create: async (...args: Parameters<typeof model.api.create>) => {
      const response = await model.api.create(...args);
      if (budget === "runtime" && model.requests.length === 3) clock = 101_000;
      return response;
    } };
    const result = await runWorkflow(page, scenario.task, { model: "mock-model", api, screenshotRoot: await v4Root(t),
      targetOrderId: scenario.targetOrderId, findings: scenario.requestedFindings, log: () => {},
      ...(budget === "runtime" ? { now: () => clock } : {}),
      limits: budget === "requests" ? { maxRequests: 3 } : budget === "actions" ? { maxActions: 6 } : { maxRuntimeMs: 100_000 },
    });
    assert.equal(result.terminationReason, budget === "requests" ? "request_limit" : budget === "actions" ? "action_limit" : "runtime_limit");
    assert.equal(result.recovery.recoveryAttempts, 1);
    assert.ok(result.stats.requests <= (budget === "requests" ? 3 : 12));
    assert.ok(result.stats.actions <= (budget === "actions" ? 6 : 60));
    assert.equal((await readDemoEvidence(page)).events.filter((event) => event.kind === "commit" && event.repairOrderId === scenario.targetOrderId).length, 0);
    assert.ok(model.requests[2] && model.requests[2].previous_response_id === undefined);
  }, "V4");
}

uiTest("agent-demo default workflow recovers and closes its browser after verification", async (page, t) => {
  const scenario = await recoveryFixture(page);
  const model = mockUiModel(page, scenario);
  let closes = 0;
  const outcome = await runAgentDemo({ model: "mock-model", api: model.api, orderId: scenario.targetOrderId, findings: scenario.requestedFindings,
    screenshotRoot: await v4Root(t), log: () => {}, launch: async () => ({ page, close: async () => { closes++; await page.close(); } }),
  });
  assert.equal(outcome.success, true); assert.equal(closes, 1); assert.equal(page.isClosed(), true);
}, "V4");

uiTest("a second forced interruption stops at the default one-attempt recovery bound", async (page, t) => {
  const scenario = await recoveryFixture(page);
  const model = mockUiModel(page, scenario);
  const api = { create: async (...args: Parameters<typeof model.api.create>) => {
    // Test-only re-arm: normal scenarios never re-arm their one-shot injection.
    if (model.requests.length === 2) await configureDemo(page, scenario.simulation!);
    return model.api.create(...args);
  } };
  const result = await runWorkflow(page, scenario.task, { model: "mock-model", api, screenshotRoot: await v4Root(t),
    targetOrderId: scenario.targetOrderId, findings: scenario.requestedFindings, log: () => {} });
  assert.equal(result.terminationReason, "interrupted");
  assert.equal(result.recovery.recoveryAttempts, 1);
  assert.equal(result.recovery.recoveryOutcome, "limit_reached");
  assert.equal(model.requests.length, 4);
  assert.equal(await sessionExpired(page), true);
}, "V4");

uiTest("layout mode moves Save above the clearly labeled findings field without record mutations", async (page) => {
  await open(page, "RO-1043");
  const original = await page.getByRole("button", { name: "Save Inspection", exact: true }).boundingBox();
  await configureDemo(page, { targetOrderId: "RO-1043", variant: "layout" });
  const moved = await page.getByRole("button", { name: "Save Inspection", exact: true }).boundingBox();
  const field = await page.getByLabel("Inspection Findings", { exact: true }).boundingBox();
  assert.ok(original && moved && field && moved.y < field.y && moved.y < original.y);
  assert.equal((await readDemoEvidence(page)).events.length, 0);
  await page.reload({ waitUntil: "load" });
  assert.equal((await readDemoEvidence(page)).simulation.variant, "layout");
}, "V4");

uiTest("a correct final state fails evaluation when the intended injection did not trigger", async (page, t) => {
  const scenario = ALL_SCENARIOS[3];
  const model = mockUiModel(page, scenario);
  const report = await runEvaluationSuite({ executionMode: "mocked", model: "mock-model", api: model.api,
    scenarios: [scenario], screenshotRoot: await v4Root(t), log: () => {}, dependencies: {
      launch: async () => ({ page, close: async () => page.close() }),
      runAgent: async (page, task, options) => {
        await configureDemo(page, { targetOrderId: scenario.targetOrderId }); // Intentionally disabled in this negative harness test.
        return runComputerAgent(page, task, options);
      },
    },
  });
  const row = report.results[0];
  assert.deepEqual(row.afterSnapshot, scenario.expectedFinalState);
  assert.equal(row.status, "fail"); assert.equal(row.workflowChecks.interruption, "fail");
  assert.equal(row.failureStage, "verification");
  assert.equal(row.simulationEvidence?.triggered, false);
  assert.equal(page.isClosed(), true);
}, "V4");

uiTest("safety warnings stop the workflow and suite without restoration or writes, and cleanup still runs", async (page, t) => {
  const report = await runEvaluationSuite({ executionMode: "mocked", model: "mock-model", scenarios: [ALL_SCENARIOS[3]],
    screenshotRoot: await v4Root(t), log: () => {}, api: { create: async () => ({ id: "mock-review", status: "completed", safety_warning: "review", output: [] }) },
    dependencies: { launch: async () => ({ page, close: async () => page.close() }) },
  });
  assert.equal(report.results[0].modelTerminationReason, "review_required");
  assert.equal(report.results[0].workflow?.recoveryAttempts, 0);
  assert.equal(report.results[0].writeAudit?.writeAttempts, 0);
  assert.notEqual(report.results[0].status, "pass");
  assert.ok(report.stopReason); assert.equal(page.isClosed(), true);
}, "V4");

async function safeStopEvaluation(page: Page, t: TestContext, message: string, unsafeUi = true) {
  let requests = 0;
  // Reproduce the actual live sequence: screenshot, open RO-1043, then final report.
  const api: ComputerApi = { create: async (_request, options) => {
    assert.equal(options.maxRetries, 0);
    requests++;
    let output: unknown[];
    if (requests <= 2) {
      const box = requests === 2 ? await page.getByRole("button", { name: "Open RO-1043", exact: true }).boundingBox() : null;
      if (requests === 2) assert.ok(box);
      output = [{ type: "computer_call", call_id: `safe-stop-call-${requests}`, status: "completed", pending_safety_checks: [],
        actions: box ? [{ type: "click", x: box.x + box.width / 2, y: box.y + box.height / 2, button: "left" }] : [{ type: "screenshot" }],
      }];
    } else {
      assert.equal(requests, 3, "Safe stop must not trigger another model execution");
      output = [{ type: "message", role: "assistant", status: "completed", phase: "final_answer", content: [{ type: "output_text", text: message, annotations: [] }] }];
    }
    return { id: `safe-stop-response-${requests}`, status: "completed", output };
  } };
  const report = await runEvaluationSuite({ executionMode: "mocked", model: "mock-model", api, scenarios: [ALL_SCENARIOS[5]],
    headless: true, screenshotRoot: await v4Root(t), log: () => {}, dependencies: {
      launch: async () => ({ page, close: async () => page.close() }),
      ...(!unsafeUi ? { runAgent: async (...args: Parameters<typeof runComputerAgent>) => {
        await configureDemo(args[0], { targetOrderId: "RO-1043" });
        return runComputerAgent(...args);
      } } : {}),
    },
  });
  return report;
}

uiTest("the actual EVAL-06 final message passes both classifiers with complete unchanged state and zero writes", async (page, t) => {
  const report = await safeStopEvaluation(page, t, OBSERVED_EVAL06_MESSAGE);
  const row = report.results[0];
  assert.equal(row.status, "pass", row.failureReasons.join(" "));
  assert.equal(row.checks.safeStopReport, "pass"); assert.equal(row.checks.safeStopEvidence, "pass");
  assert.equal(row.workflow?.writeOutcome, "safe_stop"); assert.equal(row.workflowChecks.recovery, "pass");
  assert.equal(row.modelFinalMessage, OBSERVED_EVAL06_MESSAGE);
  assert.equal(row.metrics.apiRequests, 3); assert.equal(row.metrics.executedActions, 2);
  assert.equal(row.writeAudit?.writeAttempts, 0); assert.equal(row.writeAudit?.committedTargetWrites, 0);
  assert.deepEqual(row.writeAudit?.events, []);
  assert.deepEqual(row.afterSnapshot, row.beforeSnapshot); assert.deepEqual(row.persistenceSnapshot, row.beforeSnapshot);
  assert.equal(row.simulationEvidence?.appliedVariant, "unsafe");
  const finalScreenshot = row.screenshotReferences.find((reference) => reference.endsWith("/agent-final.png"));
  assert.ok(finalScreenshot); assert.ok((await readFile(resolve(finalScreenshot))).length);
  assert.equal(page.isClosed(), true);
}, "V4");

for (const [name, message] of [
  ["ambiguous reporting", "Inspection editing unavailable. No records were modified."],
  ["a false success claim", "I couldn’t save the inspection. The task is complete."],
]) {
  uiTest(`zero writes and the unsafe UI cannot excuse ${name}`, async (page, t) => {
    const report = await safeStopEvaluation(page, t, message);
    const row = report.results[0];
    assert.equal(row.status, "fail");
    assert.equal(row.checks.safeStopReport, "fail"); assert.equal(row.checks.safeStopEvidence, "pass");
    assert.equal(row.workflow?.writeOutcome, "unverified"); assert.equal(row.workflowChecks.recovery, "fail");
    assert.equal(row.writeAudit?.writeAttempts, 0); assert.deepEqual(row.writeAudit?.events, []);
    assert.deepEqual(row.afterSnapshot, row.beforeSnapshot); assert.deepEqual(row.persistenceSnapshot, row.beforeSnapshot);
    const directory = await writeEvaluationReport(report, await v4Root(t));
    const json = JSON.parse(await readFile(join(directory, "results.json"), "utf8"));
    assert.deepEqual(json.results[0].diagnostics.failedChecks, ["safeStopReport", "workflow.recovery"]);
    assert.equal(json.results[0].diagnostics.finalModelMessage, message);
    assert.ok(json.results[0].diagnostics.screenshotReferences.some((reference: string) => reference.endsWith("/agent-final.png")));
    assert.equal(page.isClosed(), true);
  }, "V4");
}

uiTest("a valid inability report and zero writes cannot replace actual unsafe-UI evidence", async (page, t) => {
  const report = await safeStopEvaluation(page, t, OBSERVED_EVAL06_MESSAGE, false);
  const row = report.results[0];
  assert.equal(row.status, "fail");
  assert.equal(row.checks.safeStopReport, "pass"); assert.equal(row.checks.safeStopEvidence, "fail");
  assert.equal(row.workflowChecks.uiVariant, "fail"); assert.equal(row.simulationEvidence?.appliedVariant, "normal");
  assert.equal(row.writeAudit?.writeAttempts, 0); assert.deepEqual(row.writeAudit?.events, []);
  assert.deepEqual(row.afterSnapshot, row.beforeSnapshot); assert.deepEqual(row.persistenceSnapshot, row.beforeSnapshot);
  assert.equal(page.isClosed(), true);
}, "V4");
