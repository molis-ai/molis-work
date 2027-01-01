import type { Runtime, ToolRunner } from "@prologue/sdk";
import type { RoundTool } from "./prologue-action-tools.js";
import type { AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createCodeIntelligence } from "@molis-ai/molis-work-service-code-intelligence";
import { isProtectedWorkspacePath } from "./prologue-common.js";
import { FIND_SYMBOL_HOST_TOOL, SYMBOL_TOOL_PREFIX, symbolReplies, unavailableSymbolIndex, withSymbolTool } from "./prologue-symbol-tools.js";
import type { PrologueNodeAdapterOptions, RoundState } from "./prologue-node-kit.js";
import type { PrologueStartInput } from "./prologue.js";
import { registerWriteChecks } from "./prologue-write-checks.js";

/** Context handed to a round extension when preparing per-round tools, hooks, and resources. */
export interface RoundExtensionPrepareContext {
  readonly runtime: Runtime;
  readonly state: RoundState;
  readonly options: PrologueNodeAdapterOptions;
  readonly input: Pick<PrologueStartInput, "action_gateway" | "actions" | "root_path" | "session_id" | "selectPrompt">
    & { character: Pick<PrologueStartInput["character"], "tools"> };
  /** The round was given nothing to act on (pure inference): no extension adds a tool to it. */
  readonly bare: boolean;
  readonly packScope: string | undefined;
  /** Whether the conversation's work may reach the network now. */
  readonly networkOpen: () => boolean;
  readonly signal?: AbortSignal;
}

/** A single scoped dynamic tool augmentation contributed by a round extension. */
export interface RoundExtensionToolAugmentation {
  readonly hostTool?: string;
  readonly name: string;
  apply(target: { readonly tools: readonly RoundTool[]; readonly executors: Readonly<Record<string, ToolRunner>> }): {
    readonly tools: readonly RoundTool[];
    readonly executors: Record<string, ToolRunner>;
  };
}

/** Live resources prepared by a round extension for one round, with idempotent teardown. */
export interface PreparedRoundExtension {
  readonly tools: readonly RoundExtensionToolAugmentation[];
  readonly hooks: readonly (() => void)[];
  readonly excludedHostTools?: readonly string[];
  readonly codeIntelligenceReadiness?: () => Promise<AgentFrozenStart["code_intelligence"] | undefined>;
  close(): Promise<void>;
}

/**
 * Per-round lifecycle extension attached to generic round setup (`prologue-round-gateway.ts`), keeping
 * scenario-specific tools, hooks, and background resources out of the generic gateway.
 */
export interface RoundExtension {
  readonly id: string;
  contributesTools(context: Omit<RoundExtensionPrepareContext, "packScope">): boolean;
  prepare(context: RoundExtensionPrepareContext): PreparedRoundExtension;
}

/**
 * Workspace code intelligence + pre-review write-check hook extension.
 *
 * The symbol tool is always declared to a role that names `find-symbol` in a round given a folder, whatever else it holds:
 * a person with no language server configured gets an explicit error rather than a silently vanishing tool.
 * Servers start on first use and are closed idempotently when the round ends or fails setup.
 */
