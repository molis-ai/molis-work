import { ActionError, requireSynchronous, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionLocale, type HostOfferedOriginalInput, parseExactActionReferences } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionClient, PluginJobControl, PluginRouteBinding, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pageCaller, bindOwnerPluginAction } from "@molis-ai/molis-work-plugin-sdk";
import { displayCatalog } from "./skills.js";
import { codingInteractionData } from "./interaction-data.js";
import { codingRouteActions } from "./route-actions.js";
import type { CodingExecution } from "./routes.js";
import { agentHostCapabilities, type AgentDraftTextRequest, type AgentDraftTextResult, type AgentMcpToolRef, type AgentMcpSourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { text } from "./run-inputs.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { codingErrors } from "./words.js";
import { projectDirectoryActions, type ProjectDirectories, type ProjectDirectory } from "@molis-ai/molis-work-contracts/modules/projects";

export type CodingBeforeWrite = (() => Promise<void>) & { assert_current(): void; signal?: AbortSignal; original_input?: HostOfferedOriginalInput };
type Control = Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current" | "original_input">;
/** Carry the original route fence to a dependency action. */
export function codingActionControl(beforeWrite: CodingBeforeWrite): Control {
  return { signal: beforeWrite.signal, beforeEffect: beforeWrite, assert_authority_current: beforeWrite.assert_current };
}
/** Dependency actions keep the request's or job's fence, as well as any control supplied by their caller. */
export function codingActions(context: PluginStartContext, beforeWrite: CodingBeforeWrite): PluginActionClient {
  const actions = context.services!.actions!;
  return { ...actions, invoke: (definition, input, control, transport) => actions.invoke(definition, input, { ...control,
    signal: beforeWrite.signal && control?.signal ? AbortSignal.any([beforeWrite.signal, control.signal]) : beforeWrite.signal ?? control?.signal,
    beforeEffect: async () => { await control?.beforeEffect(); await beforeWrite(); },
    assert_authority_current: () => {
      requireSynchronous(control?.assert_authority_current?.(), "Final authority check must be synchronous");
      beforeWrite.assert_current();
    },
  }, transport) };
}
/** A job's writes answer to the job (PG-038): it still runs, the activation is live, and the installation still grants what the job needs. */
export function codingJobWrite(control: PluginJobControl): CodingBeforeWrite {
  return Object.assign(() => control.beforeEffect(), { assert_current: () => control.assert_authority_current(), signal: control.signal });
}
type Handler = (request: PluginRouteRequest, api: PluginActionClient, execution: CodingExecution, beforeWrite: CodingBeforeWrite, control: Pick<ActionExecutionContext, "provideSubjectState"> & { reader: string }) => Promise<unknown>;
/** What an action with no route of its own runs with. `routed` answers through one of the routes' handlers, under this action's fence. */
export interface CodingActionCall {
  readonly api: PluginActionClient;
  readonly execution: CodingExecution;
  readonly beforeWrite: CodingBeforeWrite;
  routed(route_id: string, request: Pick<PluginRouteRequest, "method" | "params" | "query" | "body">): Promise<unknown>;
}

/**
 * Transport and per-call control. The execution is the activation's own, the same object for a request and for the background
 * work it sets off: a write is fenced by the `beforeWrite` the caller hands the store (`store.ts`), which the platform checks
 * again inside the transaction, not by wrapping every store call.
 */
export function codingRouteEntry(context: PluginStartContext, execution: CodingExecution, actions: ActionHandlerBinding[],
  failure: (error: unknown) => { status: number; body: unknown }) {
  const check = (control?: Control, ownerCheck?: () => Promise<void>, permissions: readonly string[] = []): CodingBeforeWrite => {
    const assert_current = () => {
      control?.signal?.throwIfAborted();
      for (const permission of permissions) context.requireGrant(permission);
      requireSynchronous(control?.assert_authority_current?.(), "Final authority check must be synchronous");
    };
    return Object.assign(async () => { if (ownerCheck) await ownerCheck(); else await control?.beforeEffect(); assert_current(); }, { assert_current, signal: control?.signal, original_input: control?.original_input });
  };
  const execute = async (request: PluginRouteRequest, beforeWrite: CodingBeforeWrite, locale: ActionLocale | undefined) => {
    if (!context.services?.actions || !context.project_id) throw new ActionError("actions.unredeemed", "Coding entry requires actions and a project", { text_key: "common.error.unavailable" });
    if (request.method !== "GET") await beforeWrite();
    beforeWrite.assert_current();
    return { api: codingActions(context, beforeWrite), execution: { ...execution, locale } };
  };
  const page = (body: unknown, request: PluginRouteRequest) => {
    return codingInteractionData(body, context.services?.interaction, () => displayCatalog(context.services?.actions, request.execution));
  };
  const routeReader = JSON.stringify([context.project_id, context.actor_id, context.install_id]);
  const handlers = new Map<string, Handler>();
  const route = (route_id: string, handle: Handler): PluginRouteBinding => {
    handlers.set(route_id, handle);
    const action = codingRouteActions[route_id];
    if (action) {
      const binding = bindOwnerPluginAction(context, action.definition, async () => {});
      actions.push({ ...binding, handle: (caller, input) => bindOwnerPluginAction(context, action.definition, async (value, ownerCheck) => {
        const request = { ...action.toRequest(value), pathname: "", actor_id: context.actor_id! };
        const beforeWrite = check(caller, ownerCheck, action.definition.action.permissions), { api, execution } = await execute(request, beforeWrite, caller.locale);
        return handle(request, api, execution, beforeWrite, { provideSubjectState: caller.provideSubjectState, reader: pageCaller(caller) });
      }).handle(caller, input) });
    }
    return { route_id, async handle(request) {
      try {
        if (!context.actor_id || request.actor_id !== context.actor_id) throw new ActionError("actions.forbidden", "Route actor does not match the activation", { text_key: "common.error.forbidden" });
        if (action) {
          if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Action service is missing", { text_key: "common.error.unavailable" });
          // Only the page requests localized interaction data. Direct action callers keep the original facts.
          return { status: 200, body: await page(await context.services.actions.invoke(action.definition, action.toInput(request), request.execution), request) };
        }
        const beforeWrite = check(request.execution), { api, execution } = await execute(request, beforeWrite, request.execution?.locale);
        return { status: 200, body: await page(await handle(request, api, execution, beforeWrite, { reader: routeReader }), request) };
      } catch (error) { return failure(error); }
    } };
  };
  /**
   * An action with no route (a protocol Coding takes on, `executor.ts`), fenced as a route's action is: by the caller's checks, its own
   * permissions and this activation. It may answer through a route's handler in-process, under its own fence, so both entries run one code.
   */
  const action = <Input, Output>(definition: ActionDefinition<Input, Output>, handle: (input: Input, call: CodingActionCall) => Promise<Output>): void => {
    const bound = (caller?: ActionExecutionContext) => bindOwnerPluginAction(context, definition, async (value, ownerCheck) => {
      const beforeWrite = check(caller, ownerCheck, definition.action.permissions);
      const { api, execution } = await execute({ method: definition.operation === "query" ? "GET" : "POST", pathname: "", params: {}, query: {}, body: {}, actor_id: context.actor_id! }, beforeWrite, caller?.locale);
      const routed: CodingActionCall["routed"] = (route_id, request) => {
        const handler = handlers.get(route_id);
        if (!handler) throw new ActionError("actions.unredeemed", `Missing Coding handler for ${route_id}`, { text_key: "common.error.unavailable" });
        return handler({ ...request, pathname: "", actor_id: context.actor_id! }, api, execution, beforeWrite, { reader: caller ? pageCaller(caller) : routeReader });
      };
      return handle(value, { api, execution, beforeWrite, routed });
    });
    actions.push({ ...bound(), handle: (caller, input) => bound(caller).handle(caller, input) });
  };
  return Object.assign(route, { action });
}

// Merged from drafts.ts
/**
 * One of Coding's three drafts (the commit message, the digest of earlier rounds, an untitled session's title): the platform's draft action, reached
 * like every other provider's action, under the caller's fence. Whether Coding may call it is the Host's permission service's
 * answer (`local_write`, allowed by default within the space; refused with `actions.plugin_permission` once the person denies it),
 * and a refusal stops only these three drafts (PG-035, batch 113 P 0a).
 */
export function codingDraft(context: PluginStartContext, input: AgentDraftTextRequest, beforeWrite: CodingBeforeWrite): Promise<AgentDraftTextResult> {
  if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Action service is missing", { text_key: "common.error.unavailable" });
  return context.services.actions.invoke(agentHostCapabilities.draftText, input, codingActionControl(beforeWrite));
}

// Merged from route-selections.ts
/** What Coding's routes read from a request and from the session's saved choices, checked before it reaches the Host. */
export function bodyOf(request: PluginRouteRequest): Record<string, unknown> {
  if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) return {};
  return request.body as Record<string, unknown>;
}
export function savedActions(context: PluginStartContext, id: string) {
  const value = context.services?.storage?.get(`actions:${id}`);
  return typeof value === "string" ? parseExactActionReferences(JSON.parse(value)) : [];
}
const token = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256;
/** One exact Skill reference as the shared catalog gives it (`skills.catalog.list@1`); the Host checks that it is current when the round starts. */
function skillRef(item: unknown): SkillSelection {
  const { source, skill_id, install_id } = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
  const { kind, plugin_id } = (source && typeof source === "object" ? source : {}) as Record<string, unknown>;
  if (kind !== "plugin" || !token(plugin_id) || !token(skill_id) || !token(install_id)) throw codingErrors.invalid("Invalid skill reference", { key: "common.error.invalid" });
  return { source: { kind, plugin_id }, skill_id, install_id };
}
/** The Skills a round or a session names: each exact selection once. */
export function skillSelection(value: unknown): SkillSelection[] {
  if (!Array.isArray(value)) throw codingErrors.invalid("Invalid skill selection list", { key: "common.error.invalid" });
  const refs = value.map(skillRef);
  if (new Set(refs.map(skillSelectionKey)).size !== refs.length) throw codingErrors.invalid("Duplicate skill selection", { key: "coding.server.skill-repeat" });
  return refs;
}
/** The session's own choice of Skills (`skills:<session>`), none when it has made none. */
export function savedSkills(context: PluginStartContext, id: string): SkillSelection[] {
  const value = context.services?.storage?.get(`skills:${id}`);
  return typeof value === "string" ? skillSelection(JSON.parse(value)) : [];
}
/**
 * A round's Skills (specs/capability-pack/contract-design.md §2.3): what the delegating round hands over, then the session's own choice,
 * each whole reference once. Neither replaces the other; more than the limit is refused where the round starts (`skillSelection`).
 */
