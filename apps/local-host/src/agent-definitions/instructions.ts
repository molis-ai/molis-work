import { composeInstructedPrompt, isInstructedPrompt, modelPromptText, type InstructionPrompt, type ModelPromptInput } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { agentDefinitionsErrors, agentDefinitionsFor } from "./agent-definitions.js";
import { modelRoundLocale } from "../reply-language.js";
import { builtinRegistrations } from "./builtin-agents.js";

/** Resolve a named instruction in a Host-bound owner's namespace. */
export function resolveInstructionPrompt(homeDirectory: string, ownerId: string, promptId: string, caller: string): string {
  return agentDefinitionsFor(homeDirectory, builtinRegistrations).instruction(ownerId, promptId, caller, modelRoundLocale(homeDirectory)).body;
}

/** Freeze the selected body before an authorization wait; only an admitted draft records the use of that exact body. */
export function prepareInstructionPrompt(home: string, owner: string, promptId: string, locale: string) {
  let used: (() => void) | undefined;
  const { body } = agentDefinitionsFor(home, builtinRegistrations).instruction(owner, promptId, owner, locale, record => { used = record; });
  return { body, recordUse: () => used?.() };
}

/**
 * The text a model call sends: registered instructions as the person left them (their version, or the default),
 * then the call's data. Plain strings and unregistered prompts are refused instead of passing through silently.
 */
export function resolveModelPrompt(homeDirectory: string | undefined, prompt: ModelPromptInput, caller: string,
  options: { onDispatch?(record: () => void): void } = {}): string {
  if (!isInstructedPrompt(prompt) || !prompt.instruction.owner_id.trim() || !prompt.instruction.prompt_id.trim()) {
    throw agentDefinitionsErrors.invalid("模型调用必须使用已登记的指令 Prompt，不能直接传入裸字符串");
  }
  if (!homeDirectory) {
    return modelPromptText(prompt);
  }
  const definitions = agentDefinitionsFor(homeDirectory, builtinRegistrations);
  let used: (() => void) | undefined;
  const read = definitions.instruction(prompt.instruction.owner_id, prompt.instruction.prompt_id, caller, modelRoundLocale(homeDirectory), record => {
    used = record;
  });
  // The hook that calls this may be asked more than once (a retried dispatch): one prompt use, not one per dispatch attempt.
  const record = () => used?.();
  // A caller that dispatches a model call itself records the use then; every other caller reads the prompt for immediate use.
  if (options.onDispatch) {
    options.onDispatch(record);
  } else {
    record();
  }
  return composeInstructedPrompt(read.body, prompt.data);
}

/** Just the instruction's text as the person left it (their version, or the default), for callers that place it themselves. */
export function registeredInstructionBody(homeDirectory: string | undefined, instruction: InstructionPrompt, caller: string): string {
  if (!homeDirectory) return instruction.body;
  return resolveInstructionPrompt(homeDirectory, instruction.owner_id, instruction.prompt_id, caller);
}

/** The declaration was selected from the exact activation by the caller, never accepted from request data. */
export function declaredInstructionBody(home: string, instruction: InstructionPrompt, caller: string, locale: string,
  deferUse?: (record: () => void) => void): string {
  return agentDefinitionsFor(home, builtinRegistrations)
    .instructionForDeclaration(instruction.owner_id, { ...instruction, kind: "instruction" }, caller, locale, deferUse).body;
}

/**
 * The revision of the person's own version of a registered instruction, or null while the default is in force. A read of the register:
 * it records no use, so it can be asked as often as a cached answer needs to know whether the person has changed the text since.
 */
export function registeredInstructionRevision(homeDirectory: string, instruction: InstructionPrompt): number | null {
  return agentDefinitionsFor(homeDirectory, builtinRegistrations).prompt(`${instruction.owner_id}/${instruction.prompt_id}`).user?.revision ?? null;
}
