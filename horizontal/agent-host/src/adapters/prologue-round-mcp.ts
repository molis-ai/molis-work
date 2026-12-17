import { isDeepStrictEqual } from "node:util";
import type { EffectOrigin, ExactRef, Runtime } from "@prologue/sdk";
import type { AgentSkillOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import { mcpConnectionId, type createPrologueMcpLibrary } from "./prologue-mcp.js";
import type { HeldMcpTool, McpDispatch, McpTransport } from "./prologue-mcp-dispatch.js";
import type { PrologueStartInput } from "./prologue-ports.js";

interface Call {
  readonly name: string;
  readonly origin: EffectOrigin;
  readonly held: HeldMcpTool;
  effect?: ExactRef<"effect">;
  used: boolean;
}

/** One round's original tool and source references. A reviewed tool is consumed once by the original SDK transport. */
export function roundMcp(runtime: Runtime, library: ReturnType<typeof createPrologueMcpLibrary>, owner: AgentSkillOwner, input: PrologueStartInput) {
  const refs = new Map(input.mcp_tools?.map(ref => [`mcp:${mcpConnectionId(ref)}/${ref.tool}`, ref]));
  const sources = new Map([...(input.mcp_tools ?? []), ...(input.mcp_sources ?? [])].map(ref => [mcpConnectionId(ref), ref]));
  const calls = new Map<string, Call>(), readers = new Map<string, McpTransport>();
  const dispatch: McpDispatch = {
    tool(name, args, matches) {
      const choices = [...calls.values()].filter(call => !call.used && call.held.tool === name && matches(call.held.transport)
        && isDeepStrictEqual(call.held.args, args)
        && call.effect && runtime.effects.get(call.effect)?.state === "dispatching");
      if (choices.length !== 1) return undefined;
      const call = choices[0]!, held = call.held;
      call.used = true;
      return held;
    },
    read(matches) {
      const possible = [...readers.values()].filter(matches);
      return possible.length === 1 ? possible[0] : undefined;
    },
  };

  return {
    dispatch,
    async prepare(origin: EffectOrigin | undefined, name: string, args: unknown) {
      if (name === "read-mcp-resource") {
        const connection = args && typeof args === "object" && "connection" in args ? args.connection : undefined;
        const source = typeof connection === "string" ? sources.get(connection) : undefined;
        if (!source) throw new Error("MCP source not selected for this run");
        const transport = await library.holdTransport(owner, source);
        await transport.control.beforeEffect(); transport.control.assertCurrent();
        readers.set(transport.connection, transport);
        return;
      }
      if (!name.startsWith("mcp:")) return;
      const ref = refs.get(name), key = origin?.toolCall;
      if (!ref || !key || !origin?.run || origin.session !== input.session_id || !args || typeof args !== "object" || Array.isArray(args)) {
        throw new Error("MCP tool not selected or call unavailable");
      }
      if (calls.has(key)) throw new Error("MCP call ID already in use");
      const held = await library.holdTool(owner, ref, args as Record<string, unknown>);
      // A role that may not change anything calls only what the person trusts to read now (D-22), checked at each call.
      if (input.provenance.frozen.execution !== "operate" && !held.trusted_read) throw new Error("This role may only call trusted read-only MCP tools");
      await held.beforeEffect(); held.assertCurrent();
      calls.set(key, { name, origin, held, used: false });
      return held.trusted_read;
    },
    approval(effect: ExactRef<"effect">, origin: EffectOrigin | undefined, name: string, args: unknown) {
      const call = origin?.toolCall && calls.get(origin.toolCall);
      if (!call || call.name !== name || call.origin.run !== origin?.run || call.origin.session !== origin?.session
        || !isDeepStrictEqual(args, call.held.args) || call.effect && call.effect.id !== effect.id) return undefined;
      call.effect = effect;
      return call.held;
    },
    release(callId: string) { calls.delete(callId); },
  };
}

export type RoundMcp = ReturnType<typeof roundMcp>;