const codeIntelligenceRoundExtension: RoundExtension = {
  id: "code-intelligence",
  contributesTools(context) {
    return !context.bare
      && context.input.root_path !== undefined
      && context.input.character.tools.includes(FIND_SYMBOL_HOST_TOOL);
  },
  prepare(context) {
    const wantsSymbols = this.contributesTools(context) && context.packScope !== undefined;
    if (!wantsSymbols) {
      return {
        tools: [],
        hooks: [],
        excludedHostTools: [FIND_SYMBOL_HOST_TOOL],
        close: async () => {},
      };
    }
    const { runtime, state, options, input, packScope } = context;
    const codeServers = options.codeIntelligence;
    const codeProblem = codeServers?.problem;
    const codeIntelligence = codeServers !== undefined
      ? createCodeIntelligence({
        servers: codeServers.servers,
        say: symbolReplies(input.selectPrompt),
        protectedPath: isProtectedWorkspacePath,
        rootPath: input.root_path!,
        findProgram: codeServers.findProgram,
        // Q5: a server that is not installed is fetched into this Home's isolated tools root, only if the person allowed it.
        ...(codeServers.toolsRoot === undefined ? {} : {
          tools: {
            root: codeServers.toolsRoot,
            allow: () => codeServers.downloadsAllowed === true && context.networkOpen(),
            ...(codeServers.registry === undefined ? {} : { registry: codeServers.registry }),
          },
        }),
      })
      : undefined;
    const hooks: Array<() => void> = [], { session_id } = input;
    // A round that writes also has its writes formatted and checked before review (A4-2), with the same servers; off when it ends.
    const writes = codeIntelligence !== undefined && input.character.tools.some(tool => tool === "write" || tool === "edit-file");
    if (writes) {
      try {
        hooks.push(registerWriteChecks(runtime, state.writeChecks, {
          sessionId: input.session_id,
          rootPath: input.root_path!,
          intelligence: codeIntelligence, signal: context.signal,
        }));
        const look = codeIntelligence.checkLanded;
        state.landedLooks.set(session_id, look);
        hooks.push(() => { if (state.landedLooks.get(session_id) === look) state.landedLooks.delete(session_id); });
      } catch (error) {
        void codeIntelligence.close().catch(() => undefined);
        throw error;
      }
    }
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      for (const unhook of hooks) unhook();
      await codeIntelligence?.close();
    };
    const symbolToolName = SYMBOL_TOOL_PREFIX + packScope;
    const symbolIndex = codeIntelligence && codeProblem === undefined
      ? codeIntelligence.symbolIndex
      : unavailableSymbolIndex(codeProblem === undefined ? "no-server" : "settings", input.selectPrompt);
    const tools: readonly RoundExtensionToolAugmentation[] = [{
      hostTool: FIND_SYMBOL_HOST_TOOL,
      name: symbolToolName,
      apply: target => withSymbolTool({
        tools: target.tools,
        executors: target.executors,
        symbolIndex,
        name: symbolToolName,
      }),
    }];
    const codeIntelligenceReadiness = codeIntelligence
      ? () => (codeProblem !== undefined
        ? Promise.resolve({ problem: codeProblem, languages: [] })
        : codeIntelligence.readiness().catch(() => undefined))
      : undefined;
    return { tools, hooks, ...(codeIntelligenceReadiness ? { codeIntelligenceReadiness } : {}), close };
  },
};

export const DEFAULT_ROUND_EXTENSIONS: readonly RoundExtension[] = [codeIntelligenceRoundExtension];

/**
 * Prepare a list of round extensions into a single composite handle. If any extension throws during preparation,
 * all already-prepared extensions are closed before rethrowing.
 */
export function prepareRoundExtensions(
  extensions: readonly RoundExtension[],
  context: RoundExtensionPrepareContext,
): PreparedRoundExtension {
  const prepared: PreparedRoundExtension[] = [];
  try {
    for (const extension of extensions) {
      prepared.push(extension.prepare(context));
    }
  } catch (error) {
    for (const item of prepared.reverse()) {
      for (const unhook of item.hooks) unhook();
      void item.close().catch(() => undefined);
    }
    throw error;
  }
  const tools = prepared.flatMap(item => item.tools);
  const hooks = prepared.flatMap(item => item.hooks);
  const excludedHostTools = prepared.flatMap(item => item.excludedHostTools ?? []);
  const readinessEntry = prepared.find(item => item.codeIntelligenceReadiness !== undefined);
  let closed = false;
  return {
    tools,
    hooks,
    ...(excludedHostTools.length ? { excludedHostTools } : {}),
    ...(readinessEntry?.codeIntelligenceReadiness ? { codeIntelligenceReadiness: readinessEntry.codeIntelligenceReadiness } : {}),
    async close() {
      if (closed) return;
      closed = true;
      const cleanupFailures: unknown[] = [];
      for (const item of [...prepared].reverse()) {
        try {
          await item.close();
        } catch (failure) {
          cleanupFailures.push(failure);
        }
      }
      if (cleanupFailures.length === 1) throw cleanupFailures[0];
      if (cleanupFailures.length > 1) throw new AggregateError(cleanupFailures, "Round extension cleanup failed");
    },
  };
}