export function mergedSkills(delegated: readonly SkillSelection[], saved: readonly SkillSelection[]): SkillSelection[] {
  const seen = new Set<string>(), merged: SkillSelection[] = [];
  for (const ref of [...delegated, ...saved]) {
    if (seen.has(skillSelectionKey(ref))) continue;
    seen.add(skillSelectionKey(ref));
    merged.push(ref);
  }
  return merged;
}
export function mcpSelection(value: unknown): AgentMcpToolRef[] {
  if (!Array.isArray(value)) throw codingErrors.invalid("Invalid MCP tool list", { key: "common.error.invalid" });
  const refs = value.map(item => {
    if (!item || typeof item !== "object") throw codingErrors.invalid("Invalid MCP tool reference", { key: "common.error.invalid" });
    const entry = item as Record<string, unknown>;
    if (!Number.isInteger(entry.configuration_version) || Number(entry.configuration_version) < 1) throw codingErrors.invalid("Invalid MCP configuration version", { key: "common.error.invalid" });
    return { configuration_version: entry.configuration_version as number, server: text(entry.server, "coding.field.mcp-server"), tool: text(entry.tool, "coding.field.mcp-tool"), version: text(entry.version, "coding.field.mcp-version") };
  });
  if (new Set(refs.map(ref=>JSON.stringify([ref.server,ref.tool]))).size !== refs.length) throw codingErrors.invalid("Duplicate MCP tool", { key: "coding.server.mcp-tool-repeat" });
  return refs;
}
export function mcpSources(value: unknown): AgentMcpSourceRef[] {
  if(!Array.isArray(value)) throw codingErrors.invalid("Invalid MCP source list", { key: "common.error.invalid" });
  const refs=value.map(item=>{
    if(!item || typeof item!=="object" || !Number.isInteger(item.configuration_version) || item.configuration_version<1) throw codingErrors.invalid("Invalid MCP source version", { key: "common.error.invalid" });
    return {server:text(item.server,"coding.field.mcp-source"),configuration_version:item.configuration_version as number};
  });
  if(new Set(refs.map(ref=>ref.server)).size!==refs.length) throw codingErrors.invalid("Duplicate MCP source", { key: "coding.server.mcp-source-repeat" });
  return refs;
}
/** A capability this host does not offer reads as nothing chosen; any other failure is still a failure. */
export const unlessMissing = <T>(call: Promise<T>, fallback: T): Promise<T> =>
  call.catch((error: unknown) => { if ((error as { code?: unknown })?.code === "actions.dependency_missing") return fallback; throw error; });

// Merged from project-folders.ts
/** The project's folders and whether its rounds read the default directory's instruction files, in one read (`projects.directories.get@1`). */
export function projectDirectories(api: PluginActionClient): Promise<ProjectDirectories> {
  return api.invoke(projectDirectoryActions.get, {});
}

/** The project's folders with their access, read now through `projects.directories.get@1` (specs/shared-sources-and-surfaces §3). */
export async function projectFolders(api: PluginActionClient): Promise<ProjectDirectory[]> {
  return (await api.invoke(projectDirectoryActions.get, {})).directories;
}
