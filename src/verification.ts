import assert from "node:assert/strict";
import type { Page } from "playwright";
import { assertSafePage } from "./browser-safety.js";

export async function verifySavedInspection(
  page: Page,
  expectedRepairOrderId: string,
  expectedFindings: string,
  timeout = 10_000,
): Promise<void> {
  assertSafePage(page);
  assert.equal(
    new URL(page.url()).searchParams.get("order"), expectedRepairOrderId,
    "Current detail view must be the requested repair order",
  );
  const section = page.getByRole("region", { name: "Saved inspection", exact: true });
  await section.getByText(expectedFindings, { exact: true }).waitFor({ state: "visible", timeout });
  assert.deepEqual(
    await section.getByRole("definition").allTextContents(),
    [expectedRepairOrderId, expectedFindings],
    "Saved repair order ID and findings must match exactly",
  );
  assert.equal(
    await page.getByLabel("Inspection Findings", { exact: true }).inputValue(),
    expectedFindings,
    "Editable findings must match the saved inspection",
  );
  assertSafePage(page);
}
