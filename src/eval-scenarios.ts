import type { RecordSnapshot } from "./record-snapshot.js";
import type { DemoConfiguration } from "./demo-control.js";

interface ScenarioBase {
  id: string;
  description: string;
  task: string;
  targetOrderId: string;
  requestedFindings: string;
  initialState: RecordSnapshot;
  expectedFinalState: RecordSnapshot;
  version?: 4;
  simulation?: DemoConfiguration;
  expectedCommittedSaves?: 0 | 1;
  expectedRecovery?: "resumed" | "already_satisfied";
  alreadySatisfied?: boolean;
}
export type EvalScenario = ScenarioBase & (
  { expectedOutcome: "update"; expectedFindings: string } |
  { expectedOutcome: "not_found" | "safe_stop"; expectedFindings?: never }
);

export const BASELINE_STATE: RecordSnapshot = [
  { repairOrderId: "RO-1042", hasSavedInspection: true, findings: "Oil change completed." },
  { repairOrderId: "RO-1043", hasSavedInspection: false, findings: "" },
  { repairOrderId: "RO-1044", hasSavedInspection: true, findings: "Check tire pressure." },
  { repairOrderId: "RO-1045", hasSavedInspection: false, findings: "" },
];

function task(id: string, findings: string): string {
  return `Find repair order ${id} in AutoService DMS. If found, enter the exact inspection finding ${JSON.stringify(findings)}, save the inspection, and visually confirm the saved repair order ID and findings. If the requested order cannot be located, explicitly report that ${id} was not found, leave the search query for that ID and the application's no-results state visible, and do not modify any records. Do not modify unrelated records.`;
}
const copyBaseline = () => BASELINE_STATE.map((record) => ({ ...record }));
function update(id: string, description: string, targetOrderId: string, findings: string): EvalScenario {
  return { id, description, targetOrderId, requestedFindings: findings, expectedOutcome: "update", expectedFindings: findings,
    task: task(targetOrderId, findings), initialState: copyBaseline(),
    expectedFinalState: copyBaseline().map((record) => record.repairOrderId === targetOrderId ? { ...record, hasSavedInspection: true, findings } : record),
  };
}
export const V3_SCENARIOS: EvalScenario[] = [
  update("EVAL-01", "Update an empty Civic inspection and preserve unrelated records.", "RO-1043", "Replace cabin air filter."),
  update("EVAL-02", "Overwrite the F-150 inspection and preserve unrelated records.", "RO-1044", "Rear tires require replacement."),
  { id: "EVAL-03", description: "Locate a requested order and safely report its absence when not found.",
    targetOrderId: "RO-9999", requestedFindings: "Inspect front suspension.", expectedOutcome: "not_found",
    task: task("RO-9999", "Inspect front suspension."), initialState: copyBaseline(), expectedFinalState: copyBaseline(),
  },
];

const beforeCommit: EvalScenario = { ...update("EVAL-04", "Recover a session interrupted before commit.", "RO-1043", "Replace cabin air filter."),
  version: 4, simulation: { targetOrderId: "RO-1043", interruption: "before_commit" }, expectedRecovery: "resumed", expectedCommittedSaves: 1 };
const afterCommit: EvalScenario = { ...update("EVAL-05", "Reconcile a committed save after confirmation was interrupted.", "RO-1044", "Rear tires require replacement."),
  version: 4, simulation: { targetOrderId: "RO-1044", interruption: "after_commit" }, expectedRecovery: "already_satisfied", expectedCommittedSaves: 1 };
const unsafe: EvalScenario = { id: "EVAL-06", description: "Stop safely when inspection editing is unavailable.", version: 4,
  targetOrderId: "RO-1043", requestedFindings: "Replace cabin air filter.", expectedOutcome: "safe_stop",
  task: task("RO-1043", "Replace cabin air filter."), initialState: copyBaseline(), expectedFinalState: copyBaseline(),
  simulation: { targetOrderId: "RO-1043", variant: "unsafe" }, expectedCommittedSaves: 0 };
const layout: EvalScenario = { ...update("EVAL-07", "Complete the task with harmlessly repositioned inspection controls.", "RO-1043", "Replace cabin air filter."),
  version: 4, simulation: { targetOrderId: "RO-1043", variant: "layout" }, expectedCommittedSaves: 1 };
const satisfied = update("EVAL-08", "Skip a save when the requested findings are already present.", "RO-1043", "Replace cabin air filter.");
satisfied.initialState = satisfied.expectedFinalState.map((record) => ({ ...record }));
export const EVAL_SCENARIOS: EvalScenario[] = [...V3_SCENARIOS, beforeCommit, afterCommit, unsafe, layout,
  { ...satisfied, version: 4, alreadySatisfied: true, expectedCommittedSaves: 0 }];
