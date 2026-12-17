import { internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createHash } from "node:crypto";
import { promptErrors } from "@molis-ai/molis-work-contracts/services/prompts";

/** The hash a body is known by. It stands in for a version: a body that changed has another hash, and nobody has to raise anything. */
export function promptHash(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

/** One prompt from a shared base and what is added to it: each part whole, in order, one blank line between. */
export function composePrompt(base: string, ...sections: readonly string[]): string {
  return [base, ...sections].map(part => part.trim()).filter(Boolean).join("\n\n");
}

/**
 * Put a call's values into a body's `{{name}}` places. Only values the program computes belong here (a limit, a tool's name): a person's
 * or a material's text goes in the call's data, never into instructions. A place without a value is refused rather than sent as it is.
 */
export function fillPrompt(body: string, params: Readonly<Record<string, string | number>>): string {
  return body.replace(/\{\{([a-z][a-z0-9_]*)\}\}/gu, (_place, name: string) => {
    if (!Object.hasOwn(params, name)) throw promptErrors.invalid(`Prompt parameter ${name} has no value`, { key: "common.error.invalid" }, { parameter: name });
    return String(params[name]);
  });
}

/** A single template at the end of the dynamic system segment (specs/prompt-governance §3.3). */
export const REPLY_LANGUAGE = internalPrompt("system:agent-host", "reply-language",
  "Reply language: {{language}}. Write every reply to the person in {{language}}, including short progress notes before and after tool calls, "
  + "even when they type in another language or the materials and methods you were given are in another language. "
  + "If the person explicitly asks for another language, use that one. Do not translate the person's own content or earlier conversation unless they ask.");

export function replyLanguageLine(language: string): string {
  const name = language.trim();
  if (!name) throw promptErrors.invalid("The reply language has no name", { key: "common.error.invalid" });
  return fillPrompt(REPLY_LANGUAGE.body, { language: name });
}

/** A delivery part is internal to the Host. Only the Host can attach the dynamic reply clause. */
export type InstructionPart = {
  readonly body: string;
  readonly on_demand_id?: string;
  readonly prompt_id?: string;
  readonly position?: "round_tail" | "after_character";
};

/** Plan with the same template for every UI language. Its two unfilled slots reserve space for
 * every shipped language name. The wire and the final SDK window check still use the actual text. */
export function instructionBudgetText(part: InstructionPart): string {
  return part.position === "round_tail" && part.prompt_id === REPLY_LANGUAGE.prompt_id ? REPLY_LANGUAGE.body : part.body;
}
