import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvaluationResult } from "./evaluation.js";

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
  };
}
const cell = (text: string) => sanitizeReportText(text).replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ").replace(/</g, "&lt;");
const metric = (value: number | null) => value === null ? "unavailable" : String(Math.round(value * 100) / 100);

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
    ...report.results.map((row) => `| ${cell(row.scenarioId)} | ${cell(row.targetOrderId)} | ${row.expectedOutcome} | ${row.status} | ${row.modelTerminationReason ?? "not_started"} | ${metric(row.metrics.apiRequests)} | ${metric(row.metrics.executedActions)} | ${row.unexpectedlyChangedRecordIds.join(", ") || "none observed"} |`),
    ...(report.results.length ? [] : ["", "No evaluations were run; no success rate or timing estimate is available."]), "",
    "## Failure reasons", "",
    ...report.results.filter((row) => row.failureReasons.length).map((row) => `- ${cell(row.scenarioId)} (${row.failureStage ?? "none"}): ${row.failureReasons.map(cell).join(" ")}`),
    "", "## Interpretation and limitations", "",
    "- `not_checked` means the check was not performed. Null metrics are unavailable, not zero. Zero request/action counts on unstarted/setup-only rows mean no agent call/input occurred.",
    "- Token totals include only available API usage, with per-response coverage in JSON. Timing averages include only available agent durations. Per-scenario setup, agent, verification, reporting, cleanup, and total durations are separate.",
    "- Unverified state and missing snapshots never count as a pass. Unknown state is not evidence of unchanged records; 'none observed' in the table can accompany an unverified snapshot.",
    "- Data persistence uses browser localStorage. Browser safeguards are not a complete OS-level sandbox.",
    "- Final-state comparisons cannot detect temporary writes subsequently reverted. Negative language checks conservatively recognize explicit English not-found reports and require matching final visible UI evidence.",
    "- Three live scenarios are a small smoke evaluation, not a comprehensive benchmark or evidence of production reliability/general model accuracy.",
    "- Interrupted workflow recovery, automatic retries, and idempotency remain planned V4 work. No extra LLM judge is used.", "",
  ].join("\n");
}

export async function writeEvaluationReport(report: EvaluationSuiteReport, root = fileURLToPath(new URL("../reports/evaluations/", import.meta.url))) {
  const started = performance.now();
  await mkdir(root, { recursive: true });
  const stamp = report.startedAt.replace(/[:.]/g, "-");
  const directory = await mkdtemp(join(root, `${stamp}-`));
  const serialize = () => JSON.stringify({ ...report, summary: summarizeEvaluations(report) }, (_key, value: unknown) => typeof value === "string" ? sanitizeReportText(value) : value, 2) + "\n";
  await writeFile(join(directory, "summary.md"), renderEvaluationSummary(report));
  await writeFile(join(directory, "results.json"), serialize());
  report.reportingDurationMs = performance.now() - started;
  // Stamp measured preparation/initial artifact IO; do not invent timings.
  await writeFile(join(directory, "results.json"), serialize());
  return directory;
}
