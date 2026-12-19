import { homeKey } from "@molis-ai/molis-work-storage";
import { resolveConfiguredHome } from "./product-home.js";
import { PrologueInferenceError, type PrologueInferenceClient } from "@molis-ai/molis-work-service-agent-host";

/** References the existing Home owner. This registry never constructs a Runtime. */
const bindings = new Map<string, PrologueInferenceClient>();
export function bindPrologueInference(home: string, inference: PrologueInferenceClient): () => void {
  const key = homeKey(home);
  if (bindings.has(key) && bindings.get(key) !== inference) throw new PrologueInferenceError("agent.inference.home_in_use", "Inference service already bound to this Home");
  bindings.set(key, inference);
  return () => { if (bindings.get(key) === inference) bindings.delete(key); };
}
export async function resolvePrologueInference(homeDirectory = resolveConfiguredHome()): Promise<PrologueInferenceClient> {
  const client = bindings.get(homeKey(homeDirectory));
  if (!client) throw new PrologueInferenceError("agent.inference.unbound", "Inference service not bound to this Home");
  return client;
}

