import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Checkpoint, RecoveryOutcome, WriteOutcome } from "./recovery-state.js";

export interface ActionAuditEvent {
  timestamp: string;
  runId: string;
  scenarioId: string;
  event: "action" | "interruption" | "recovery" | "checkpoint" | "verification" | "session_restore";
  actionType?: string;
  status?: "attempted" | "completed" | "failed";
  batch?: number;
  screenshot?: string;
  checkpoint?: Checkpoint;
  decision?: RecoveryOutcome | WriteOutcome;
  verified?: boolean;
}

/** Whitelisted metadata only: no action text, API payloads/IDs, images, or environment. */
export class ActionAudit {
  readonly runId = randomUUID();
  readonly events: ActionAuditEvent[] = [];
  constructor(readonly scenarioId: string) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(scenarioId)) throw new Error("Invalid audit scenario ID");
  }
  record(event: Omit<ActionAuditEvent, "timestamp" | "runId" | "scenarioId">) {
    const { actionType, status, batch, screenshot, checkpoint, decision, verified } = event;
    this.events.push({ event: event.event, actionType, status, batch, screenshot, checkpoint, decision, verified,
      timestamp: new Date().toISOString(), runId: this.runId, scenarioId: this.scenarioId });
  }
  attachScreenshot(batch: number, reference: string) {
    for (const event of this.events) if (event.batch === batch && event.event === "action") event.screenshot = reference;
  }
  async save(root = fileURLToPath(new URL("../reports/evaluations/action-audits/", import.meta.url))) {
    await mkdir(root, { recursive: true });
    const filename = `${this.scenarioId}-${this.runId}.json`;
    await writeFile(join(root, filename), JSON.stringify({ schemaVersion: 1, events: this.events }, null, 2) + "\n");
    return `action-audits/${filename}`;
  }
}
