# Dealership Computer-Use Agent

This learning project uses OpenAI's Responses API and Playwright to interact with a mock dealership management system through browser screenshots and computer actions.

V1 provides the screenshot-based native computer-use loop. V2 adds a searchable list of four fictional repair orders, per-order inspection persistence, and configurable tasks. V3 adds isolated evaluation fixtures, cross-record integrity checks, a bounded sequential suite, and sanitized reports. V1/V2 have successful live runs; V3 paid evaluations must be run manually after reviewing the implementation.

## Step 1: Local setup

Requirements: Node.js 20+ and npm.

```bash
npm install
cp .env.example .env
npm run dev
```

Step 1 provides project scaffolding. Step 2 adds the local mock website below. Step 3 adds a deterministic Playwright browser demo. Step 4 adds a validated computer-action handler with simulated actions. Step 5 connects that handler to the native OpenAI computer tool with screenshot feedback and independent verification.

Useful commands:

```bash
npm run typecheck
npm run build
npm start
```

## Step 2: Mock dealership webpage

Start the demo server:

```bash
npm run demo
```

Open http://127.0.0.1:3000 in your browser. AutoService DMS starts at the **Repair orders** list. Search by repair order ID or vehicle name, then click an **Open RO-…** button. The original **RO-1042 / 2022 Toyota Camry** remains available alongside three additional fictional orders. No environment variables or API credentials are needed for the webpage.

Enter Inspection Findings and click **Save Inspection**. Empty or whitespace-only findings show a validation error. A successful save displays a success message and the repair order ID and findings in a separate read-only section.

The page stores each JSON record (`repairOrderId` and exact `findings`) independently under `autoservice-dms:inspection:<order ID>` in this browser's localStorage. A detail URL such as `http://127.0.0.1:3000/?order=RO-1043` preserves the selected order on refresh. Reopening or refreshing restores its editable findings and saved section. **Reset Demo** clears the four demo inspection records and returns to the list; it preserves unrelated storage. Storage belongs to this browser and origin, so use the same URL when testing persistence. Fresh isolated contexts start with all findings empty.

The built-in Node.js HTTP server binds only to `127.0.0.1:3000`. It serves `/`, `/index.html`, `/styles.css`, and `/app.js` with their content types, returns 404 for unknown paths, and accepts GET and HEAD for known files. It never serves arbitrary filesystem paths. The `public/` directory resolves relative to the server module, so development and compiled builds use the same files without copying them into `dist/`.

To run the compiled demo, stop the development server with Ctrl+C, then run:

```bash
npm run build
node dist/server.js
```

`npm start` still runs the original scaffolding entry point. Stop either demo server with Ctrl+C.

Manual browser checks:

1. Open the page and confirm all four orders, their vehicles, mileages, and statuses.
2. Search for `ro-1043` and `hOnDa CiViC`; each should show RO-1043. Search for `spaceship` and confirm “No repair orders found”. Clear the search.
3. Open RO-1042 and confirm the vehicle, blank textarea, and empty saved section in a fresh browser context.
4. Click Save Inspection with empty and whitespace-only findings; confirm an error appears without saving.
5. Enter fictional findings such as “Front tires show uneven wear.” and save; confirm the success message and read-only record.
6. Refresh; confirm the same repair order and findings remain. Edit and save again; confirm the record updates.
7. Return to the list, open RO-1043, and save different findings. Reopen both orders and confirm their records remain independent.
8. Click Reset Demo; confirm the list returns. Reopen the orders and refresh a detail view to confirm findings remain empty.

HTTP checks (with either demo server running):

```bash
curl -i http://127.0.0.1:3000/
curl -i http://127.0.0.1:3000/styles.css
curl -i http://127.0.0.1:3000/app.js
curl -i http://127.0.0.1:3000/missing
```

The first three should return 200 with HTML, CSS, and JavaScript content types; `/missing` should return 404. Repeat after starting the compiled server to check its public files too.

## Step 3: Playwright browser demo

Chromium must already be installed for the existing Playwright dependency. No API key is needed.

