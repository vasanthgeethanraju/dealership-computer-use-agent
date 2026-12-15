import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import type { Locator } from "playwright";
import { launchBrowser } from "./browser.js";
import { executeAction, executeActions, type ComputerAction } from "./computer-actions.js";
import { verifySavedInspection } from "./verification.js";
import { parseBrowserArgs } from "./browser-options.js";

const FINDINGS = "Front brake pads need replacement.";
const screenshotDirectory = new URL("../screenshots/", import.meta.url);

async function saveFeedback(image: Buffer, filename: string) {
  await mkdir(screenshotDirectory, { recursive: true });
  await writeFile(new URL(filename, screenshotDirectory), image);
  console.log(`Saved screenshots/${filename}.`);
}

async function center(locator: Locator) {
  await locator.waitFor({ state: "visible" });
  const box = await locator.boundingBox();
  assert.ok(box, "Demo control must have a visible bounding box");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function main() {
  const { browserOptions } = parseBrowserArgs(process.argv.slice(2));
  console.log("Step 4: simulated model actions only. No OpenAI calls or autonomous agent.");
  const session = await launchBrowser(browserOptions);
  try {
    const { page } = session;
    await page.getByRole("heading", { name: "AutoService DMS", exact: true }).waitFor({ state: "visible" });
    await page.getByRole("heading", { name: "Repair orders", exact: true }).waitFor({ state: "visible" });
    console.log("Launched a fresh browser context and loaded the mock application.");
    await saveFeedback(await executeAction(page, { type: "screenshot" }), "actions-before.png");

    const openOrder = { type: "click", ...await center(page.getByRole("button", { name: "Open RO-1042", exact: true })), button: "left" } satisfies ComputerAction;
    console.log("Executing simulated model navigation action:", JSON.stringify(openOrder));
    await executeAction(page, openOrder);
    console.log("Opened RO-1042 using a simulated coordinate click.");
    assert.equal(await page.getByLabel("Inspection Findings", { exact: true }).inputValue(), "");

    // Locators only measure demo coordinates and verify outcomes, never act on the UI.
    const textarea = await center(page.getByLabel("Inspection Findings", { exact: true }));
    const saveButton = await center(page.getByRole("button", { name: "Save Inspection", exact: true }));
    const simulatedCall = {
      type: "computer_call",
      call_id: "simulated-inspection",
      actions: [
        { type: "click", ...textarea, button: "left" },
        { type: "type", text: FINDINGS },
        { type: "click", ...saveButton, button: "left" },
      ] satisfies ComputerAction[],
    };
    console.log("Executing simulated model actions:", JSON.stringify(simulatedCall));
    const feedback = await executeActions(page, simulatedCall.actions);

    const success = "Inspection saved successfully for RO-1042.";
    const status = page.getByRole("status");
    await status.filter({ hasText: success }).waitFor({ state: "visible" });
    assert.equal(await status.textContent(), success);
    await verifySavedInspection(page, "RO-1042", FINDINGS);
    console.log("Verified the success message, RO-1042, and exact saved findings.");
    await saveFeedback(feedback, "actions-after.png");

    const response = await page.reload({ waitUntil: "load" });
    assert.ok(response?.ok(), "Refresh must succeed");
    await verifySavedInspection(page, "RO-1042", FINDINGS);
    console.log("Verified inspection persistence through the visible UI after refresh.");
    await saveFeedback(await executeAction(page, { type: "screenshot" }), "actions-after-refresh.png");
    console.log("All simulated action demo checks passed.");
  } finally {
    await session.close();
    console.log("Browser context and browser closed.");
  }
}

main().catch((error: unknown) => {
  console.error("Actions demo failed:", error);
  process.exitCode = 1;
});
