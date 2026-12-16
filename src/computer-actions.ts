import type { Page } from "playwright";
import { captureScreenshot } from "./browser.js";
import { assertSafePage } from "./browser-safety.js";

// Native computer_call.actions[] fields, including optional mouse `keys`.
// Keep this adapter's runtime-validated subset independent of SDK response objects.
type Point = { x: number; y: number };
type MouseModifiers = { keys?: string[] | null };
export type ComputerAction =
  | ({ type: "click"; button: "left" | "right" | "wheel" | "back" | "forward" } & Point & MouseModifiers)
  | ({ type: "double_click" } & Point & MouseModifiers)
  | { type: "type"; text: string }
  | { type: "keypress"; keys: string[] }
  | ({ type: "scroll"; scroll_x: number; scroll_y: number } & Point & MouseModifiers)
  | ({ type: "move" } & Point & MouseModifiers)
  | ({ type: "drag"; path: Point[] } & MouseModifiers)
  | { type: "wait" }
  | { type: "screenshot" };

export const ACTION_LIMITS = {
  batch: 20,
  text: 10_000,
  scroll: 2_000,
  dragPoints: 100,
  waitMs: 500,
} as const;

const keyAliases = new Map<string, string>([
  ["CTRL", "Control"], ["CONTROL", "Control"], ["SHIFT", "Shift"],
  ["ALT", "Alt"], ["OPTION", "Alt"], ["META", "Meta"], ["CMD", "Meta"], ["COMMAND", "Meta"],
  ["ENTER", "Enter"], ["RETURN", "Enter"], ["ESC", "Escape"], ["ESCAPE", "Escape"],
  ["TAB", "Tab"], ["SPACE", "Space"], ["BACKSPACE", "Backspace"],
  ["DEL", "Delete"], ["DELETE", "Delete"], ["HOME", "Home"], ["END", "End"],
  ["PAGEUP", "PageUp"], ["PAGEDOWN", "PageDown"],
  ["UP", "ArrowUp"], ["ARROWUP", "ArrowUp"], ["DOWN", "ArrowDown"], ["ARROWDOWN", "ArrowDown"],
  ["LEFT", "ArrowLeft"], ["ARROWLEFT", "ArrowLeft"], ["RIGHT", "ArrowRight"], ["ARROWRIGHT", "ArrowRight"],
]);
const modifiers = new Set(["Control", "Shift", "Alt", "Meta"]);

export function normalizeKey(key: string): string {
  const normalized = keyAliases.get(key.toUpperCase());
  if (normalized) return normalized;
  if (/^[a-z0-9]$/i.test(key)) return key;
  throw new Error(`Unsupported key: ${key}`);
}

function mouseButton(button: string): "left" | "right" | "middle" {
  if (button === "wheel") return "middle";
  if (button === "left" || button === "right") return button;
  throw new Error(`Unsupported mouse button: ${button}`);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Action and drag points must be objects");
  }
  return value as Record<string, unknown>;
}

function fields(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new Error("Unsupported action field");
  }
}

