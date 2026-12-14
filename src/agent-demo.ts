import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright";
import { createComputerApi, loadAgentConfig } from "./agent-config.js";
import { runComputerAgent, saveAgentScreenshot, type AgentOptions } from "./agent.js";
import { captureScreenshot, launchBrowser } from "./browser.js";
import { verifySavedInspection } from "./verification.js";

const FINDINGS = "Front brake pads need replacement.";
const TASK = "For repair order RO-1042, enter the exact inspection finding 'Front brake pads need replacement.' Save the inspection and visually confirm the saved repair order ID and findings. Do not modify anything else.";
type DemoBrowser = { page: Page; close(): Promise<void> };

export async function runAgentDemo(options: AgentOptions & {
  headless?: boolean;
  launch?: (options: { headless: boolean }) => Promise<DemoBrowser>;
}) {
  const log = options.log ?? console.log;
  const session = await (options.launch ?? launchBrowser)({ headless: options.headless ?? false });
  try {
    const { page } = session;
    await page.getByRole("heading", { name: "AutoService DMS", exact: true }).waitFor({ state: "visible" });
    assert.equal(await page.getByLabel("Inspection Findings", { exact: true }).inputValue(), "", "Initial inspection must be empty");
    await page.getByText("No inspection saved yet.", { exact: true }).waitFor({ state: "visible" });
    log("Fresh mock application loaded; inspection is empty.");

    // The agent captures/saves the initial screen before its first API request.
    const result = await runComputerAgent(page, TASK, options);
    log(`Model completion: ${result.terminationReason === "model_completed" ? "stopped with a final message (unverified)" : "not completed"}. Execution termination: ${result.terminationReason}.`);
    let verified = false;
    let persistenceVerified = false;
    try {
      await verifySavedInspection(page, "RO-1042", FINDINGS, 3_000);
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
      await verifySavedInspection(page, "RO-1042", FINDINGS, 3_000);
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
  // Load and validate configuration before creating an API client or browser.
  const config = loadAgentConfig();
  const outcome = await runAgentDemo({
    model: config.model, api: createComputerApi(config),
    headless: process.argv.includes("--headless"),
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
