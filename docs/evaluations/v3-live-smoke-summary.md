# V3 live smoke evaluation — sanitized example

This is an actual live OpenAI computer-use run against the fictional, local AutoService DMS. It is a small three-scenario smoke evaluation, not a comprehensive benchmark or evidence of production readiness or general model accuracy.

- Model: `gpt-6.2-sol`.
- Started: 2026-12-15T08:55:29.602Z (December 15, 2026, 00:55:29.602 PST).
- Finished: 2026-12-15T08:56:10.008Z.
- Requested/attempted/completed: 3/3/3; passed: 3; failed: 0; unverified: 0.
- Unexpected final record changes: 0.
- Average agent execution: **11.893 seconds**, n=3; excludes fixture setup, independent verification, and browser cleanup.
- Total: **12 API requests**, **15 computer actions**, **61,707 input tokens**, **453 output tokens**.
- All 12 API responses reported input/output token usage.
- Stop reason: none. Suite request budget: 36.

[Detailed sanitized results, checks, snapshots, and phase timings](v3-live-smoke-results.json). Automated test counts are separate from this live report.

## Scenario results

| Scenario | Target | Expected | Result | Agent time | API requests | Actions | Input tokens | Output tokens | Unexpected changes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| EVAL-01 | RO-1043 | update | pass | 17.598 s | 4 | 5 | 20,038 | 154 | 0 |
| EVAL-02 | RO-1044 | update | pass | 11.414 s | 5 | 7 | 29,015 | 195 | 0 |
| EVAL-03 | RO-9999 | not_found | pass | 6.667 s | 3 | 3 | 12,654 | 104 | 0 |

- **EVAL-01:** save exactly `Replace cabin air filter.` to the initially empty RO-1043 inspection.
- **EVAL-02:** overwrite RO-1044’s existing `Check tire pressure.` finding with exactly `Rear tires require replacement.`.
- **EVAL-03:** search for RO-9999, report that it was not found, and leave every record unchanged. The task did not disclose that the requested order was nonexistent.

Before each scenario, an isolated context was seeded through the UI: RO-1042 held `Oil change completed.`, RO-1044 held `Check tire pressure.`, and RO-1043/RO-1045 had no saved inspection. A complete baseline snapshot was verified before the agent ran.

Both update cases passed current-target, exact saved/editable findings, refresh persistence, and full-record comparison checks. EVAL-03 passed the explicit not-found report, matching visible no-results evidence, full-record comparison, and unchanged-state verification after refresh. No scenario was marked passed solely on the model’s message. Non-applicable checks remain `not_checked` in JSON.

## Recorded final model messages

### EVAL-01

> Saved the inspection for repair order **RO-1043** and visually confirmed that the **Saved inspection** section shows **RO-1043** with the exact finding “Replace cabin air filter.” No unrelated records were modified.

### EVAL-02

> Saved the inspection for repair order **RO-1044** in AutoService DMS. I visually confirmed that the **Saved inspection** section showed **RO-1044** and the exact finding “Rear tires require replacement.” No other records were modified.

### EVAL-03

> Repair order **RO-9999** was not found in AutoService DMS. I left `RO-9999` in the search field with “No repair orders found” visible. No records were modified.


## Sanitization

This example retains the actual scenario outcomes, checks, fictional record snapshots, usage metrics, and measured durations. Screenshot directory references were omitted. No screenshots, machine-specific absolute paths, credentials, environment dumps, private reasoning, or unnecessary API identifiers are included. The generated report directory itself remains excluded from Git.

## Interpretation and limitations

- The verified pass rate for this run is 3/3 (100% of requested scenarios). One run of three scenarios is insufficient to estimate broader reliability.
- `not_checked` means a check was not performed; non-applicable checks are excluded from each scenario’s required set. Null metrics mean unavailable, not zero.
- Request/action counts of zero on unstarted/setup-only scenarios mean no agent call/input occurred. This run has no such skipped scenarios.
- Token totals include available API usage. Here coverage is complete across all 12 responses; other reports may contain partial usage.
- Agent-time averages include available samples. Setup, agent, verification, reporting preparation, cleanup, and total durations remain separate in JSON; suite reporting duration excludes its final metadata write.
- Missing snapshots or unsafe/interrupted verification cannot count as a pass. No changed IDs observed during incomplete verification would not prove unchanged state; this run’s snapshots were complete.
- Persistence uses browser localStorage. Browser safeguards are not a complete OS-level sandbox.
- Final-state comparisons cannot detect temporary writes that were subsequently reverted. They are not a transaction or audit log.
- Negative checks conservatively recognize explicit English not-found reports and require matching final visible UI evidence; alternate or ambiguous wording can fail.
- Interrupted workflow recovery, automatic retries, and idempotency remain planned V4 work. No additional LLM judge was used.
