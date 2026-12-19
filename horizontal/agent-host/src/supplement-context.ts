import { createHash, randomUUID } from "node:crypto";
import type { AgentInputSend } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { AgentExecutionReminderFacts } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { fencedMaterialText, type OwnedPrompt, type PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { promptHash } from "@molis-ai/molis-work-service-prompts";
import { agentErrors } from "./errors.js";

export type SupplementClause = Pick<OwnedPrompt, "owner_id" | "prompt_id"> & { readonly class: "internal"; readonly hash: string };
const mark = Symbol("Host supplement");

/** Only the Host holds this mark. JSON sent through actions cannot name instructions or authorize manual Skills. */
export interface SupplementContext {
  readonly clauses: readonly SupplementClause[];
  /** Selected, editable role bodies frozen with this complete supplement, independent of later edits. */
  readonly roles?: readonly PromptUse[];
  readonly named: readonly SkillSelection[];
  readonly categories: readonly string[];
  /** A platform reminder (62-4B-1f): which one and the facts it was given on, so a page says so without reading the model's wording. */
  readonly reminder?: AgentExecutionReminderFacts;
}
type Marked = AgentInputSend & { [mark]?: SupplementContext };

export function hostSupplement(input: AgentInputSend, prompts: readonly OwnedPrompt[], named: readonly SkillSelection[] = [],
  categories?: ReadonlySet<string>, roles?: readonly PromptUse[]): AgentInputSend {
  if (!prompts.length && !named.length && !categories?.size && !roles?.length) return input;
  const clauses = prompts.map(({ owner_id, prompt_id, body, class: kind }): SupplementClause => {
    if (kind !== "internal") throw agentErrors.capability_unavailable("Supplements may reference only registered internal directives", { key: "common.error.invalid" });
    return { owner_id, prompt_id, class: kind, hash: promptHash(body) };
  });
  const marked: Marked = { ...input, key: input.key ?? `host.${randomUUID()}`, source: "host",
    [mark]: { clauses, ...(roles?.length ? { roles: structuredClone(roles) } : {}), named: structuredClone(named), categories: [...(categories ?? [])] } };
  return marked;
}

export const supplementContext = (input: Marked): SupplementContext | undefined => input[mark];

/** Join the Host's snapshot to the SDK input by its original key and exact payload, never by the wording of a message. */
export function supplementIdentity(key: string, text: string): string {
  return createHash("sha256").update(key).update("\0").update(text).digest("hex");
}

/** The SDK compares the exact text on a retry, including the fence. Bind a keyed fence to the
 * complete material, so its author cannot insert the closing marker by knowing the input id. */
export function supplementMaterial(data: unknown, key?: string) {
  return fencedMaterialText(data, key ? "MATERIALS_" + supplementIdentity(key, JSON.stringify(data)) : undefined);
}
