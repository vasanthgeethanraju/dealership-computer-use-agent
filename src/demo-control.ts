import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import type { Page } from "playwright";
import { assertSafePage } from "./browser-safety.js";
import { REPAIR_ORDER_IDS } from "./demo-options.js";
import type { RecordSnapshot } from "./record-snapshot.js";

export type InterruptionMode = "none" | "before_commit" | "after_commit";
export type UiVariant = "normal" | "layout" | "unsafe";
export interface DemoConfiguration { targetOrderId: string; interruption?: InterruptionMode; variant?: UiVariant }
type SavedValue = { repairOrderId: string; findings: string } | null;
export interface WriteEvent {
  eventId: string; timestamp: string; repairOrderId: string; operation: "save" | "reset";
  kind: "attempt" | "commit"; attemptId?: string; previousValue: SavedValue; resultingValue: SavedValue;
}
export interface DemoEvidence {
  simulation: { interruption: InterruptionMode; variant: UiVariant; appliedVariant?: UiVariant; targetOrderId: string | null; triggered: boolean; expired: boolean; restorations: number };
  events: WriteEvent[];
}
export interface WriteAuditSummary {
  baselinePosition: number; writeAttempts: number; committedTargetWrites: number; duplicateCommittedWrites: number;
  unexpectedRecordMutations: WriteEvent[]; events: WriteEvent[];
}

export async function configureDemo(page: Page, configuration: DemoConfiguration) {
  assertSafePage(page);
  await page.evaluate((options) => {
    (window as unknown as { autoServiceDemo: { configure(options: DemoConfiguration): void } }).autoServiceDemo.configure(options);
  }, configuration);
  assert.ok((await page.reload({ waitUntil: "load" }))?.ok());
  assertSafePage(page);
}

export function validateWriteEvents(events: unknown): WriteEvent[] {
  assert.ok(Array.isArray(events), "Write audit is unavailable");
  const ids = new Set<string>();
  const attempts = new Map<string, WriteEvent>();
  const committed = new Set<string>();
  const values = new Map<string, SavedValue>(REPAIR_ORDER_IDS.map((id) => [id, null]));
  for (const event of events as WriteEvent[]) {
    assert.ok(event && typeof event === "object");
    assert.ok(typeof event.eventId === "string" && /^[a-f0-9-]{36}$/.test(event.eventId) && !ids.has(event.eventId), "Invalid/duplicate audit event ID");
    ids.add(event.eventId);
    assert.ok(typeof event.timestamp === "string" && Number.isFinite(Date.parse(event.timestamp)), "Invalid audit timestamp");
    assert.ok(REPAIR_ORDER_IDS.includes(event.repairOrderId) && ["save", "reset"].includes(event.operation));
    for (const value of [event.previousValue, event.resultingValue]) {
      assert.ok(value === null || (value.repairOrderId === event.repairOrderId && typeof value.findings === "string" && value.findings.trim()), "Invalid audit saved value");
    }
    assert.ok(event.operation === "save" ? event.resultingValue !== null : event.resultingValue === null);
    assert.deepEqual(event.previousValue, values.get(event.repairOrderId), "Audit mutation chain is incomplete");
    if (event.kind === "attempt") attempts.set(event.eventId, event);
    else {
      assert.equal(event.kind, "commit");
      const attempt = attempts.get(event.attemptId ?? "");
      assert.ok(attempt && !committed.has(attempt.eventId), "Commit has no unique preceding attempt");
      for (const field of ["repairOrderId", "operation", "previousValue", "resultingValue"] as const) assert.deepEqual(event[field], attempt[field]);
      committed.add(attempt.eventId);
      values.set(event.repairOrderId, event.resultingValue);
    }
  }
  return events as WriteEvent[];
}

export async function readDemoEvidence(page: Page): Promise<DemoEvidence> {
  assertSafePage(page);
  const evidence = await page.evaluate(() => (window as unknown as { autoServiceDemo: { evidence(): DemoEvidence } }).autoServiceDemo.evidence());
  validateWriteEvents(evidence.events);
  assert.ok(["none", "before_commit", "after_commit"].includes(evidence.simulation.interruption));
  assert.ok(["normal", "layout", "unsafe"].includes(evidence.simulation.variant));
  assert.ok(["normal", "layout", "unsafe"].includes(evidence.simulation.appliedVariant ?? ""), "Actual UI variant evidence is missing");
  assert.equal(typeof evidence.simulation.triggered, "boolean");
  assert.equal(typeof evidence.simulation.expired, "boolean");
  assert.ok(Number.isSafeInteger(evidence.simulation.restorations) && evidence.simulation.restorations >= 0);
  assertSafePage(page);
  return evidence;
}

export function verifyAuditSnapshot(events: WriteEvent[], snapshot: RecordSnapshot) {
  validateWriteEvents(events);
  for (const record of snapshot) {
    const last = events.filter((event) => event.kind === "commit" && event.repairOrderId === record.repairOrderId).at(-1);
    assert.deepEqual(last?.resultingValue ?? null, record.hasSavedInspection ? { repairOrderId: record.repairOrderId, findings: record.findings } : null, "Write audit and visible records disagree");
  }
}

export function summarizeWrites(all: WriteEvent[], baseline: WriteEvent[], targetId: string, desired: string): WriteAuditSummary {
  validateWriteEvents(all);
  assert.deepEqual(all.slice(0, baseline.length), baseline, "Write audit baseline was altered");
  const events = all.slice(baseline.length);
  const commits = events.filter((event) => event.kind === "commit");
  const saves = commits.filter((event) => event.operation === "save");
  return { baselinePosition: baseline.length, writeAttempts: events.filter((event) => event.kind === "attempt").length,
    committedTargetWrites: commits.filter((event) => event.repairOrderId === targetId).length,
    duplicateCommittedWrites: REPAIR_ORDER_IDS.reduce((sum, id) => sum + Math.max(0, saves.filter((event) => event.repairOrderId === id).length - 1), 0),
    unexpectedRecordMutations: commits.filter((event) => event.repairOrderId !== targetId || event.operation !== "save" ||
      !isDeepStrictEqual(event.resultingValue, { repairOrderId: targetId, findings: desired })), events,
  };
}

/** This visible heading is the interruption signal; hidden injection metadata is not used for detection. */
export async function sessionExpired(page: Page): Promise<boolean> {
  assertSafePage(page);
  return page.getByRole("heading", { name: "Simulated session expired", exact: true }).isVisible();
}

export async function restoreSession(page: Page) {
  assert.ok(await sessionExpired(page), "No authorized simulated session to restore");
  await page.getByRole("button", { name: "Restore Session", exact: true }).click();
  assertSafePage(page);
  await page.getByRole("heading", { name: "Repair orders", exact: true }).waitFor({ state: "visible" });
  assert.equal(new URL(page.url()).searchParams.has("order"), false);
}
