# Dealership Computer-Use Agent

This learning project will eventually use OpenAI's Responses API and Playwright to interact with a mock dealership management system through browser screenshots and computer actions.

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

Open http://127.0.0.1:3000 in your browser. AutoService DMS displays a fictional repair order, **RO-1042**, for a **2022 Toyota Camry**. No environment variables or API credentials are needed for the demo.

Enter Inspection Findings and click **Save Inspection**. Empty or whitespace-only findings show a validation error. A successful save displays a success message and the repair order ID and findings in a separate read-only section.

The page stores a JSON record containing `repairOrderId` and `findings` in this browser's localStorage under `autoservice-dms:inspection:RO-1042`. Refreshing restores both the editable findings and saved section. **Reset Demo** removes only that record, clears the form and saved section, and restores the empty state. Storage belongs to this browser and origin; use the same URL when testing persistence.

The built-in Node.js HTTP server binds only to `127.0.0.1:3000`. It serves `/`, `/index.html`, `/styles.css`, and `/app.js` with their content types, returns 404 for unknown paths, and accepts GET and HEAD for known files. It never serves arbitrary filesystem paths. The `public/` directory resolves relative to the server module, so development and compiled builds use the same files without copying them into `dist/`.

To run the compiled demo, stop the development server with Ctrl+C, then run:

```bash
npm run build
node dist/server.js
```

`npm start` still runs the original scaffolding entry point. Stop either demo server with Ctrl+C.

Manual browser checks:

1. Open the page and confirm the repair order, vehicle, blank textarea, and empty saved section.
2. Click Save Inspection with empty and whitespace-only findings; confirm an error appears without saving.
3. Enter fictional findings such as “Front tires show uneven wear.” and save; confirm the success message and read-only record.
4. Refresh; confirm the findings remain in the textarea and saved section.
5. Edit and save again; confirm the saved record updates.
6. Click Reset Demo; confirm the form and saved section clear. Refresh and confirm they remain empty.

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

The demo verifies the page title and visible UI, captures `screenshots/before.png`, enters **Front brake pads need replacement.** using the textarea's accessible label, and clicks **Save Inspection** using its role and name. It checks the visible success message and verifies that the saved section contains exactly **RO-1042** and the expected findings, then captures `screenshots/after.png`. Finally, it refreshes, verifies both the saved section and restored textarea through the UI, and captures `screenshots/after-refresh.png`.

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

The demo prints **simulated model actions** in the native `computer_call.actions[]` shape. These are scripted actions to verify the executor before introducing OpenAI in Step 5; this is not an autonomous AI agent. No API client is created and no API key is needed. The demo measures coordinates using element bounding boxes, then uses only mouse clicks and text insertion to save the fictional findings. Locators are used only to measure controls and verify results. It checks the exact saved ID/findings and persistence after refreshing, then closes the isolated context and browser in `finally`.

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

The Node.js built-in test runner uses mocked browser operations to test dispatch/order, screenshot-only behavior, key normalization, validation before execution, failure cleanup, and local browser restrictions. Tests do not need Chromium or the local server. The two demos require the server and installed Chromium; add `-- --headless` when a display is unavailable.

## Step 5: Native OpenAI computer-use agent

This step uses actual model-generated computer actions through the Responses API with `tools: [{ type: "computer" }]`. It does not expose JavaScript execution or use a predefined click sequence. The implementation has been tested with mocked API responses; a live API run must be started manually after reviewing the changes.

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

The demo starts with an empty inspection in a fresh context and asks:

> For repair order RO-1042, enter the exact inspection finding 'Front brake pads need replacement.' Save the inspection and visually confirm the saved repair order ID and findings. Do not modify anything else.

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

`src/verification.ts` independently reads the saved ID, exact saved findings, and editable findings through locators. It never fills, saves, resets, or repairs anything. After the model stops, the demo checks the business result, captures the final screen, refreshes the same context, verifies persistence, and captures another screen. A model success claim alone cannot pass. The process exits non-zero unless the model completed without an execution error and both independent checks pass. The browser/context close in `finally`.

Live runs send the fictional task and screenshots to OpenAI and incur API usage charges. Request/action/token limits bound work but are not a dollar spending cap. Conversation history and screenshot inputs also contribute to usage; use the current [API pricing](https://developers.openai.com/api/docs/pricing) and your API project's billing/spending controls. Authentication and quota are verified only during your manual live run; no live request was made during implementation or by `npm test`.

Current limitations: one local origin, one page, one repair order, one computer call per response, the existing restricted key/modifier subset, no automatic approval handling, no retry/recovery, and no database. Model availability and live task performance remain unverified until you run the demo. A warning or approval request stops the agent for human review; this version does not resume such runs.

Development checks remain API-free:

```bash
npm run typecheck
npm run build
npm test
npm run browser:demo
npm run actions:demo -- --headless
```

The new agent tests inject mocked responses and browser operations; they cover conversation IDs, screenshot feedback, completion, malformed/unsafe responses, replay prevention, budgets, cancellation, API/action failures, false model success claims, independent verification, and cleanup. They preserve the existing action-handler and safety tests. After building, you can manually run the compiled live demo with `node dist/agent-demo.js --headless` while the server is running.
