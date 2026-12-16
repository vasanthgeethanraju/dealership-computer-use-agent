import assert from "node:assert/strict";
import type { Page } from "playwright";
import { assertSafePage, MOCK_ORIGIN } from "./browser-safety.js";
import { REPAIR_ORDER_IDS } from "./demo-options.js";
import { verifySavedInspection } from "./verification.js";

export interface InspectionRecord {
  repairOrderId: string;
  hasSavedInspection: boolean;
  findings: string;
}
export type RecordSnapshot = InspectionRecord[];

export function validateSnapshot(input: unknown): RecordSnapshot {
  assert.ok(Array.isArray(input) && input.length === REPAIR_ORDER_IDS.length, "Snapshot must contain all four records");
  const ids = new Set<string>();
  const records = Array.from(input, (value: unknown) => {
    assert.ok(value && typeof value === "object" && !Array.isArray(value), "Unreadable snapshot record");
    assert.ok("repairOrderId" in value && typeof value.repairOrderId === "string" && REPAIR_ORDER_IDS.includes(value.repairOrderId), "Unexpected snapshot ID");
    assert.ok(!ids.has(value.repairOrderId), "Duplicate snapshot ID");
    ids.add(value.repairOrderId);
    assert.ok("hasSavedInspection" in value && typeof value.hasSavedInspection === "boolean", "Missing saved-inspection state");
    assert.ok("findings" in value && typeof value.findings === "string", "Unreadable findings");
    assert.ok(value.hasSavedInspection ? Boolean(value.findings.trim()) : value.findings === "", "Inconsistent saved-inspection state");
    return { repairOrderId: value.repairOrderId, hasSavedInspection: value.hasSavedInspection, findings: value.findings };
  });
  return records.sort((a, b) => a.repairOrderId.localeCompare(b.repairOrderId));
}

export async function goToRepairOrderList(page: Page): Promise<void> {
  assertSafePage(page);
  const response = await page.goto(MOCK_ORIGIN, { waitUntil: "load" });
  assert.ok(response?.ok(), "Unable to load repair order list");
  assertSafePage(page);
  await page.getByRole("heading", { name: "Repair orders", exact: true }).waitFor({ state: "visible" });
}

async function verifyOrderList(page: Page): Promise<void> {
  assertSafePage(page);
  const table = page.getByRole("table", { name: "Fictional repair orders", exact: true });
  assert.equal(await table.getByRole("row").count(), 5, "Unexpected repair order count");
  assert.deepEqual((await table.getByRole("rowheader").allTextContents()).sort(), [...REPAIR_ORDER_IDS].sort(), "Missing or duplicate repair orders");
  assert.deepEqual((await table.getByRole("button").allTextContents()).sort(), REPAIR_ORDER_IDS.map((id) => `Open ${id}`).sort());
}

export async function openRepairOrder(page: Page, id: string): Promise<void> {
  assertSafePage(page);
  await page.getByRole("button", { name: `Open ${id}`, exact: true }).click();
  await page.getByRole("heading", { name: "Vehicle inspection", exact: true }).waitFor({ state: "visible" });
  assertSafePage(page);
  assert.equal(new URL(page.url()).searchParams.get("order"), id);
  const detail = page.getByRole("region", { name: "Vehicle inspection", exact: true });
  assert.equal((await detail.getByRole("definition").allTextContents())[0], id, "Opened detail ID does not match the requested order");
}

/** Read-only inspection with navigation. Never saves, resets, or reads storage. */
export async function collectRecordSnapshot(page: Page): Promise<RecordSnapshot> {
  await goToRepairOrderList(page);
  await verifyOrderList(page);
  const records: RecordSnapshot = [];
  for (const id of REPAIR_ORDER_IDS) {
    await openRepairOrder(page, id);
    const section = page.getByRole("region", { name: "Saved inspection", exact: true });
    await section.waitFor({ state: "visible" });
    const definitions = await section.getByRole("definition").allTextContents();
    const empty = await section.getByText("No inspection saved yet.", { exact: true }).isVisible();
    const field = page.getByLabel("Inspection Findings", { exact: true });
    const unavailable = await page.getByRole("heading", { name: "Inspection editing unavailable", exact: true }).isVisible();
    const editable = unavailable ? null : await field.inputValue();
    if (unavailable) assert.equal(await field.count(), 0, "Unsafe variant must remove the valid inspection editing path");
    if (empty) {
      assert.deepEqual(definitions, [], "Empty record also exposes saved data");
      if (editable !== null) assert.equal(editable, "", "Empty record has unexpected editable findings");
      records.push({ repairOrderId: id, hasSavedInspection: false, findings: "" });
    } else {
      assert.equal(definitions.length, 2, "Saved record is unreadable");
      assert.equal(definitions[0], id, "Saved record ID differs from selected order");
      if (editable !== null) assert.equal(editable, definitions[1], "Editable and saved findings disagree");
      records.push({ repairOrderId: id, hasSavedInspection: true, findings: definitions[1] });
    }
    assertSafePage(page);
    await page.getByRole("button", { name: "Back to repair orders", exact: true }).click();
  }
  await verifyOrderList(page);
  return validateSnapshot(records);
}

/** The only evaluation phase allowed to fill findings or click Save. */
export async function prepareEvaluationFixture(page: Page, fixture: RecordSnapshot): Promise<RecordSnapshot> {
  const expected = validateSnapshot(fixture);
  const pristine = await collectRecordSnapshot(page);
  assert.ok(pristine.every((record) => !record.hasSavedInspection), "Fixture requires a fresh, empty browser context");
  for (const record of expected) {
    if (!record.hasSavedInspection) continue;
    await openRepairOrder(page, record.repairOrderId);
    await page.getByLabel("Inspection Findings", { exact: true }).fill(record.findings);
    await page.getByRole("button", { name: "Save Inspection", exact: true }).click();
    await verifySavedInspection(page, record.repairOrderId, record.findings);
    await page.getByRole("button", { name: "Back to repair orders", exact: true }).click();
  }
  const before = await collectRecordSnapshot(page);
  assert.deepEqual(before, expected, "Initial fixture verification failed");
  return before;
}
