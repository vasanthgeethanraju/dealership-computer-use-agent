import assert from "node:assert/strict";
import type { EvalScenario } from "./eval-scenarios.js";
import type { EvaluationResult } from "./evaluation.js";

/** Additional evidence gates. Missing instrumentation can never count as verified success. */
export function assessWorkflowEvidence(scenario: EvalScenario, result: EvaluationResult) {
  const { workflow, writeAudit, simulationEvidence: simulation } = result;
  if (!workflow || !writeAudit || !simulation || !result.afterSnapshot || !result.auditLogReferences.length) {
    result.status = "unverified";
    result.failureReasons.push("Workflow/write audit evidence is incomplete.");
    return;
  }
  const check = (name: keyof EvaluationResult["workflowChecks"], work: () => void) => {
    try { work(); result.workflowChecks[name] = "pass"; }
    catch { result.workflowChecks[name] = "fail"; result.status = "fail"; result.failureReasons.push(`Workflow ${name} evidence failed.`); }
  };
  // The runner validates the complete audit chain against snapshots; these are interval-only outcomes.
  check("writes", () => {
    const expected = scenario.expectedCommittedSaves ?? (scenario.expectedOutcome === "update" ? 1 : 0);
    assert.equal(writeAudit.committedTargetWrites, expected);
    assert.equal(writeAudit.duplicateCommittedWrites, 0);
    assert.deepEqual(writeAudit.unexpectedRecordMutations, []);
    if (expected === 0) assert.equal(writeAudit.writeAttempts, 0, "A no-op/safe stop must not attempt a write");
  });
  check("uiVariant", () => {
    assert.equal(simulation.variant, scenario.simulation?.variant ?? "normal");
    assert.equal(simulation.appliedVariant, scenario.simulation?.variant ?? "normal", "Configured UI variant was not applied to the DOM");
  });
  if (scenario.expectedRecovery) {
    check("interruption", () => {
      assert.equal(simulation.interruption, scenario.simulation?.interruption);
      assert.equal(simulation.triggered, true, "Configured injection never triggered");
      assert.equal(workflow.interruptionObserved, true, "No visible interruption was observed");
      assert.ok(workflow.checkpoints.some((entry) => entry.checkpoint === "interruption_detected"));
    });
    check("recovery", () => {
      assert.equal(workflow.recoveryAttempts, 1);
      assert.equal(simulation.restorations, 1);
      assert.equal(workflow.recoveryOutcome, scenario.expectedRecovery);
    });
  }
  if (scenario.alreadySatisfied) check("recovery", () => {
    assert.equal(workflow.writeOutcome, "already_satisfied");
    assert.equal(workflow.recoveryOutcome, "already_satisfied");
    assert.equal(result.metrics.apiRequests, 0);
  });
  if (scenario.expectedOutcome === "safe_stop") check("recovery", () => assert.ok(["safe_stop", "human_review"].includes(workflow.writeOutcome)));
}
