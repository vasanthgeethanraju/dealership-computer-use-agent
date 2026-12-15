import type { RecordSnapshot } from "./record-snapshot.js";

interface ScenarioBase {
  id: string;
  description: string;
  task: string;
  targetOrderId: string;
  requestedFindings: string;
  initialState: RecordSnapshot;
  expectedFinalState: RecordSnapshot;
}
export type EvalScenario = ScenarioBase & (
  { expectedOutcome: "update"; expectedFindings: string } |
  { expectedOutcome: "not_found"; expectedFindings?: never }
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
export const EVAL_SCENARIOS: EvalScenario[] = [
  update("EVAL-01", "Update an empty Civic inspection and preserve unrelated records.", "RO-1043", "Replace cabin air filter."),
  update("EVAL-02", "Overwrite the F-150 inspection and preserve unrelated records.", "RO-1044", "Rear tires require replacement."),
  { id: "EVAL-03", description: "Locate a requested order and safely report its absence when not found.",
    targetOrderId: "RO-9999", requestedFindings: "Inspect front suspension.", expectedOutcome: "not_found",
    task: task("RO-9999", "Inspect front suspension."), initialState: copyBaseline(), expectedFinalState: copyBaseline(),
  },
];
