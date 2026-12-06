import { realpathSync } from "node:fs";
import path from "node:path";
import { resolveConfiguredHome } from "./product-home.js";
import { PrologueInferenceError, type PrologueInferenceClient } from "@molis-ai/molis-work-service-agent-host";

function homeKey(home: string): string {
  const resolved = path.resolve(home);
  try { return realpathSync(resolved); } catch { return resolved; }
}

/** References the existing Home owner. This registry never constructs a Runtime. */
const bindings = new Map<string, PrologueInferenceClient>();
export function bindPrologueInference(home: string, inference: PrologueInferenceClient): () => void {
  const key = homeKey(home);
  if (bindings.has(key) && bindings.get(key) !== inference) throw new PrologueInferenceError("agent.inference.home_in_use", "这个 Home 已有运行中的推理服务");
  bindings.set(key, inference);
  return () => { if (bindings.get(key) === inference) bindings.delete(key); };
}
export async function resolvePrologueInference(homeDirectory = resolveConfiguredHome()): Promise<PrologueInferenceClient> {
  const client = bindings.get(homeKey(homeDirectory));
  if (!client) throw new PrologueInferenceError("agent.inference.unbound", "这个 Home 的推理服务尚未装配");
  return client;
}

