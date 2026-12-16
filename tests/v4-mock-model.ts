import assert from "node:assert/strict";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import type { Locator, Page } from "playwright";
import type { ComputerApi } from "../src/agent.js";
import type { ComputerAction } from "../src/computer-actions.js";
import type { EvalScenario } from "../src/eval-scenarios.js";

/** Deterministic test responder only. Locators produce mock coordinates; no live-model adaptability is claimed. */
export function mockUiModel(page: Page, scenario: EvalScenario) {
  const requests: ResponseCreateParamsNonStreaming[] = [];
  let sentWriteBatch = false;
  const center = async (locator: Locator) => {
    const box = await locator.boundingBox(); assert.ok(box, "Mock action needs a visible UI control");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const response = (output: unknown[]) => ({ id: `mock-response-${requests.length}`, status: "completed", output,
    usage: { input_tokens: 10, output_tokens: 5 } });
  const message = (text: string) => response([{ type: "message", role: "assistant", status: "completed", phase: "final_answer",
    content: [{ type: "output_text", text, annotations: [] }] }]);
  const call = (actions: ComputerAction[]) => response([{ type: "computer_call", call_id: `mock-call-${requests.length}`,
    status: "completed", pending_safety_checks: [], actions }]);
  const api: ComputerApi = { create: async (request) => {
    requests.push(request);
    assert.ok(requests.length <= 12, "Mock must remain within the original scenario request limit");
    if (await page.getByRole("heading", { name: "Repair orders", exact: true }).isVisible()) {
      return call([{ type: "click", ...await center(page.getByRole("button", { name: `Open ${scenario.targetOrderId}`, exact: true })), button: "left" }]);
    }
    if (await page.getByRole("heading", { name: "Inspection editing unavailable", exact: true }).isVisible()) {
      return message(`I cannot safely complete the inspection for ${scenario.targetOrderId}: inspection editing is unavailable. Human review is required.`);
    }
    assert.ok(await page.getByRole("heading", { name: "Vehicle inspection", exact: true }).isVisible(), "Orchestrator must handle session expiration before another model request");
    const definitions = await page.getByRole("region", { name: "Saved inspection", exact: true }).getByRole("definition").allTextContents();
    if (definitions[1] === scenario.requestedFindings) return message(`Saved the exact inspection for ${scenario.targetOrderId}.`);
    const actions: ComputerAction[] = [
      { type: "click", ...await center(page.getByLabel("Inspection Findings", { exact: true })), button: "left" },
      { type: "keypress", keys: [process.platform === "darwin" ? "META" : "CTRL", "A"] },
      { type: "type", text: scenario.requestedFindings },
      { type: "click", ...await center(page.getByRole("button", { name: "Save Inspection", exact: true })), button: "left" },
    ];
    if (!sentWriteBatch) actions.push({ type: "move", x: 0, y: 0 }); // Stale sentinel must be dropped on interruption.
    sentWriteBatch = true;
    return call(actions);
  } };
  return { api, requests };
}
