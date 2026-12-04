import type { AgentMemoryCaller } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";

type Options = NonNullable<PrologueNodeAdapterOptions["memory"]>;
type Scope = { scope: "user" | "project" | "character"; owner: string };
type Request = Parameters<Options["authorize"]>[1];

/**
 * Explicit owner grants for the public Node adapter, answered once per memory operation over every scope it touches.
 * No default Home, model, or globally permitted scope.
 */
export function currentMemoryOptions(input: {
  appId: string;
  scopesFor(caller: AgentMemoryCaller): readonly Scope[];
  allowed?(caller: AgentMemoryCaller): boolean;
  beforeAuthorize?(caller: AgentMemoryCaller, request: Request): Promise<boolean>;
  callerForSession?: Options["callerForSession"];
}): Options {
  const operations: readonly Request["operation"][] = ["save", "propose", "accept", "read", "manage-read", "delete"];
  const contextAllowed = (caller: AgentMemoryCaller) => caller.consumer === "ui" && caller.current_scene === "coding"
    && caller.purpose === "management" && (input.allowed?.(caller) ?? true);
  const scopeAllowed = (caller: AgentMemoryCaller, target: { scope: string; owner: string }) => input.scopesFor(caller)
    .some(scope => scope.scope === target.scope && scope.owner === target.owner);
  return {
    policy: { version: 1, preset: "manual", taxonomy: { version: 1,
      scenes: { values: [{ id: "coding", label: "Coding" }], default: ["coding"] },
      kinds: { values: [{ id: "convention", label: "Convention" }, { id: "preference", label: "Preference" }], default: "convention" },
      lifecycles: { values: [{ id: "long-term", label: "Long term", retention: "persistent" },
        { id: "session", label: "Session", retention: "session" }], default: "long-term" },
      extra: [{ id: "topic", label: "Topic", cardinality: "many", values: [{ id: "format", label: "Format" }] }],
    }, matrix: { default: { actions: ["read", "write", "approve"], formation: [], read: { modes: ["explicit", "task"] } } } },
    authorize: async (caller, request) => {
      if (input.beforeAuthorize && !await input.beforeAuthorize(caller, request)) return { allowed: false };
      return { allowed: contextAllowed(caller) && request.appId === input.appId
        && request.context.consumer === caller.consumer && request.context.currentScene === caller.current_scene
        && request.context.purpose === caller.purpose && operations.includes(request.operation)
        && request.scopes.every(scope => scopeAllowed(caller, scope)) };
    },
    callerForSession: input.callerForSession ?? (async () => undefined),
  };
}
