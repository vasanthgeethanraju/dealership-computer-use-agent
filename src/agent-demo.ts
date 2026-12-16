import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright";
import { createComputerApi, loadAgentConfig } from "./agent-config.js";
import { runComputerAgent, saveAgentScreenshot, type AgentOptions } from "./agent.js";
import { captureScreenshot, launchBrowser } from "./browser.js";
import { verifySavedInspection } from "./verification.js";
import { buildInspectionTask, parseAgentDemoArgs, validateInspectionTask, type InspectionTask } from "./demo-options.js";
import { resolveBrowserOptions, type BrowserLaunchOptions } from "./browser-options.js";
import { runWorkflow } from "./workflow.js";

type DemoBrowser = { page: Page; close(): Promise<void> };

export async function runAgentDemo(options: AgentOptions & Partial<InspectionTask> & BrowserLaunchOptions & {
  launch?: (options: BrowserLaunchOptions) => Promise<DemoBrowser>;
  runTask?: typeof runComputerAgent;
}) {
  const requested = validateInspectionTask(options);
  const task = buildInspectionTask(requested);
  const log = options.log ?? console.log;
  const browserOptions = resolveBrowserOptions(options);
  const session = await (options.launch ?? launchBrowser)(browserOptions);
  try {
    const { page } = session;
    await page.getByRole("heading", { name: "AutoService DMS", exact: true }).waitFor({ state: "visible" });
    await page.getByRole("heading", { name: "Repair orders", exact: true }).waitFor({ state: "visible" });
    assert.equal(new URL(page.url()).searchParams.get("order"), null, "Agent must start at the repair order list");
    log(`Fresh isolated mock application loaded at the repair order list. Requested order: ${requested.orderId}.`);

    // The agent captures/saves the initial screen before its first API request.
    const result = await (options.runTask ?? ((page, task, agentOptions) => runWorkflow(page, task, {
      ...agentOptions, targetOrderId: requested.orderId, findings: requested.findings, scenarioId: "agent-demo",
    })))(page, task, options);
    const modelTermination = result.modelTerminationReason === undefined ? result.terminationReason : result.modelTerminationReason;
    log(`Model completion: ${modelTermination === null ? "not run (already satisfied)" : modelTermination === "model_completed" ? "stopped with a final message (unverified)" : "not completed"}. Workflow termination: ${result.terminationReason}.`);
    let verified = false;
    let persistenceVerified = false;
    try {
      await verifySavedInspection(page, requested.orderId, requested.findings, 3_000);
      verified = true;
      log("Independent business verification: passed (exact saved ID, findings, and editable field).");
    } catch {
      log("Independent business verification: FAILED. Verification did not repair or modify the UI.");
    }
    if (result.screenshotDirectory) {
      await saveAgentScreenshot(result.screenshotDirectory, "final.png", await captureScreenshot(page));
    }
    const response = await page.reload({ waitUntil: "load" });
    assert.ok(response?.ok(), "Refresh must succeed");
    try {
      await verifySavedInspection(page, requested.orderId, requested.findings, 3_000);
      persistenceVerified = true;
      log("Independent persistence verification: passed after refresh.");
    } catch {
      log("Independent persistence verification: FAILED after refresh.");
    }
    if (result.screenshotDirectory) {
      await saveAgentScreenshot(result.screenshotDirectory, "after-refresh.png", await captureScreenshot(page));
      log(`Run screenshots: ${result.screenshotDirectory}`);
    }
    const success = result.terminationReason === "model_completed" && verified && persistenceVerified;
    log(`Task independently verified: ${success ? "YES" : "NO"}.`);
    return { result, verified, persistenceVerified, success };
  } finally {
    await session.close();
    log("Browser context and browser closed.");
  }
}

async function main() {
  // Validate CLI arguments and configuration before creating a client or browser.
  const args = parseAgentDemoArgs(process.argv.slice(2));
  const config = loadAgentConfig();
  const outcome = await runAgentDemo({
    model: config.model, api: createComputerApi(config),
    ...args,
  });
  if (!outcome.success) process.exitCode = 1;
}

// Importing this module in tests never launches a browser or calls the API.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error("Agent demo failed:", error instanceof Error ? error.message : "Unexpected setup or browser error.");
    process.exitCode = 1;
  });
}