function finite(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${name} must be a finite number`);
  }
  return value;
}

function point(value: Record<string, unknown>, viewport: Point): Point {
  const x = finite(value.x, "x");
  const y = finite(value.y, "y");
  if (x < 0 || x >= viewport.x || y < 0 || y >= viewport.y) {
    throw new Error("Coordinates are outside the viewport");
  }
  return { x, y };
}

function keys(value: unknown, mouse: boolean): string[] {
  if (mouse && (value === undefined || value === null)) return [];
  if (!Array.isArray(value) || value.length > 5 || (!mouse && value.length === 0) ||
      !Array.from(value).every((key) => typeof key === "string")) {
    throw new Error("keys must be a valid key array (keypress requires at least one key)");
  }
  const normalized = value.map(normalizeKey);
  if (new Set(normalized.map((key) => key.toUpperCase())).size !== normalized.length) {
    throw new Error("Duplicate keys are unsupported");
  }
  if (mouse) {
    // Other modifiers can open tabs, download links, or invoke browser commands.
    if (normalized.some((key) => key !== "Shift")) {
      throw new Error("Only Shift is supported as a mouse modifier");
    }
    return normalized;
  }
  const held = normalized.filter((key) => modifiers.has(key));
  const base = normalized.filter((key) => !modifiers.has(key));
  if (base.length !== 1 || held.includes("Alt") ||
      (held.includes("Control") && held.includes("Meta"))) {
    throw new Error("Unsupported key combination");
  }
  if (held.includes("Control") || held.includes("Meta")) {
    // Editing only; exclude address bar, new tabs, developer tools and clipboard.
    const navigation = /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End)$/.test(base[0]);
    const letter = base[0].toLowerCase();
    const editing = letter === "z" || (!held.includes("Shift") &&
      (letter === "a" || (letter === "y" && held.includes("Control"))));
    if (!navigation && !editing) {
      throw new Error("Browser shortcuts and clipboard key combinations are unsupported");
    }
  }
  if (held.includes("Shift") && base[0] === "Escape") {
    throw new Error("Browser task manager shortcut is unsupported");
  }
  return [...held, ...base];
}

function validateAction(input: unknown, viewport: Point): ComputerAction {
  const value = object(input);
  switch (value.type) {
    case "click": {
      fields(value, ["type", "x", "y", "button", "keys"]);
      if (value.button !== "left" && value.button !== "right" && value.button !== "wheel") {
        throw new Error(`Unsupported mouse button: ${String(value.button)}`);
      }
      return { type: "click", ...point(value, viewport), button: value.button, keys: keys(value.keys, true) };
    }
    case "double_click":
    case "move":
      fields(value, ["type", "x", "y", "keys"]);
      return { type: value.type, ...point(value, viewport), keys: keys(value.keys, true) };
    case "scroll": {
      fields(value, ["type", "x", "y", "scroll_x", "scroll_y", "keys"]);
      const scroll_x = finite(value.scroll_x, "scroll_x");
      const scroll_y = finite(value.scroll_y, "scroll_y");
      if (Math.abs(scroll_x) > ACTION_LIMITS.scroll || Math.abs(scroll_y) > ACTION_LIMITS.scroll) {
        throw new Error("Scroll distance exceeds the limit");
      }
      return { type: "scroll", ...point(value, viewport), scroll_x, scroll_y, keys: keys(value.keys, true) };
    }
    case "drag": {
      fields(value, ["type", "path", "keys"]);
      if (!Array.isArray(value.path) || value.path.length < 2 || value.path.length > ACTION_LIMITS.dragPoints) {
        throw new Error(`Drag path must have 2–${ACTION_LIMITS.dragPoints} points`);
      }
      const path = Array.from(value.path, (entry) => {
        const coordinates = object(entry);
        fields(coordinates, ["x", "y"]);
        return point(coordinates, viewport);
      });
      return { type: "drag", path, keys: keys(value.keys, true) };
    }
    case "type":
      fields(value, ["type", "text"]);
      if (typeof value.text !== "string" || value.text.length > ACTION_LIMITS.text) {
        throw new Error(`text must be a string of at most ${ACTION_LIMITS.text} characters`);
      }
      return { type: "type", text: value.text };
    case "keypress":
      fields(value, ["type", "keys"]);
      return { type: "keypress", keys: keys(value.keys, false) };
    case "wait":
    case "screenshot":
      fields(value, ["type"]);
      return { type: value.type };
    default:
      throw new Error(`Unknown action type: ${String(value.type)}`);
  }
}

export interface ActionExecutionOptions {
  signal?: AbortSignal;
  check?: () => void;
  onActionExecuted?: () => void;
  observe?: () => Promise<void>;
  onActionStatus?: (type: ComputerAction["type"], status: "attempted" | "completed" | "failed") => void;
}

async function dispatch(page: Page, action: ComputerAction, guard: () => void): Promise<void> {
  const held: string[] = [];
  try {
    if ("keys" in action && action.type !== "keypress") {
      for (const key of action.keys ?? []) {
        held.push(key);
        guard();
        await page.keyboard.down(key);
      }
    }
    guard();
    switch (action.type) {
      case "click":
        await page.mouse.click(action.x, action.y, { button: mouseButton(action.button) });
        break;
      case "double_click":
        await page.mouse.dblclick(action.x, action.y);
        break;
      case "type":
        await page.keyboard.insertText(action.text);
        break;
      case "keypress":
        await page.keyboard.press(action.keys.join("+"));
        break;
      case "scroll":
        await page.mouse.move(action.x, action.y);
        guard();
        await page.mouse.wheel(action.scroll_x, action.scroll_y);
        break;
      case "move":
        await page.mouse.move(action.x, action.y);
        break;
      case "drag":
        try {
          await page.mouse.move(action.path[0].x, action.path[0].y);
          guard();
          await page.mouse.down();
          for (const position of action.path.slice(1)) {
            guard();
            await page.mouse.move(position.x, position.y);
          }
        } finally {
          await page.mouse.up();
        }
        break;
      case "wait":
        await new Promise<void>((resolve) => setTimeout(resolve, ACTION_LIMITS.waitMs));
        break;
      case "screenshot":
        // Native batches return their observation after all actions complete.
        break;
    }
  } finally {
    for (const key of held.reverse()) await page.keyboard.up(key);
  }
}

export function validateActions(page: Page, input: unknown): ComputerAction[] {
  if (!Array.isArray(input) || input.length > ACTION_LIMITS.batch) {
    throw new Error(`Expected an action array with at most ${ACTION_LIMITS.batch} entries`);
  }
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("A fixed viewport is required");
  // Validate and copy every action before the first browser operation.
  return Array.from(input, (action) => validateAction(action, { x: viewport.width, y: viewport.height }));
}

export async function executeActions(page: Page, input: unknown, options: ActionExecutionOptions = {}): Promise<Buffer> {
  const actions = validateActions(page, input);
  const guard = () => {
    options.signal?.throwIfAborted();
    options.check?.();
    assertSafePage(page);
  };
  guard();
  for (const action of actions) {
    guard();
    if (options.observe) await options.observe();
    guard();
    options.onActionStatus?.(action.type, "attempted");
    try { await dispatch(page, action, guard); }
    catch (error) { options.onActionStatus?.(action.type, "failed"); throw error; }
    options.onActionExecuted?.();
    options.onActionStatus?.(action.type, "completed");
    guard();
    if (options.observe) await options.observe();
    guard();
  }
  guard();
  const image = await captureScreenshot(page);
  guard();
  return image;
}

export async function executeAction(page: Page, action: unknown): Promise<Buffer> {
  return executeActions(page, [action]);
}
