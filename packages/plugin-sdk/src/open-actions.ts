import { isRecord } from "./json-value.js";

// Who may call an action whose declaration does not say. On its own, without the Manifest rules, because a page reads its plugin's
// `manifest.json` as it was written (`toolPage`) and has to come to the same answer as the Host that checked it.

/**
 * An action that does not say who may call it is the person's and their AI's alike (decision 153): keeping the AI out is what has to be written. What
 * waits for a person's own decision stays theirs. Being offered is not being allowed: whether the AI may do it, and whether it asks first, is the
 * permission service's answer as for any other action. A definition that says it is handed back as it is.
 */
export function withAudiences<T>(definition: T): T {
  if (!isRecord(definition) || !isRecord(definition.action) || definition.action.audiences !== undefined) return definition;
  return { ...definition, action: { ...definition.action, audiences: definition.action.requires_trusted_decision === true ? ["user"] : ["user", "agent"] } };
}
