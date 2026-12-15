import { ACTION_LIMITS } from "./computer-actions.js";
import { parseBrowserArgs, type BrowserLaunchOptions } from "./browser-options.js";

export const REPAIR_ORDER_IDS: readonly string[] = ["RO-1042", "RO-1043", "RO-1044", "RO-1045"];
export interface InspectionTask { orderId: string; findings: string }
export const DEFAULT_INSPECTION_TASK: InspectionTask = {
  orderId: "RO-1042", findings: "Front brake pads need replacement.",
};

export function validateInspectionTask(options: Partial<InspectionTask>): InspectionTask {
  const orderId = options.orderId ?? DEFAULT_INSPECTION_TASK.orderId;
  const findings = options.findings ?? DEFAULT_INSPECTION_TASK.findings;
  if (typeof orderId !== "string" || !REPAIR_ORDER_IDS.includes(orderId)) {
    throw new Error(`--order must be one of: ${REPAIR_ORDER_IDS.join(", ")}.`);
  }
  if (typeof findings !== "string" || !findings.trim() || findings.length > ACTION_LIMITS.text) {
    throw new Error(`--findings must contain 1–${ACTION_LIMITS.text} characters and cannot be whitespace-only.`);
  }
  if (/[\r\0]/.test(findings)) throw new Error("--findings must use ordinary text and LF line breaks, without carriage returns or null characters.");
  return { orderId, findings };
}

export function parseAgentDemoArgs(args: string[]): InspectionTask & BrowserLaunchOptions & { headless: boolean } {
  const { values, browserOptions } = parseBrowserArgs(args, { valueFlags: ["--order", "--findings"] });
  return { ...validateInspectionTask({ orderId: values.get("--order"), findings: values.get("--findings") }), ...browserOptions };
}

export function buildInspectionTask(options: InspectionTask): string {
  const { orderId, findings } = validateInspectionTask(options);
  return `For repair order ${orderId}, locate and open the matching repair order from the repair order list. Enter the exact inspection finding ${JSON.stringify(findings)}. Save the inspection and visually confirm the saved repair order ID and findings. Do not modify anything else.`;
}
