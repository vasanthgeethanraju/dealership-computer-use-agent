# Dealership Computer-Use Agent

A local prototype that uses screenshots, mouse clicks, and keyboard actions to update vehicle inspection records in a fictional dealership management system.

The goal is to explore UI-based dealership integration while measuring task completion and data integrity. The model chooses actions; independent checks verify the saved result, persistence after refresh, and preservation of unrelated records.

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

Evaluation fixtures seed a known baseline before agent execution. Verification checks the model’s final page before navigating across records. Fixture setup and verification use deterministic locators; those locators and expected snapshots are never supplied to the model. The live agent uses screenshots and native computer actions for its UI work.

## Quick start

Requirements: Node.js 20+, npm, and Playwright’s Chromium.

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

Live agent/evaluation commands incur OpenAI API usage charges. Each agent run defaults to at most **12 requests, 60 actions, and 180 seconds**; the evaluation suite caps requests at **36**. Automatic retries are disabled. Each scenario gets its own isolated browser context and verified fixture; passing requires complete before/after snapshots. Human-review requests, unsafe sessions, authentication/quota errors, and unknown request accounting stop the suite.

Generated reports appear under `reports/evaluations/<timestamp>-<unique-suffix>/` as `results.json` and `summary.md`. Reports and screenshots are ignored by Git. Unperformed checks are `not_checked`; unavailable metrics are `null`. Model completion alone does not establish task success.

## Verified results

The latest complete live suite ran on **December 15, 2026**, using **gpt-6.2-sol**. See the [sanitized evaluation summary](docs/evaluations/v3-live-smoke-summary.md) and [detailed JSON](docs/evaluations/v3-live-smoke-results.json), including scenario outcomes, record snapshots, and phase timings.

| Measure | Verified result |
| --- | --- |
| Automated tests — separate API-free suite | 192 passed |
| Live evaluation scenarios | 3/3 passed |
| Unexpected final record changes | 0 |
| Average agent execution | 11.893 seconds, n=3 |
| API requests / computer actions | 12 / 15 |
| Input / output tokens | 61,707 / 453 |

The live scenarios update an empty RO-1043 inspection, overwrite an existing RO-1044 inspection, and safely report nonexistent RO-9999 without changing records. Agent execution time excludes fixture setup, independent verification, and cleanup. All 12 API responses reported token usage.

**These are results from a small three-scenario smoke evaluation in a fictional local environment, not a comprehensive benchmark or evidence of production readiness or general model accuracy.**

## Automated testing

```bash
npm run typecheck
npm run build
npm test
```

The **192 passing tests** include mocked API/action checks and real headless Chromium tests for navigation, persistence, snapshot completeness, incorrect outcomes, unrelated changes, budgets, cleanup, and report sanitization. Tests make no paid API calls. UI tests start or reuse the local mock server and stop only a server they started.

The shared example preserves one actual live run. Tests with mocked responses or staged UI outcomes verify the harness and are not live model evaluation results. Only the reviewed example is published; raw generated reports and screenshots remain excluded.

## Current limitations

- Four fixed fictional repair orders and one local origin; no connection to an external dealership system.
- Persistence is simulated with browser localStorage, not a database.
- Browser safeguards are not a complete OS-level sandbox.
- Final-state comparisons cannot detect temporary writes subsequently reverted; they are not an audit log.
- Negative checks require an explicit English not-found report and matching final visible no-results evidence.
- Restricted keys/modifiers and one computer call per response; interrupted workflows stop without recovery or retries.

## Roadmap

| Version | Status | Scope |
| --- | --- | --- |
| V1 | Complete — `v0.1.0` | Native computer-use loop, validated actions, browser isolation, and independent saved-record verification. |
| V2 | Complete — `v0.2.0` | Multiple repair orders, search/detail navigation, per-record persistence, and configurable tasks. |
| V3 | Complete — `v0.3.0` | Fixture-based evaluations, cross-record integrity checks, a negative scenario, execution metrics, and reports. |
| V4 | Planned | Interrupted-workflow recovery, idempotent updates, and explicitly bounded retry policies. |
| V5 | Proposed | Authorized external DMS staging integration and broader workflow evaluation. |

V4 and V5 describe future work. The current implementation ends at V3.
