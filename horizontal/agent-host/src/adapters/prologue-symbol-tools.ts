/**
 * The official coding pack's symbol tool, added to the round's own pack.
 *
 * The pack declares `coding.find-symbol` and names `coding.symbol-index` as the executor the App supplies; this module
 * merges that one tool into the pack a round already carries (its action tools and after-write check), so the SDK still
 * binds one pack per session. The tool is offered only to a role that names `find-symbol`.
 */

import { PAGE_REQUEST_PROPERTIES } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { noSymbolServer, type SaySymbol, type SymbolWord } from "@molis-ai/molis-work-service-code-intelligence";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { CODING_TOOLS, type ToolRunner } from "@prologue/sdk";
import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import type { RoundTool } from "./prologue-action-tools.js";

/** The Host tool name a role declares; `prologueToolName` maps it to the pack tool below. */
export const FIND_SYMBOL_HOST_TOOL = "find-symbol";
/** The coding tool the model calls, from the vendored SDK's coding tools; Work supplies its runner (the symbol index). */
export const FIND_SYMBOL_TOOL = CODING_TOOLS.symbols.name;
/** The executor key Work answers the symbol tool under. */
const SYMBOL_EXECUTOR = "molis.symbol-index";
export const SYMBOL_TOOL_PREFIX = `${FIND_SYMBOL_TOOL}-`;

/**
 * The round's tools with the symbol tool and its runner added; everything else is untouched.
 *
 * The tool keeps the coding tool's parameters but takes a **scoped name**: each session holds its own tools, and a fixed name
 * would be shared by every round. Action tools are scoped the same way.
 */
export function withSymbolTool(input: {
  readonly tools: readonly RoundTool[];
  readonly executors: Readonly<Record<string, ToolRunner>>;
  readonly symbolIndex: ToolRunner;
  readonly name: string;
}): { readonly tools: readonly RoundTool[]; readonly executors: Record<string, ToolRunner> } {
  const registration = CODING_TOOLS.symbols;
  const parameters = { ...registration.parameters, properties: { ...(registration.parameters.properties as Record<string, unknown>),
    ...PAGE_REQUEST_PROPERTIES } };
  return {
    tools: [...input.tools, { executor: SYMBOL_EXECUTOR, registration: { ...registration, name: input.name, parameters,
      description: registration.description + " " + TOOL_PROMPTS.symbolPage.body } }],
    executors: { ...input.executors, [SYMBOL_EXECUTOR]: input.symbolIndex },
  };
}

/** The registered prompt behind each sentence a lookup can answer with. */
const SYMBOL_REPLIES: Readonly<Record<SymbolWord, OwnedPrompt>> = {
  path: TOOL_PROMPTS.symbolPath, outside: TOOL_PROMPTS.symbolOutside, noFile: TOOL_PROMPTS.symbolNoFile, name: TOOL_PROMPTS.symbolName,
  size: TOOL_PROMPTS.symbolSize, noServer: TOOL_PROMPTS.symbolNoServer, missing: TOOL_PROMPTS.symbolMissing, failed: TOOL_PROMPTS.symbolFailed,
  closed: TOOL_PROMPTS.symbolClosed, list: TOOL_PROMPTS.symbolList, locations: TOOL_PROMPTS.symbolLocations, none: TOOL_PROMPTS.symbolNone,
  external: TOOL_PROMPTS.symbolExternal, unknown: TOOL_PROMPTS.symbolUnknown, invalidPage: TOOL_PROMPTS.symbolInvalidPage,
};

/** Says a lookup's answer in the round's registered prompts, counting each one used in the send it belongs to. */
export function symbolReplies(select?: SelectPrompt): SaySymbol {
  return (word, values) => {
    const text = toolReply(SYMBOL_REPLIES[word], select);
    return values ? fillPrompt(text, values) : text;
  };
}

export function unavailableSymbolIndex(reason: "no-server" | "settings", select?: SelectPrompt): ToolRunner {
  return async call => {
    throw new Error(reason === "settings" ? toolReply(TOOL_PROMPTS.symbolSettings, select) : noSymbolServer(call.args.path, symbolReplies(select)));
  };
}
