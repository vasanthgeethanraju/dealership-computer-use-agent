import { fileURLToPath } from "node:url";
import { config as dotenv } from "dotenv";
import OpenAI from "openai";
import type { ComputerApi } from "./agent.js";

export interface AgentConfig { apiKey: string; model: string }
export type ApiFailureKind = "authentication" | "quota" | "other";
export function classifyApiFailure(error: unknown): ApiFailureKind {
  if (!error || typeof error !== "object") return "other";
  if ("status" in error && error.status === 401) return "authentication";
  if ("code" in error && error.code === "insufficient_quota") return "quota";
  return "other";
}

export function readAgentConfig(env: NodeJS.ProcessEnv): AgentConfig {
  const apiKey = env.OPENAI_API_KEY?.trim();
  const model = env.OPENAI_MODEL?.trim();
  if (!apiKey || apiKey === "your_openai_api_key_here") {
    throw new Error("Set OPENAI_API_KEY in the existing .env file before running agent:demo.");
  }
  if (!model || model === "your_openai_model_here") {
    throw new Error("Set OPENAI_MODEL in .env to an available native-computer model, for example gpt-6.2-sol.");
  }
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(model) || model.startsWith("sk-") || model === "computer-use-preview") {
    throw new Error("OPENAI_MODEL must name a native-computer model; the legacy preview model is unsupported.");
  }
  return { apiKey, model };
}

export function loadAgentConfig(): AgentConfig {
  dotenv({ path: fileURLToPath(new URL("../.env", import.meta.url)) });
  return readAgentConfig(process.env);
}

export function createComputerApi(config: AgentConfig): ComputerApi {
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: "https://api.openai.com/v1",
    maxRetries: 0,
    timeout: 30_000,
    logLevel: "off",
  });
  return { create: (request, options) => client.responses.create(request, options) };
}

// Never log SDK errors directly: they can contain request bodies or credentials.
export function describeApiError(error: unknown): string {
  const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (status === 401) return "OpenAI authentication failed. Check the API key locally in .env; do not share it.";
  if (status === 403) return "OpenAI access denied. Check project permissions and model access.";
  if (status === 429 && code === "insufficient_quota") {
    return "OpenAI API quota is insufficient. Check API billing, credits, and project spending limits before trying again.";
  }
  if (status === 429) return "OpenAI rate limit reached. Wait and retry manually; this run will not retry automatically.";
  if (status === 400 || status === 404 || status === 422) {
    return "OpenAI rejected the model or native-computer request. Confirm OPENAI_MODEL supports tools: [{ type: 'computer' }] and is available to your API project (example: gpt-6.2-sol).";
  }
  return "OpenAI request failed or timed out. Check connectivity and API service availability; no automatic retry was attempted.";
}
