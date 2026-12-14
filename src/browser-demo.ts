import assert from "node:assert/strict";
import type { Page } from "playwright";
import { captureScreenshot, launchBrowser } from "./browser.js";

const EXPECTED_FINDINGS = "Front brake pads need replacement.";

async function verifySavedInspection(page: Page) {
  const savedSection = page.getByRole("region", { name: "Saved inspection", exact: true });
  await savedSection.getByText(EXPECTED_FINDINGS, { exact: true }).waitFor({ state: "visible" });
  assert.deepEqual(
    await savedSection.getByRole("definition").allTextContents(),
    ["RO-1042", EXPECTED_FINDINGS],
    "Saved inspection must contain the repair order ID and exact findings",
  );
  assert.equal(
    await page.getByLabel("Inspection Findings", { exact: true }).inputValue(),
    EXPECTED_FINDINGS,
    "The editable findings must match the saved inspection",
  );
}

async function main() {
  const headless = process.argv.includes("--headless");
  const session = await launchBrowser({ headless });

  try {
    const { page } = session;
    console.log(`Chromium launched in ${headless ? "headless" : "headed"} mode with a fresh context (1280x1000, scale 1).`);
    await page.getByRole("heading", { name: "AutoService DMS", exact: true }).waitFor({ state: "visible" });
    assert.equal(await page.title(), "AutoService DMS", "Expected the mock dealership page");
    const findings = page.getByLabel("Inspection Findings", { exact: true });
    assert.equal(await findings.inputValue(), "", "A fresh context should have no findings");
    await page.getByText("No inspection saved yet.", { exact: true }).waitFor({ state: "visible" });
    console.log("Mock dealership page loaded successfully with an empty inspection.");

    await captureScreenshot(page, "before.png");
    console.log("Captured screenshots/before.png.");

    await findings.fill(EXPECTED_FINDINGS);
    console.log("Entered inspection findings using the accessible label.");
    await page.getByRole("button", { name: "Save Inspection", exact: true }).click();
    console.log("Clicked Save Inspection.");

    const successMessage = "Inspection saved successfully for RO-1042.";
    const status = page.getByRole("status");
    await status.filter({ hasText: successMessage }).waitFor({ state: "visible" });
    assert.equal(await status.textContent(), successMessage, "Expected the save success message");
    await verifySavedInspection(page);
    console.log("Verified the success message, saved repair order ID, and exact findings.");

    await captureScreenshot(page, "after.png");
    console.log("Captured screenshots/after.png.");

    const response = await page.reload({ waitUntil: "load" });
    assert.ok(response?.ok(), "Refreshing the mock dealership page must succeed");
    await verifySavedInspection(page);
    console.log("Refreshed the page and verified the saved inspection persists through the UI.");

    await captureScreenshot(page, "after-refresh.png");
    console.log("Captured screenshots/after-refresh.png. All browser checks passed.");
  } finally {
    await session.close();
    console.log("Browser context and browser closed.");
  }
}

main().catch((error: unknown) => {
  console.error("Browser demo failed:", error);
  process.exitCode = 1;
});
