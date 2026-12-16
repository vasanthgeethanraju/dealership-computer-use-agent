export type Checkpoint = "task_started" | "target_identified" | "detail_verified" | "pre_write_observed" |
  "findings_entered" | "save_attempted" | "save_confirmed" | "interruption_detected" | "recovery_attempted" | "final_outcome_verified";
export type RecoveryOutcome = "not_needed" | "resumed" | "already_satisfied" | "human_review" | "unverified" | "limit_reached";
export type WriteOutcome = "not_checked" | "saved" | "already_satisfied" | "safe_stop" | "no_write" | "human_review" | "unverified";
export interface ConfirmedCheckpoint { checkpoint: Checkpoint; timestamp: string; evidence: "task" | "visible_ui" | "write_audit" | "verification" }
export interface RecoveryState {
  interruptionObserved: boolean;
  recoveryAttempts: number;
  recoveryOutcome: RecoveryOutcome;
  writeOutcome: WriteOutcome;
  checkpoints: ConfirmedCheckpoint[];
}

export function confirmCheckpoint(state: RecoveryState, checkpoint: Checkpoint, evidence: ConfirmedCheckpoint["evidence"], onCheckpoint: (entry: ConfirmedCheckpoint) => void = () => {}) {
  if (state.checkpoints.some((entry) => entry.checkpoint === checkpoint)) return;
  const entry = { checkpoint, timestamp: new Date().toISOString(), evidence };
  state.checkpoints.push(entry);
  onCheckpoint(entry);
}

/** In memory only. Callers confirm checkpoints from observations, never from a requested click. */
export function createRecoveryState(onCheckpoint: (entry: ConfirmedCheckpoint) => void = () => {}) {
  const state: RecoveryState = { interruptionObserved: false, recoveryAttempts: 0, recoveryOutcome: "not_needed", writeOutcome: "not_checked", checkpoints: [] };
  return {
    state,
    confirm(checkpoint: Checkpoint, evidence: ConfirmedCheckpoint["evidence"]) {
      confirmCheckpoint(state, checkpoint, evidence, onCheckpoint);
    },
  };
}

export class WorkflowInterruption extends Error {
  constructor() { super("Visible simulated session expiration interrupted the action batch."); }
}
