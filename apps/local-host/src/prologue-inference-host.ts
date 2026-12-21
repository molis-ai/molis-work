import { resolveConfiguredHome } from "./product-home.js";
import { PrologueInferenceError, type PrologueInferenceClient } from "@molis-ai/molis-work-service-agent-host";
import { homeBinding } from "./home-tables.js";

/** References the existing Home owner. This registry never constructs a Runtime. */
const bindings = homeBinding<PrologueInferenceClient>("prologue-inference");
export function bindPrologueInference(home: string, inference: PrologueInferenceClient): () => void {
  const bound = bindings.get(home);
  if (bound && bound !== inference) throw new PrologueInferenceError("agent.inference.home_in_use", "Inference service already bound to this Home");
  return bindings.bind(home, inference);
}
export async function resolvePrologueInference(homeDirectory = resolveConfiguredHome()): Promise<PrologueInferenceClient> {
  const client = bindings.get(homeDirectory);
  if (!client) throw new PrologueInferenceError("agent.inference.unbound", "Inference service not bound to this Home");
  return client;
}
