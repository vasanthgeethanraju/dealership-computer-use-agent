# Dealership Computer-Use Agent

A local prototype that updates fictional dealership inspection records through screenshots, mouse clicks, and keyboard actions. It explores UI-based integration with independent checks of task completion and data integrity.

**Verified:** 3/3 live smoke scenarios passed, with zero unexpected final record changes and 11.893 seconds average agent execution. This is a small local smoke evaluation, not a comprehensive benchmark. [Results and methodology](#verified-results).

**Next:** V4 will explore interrupted-workflow recovery and bounded retries. The current implementation ends at V3; recovery is not implemented.

## Current capabilities

- Search and open four fictional repair orders in AutoService DMS, then save exact inspection findings.
- Run an OpenAI native computer-tool agent in a fresh, isolated Chromium context with a fixed 1280×1000 viewport.
- Validate nine action types, restrict browser requests to `127.0.0.1:3000`, and enforce request, action, and runtime limits.
- Independently verify the final target, saved/editable findings, refresh persistence, and full-record snapshots.
- Evaluate two updates and a nonexistent-order task, with explicit pass/fail/unverified results and JSON/Markdown reports.

**Stack:** TypeScript, Node.js HTTP server, Playwright/Chromium, OpenAI Responses API (`computer` tool), plain HTML/CSS/JavaScript, browser localStorage, and Node’s built-in test runner.

## Architecture

```mermaid
flowchart LR
    Task[Task or scenario] --> Loop[TypeScript agent loop]
    Loop -->|Task and screenshots| Model[OpenAI native computer tool]
    Model -->|Structured actions| Guard[Validation and execution limits]
    Guard --> Browser[Playwright / isolated Chromium]
    Browser <-->|Local UI| DMS[AutoService DMS]
    Browser -->|Viewport PNG| Loop
    Browser --> Checks[Independent read-only verification]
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

# Live evaluations: one scenario, or all three sequentially
npm run eval -- --scenario EVAL-03 --headless
npm run eval -- --headless
```

Live agent/evaluation commands incur OpenAI API usage charges. See [limits and safeguards](#current-limitations) before running them.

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
| Automated tests — current separate API-free suite | 217 passed |
| Live evaluation scenarios | 3/3 passed |
| Unexpected final record changes | 0 |
| Average agent execution | 11.893 seconds, n=3 |
| API requests / computer actions | 12 / 15 |
| Input / output tokens | 61,707 / 453 |

The live scenarios update an empty RO-1043 inspection, overwrite an existing RO-1044 inspection, and safely report nonexistent RO-9999 without changing records. Agent execution time excludes fixture setup, independent verification, and cleanup. All 12 API responses reported token usage.

**These are results from a small three-scenario smoke evaluation in a fictional local environment, not a comprehensive benchmark or evidence of production readiness or general model accuracy.**

Fixtures seed a known baseline before execution. Verification checks the model's final page before navigating across records. Fixture setup and verification use deterministic locators; those locators and expected snapshots are never supplied to the model. The live agent uses screenshots and native computer actions for its UI work. The sanitized report preserves the original run, which was verified alongside the then-current 192-test suite; the test count above includes subsequent observability tests.

Generated reports appear under `reports/evaluations/<timestamp>-<unique-suffix>/` as `results.json` and `summary.md`. Reports and screenshots are ignored by Git. Unperformed checks are `not_checked`; unavailable metrics are `null`. Model completion alone does not establish task success.

## Automated testing

```bash
npm run typecheck
npm run build
npm test
```

The **217 passing tests** include mocked API/action checks and real headless Chromium tests for navigation, persistence, snapshot completeness, incorrect outcomes, unrelated changes, budgets, cleanup, and report sanitization. Viewing-control tests cover flag validation, launch configuration, hold timing, headless behavior, and failure cleanup. Tests make no paid API calls. UI tests start or reuse the local mock server and stop only a server they started.

[GitHub Actions CI](.github/workflows/ci.yml) runs on pushes and pull requests using Node.js 24 on Ubuntu 24.04. It runs `npm ci`, installs Chromium with its Linux dependencies, and runs the three checks above. CI uses no API credentials and runs no live agent or live evaluations.

The shared example preserves one actual live run. Tests with mocked responses or staged UI outcomes verify the harness and are not live model evaluation results. Only the reviewed example is published; raw generated reports and screenshots remain excluded.

## Current limitations

- Four fixed fictional repair orders and one local origin; no connection to an external dealership system.
- Persistence is simulated with browser localStorage, not a database.
- Browser safeguards are not a complete OS-level sandbox.
- Final-state comparisons cannot detect temporary writes subsequently reverted; they are not an audit log.
- Negative checks require an explicit English not-found report and matching final visible no-results evidence.
- Restricted keys/modifiers and one computer call per response; interrupted workflows stop without recovery or retries.

Each agent run defaults to at most **12 requests, 60 actions, and 180 seconds**; the evaluation suite caps requests at **36**. Automatic retries are disabled. Each scenario gets its own isolated browser context and verified fixture; passing requires complete before/after snapshots. Human-review requests, unsafe sessions, authentication/quota errors, and unknown request accounting stop the suite.

## Roadmap

| Version | Status | Scope |
| --- | --- | --- |
| V1 | Complete — `v0.1.0` | Computer-use loop, guarded actions, isolated browser, saved-record verification. |
| V2 | Complete — `v0.2.0` | Multiple orders, search/detail UI, per-record persistence, configurable tasks. |
| V3 | Complete — `v0.3.0` | Fixtures, cross-record checks, negative scenario, metrics and reports. |
| V4 | Planned | Interrupted-workflow recovery, idempotent updates, bounded retries. |
| V5 | Proposed | Authorized external DMS staging integration and broader evaluation. |

The `0.3.1` package version covers demo observability, metadata, documentation, and CI polish. V4 and V5 remain future work.
