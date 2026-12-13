import { extname } from "node:path";
import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../tool-prompts.js";
/**
 * The official coding pack's symbol tool, added to the round's own pack.
 *
 * The pack declares `coding.find-symbol` and names `coding.symbol-index` as the executor the App supplies; this module
 * merges that one tool into the pack a round already carries (its action tools and after-write check), so the SDK still
 * binds one pack per session. The tool is offered only to a role that names `find-symbol`.
 */

import { PAGE_REQUEST_PROPERTIES } from "@molis-ai/molis-work-contracts/platform/refresh";
import { CODING_EXECUTORS, OFFICIAL_CODING_PACK, type ScenarioPack, type ToolRunner } from "@prologue/sdk";

/** The Host tool name a role declares; `prologueToolName` maps it to the pack tool below. */
export const FIND_SYMBOL_HOST_TOOL = "find-symbol";
const symbolPackTool = OFFICIAL_CODING_PACK.tools?.find((one) => one.executor === CODING_EXECUTORS.symbols);
/** The pack tool the model calls, derived from the vendored SDK's official coding pack. */
export const FIND_SYMBOL_TOOL = symbolPackTool?.registration.name ?? FIND_SYMBOL_HOST_TOOL;
export const SYMBOL_TOOL_PREFIX = `${FIND_SYMBOL_TOOL}-`;

/**
 * `pack` with the symbol tool and its executor added; everything else in the pack is untouched.
 *
 * The tool keeps the coding pack's parameters and executor contract but takes a **scoped name**: Molis binds one pack per
 * session and the tool catalog keeps one registration per name for the Runtime's whole life, so a fixed name could only
 * ever belong to the first round. Action tools and the after-write check are scoped the same way.
 */
export function withSymbolTool(input: {
  readonly pack: ScenarioPack;
  readonly executors: Readonly<Record<string, ToolRunner>>;
  readonly symbolIndex: ToolRunner;
  readonly name: string;
}): { readonly pack: ScenarioPack; readonly executors: Record<string, ToolRunner> } {
  const tool = symbolPackTool;
  if (tool === undefined) throw new Error(`the vendored coding pack no longer declares ${CODING_EXECUTORS.symbols}`);
  const executor = CODING_EXECUTORS.symbols;
  const registration = tool.registration;
  const parameters = { ...registration.parameters, properties: { ...(registration.parameters.properties as Record<string, unknown>),
    ...PAGE_REQUEST_PROPERTIES } };
  return {
    pack: {
      ...input.pack,
      needs: {
        // The symbol tool reads through the workspace capability; the pack must say so, or an unsatisfied Host would find out late.
        hostCapabilities: [...new Set([...(input.pack.needs?.hostCapabilities ?? []), ...(OFFICIAL_CODING_PACK.needs?.hostCapabilities ?? []).filter(one => one === "workspace.read")])],
      },
      permissions: { ...input.pack.permissions, tools: [...new Set([...(input.pack.permissions?.tools ?? []), input.name])] },
      tools: [...(input.pack.tools ?? []), { ...tool, registration: { ...registration, name: input.name, parameters,
        description: registration.description + " " + TOOL_PROMPTS.symbolPage.body } }],
    },
    executors: { ...input.executors, [executor]: input.symbolIndex },
  };
}

/** Keep the file type as data. The path and the Host's configuration diagnostics stay out of the refusal. */
export function noSymbolServer(file: unknown, select?: SelectPrompt): string {
  const extension = typeof file === "string" ? extname(file) : "";
  return `${toolReply(TOOL_PROMPTS.symbolNoServer, select)} ${JSON.stringify({ extension: extension || null })}`;
}

export function unavailableSymbolIndex(reason: "no-server" | "settings", select?: SelectPrompt): ToolRunner {
  return async call => {
    throw new Error(reason === "settings" ? toolReply(TOOL_PROMPTS.symbolSettings, select) : noSymbolServer(call.args.path, select));
  };
}
