import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Page } from "playwright";
import { captureScreenshot, launchBrowser } from "../src/browser.js";
import { MOCK_ORIGIN } from "../src/browser-safety.js";
import { REPAIR_ORDER_IDS } from "../src/demo-options.js";
import { createDemoServer } from "../src/server.js";
import { verifySavedInspection } from "../src/verification.js";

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

function uiTest(name: string, check: (page: Page) => Promise<void>) {
  test(`V2 browser: ${name}`, { timeout: 30_000 }, async () => {
    const session = await launchBrowser({ headless: true });
    try {
      await session.page.getByRole("heading", { name: "Repair orders", exact: true }).waitFor({ state: "visible" });
      await check(session.page);
    } finally { await session.close(); }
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