In terminal 1, start the mock dealership server and leave it running:

```bash
npm run demo
```

In terminal 2, launch the browser demo:

```bash
npm run browser:demo
```

The default is headed mode, which opens a Chromium window and closes it when verification finishes. For an environment without a display, run:

```bash
npm run browser:demo -- --headless
```

`src/browser.ts` launches Chromium with a fresh, isolated context, a 1280x1000 viewport, and device scale factor 1, then navigates to http://127.0.0.1:3000. A context has its own cookies and browser storage; it does not use your personal Chrome profile. Data survives refreshes within the context but is discarded when the context closes. Each demo run starts empty.

The reusable `captureScreenshot(page, filename?)` function returns a PNG Buffer. When a filename is supplied, it also saves the PNG in the project's `screenshots/` directory, creating that directory if needed. Screenshots capture only the viewport. The directory resolves relative to the module for both source and compiled builds and remains excluded from Git.

The demo verifies the title and repair order list, captures `screenshots/before.png`, opens **RO-1042** through an accessible button locator, enters **Front brake pads need replacement.** using the textarea's accessible label, and clicks **Save Inspection** using its role and name. It checks the success message and verifies that the current detail view and saved section contain exactly **RO-1042** and the expected findings, then captures `screenshots/after.png`. Finally, it refreshes the detail view, verifies the saved section and restored textarea, and captures `screenshots/after-refresh.png`.

These locator-based interactions provide deterministic verification of the browser setup. The separate Step 5 agent uses screenshots to let the model choose mouse and keyboard actions. This browser demo never reads or writes localStorage directly.

Actions and screenshot capture have a 10-second timeout; browser launch and navigation have a 15-second timeout. The demo uses condition-based waits rather than fixed delays. Failures print an error and exit with a non-zero code. If the local server is unavailable, the error explains how to start it. The browser context and browser close in a `finally` block; launch setup failures also clean up any opened browser.

To check TypeScript and run the compiled demo (with terminal 1 still serving the page):

```bash
npm run typecheck
npm run build
node dist/browser-demo.js --headless
```

Stop the server in terminal 1 with Ctrl+C when finished.

## Step 4: Computer-use action handler

Keep `npm run demo` running in terminal 1. In terminal 2, run:

```bash
npm run actions:demo
# Or without a visible Chromium window:
npm run actions:demo -- --headless
```

The demo prints **simulated model actions** in the native `computer_call.actions[]` shape. These scripted actions verify the executor independently of OpenAI; this is not an autonomous AI agent. No API client is created and no API key is needed. The demo captures the list, measures the visible **Open RO-1042** button, and opens it through a simulated coordinate click. It then measures the inspection controls and uses mouse clicks and text insertion to save the findings. Locators only measure controls and verify results. It checks the exact saved ID/findings and persistence after refreshing, then closes the isolated context and browser in `finally`.

Screenshot files (excluded from Git):

- `screenshots/actions-before.png`
- `screenshots/actions-after.png`
- `screenshots/actions-after-refresh.png`

