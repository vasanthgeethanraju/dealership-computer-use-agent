# Dealership Computer-Use Agent

This learning project will eventually use OpenAI's Responses API and Playwright to interact with a mock dealership management system through browser screenshots and computer actions.

## Step 1: Local setup

Requirements: Node.js 20+ and npm.

```bash
npm install
cp .env.example .env
npm run dev
```

Step 1 provides project scaffolding. Step 2 adds the local mock website below. Browser automation, the AI agent, and OpenAI API calls are not implemented.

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
