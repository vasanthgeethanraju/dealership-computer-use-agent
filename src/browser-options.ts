export interface BrowserLaunchOptions {
  headless?: boolean;
  slowMo?: number;
  holdOpenMs?: number;
}

const MAX_SLOW_MO = 2_000;
const MAX_HOLD_OPEN = 30_000;

function milliseconds(value: unknown, flag: string, maximum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new Error(`${flag} must be an integer from 0 to ${maximum} milliseconds.`);
  }
  return value;
}

export function resolveBrowserOptions(options: BrowserLaunchOptions = {}) {
  if (options.headless !== undefined && typeof options.headless !== "boolean") throw new Error("headless must be a boolean.");
  const headless = options.headless ?? false;
  const slowMo = milliseconds(options.slowMo ?? 0, "--slow-mo", MAX_SLOW_MO);
  const holdOpenMs = milliseconds(options.holdOpenMs ?? 0, "--hold-open-ms", MAX_HOLD_OPEN);
  return { headless, slowMo: headless ? 0 : slowMo, holdOpenMs: headless ? 0 : holdOpenMs };
}

/** Shared CLI parsing; caller-specific task/scenario validation stays with callers. */
export function parseBrowserArgs(args: string[], extra: { valueFlags?: string[]; switchFlags?: string[] } = {}) {
  const browserOptions: BrowserLaunchOptions & { headless: boolean } = { headless: false };
  const values = new Map<string, string>();
  const switches = new Set<string>();
  const seen = new Set<string>();
  const supported = ["--headless", "--slow-mo", "--hold-open-ms", ...(extra.valueFlags ?? []), ...(extra.switchFlags ?? [])];
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (!supported.includes(flag)) {
      throw new Error(`Unknown argument. Supported options: ${supported.join(", ")}.`);
    }
    if (seen.has(flag)) throw new Error(`Duplicate option: ${flag}`);
    seen.add(flag);
    if (flag === "--headless") { browserOptions.headless = true; continue; }
    if (extra.switchFlags?.includes(flag)) { switches.add(flag); continue; }
    const value = args[++index];
    if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for ${flag}.`);
    if (flag === "--slow-mo" || flag === "--hold-open-ms") {
      if (!/^\d+$/.test(value)) throw new Error(`${flag} must be a nonnegative integer in milliseconds.`);
      if (flag === "--slow-mo") browserOptions.slowMo = milliseconds(Number(value), flag, MAX_SLOW_MO);
      else browserOptions.holdOpenMs = milliseconds(Number(value), flag, MAX_HOLD_OPEN);
    } else values.set(flag, value);
  }
  return { browserOptions, values, switches };
}
