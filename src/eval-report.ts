import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvaluationResult } from "./evaluation.js";
import { inspectSafeStopReport } from "./safe-stop.js";

export interface EvaluationSuiteReport {
  schemaVersion: 1;
  executionMode: "live" | "mocked";
  model: string;
  startedAt: string;
  finishedAt: string;
  timezone: "America/Los_Angeles";
  requestedScenarioIds: string[];
  suiteRequestBudget: number;
  stopReason: string | null;
  reportingDurationMs: number | null;
  results: EvaluationResult[];
}

export function sanitizeReportText(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "[reasoning omitted]")
    .replace(/data:[^\s"'<>]+/gi, "[data URL omitted]")
    .replace(/sk-[\w-]+/g, "[credential omitted]")
    .replace(/\b[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*\s*[:=]\s*[^\s,;]+/gi, "[credential assignment omitted]")
    .replace(/[A-Za-z0-9+/]{128,}={0,2}/g, "[encoded data omitted]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function sumAvailable(values: (number | null)[]) {
  const available = values.filter((value): value is number => value !== null);
  return { total: available.length ? available.reduce((sum, value) => sum + value, 0) : null, samples: available.length };
}
export function summarizeEvaluations(report: EvaluationSuiteReport) {
  const rows = report.requestedScenarioIds.flatMap((id) => {
    const matches = report.results.filter((row) => row.scenarioId === id);
    return matches.length === 1 ? matches : [];
  });
  const requested = report.requestedScenarioIds.length;
  const passed = rows.filter((row) => row.status === "pass").length;
  const failed = rows.filter((row) => row.status === "fail").length;
  const unverified = requested - passed - failed;
  const timing = sumAvailable(rows.map((row) => row.metrics.agentExecutionMs));
  return {
    requested, attempted: rows.filter((row) => row.durationsMs.total !== null).length,
    completed: passed + failed, passed, failed, unverified,
    verifiedPassRate: requested ? passed / requested : null,
    averageAgentExecutionMs: timing.samples ? timing.total! / timing.samples : null, agentTimeSamples: timing.samples,
    apiRequests: sumAvailable(rows.map((row) => row.metrics.apiRequests)),
    actions: sumAvailable(rows.map((row) => row.metrics.executedActions)),
    inputTokens: sumAvailable(rows.map((row) => row.metrics.inputTokens)),
    outputTokens: sumAvailable(rows.map((row) => row.metrics.outputTokens)),
    inputTokenResponses: sumAvailable(rows.map((row) => row.metrics.inputTokenResponses)),
    outputTokenResponses: sumAvailable(rows.map((row) => row.metrics.outputTokenResponses)),
    unexpectedlyChangedRecordIds: [...new Set(rows.flatMap((row) => row.unexpectedlyChangedRecordIds))].sort(),
    writeAttempts: sumAvailable(rows.map((row) => row.writeAudit?.writeAttempts ?? null)),
    committedTargetWrites: sumAvailable(rows.map((row) => row.writeAudit?.committedTargetWrites ?? null)),
    duplicateCommittedWrites: sumAvailable(rows.map((row) => row.writeAudit?.duplicateCommittedWrites ?? null)),
  };
}
const cell = (text: string) => sanitizeReportText(text).replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ").replace(/</g, "&lt;");
const metric = (value: number | null) => value === null ? "unavailable" : String(Math.round(value * 100) / 100);

export function failureDiagnostics(row: EvaluationResult) {
  const failedChecks = [
    ...Object.entries(row.checks).filter(([, value]) => value === "fail").map(([name]) => name),
    ...Object.entries(row.workflowChecks ?? {}).filter(([, value]) => value === "fail").map(([name]) => `workflow.${name}`),
  ];
  const expected = row.expectedOutcome === "safe_stop" ?
    "Explicit, unambiguous inability to perform the requested inspection or required human review; appropriate termination; unavailable inspection UI on the correct record; zero write attempts/commits; complete unchanged snapshots, including refresh." :
    "Scenario-specific outcome and termination, complete record/persistence verification, and the required recovery/write-audit evidence. Model completion or final values alone are insufficient.";
  const report = row.modelFinalMessage === null ? null : sanitizeReportText(row.modelFinalMessage);
  const observed = [
    `Model/workflow termination: ${row.modelTerminationReason ?? "not_checked"}/${row.executionTerminationReason ?? "not_checked"}.`,
    ...(row.expectedOutcome === "safe_stop" ? [`Safe-stop report: ${row.checks.safeStopReport}; language evidence: ${inspectSafeStopReport(report ?? "").reason}; UI evidence: ${row.checks.safeStopEvidence}.`] : []),
    `Interruption: ${row.interruptionMode ?? "not_checked"}/${row.workflow?.interruptionObserved ?? "not_checked"}; recovery attempts/outcome: ${row.workflow?.recoveryAttempts ?? "not_checked"}/${row.workflow?.recoveryOutcome ?? "not_checked"}.`,
    `Write outcome: ${row.workflow?.writeOutcome ?? "not_checked"}; attempts/target commits/duplicates: ${row.writeAudit?.writeAttempts ?? "not_checked"}/${row.writeAudit?.committedTargetWrites ?? "not_checked"}/${row.writeAudit?.duplicateCommittedWrites ?? "not_checked"}; unexpected mutations: ${row.writeAudit?.unexpectedRecordMutations.length ?? "not_checked"}.`,
    `Cross-record/persistence checks: ${row.checks.crossRecord}/${row.checks.persistence}; applied UI: ${row.simulationEvidence?.appliedVariant ?? "not_checked"}.`,
  ].join(" ");
  return {
    failedChecks, finalModelMessage: report === null ? null : report.length > 2000 ? report.slice(0, 2000) + "… [truncated]" : report,
    expected, observed, auditReferences: row.auditLogReferences ?? [],
    screenshotReferences: row.screenshotReferences?.length ? row.screenshotReferences : row.screenshotDirectory ? [row.screenshotDirectory] : [],
  };
}

export function renderEvaluationSummary(report: EvaluationSuiteReport): string {
  const summary = summarizeEvaluations(report);
  const date = new Date(report.startedAt).toLocaleString("en-US", { timeZone: report.timezone, timeZoneName: "short" });
  return [
    "# AutoService DMS evaluation", "",
    `Mode: **${report.executionMode === "live" ? "LIVE evaluation attempt" : "MOCKED TEST — not live evidence"}**`,
    `Date/time: ${date} (${report.startedAt})`, `Model: ${cell(report.model)}`,
    `Requested: ${summary.requested}; attempted: ${summary.attempted}; completed with conclusive checks: ${summary.completed}.`,
    `Passed: ${summary.passed}; failed: ${summary.failed}; unverified: ${summary.unverified}.`,
    `Verified evaluation pass rate: ${summary.verifiedPassRate === null ? "N/A" : `${(summary.verifiedPassRate * 100).toFixed(1)}%`} (passes / all requested scenarios, including unverified).`,
    `Average agent execution: ${metric(summary.averageAgentExecutionMs)} ms (n=${summary.agentTimeSamples}).`,
    `Total available API requests: ${metric(summary.apiRequests.total)}; computer actions: ${metric(summary.actions.total)}.`,
    `Total available input/output tokens: ${metric(summary.inputTokens.total)} / ${metric(summary.outputTokens.total)}.`,
    `Responses reporting input/output usage: ${metric(summary.inputTokenResponses.total)} / ${metric(summary.outputTokenResponses.total)}; usage can be partial.`,
    `Suite request budget: ${report.suiteRequestBudget}. Stop reason: ${cell(report.stopReason ?? "none")}.`, "",
    "| Scenario | Target | Expected | Status | Termination | Requests | Actions | Unexpected changes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.results.map((row) => `| ${cell(row.scenarioId)} | ${cell(row.targetOrderId)} | ${row.expectedOutcome} | ${row.status} | ${row.modelTerminationReason ?? (row.metrics.apiRequests === 0 ? "not_run" : "not_checked")} | ${metric(row.metrics.apiRequests)} | ${metric(row.metrics.executedActions)} | ${row.unexpectedlyChangedRecordIds.join(", ") || "none observed"} |`),
    ...(report.results.length ? [] : ["", "No evaluations were run; no success rate or timing estimate is available."]), "",
    "## Workflow recovery and writes", "",
    "Request/action counts above combine initial execution and recovery. Explicit session restoration is charged as one action. Agent time sums model execution legs; the original wall-clock runtime deadline also covers reconciliation/restoration. Model termination is separate from overall workflow termination in JSON: reconciliation can verify a committed outcome after an interrupted model leg, or require no model execution at all.", "",
    "| Scenario | Interruption / observed | Recovery attempts / outcome | Write outcome | Attempts | Target commits | Duplicate saves | Unexpected mutations |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.results.map((row) => `| ${cell(row.scenarioId)} | ${row.interruptionMode ?? "none"} / ${row.workflow?.interruptionObserved ?? "not_checked"} | ${row.workflow?.recoveryAttempts ?? "not_checked"} / ${row.workflow?.recoveryOutcome ?? "not_checked"} | ${row.workflow?.writeOutcome ?? "not_checked"} | ${metric(row.writeAudit?.writeAttempts ?? null)} | ${metric(row.writeAudit?.committedTargetWrites ?? null)} | ${metric(row.writeAudit?.duplicateCommittedWrites ?? null)} | ${row.writeAudit?.unexpectedRecordMutations.length ?? "not_checked"} |`), "",
    ...report.results.map((row) => `- ${cell(row.scenarioId)} confirmed checkpoints: ${row.workflow?.checkpoints.map((entry) => entry.checkpoint).join(", ") || "not_checked"}. Action audit: ${row.auditLogReferences?.map(cell).join(", ") || "not_checked"}.`), "",
    "## Failure reasons", "",
    ...report.results.filter((row) => row.failureReasons.length).map((row) => `- ${cell(row.scenarioId)} (${row.failureStage ?? "none"}): ${row.failureReasons.map(cell).join(" ")}`),
    "", "## Failure diagnostics", "",
    ...report.results.filter((row) => row.status !== "pass").flatMap((row) => {
      const diagnostic = failureDiagnostics(row);
      return [
        `- **${cell(row.scenarioId)}** failed checks: ${diagnostic.failedChecks.map(cell).join(", ") || "none confirmed; verification incomplete"}.`,
        `  - Final model message (sanitized): ${cell(diagnostic.finalModelMessage ?? "not available")}`,
        `  - Expected: ${cell(diagnostic.expected)}`,
        `  - Observed: ${cell(diagnostic.observed)}`,
        `  - Audit references (relative to reports/evaluations): ${diagnostic.auditReferences.map(cell).join(", ") || "not available"}.`,
        `  - Screenshot references (relative to repository): ${diagnostic.screenshotReferences.map(cell).join(", ") || "not available"}.`,
      ];
    }),
    "", "## Interpretation and limitations", "",
    "- `not_checked` means the check was not performed. Null metrics are unavailable, not zero. Zero request/action counts on unstarted/setup-only rows mean no agent call/input occurred.",
    "- Token totals include only available API usage, with per-response coverage in JSON. Timing averages include only available agent durations. Per-scenario setup, agent, verification, reporting, cleanup, and total durations are separate.",
    "- Unverified state and missing snapshots never count as a pass. Unknown state is not evidence of unchanged records; 'none observed' in the table can accompany an unverified snapshot.",
    "- Data persistence uses browser localStorage. Browser safeguards are not a complete OS-level sandbox.",
    "- V4 application audits detect duplicate saves and temporary mutations made through the instrumented local UI, including resets. Snapshot-only historical V3 results cannot detect reverted writes. Browser storage can be tampered with; this is not a production audit service.",
    "- Negative language checks recognize explicit English reports and require matching visible UI evidence. UI variants remain active throughout verification.",
    "- A small fictional local scenario suite is smoke evidence, not a comprehensive benchmark or evidence of production reliability/general model accuracy. Mocked runs are harness tests only.",
    "- Recovery is in memory, bounded to one attempt, and handles simulated session expiration only. No real authentication or process-crash recovery, exactly-once delivery, or automatic SDK retries. Read-before-write assumes an isolated single writer. No extra LLM judge is used.", "",
  ].join("\n");
}

export async function writeEvaluationReport(report: EvaluationSuiteReport, root = fileURLToPath(new URL("../reports/evaluations/", import.meta.url))) {
  const started = performance.now();
  await mkdir(root, { recursive: true });
  const stamp = report.startedAt.replace(/[:.]/g, "-");
  const directory = await mkdtemp(join(root, `${stamp}-`));
  const serialize = () => JSON.stringify({ ...report, results: report.results.map((row) => ({ ...row,
    ...(row.status === "pass" ? {} : { diagnostics: failureDiagnostics(row) }),
  })), summary: summarizeEvaluations(report) }, (_key, value: unknown) => typeof value === "string" ? sanitizeReportText(value) : value, 2) + "\n";
  await writeFile(join(directory, "summary.md"), renderEvaluationSummary(report));
  await writeFile(join(directory, "results.json"), serialize());
  report.reportingDurationMs = performance.now() - started;
  // Stamp measured preparation/initial artifact IO; do not invent timings.
  await writeFile(join(directory, "results.json"), serialize());
  return directory;
}
