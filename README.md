# Dealership Computer-Use Agent

This learning project will eventually use OpenAI's Responses API and Playwright to interact with a mock dealership management system through browser screenshots and computer actions.

## Step 1: Local setup

Requirements: Node.js 20+ and npm.

```bash
npm install
cp .env.example .env
npm run dev
```

Step 1 provides project scaffolding. Step 2 adds the local mock website below. Step 3 adds a deterministic Playwright browser demo. Step 4 adds a validated computer-action handler with simulated actions. The AI agent and OpenAI API calls are not implemented.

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

These locator-based interactions provide deterministic verification of the browser setup. Future steps will use screenshots to let the AI choose mouse and keyboard actions. The demo never reads or writes localStorage directly.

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

The native format was checked against the official [computer use guide](https://developers.openai.com/api/docs/guides/tools-computer-use) and [integration recipes](https://developers.openai.com/api/docs/guides/tools-computer-use-integration). The installed OpenAI SDK is 4.104.0: its `ResponseComputerToolCall` types describe a single `action` and omit mouse modifiers, so `src/computer-actions.ts` defines a local discriminated union for native action batches instead of using that older tool-call shape. No SDK upgrade or legacy `computer_use_preview` integration is included.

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

In Step 5, a model can supply action batches and receive the returned screenshot as feedback before choosing its next batch. That observation loop is not implemented here. The handler is limited to one local page and viewport coordinates; successful execution alone does not prove an application task succeeded. Apart from explicit `wait`, it does not wait for arbitrary application animations or background work; the demo uses visible outcome checks. These browser restrictions are application safeguards for the controlled mock environment, not an operating-system sandbox for hostile websites.

Run checks with:

```bash
npm run typecheck
npm run build
npm test
npm run browser:demo
npm run actions:demo
```

The Node.js built-in test runner uses mocked browser operations to test dispatch/order, screenshot-only behavior, key normalization, validation before execution, failure cleanup, and local browser restrictions. Tests do not need Chromium or the local server. The two demos require the server and installed Chromium; add `-- --headless` when a display is unavailable.
