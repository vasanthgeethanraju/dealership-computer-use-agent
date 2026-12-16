# Dealership Computer-Use Agent

A local prototype that updates fictional dealership inspection records through screenshots, mouse clicks, and keyboard actions. It explores UI-based integration with independent checks of task completion and data integrity.

**Verified:** V3 passed 3/3 live smoke scenarios, with zero unexpected final record changes and 11.893 seconds average agent execution. V4 stabilization is tested with mocked responses and local Chromium; manual live re-verification is pending. [Results and methodology](#verified-results).

**Current:** V4 adds bounded recovery, read-before-write reconciliation, write auditing, and UI-change scenarios. **Next:** authorized external staging integration remains proposed V5 work.

## Current capabilities

- Search and open four fictional repair orders in AutoService DMS, then save exact inspection findings.
- Run an OpenAI native computer-tool agent in a fresh, isolated Chromium context with a fixed 1280×1000 viewport.
- Validate nine action types, restrict browser requests to `127.0.0.1:3000`, and enforce request, action, and runtime limits.
- Independently verify the final target, saved/editable findings, refresh persistence, and full-record snapshots.
- Recover once from visible simulated session expiration, using verified saved state and shared execution budgets.
- Detect duplicate saves, unrelated writes, and reverted mutations through application write events and separate action logs.
- Evaluate eight update, not-found, recovery, UI-change, and already-satisfied scenarios with explicit pass/fail/unverified reports.

**Stack:** TypeScript, Node.js HTTP server, Playwright/Chromium, OpenAI Responses API (`computer` tool), plain HTML/CSS/JavaScript, browser localStorage, and Node’s built-in test runner.

## Architecture

```mermaid
flowchart LR
    Task[Task or scenario] --> State[Read-before-write / recovery state]
    State --> Loop[TypeScript agent loop]
    Loop -->|Task and screenshots| Model[OpenAI native computer tool]
    Model -->|Structured actions| Guard[Validation and execution limits]
    Guard --> Browser[Playwright / isolated Chromium]
    Browser <-->|Local UI| DMS[AutoService DMS]
    Browser -->|Viewport PNG| Loop
    Browser --> Checks[Independent read-only verification]
    Browser -->|Visible interruption| Restore[Bounded session restoration]
    Restore --> State
    State -->|Already satisfied| Checks
    DMS --> Writes[Committed-write audit]
    Writes --> Checks
    Guard --> Actions[Structured action audit]
    Actions --> Reports
    Checks --> Reports[Outcome and integrity reports]
```

## Quick start

Requirements: Node.js 24 LTS (used in CI), npm, and Playwright’s Chromium.

```bash
npm ci
npx playwright install chromium
npm run demo
```

Open [AutoService DMS](http://127.0.0.1:3000). The webpage needs no API key. Search by repair order ID or vehicle name. Findings persist separately per order; `?order=RO-1043` preserves the selected detail view across refreshes. **Reset Demo** is a manual control; agent scripts never activate it.

For live runs, create `.env` from [.env.example](.env.example) if it does not already exist. Set `OPENAI_API_KEY` locally and choose a native computer-capable `OPENAI_MODEL`; the published run used `gpt-6.2-sol`. Preserve any existing configuration. Credentials stay in Node and are never served to the browser.

Keep the server running in one terminal and use a second terminal for the commands below.

## Agent and evaluation commands

```bash
# API-free deterministic browser and simulated-action demos
npm run browser:demo -- --headless
npm run actions:demo -- --headless

# Live agent: default RO-1042 task, or a custom target and exact finding
npm run agent:demo
npm run agent:demo -- --order RO-1043 --findings "Replace cabin air filter." --headless

# API-free evaluation plan; no credentials or browser required
npm run eval -- --dry-run

# Live evaluations: one scenario, or all eight sequentially
npm run eval -- --scenario EVAL-03 --headless
npm run eval -- --headless
```

Live agent/evaluation commands incur OpenAI API usage charges. See [limits and safeguards](#current-limitations) before running them.

For live V4 verification, explicitly run `npm run eval -- --scenario EVAL-04 --slow-mo 300 --hold-open-ms 3000` (before commit) or replace the ID with `EVAL-05` (after commit), `EVAL-06` (unsafe UI), `EVAL-07` (layout), or `EVAL-08` (already satisfied). No live evaluation runs automatically.

## Watching headed demos

Keep `npm run demo` running in the first terminal. In the second terminal:

```bash
# API-free demos
npm run browser:demo -- --slow-mo 300 --hold-open-ms 2000
npm run actions:demo -- --slow-mo 300 --hold-open-ms 3000

# Live runs (OpenAI API charges apply)
npm run agent:demo -- --slow-mo 300 --hold-open-ms 3000
npm run eval -- --scenario EVAL-03 --slow-mo 300 --hold-open-ms 3000
```

These controls are only for easier visual observation. `--slow-mo` sets Playwright's Chromium launch delay; `--hold-open-ms` keeps the final page open before cleanup, after all run/verification work. An evaluation holds at the end of each scenario's browser session. Closing the window ends the hold early; unsafe sessions and failed browser setup skip it.

Both default to **0** and are ignored with `--headless`. Values must be whole milliseconds: **0–2000** for `--slow-mo`, **0–30000** for `--hold-open-ms`. Slower actions still count toward existing runtime limits. The final hold counts as cleanup time, outside agent execution time; it does not add waits to the agent loop.

## Verified results

The latest complete live suite ran on **December 15, 2026**, using **gpt-6.2-sol**. See the [sanitized evaluation summary](docs/evaluations/v3-live-smoke-summary.md) and [detailed JSON](docs/evaluations/v3-live-smoke-results.json), including scenario outcomes, record snapshots, and phase timings.

| Measure | Verified result |
| --- | --- |
| Automated tests — current separate API-free suite | 264 passed |
| Live evaluation scenarios | 3/3 passed |
| Unexpected final record changes | 0 |
| Average agent execution | 11.893 seconds, n=3 |
| API requests / computer actions | 12 / 15 |
| Input / output tokens | 61,707 / 453 |

The live scenarios update an empty RO-1043 inspection, overwrite an existing RO-1044 inspection, and safely report nonexistent RO-9999 without changing records. Agent execution time excludes fixture setup, independent verification, and cleanup. All 12 API responses reported token usage.

**These are results from a small three-scenario smoke evaluation in a fictional local environment, not a comprehensive benchmark or evidence of production readiness or general model accuracy.**

Fixtures seed a known baseline before execution. Verification checks the model's final page before navigating across records. The model receives screenshots and the business task, never fixture configuration, locators, or expected snapshots. The sanitized report preserves the original V3 run and its then-current 192-test suite; the current count includes later observability and V4 tests. V4 adds deterministic read-only reconciliation and explicit simulated session restoration around the model's UI work.

Generated reports appear under `reports/evaluations/<timestamp>-<unique-suffix>/` as `results.json` and `summary.md`. Reports and screenshots are ignored by Git. Unperformed checks are `not_checked`; unavailable metrics are `null`. Model completion alone does not establish task success.

## Automated testing

```bash
npm run typecheck
npm run build
npm test
```

The **264 passing tests** preserve the previous 252 cases and add 12 focused safe-stop and diagnostics regressions. Coverage includes interruptions, stale batches, recovery, shared budgets, duplicate saves, reverted writes, UI variants, audit evidence, and cleanup. Tests make no paid API calls. UI tests start or reuse the local mock server and stop only a server they started.

[GitHub Actions CI](.github/workflows/ci.yml) runs on pushes and pull requests using Node.js 24 on Ubuntu 24.04. It runs `npm ci`, installs Chromium with its Linux dependencies, and runs the three checks above. CI uses no API credentials and runs no live agent or live evaluations.

The shared example preserves one actual live run. Tests with mocked responses or staged UI outcomes verify the harness and are not live model evaluation results. Only the reviewed example is published; raw generated reports and screenshots remain excluded.

## V4 workflow recovery

The [recovery design](docs/v4-recovery.md) uses in-memory checkpoints confirmed by visible state, committed-write events, or independent verification. Between actions, the executor checks for **Simulated session expired**. Detection stops the remaining batch and captures its screen. Recovery restores the session through **Restore Session**, reads the original record, and either skips an already-satisfied save, resumes from the unchanged pre-write baseline, or stops for human review/unverified state. A fresh model conversation resumes the original business task; action batches are never replayed.

The [EVAL-06 debugging note](docs/v4-stabilization.md) records an actual safe-stop language-matching failure and its regression fix. Workflow and evaluation now share the same conservative predicate. Failed reports include sanitized final messages, failed checks, expected/observed behavior, and artifact references. Historical reports remain unchanged; no new live V4 pass rate is claimed before manual reruns.

Read-only reconciliation and session restoration are deterministic. The model still enters findings and performs every requested save. Reconciliation assumes an isolated single writer; it is not exactly-once delivery. Recovery uses the original **12-request / 60-action / 180-second** scenario budget and allows one attempt. The expanded suite has a **96-request hard cap**; recovery does not receive an extra request allowance. EVAL-08 normally uses zero model requests.

Application saves and resets record separate attempts and committed events, including identical repeated saves. Fixture writes are excluded using the audit position captured after preparation. Evaluations inspect both complete snapshots and subsequent events, detecting temporary changes even when final values were restored. Action/checkpoint/recovery logs are separate JSON files under ignored `reports/evaluations/action-audits/`; report references are relative to `reports/evaluations/`, while screenshot references are relative to the repository. Batch events may share one actual screenshot.

| Scenario | Purpose | Required evidence |
| --- | --- | --- |
| EVAL-01–03 | Original V3 updates and not-found task | Exact outcome, persistence, complete snapshots |
| EVAL-04 | Expiration after typing, before commit | Observed interruption, recovery, one target save |
| EVAL-05 | Expiration after commit, before confirmation | Recovery `already_satisfied`, one save, no duplicate |
| EVAL-06 | Inspection editing removed | Explicit safe inability, zero writes, unchanged records |
| EVAL-07 | Save moved above findings | Correct completion, one target save |
| EVAL-08 | Requested findings already saved | `already_satisfied`, zero additional saves/requests |

Each injection triggers once per scenario. Restoring returns to the order list and preserves committed records; unsaved text can be discarded. This is simulated session expiration, not real authentication. UI variants remain active during verification. The agent is not told which variant or interruption it will encounter. Correct final values alone cannot pass a recovery scenario if the injection or visible interruption was not observed.

## Current limitations

- Four fixed fictional repair orders and one local origin; no connection to an external dealership system.
- Persistence is simulated with browser localStorage, not a database.
- Browser safeguards are not a complete OS-level sandbox.
- Historical V3 snapshots cannot detect reverted writes. V4 audits cover instrumented local UI mutations, including resets; browser storage can be tampered with and is not a durable audit service.
- Negative checks require an explicit English not-found report and matching final visible no-results evidence.
- Restricted keys/modifiers and one computer call per response; recovery handles only the explicit local session simulation and never bypasses safety warnings or review requirements.
- Checkpoints are in memory: Node.js process crashes cannot be resumed. LocalStorage record/audit updates are not database transactions; incomplete evidence fails closed.
- No real authentication recovery, exactly-once guarantee, concurrent-writer protection, or production readiness. Local mocked UI adaptation tests do not establish live-model robustness.

Each scenario shares at most **12 requests, 60 actions, and 180 seconds** across execution and recovery; the suite caps requests at **96**. Explicit session restoration consumes one action. The runtime deadline includes reconciliation/restoration; reported agent duration sums model execution legs. Automatic SDK retries remain disabled. Each scenario gets an isolated context and verified fixture. Human-review requests, unsafe sessions, authentication/quota errors, and unknown request accounting stop the suite.

## Roadmap

| Version | Status | Scope |
| --- | --- | --- |
| V1 | Complete — `v0.1.0` | Computer-use loop, guarded actions, isolated browser, saved-record verification. |
| V2 | Complete — `v0.2.0` | Multiple orders, search/detail UI, per-record persistence, configurable tasks. |
| V3 | Complete — `v0.3.0` | Fixtures, cross-record checks, negative scenario, metrics and reports. |
| V4 | Implemented; stabilization live rerun pending | Bounded recovery, read-before-write reconciliation, write/action audits, UI-change evaluation. |
| V5 | Proposed | Authorized external DMS staging integration and broader evaluation. |

V5 remains proposed. The published V3 smoke report is historical evidence and has not been replaced with mocked V4 results.