The native format was checked against the official [computer use guide](https://developers.openai.com/api/docs/guides/tools-computer-use) and [integration recipes](https://developers.openai.com/api/docs/guides/tools-computer-use-integration). Step 4 originally used OpenAI SDK 4.104.0, whose types omitted native batches and mouse modifiers. Step 5 updates only the OpenAI direct dependency to stable **7.74.1**, with matching lockfile changes. The local action union and runtime validation remain the adapter's supported subset. There is no legacy preview-tool integration.

| Action | Fields besides `type` | Execution |
| --- | --- | --- |
| `click` | `x`, `y`, `button`, optional `keys` | Mouse click; `wheel` maps to `middle`. |
| `double_click` | `x`, `y`, optional `keys` | Mouse double-click. |
| `type` | `text` | Keyboard `insertText`; does not interpret text as shortcuts. |
| `keypress` | `keys` | One normalized keyboard chord. |
| `scroll` | `x`, `y`, `scroll_x`, `scroll_y`, optional `keys` | Move pointer, then wheel. |
| `move` | `x`, `y`, optional `keys` | Move pointer. |
| `drag` | `path` of `{ x, y }` points, optional `keys` | Move to start, press, follow path, release. |
| `wait` | None | Fixed 500 ms pause. |
| `screenshot` | None | Observe without changing the UI; shared capture at batch completion. |

`executeAction(page, action)` and `executeActions(page, actions)` accept untrusted input and return a screenshot PNG Buffer after successful execution. They validate and copy the entire batch before any input operation, reject unknown types and fields, execute actions sequentially, and stop on the first failure. A failed batch can already have changed the UI; it is never automatically replayed. Callers must await each batch before submitting another batch to the same page.

Validation limits:

- At most 20 actions per batch.
- Finite coordinates inside the current viewport: `0 <= x < 1280`, `0 <= y < 1000` with the default browser setup.
- At most 10,000 UTF-16 code units per text action.
- At most 2,000 pixels of scroll per axis, in either direction.
- Drag paths with 2–100 valid coordinate objects.
- Nonempty keypress arrays; supported key names only, without duplicate keys.
- Wait actions always use 500 ms and accept no duration override (at most 10 seconds of explicit waits per batch).

Mouse actions accept no modifiers or **Shift** only (`keys: ["SHIFT"]`); `null` or omitted mouse keys mean no modifiers. Other mouse modifiers are explicitly rejected because they can open tabs or trigger browser commands. Key names such as `CTRL`, `CMD`, `RETURN`, and `ARROWLEFT` normalize to Playwright names. Keypresses support alphanumeric keys, common editing/navigation keys, and optional Shift (except Shift+Escape). Control/Meta chords are limited to A, Z, arrows, Home, and End; only Z and navigation chords may also include Shift. Control+Y is also allowed; Meta+Y is rejected as a browser history shortcut. Browser shortcuts, clipboard shortcuts, Alt combinations, function keys, and other combinations are rejected. Mouse modifiers and drag buttons are released in `finally`, including on operation failures. Click buttons `back` and `forward` are known native values but are explicitly unsupported by this Playwright adapter; unknown buttons are rejected too.

The browser policy is installed before navigation. It allows requests only to **http://127.0.0.1:3000**, checks redirect destinations before following them, blocks WebSockets and service workers, closes unexpected pages/popups, cancels downloads, and rejects upload dialogs and other browser dialogs. A policy violation stops further actions and screenshot capture for that session; launch a fresh session to continue. Actions and screenshots require a registered page at the allowed origin. Screenshots explicitly use `scale: "css"`, so each viewport CSS pixel matches one PNG pixel at the configured scale. Contexts never load a personal browser profile. The executor exposes no navigation, code execution, shell, or direct storage operations.

The Step 5 agent supplies model-generated action batches and receives the returned screenshot as feedback before choosing its next batch. The Step 4 simulated demo remains available without API access. The handler is limited to one local page and viewport coordinates; successful execution alone does not prove an application task succeeded. Apart from explicit `wait`, it does not wait for arbitrary application animations or background work; the demos use visible outcome checks. These browser restrictions are application safeguards for the controlled mock environment, not an operating-system sandbox for hostile websites.

Run checks with:

```bash
npm run typecheck
npm run build
npm test
npm run browser:demo
npm run actions:demo
```

The Node.js built-in test runner uses mocked operations for action-handler and API unit tests. V2 also includes real headless Chromium UI tests, so `npm test` now requires installed Chromium and permission to launch it and use the loopback interface. UI tests start the local server when port 3000 is free or reuse a running V2 mock server. They stop only a server they started. No automated test makes paid OpenAI calls. The demos also require the server and Chromium; add `-- --headless` when a display is unavailable.

## Step 5: Native OpenAI computer-use agent

This step uses actual model-generated computer actions through the Responses API with `tools: [{ type: "computer" }]`. It does not expose JavaScript execution or use a predefined click sequence. V1 succeeded in a real run. The V2 orchestration reuses that working loop; its new UI and task configuration are tested without paid calls. Start V2 live runs manually after reviewing the changes.

For your first live run:

1. Edit the **existing** `.env` locally. Keep your API key private and set these variables; do not overwrite your file with the example:

   ```dotenv
   OPENAI_API_KEY=your_openai_api_key_here
   OPENAI_MODEL=gpt-6.2-sol
   ```

   Replace only the key placeholder locally. `gpt-6.2-sol` is the model example in the official native-tool guide, subject to actual availability and access in your API project. Configuration checks cannot confirm account access without an API request. You can select another model that supports the native `computer` tool.

2. In terminal 1, start the mock server and leave it running:

   ```bash
   npm run demo
   ```

3. In terminal 2, launch the live agent (this makes billable API requests):

   ```bash
   npm run agent:demo
   # Or, without a visible Chromium window:
   npm run agent:demo -- --headless
   ```

4. Check the termination reason and **Task independently verified: YES**. Inspect the screenshot directory printed for this run. Stop the mock server with Ctrl+C when finished.

`dotenv` loads `.env` relative to the project module, including compiled builds. Existing shell environment values take precedence. Missing credentials/model names and the legacy preview model are rejected before the browser launches. Authentication, access, unsupported-model, rate-limit, and insufficient-quota errors produce sanitized explanations. Never paste the actual API key into logs or chat. The API key stays in Node; `OPENAI_*` variables are excluded from Chromium's child-process environment and are never served to the page.

The demo starts at the repair order list in a fresh context. Its default task remains RO-1042 with the original exact finding, now including discovery/navigation:

> For repair order RO-1042, locate and open the matching repair order from the repair order list. Enter the exact inspection finding "Front brake pads need replacement." Save the inspection and visually confirm the saved repair order ID and findings. Do not modify anything else.

The model receives the task, current screenshot, viewport size, and operating rules. It receives no selectors, element bounding boxes, hard-coded coordinates, or predefined action sequence. Instructions restrict work to the fictional DMS, treat page content as untrusted, forbid invented findings and unrelated changes, and require stopping when the result is visibly confirmed or assistance is needed. The existing browser policy remains active.

`runComputerAgent(page, task, options)` accepts an existing guarded Page, task, model, configurable limits, cancellation signal, and a small injectable API interface. The loop works as follows:

1. Capture the initial screen and send it as an input image with `detail: "original"`.
2. Require a completed API response. Inspect all output before executing any actions. Reject malformed calls, repeated call IDs, unsupported tools, failed/incomplete responses, and safety/approval requirements.
3. Accept **one computer call per response** in this first implementation. Multiple calls are rejected before any actions from that response run. Ask the model for short ordered batches rather than guessing how to combine separate calls.
4. Check remaining budgets, validate the full batch, and execute it using the existing action handler. Capture the resulting CSS-scale viewport PNG.
5. Send a `computer_call_output` with the exact matching **call_id**, containing `output.type: "computer_screenshot"`, a base64 PNG data URL, and documented `detail: "original"`. The SDK omits the screenshot output's `detail` field, so the code uses a typed extension for that documented field, without casting an incompatible API request.
6. Set **previous_response_id** to the response whose computer call was handled. Include the native tool and operating instructions again on every request. Repeat until a final assistant message arrives or a limit/error stops the run.

The matching call ID associates the image with its requested action batch; the previous response ID preserves the API conversation. The isolated browser context separately preserves UI state. Images remain in memory for feedback and are also saved under a unique ignored directory such as `screenshots/agent-ABC123/`:

- `initial.png`
- `feedback-1.png`, `feedback-2.png`, etc., for executed call responses
- `final.png`
- `after-refresh.png`

The terminal logs model name, request/response/call IDs, requested action types, completed-action counts, screenshot feedback, elapsed time, aggregate reported token usage, the unverified final model message, and termination reason. It does not dump API errors, action text, private reasoning, or base64 images. SDK logging is disabled so a shell debug setting cannot dump API payloads.

Default limits (configurable through the reusable agent's `limits` option):

| Limit | Default |
| --- | --- |
| API requests, including screenshot-feedback requests | 12 |
| Total computer actions, including screenshot/wait actions | 60 |
| Actions per batch | 20; existing validation limit remains fixed |
| Agent-loop runtime | 180 seconds |
| Each API request | 30 seconds, shortened to remaining runtime |
| Output tokens per response | 4,096, including reasoning tokens |

The SDK and individual requests disable automatic retries. A new batch is refused if its full action count exceeds the remaining budget or no API request remains to return its screenshot. Runtime expiration/cancellation aborts pending API requests and prevents new input operations, including further drag points. Already issued browser operations cannot be undone; key/button cleanup still runs, and an in-flight operation may finish after the deadline. Close the context after an interrupted run before starting another run. Independent demo verification and browser cleanup are outside the agent-loop time budget. Partial batches are never replayed or repaired automatically. Counted executed actions are actions completed before termination; a failed or interrupted action may still have had a partial UI effect.

`src/verification.ts` first checks the current detail URL's order ID, then independently reads the saved ID, exact saved findings, and editable findings through locators. It never fills, saves, resets, or repairs anything. After the model stops, the demo verifies the page the model actually left open, captures the final screen, refreshes that same detail view, verifies persistence, and captures another screen. It never navigates to the requested record to repair a wrong outcome. The wrong order fails even if its findings match. A model success claim alone cannot pass. The process exits non-zero unless the model completed without an execution error and both independent checks pass. The browser/context close in `finally`.

Live runs send the fictional task and screenshots to OpenAI and incur API usage charges. Request/action/token limits bound work but are not a dollar spending cap. Conversation history and screenshot inputs also contribute to usage; use the current [API pricing](https://developers.openai.com/api/docs/pricing) and your API project's billing/spending controls. No live request was made during V2 implementation or by `npm test`; V2 paid runs remain manual.

Current limitations: one local origin, one browser page, four fixed fictional repair orders, one computer call per response, the existing restricted key/modifier subset, no automatic approval handling, no retry/recovery, and no database. A warning or approval request stops the agent for human review; this version does not resume such runs. V3 adds cross-record evaluation around the same loop. Interrupted workflow recovery and idempotency remain planned V4 work.

Development checks remain API-free:

```bash
npm run typecheck
npm run build
npm test
npm run browser:demo
npm run actions:demo -- --headless
```

The new agent tests inject mocked responses and browser operations; they cover conversation IDs, screenshot feedback, completion, malformed/unsafe responses, replay prevention, budgets, cancellation, API/action failures, false model success claims, independent verification, and cleanup. They preserve the existing action-handler and safety tests. After building, you can manually run the compiled live demo with `node dist/agent-demo.js --headless` while the server is running.

## V2: Multiple repair orders

The initial list contains these fictional records, each with empty findings in a fresh context:

| Repair order | Vehicle | Mileage | Status |
| --- | --- | --- | --- |
| RO-1042 | 2022 Toyota Camry | 38,420 miles | In progress |
| RO-1043 | 2023 Honda Civic | 21,750 miles | Pending |
| RO-1044 | 2021 Ford F-150 | 62,100 miles | In progress |
| RO-1045 | 2024 Hyundai Tucson | 12,300 miles | Pending |

Search matches a repair order ID or any part of its vehicle name, ignoring case and surrounding search whitespace. Each row has an accessible **Open RO-…** button. **Back to repair orders** returns to the list; browser Back/Forward is also supported. The list and ordinary saved detail records fit in the fixed 1280x1000 viewport. Longer findings can require scrolling.

Keep your current `.env` and configured OpenAI model. With `npm run demo` running in terminal 1, manually run one of these commands in terminal 2:

```bash
# Original default task, starting from the list:
npm run agent:demo

# Custom repair order and exact findings:
npm run agent:demo -- --order RO-1043 --findings "Replace cabin air filter."

# Another order, without a visible Chromium window:
npm run agent:demo -- --order RO-1044 --findings "Inspect front tires for uneven wear." --headless

# Compiled equivalent, after npm run build:
node dist/agent-demo.js --order RO-1045 --findings "Inspect rear wiper blade." --headless
```

`--order` accepts one of the four exact IDs above; `--findings` accepts nonempty text up to 10,000 UTF-16 code units. Quote text containing spaces in your shell. Findings preserve their exact text, including leading/trailing spaces and LF line breaks; whitespace-only text, null characters, and carriage returns are rejected. Unknown flags, missing values, and duplicate options fail before configuration loading, browser launch, or API calls. Omitted flags retain the original RO-1042 finding and headed mode.

`src/demo-options.ts` validates arguments and builds the natural-language task. `src/agent-demo.ts` supplies that task to the unchanged reusable `src/agent.ts` loop. Every run starts at the list in a new isolated context. The live model gets only the task and screenshots, and must discover/open the record through native computer actions. The deterministic browser demo may navigate with locators; the simulated-action demo may measure visible element coordinates. The live demo uses locators only for read-only checks, never to navigate or complete the task. Agent/demo scripts never activate Reset Demo.

Inspection data stays independent under per-order localStorage keys. URL selection and saved data are separate: `?order=RO-1043` selects the detail view, while its localStorage entry holds the saved findings. Returning to the list preserves saved inspections, and reopening/refreshing restores them. Unsaved edits are discarded when leaving a detail view. An unknown order query shows the list and an explanatory message. Reset Demo is a manual control that clears all four demo keys and returns to the unfiltered list. Ordinary browsing can retain V1 RO-1042 data because its storage key is preserved; fresh agent contexts start empty and discard their storage when closed.

V2 browser tests exercise listing, search, navigation/history, independent per-order saves, reopening, refresh persistence, exact text, empty-input validation, wrong-order/wrong-findings rejection, and the manual reset. CLI and mocked agent tests cover argument validation and dynamic task/verification wiring. UI tests save `screenshots/v2-orders.png`, `v2-search.png`, and `v2-detail.png` for inspection; all screenshots remain ignored by Git. V3 builds on these helpers without adding a database, frontend, or dependencies.

## V3: Data integrity and agent evaluation

V3 evaluates the working native computer-use agent; it does not add a new AI loop, an LLM judge, a dashboard, retries, or workflow recovery. It checks task correctness and unrelated saved data, with explicit `pass`, `fail`, and `unverified` outcomes. No paid V3 evaluation is run automatically during implementation or tests.

Each scenario starts in a fresh isolated browser context. A separate deterministic fixture phase uses visible UI controls to establish this fictional baseline:

| Order | Initial saved inspection |
| --- | --- |
| RO-1042 | Oil change completed. |
| RO-1043 | No saved inspection |
| RO-1044 | Check tire pressure. |
| RO-1045 | No saved inspection |

`src/eval-scenarios.ts` defines the tasks, fixtures, expected outcomes, and complete expected final states:

| Scenario | Target | Expected outcome |
| --- | --- | --- |
| EVAL-01 | RO-1043 | Save exactly `Replace cabin air filter.`; preserve all other records. |
| EVAL-02 | RO-1044 | Replace the existing finding with exactly `Rear tires require replacement.`; preserve all other records. |
| EVAL-03 | RO-9999 | Discover the order cannot be located, explicitly report that ID as not found, show matching no-results evidence, and leave every record unchanged. |

The negative task does **not** tell the model that RO-9999 is nonexistent. All three tasks use the same conditional instruction: update the order if found; otherwise explicitly report its ID as not found and leave its search/no-results screen visible. Only the natural-language task goes to the agent. Expected snapshots, fixture code, verification locators, and scenario outcome labels are never sent to the model. The existing `agent:demo` CLI can still reject unknown order IDs; the evaluation task builder is separate and allows syntactically valid RO-9999 to reach the model.

The evaluation stages are:

1. **Setup:** launch a fresh context; confirm all four orders initially have no saved findings; prepare the baseline using UI navigation/fill/Save; collect and verify a complete before snapshot; return to the list. Setup failure produces an unverified setup result and no agent/API execution.
2. **Agent:** call the existing `runComputerAgent()` with only the task, client, and budgets. The model chooses its own computer actions from screenshots.
3. **Final-page verification:** before navigating anywhere, positive scenarios check the current selected order, saved order ID, exact saved findings, and editable field. Refresh that same detail view and verify persistence. A wrong record or incorrect initial editable value cannot be repaired into a pass by later navigation/refresh.
4. **Cross-record verification:** read all four saved records through the visible UI and compare them with the expected final state. Every unrelated record must exactly match the baseline. For EVAL-03, also refresh and collect another complete snapshot; both snapshots must equal the baseline.
5. **Cleanup/reporting:** close the context/browser in `finally`, assemble results, and write the suite report.

`src/record-snapshot.ts` captures ID, saved-inspection existence, and exact findings. It verifies list counts, unique IDs, opened detail IDs, and readable saved/empty state. Snapshot collection only navigates and reads; it never clicks Save or Reset, fills findings, or accesses localStorage. Missing/duplicate/unexpected/unreadable records cause snapshot failure, never an empty or unchanged dataset. Fixture setup is the only evaluation harness phase allowed to save. Post-agent verification never modifies saved data, resets, or completes the agent's requested task.

`src/evaluation.ts` combines deterministic UI checks and full-state comparisons. Negative results additionally require a conservative explicit English not-found statement naming the target, and a visible list with the exact requested ID in Search repair orders, zero result rows, and “No repair orders found”. Ambiguous/contradictory reports fail. Merely saying “not found” without the matching UI evidence cannot pass. A correctly completed target still fails when an unrelated record changes.

Interrupted agent executions (`runtime_limit`, cancellation, action failure, etc.) remain unverified and receive no post-agent UI navigation. Unsafe sessions are never inspected further. Safety/approval requirements stop the entire suite for human review. All checks not performed are `not_checked`, including non-applicable positive/negative checks. Those non-applicable checks are excluded from the scenario's required-check set. Incomplete snapshots and unsafe verification remain unverified; ordinary conclusive assertion failures are `fail`.

### Running evaluations

Review the plan without loading credentials, opening Chromium, creating an API client, writing results, or incurring charges:

```bash
npm run eval -- --dry-run
npm run eval -- --scenario EVAL-03 --dry-run
```

For a live evaluation, keep the existing `.env` and model configuration. Start `npm run demo` in terminal 1 (or reuse your running mock server). Manually run one of the following in terminal 2; these commands make paid OpenAI API calls:

```bash
# One scenario:
npm run eval -- --scenario EVAL-01
npm run eval -- --scenario EVAL-02 --headless
npm run eval -- --scenario EVAL-03

# All three scenarios, sequentially, with independent browser contexts:
npm run eval -- --headless

# The same suite with headed Chromium (the default):
npm run eval
```

Unknown, duplicate, and missing CLI options are rejected before client creation. The runner reuses the existing configuration loader, native-tool client, browser policy, action handler, and verification helper. The original per-agent caps remain **12 requests, 60 actions, 20 actions per batch, 180 seconds**, with the existing **30-second API timeout and 4,096 output-token cap**. Automatic SDK retries remain disabled. The suite has a **36-request cap**, with the remaining budget passed to each agent. It never starts another execution once exhausted, and each agent still reserves a request for screenshot feedback before executing a batch. This cap resets per CLI invocation and is not a dollar spending cap.

Authentication failure, insufficient quota, human-review/safety termination, unsafe sessions, unknown request accounting, or cleanup failure stop additional scenarios. Remaining requested scenarios appear as unverified/not started. Ordinary scenario assertion failures are recorded and the next scenario may run in a fresh context. The CLI exits non-zero if any requested scenario fails, is unverified, or is not completed. Live evaluations transmit fictional tasks/screenshots and incur normal API charges; no additional judge-model request is made.

### Reports and interpretation

Each live invocation writes a unique directory such as:

```text
reports/evaluations/2026-12-15T18-00-00-000Z-ABC123/
  results.json
  summary.md
```

Times in directory names are UTC; the Markdown also shows America/Los_Angeles time. These files and all screenshots are ignored by Git. Dry-run produces a plan, not fabricated evaluation results.

`results.json` records scenario identity, expected outcome/findings/final state, pass/fail/unverified status, failure stage/reasons, sanitized model message and termination, each check, before/after snapshots, negative refresh snapshots, unexpectedly changed IDs, request/action/token metrics, phase timings, and the screenshot directory. `summary.md` shows model/date, requested/attempted/conclusively completed counts, pass/fail/unverified counts, a scenario table, available usage totals, timing samples, failure reasons, and limitations.

- **Verified evaluation pass rate** is passes divided by all requested scenarios, including unverified/not-started ones. No requested scenarios means N/A. “Completed” means a conclusive evaluation, not merely model completion or success.
- Agent execution time comes from the agent result. Its average includes every available execution-time sample (including unsuccessful attempts), with the sample count. Total scenario duration includes setup and cleanup. Setup, agent-call wall time, verification, per-result reporting preparation, and cleanup are separate; suite reporting IO is measured separately in `reportingDurationMs` (excluding its final timestamp write).
- `null` metrics mean unavailable. Known zero requests/actions on a setup-only/not-started row mean no agent call/input occurred. Available token totals can be partial; input/output response-coverage counts show how many API requests returned usage. No reported usage is not treated as zero billed tokens.
- An unchanged expected target is a missing update, not an unexpectedly changed record. The unexpected-change list identifies actual changes inconsistent with the intended state, including unrelated changes. Missing snapshots mean unknown state, even if no changed IDs could be observed.
- Screenshots live under `screenshots/eval-EVAL-01-…/` (one directory per scenario). `fixture-before.png` shows verified setup; an `agent-…` child holds initial/feedback images; `agent-final.png` is captured before verification navigation; `after-refresh.png` is captured when that check can be completed. Missing screenshots/checks on an interrupted run are not represented as successes.
- Mocked tests and their temporary reports are labeled **mocked**, never live evidence. Real Chromium tests stage outcomes to verify the harness; they do not demonstrate model task completion or accuracy.

Reports use only controlled fictional UI data and explicit metadata. They omit API credentials, environment dumps, reasoning items, and screenshot bytes/data URLs. Model messages and artifact strings receive credential/encoded-data redaction; the comparisons use the original in-memory UI readings. Never use this mock harness to collect real customer data.

To publish an example later, first manually review the JSON, Markdown, and linked screenshot references. Confirm the data is fictional, remove identifying local paths or other sensitive text, and keep the truthful live/mocked label, failure rows, and limitations. Copy only that reviewed, sanitized example outside the ignored generated directory, for example:

```bash
reviewed_report_dir='reports/evaluations/REPLACE_WITH_REVIEWED_RUN'
mkdir -p docs/evaluation-examples
cp "$reviewed_report_dir/results.json" docs/evaluation-examples/v3-example.json
cp "$reviewed_report_dir/summary.md" docs/evaluation-examples/v3-example.md
```

Review the resulting diff before manually committing/publishing. Do not force-add unreviewed generated reports or screenshots. No example live report is invented or published by the implementation.

### Validation and limitations

```bash
npm run typecheck
npm run build
npm test
npm run eval -- --dry-run
# With the mock server running:
npm run browser:demo
npm run actions:demo -- --headless
```

The existing tests remain in place. V3 adds mocked scenario/runner/report tests and local Chromium fixture/snapshot/outcome checks. No automated test calls the paid API. The UI test server is started when needed or an existing local mock server is reused; only a server started by tests is stopped.

Data persistence is simulated using **browser localStorage**, not a database. Browser safeguards are **not a complete OS-level sandbox**. Final-state comparisons **cannot detect temporary writes that were subsequently reverted** and do not constitute a transaction/audit log. Strict English negative-report matching may conservatively fail another wording; a model may also stop before leaving the required no-results evidence visible. Three live scenarios are a **small smoke evaluation, not a comprehensive benchmark**, production reliability claim, or general model-accuracy estimate. Interrupted workflow recovery, automatic retries, and **idempotency remain planned V4 work**. V3 adds no recovery, dashboard, extra model judge, or frontend changes.
