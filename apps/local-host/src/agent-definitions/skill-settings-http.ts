import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, requireSynchronous, type ActionDefinition, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILLS_PERMISSIONS, skillAuthoringActions, skillCatalogActions, skillWorkshopActions } from "@molis-ai/molis-work-contracts/services/skills";
import { captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import { localPersonCaller, localWebActionContext } from "../local-web-actions.js";
import { dispatchNativePluginJsonHttp, LOCAL_JSON_CONTROL_BYTES } from "../native-plugin-http.js";
import { pluginPageRequest } from "../plugin-page-authority.js";
import type { HostActionClients, HostPersonEntry, HostProjects } from "../project-host-ports.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "../web-entry-actions.js";
import type { AgentDefinitions } from "./agent-definitions.js";
import { agentDisplayModel, displayAgentRole } from "./display-words.js";
import { promptEditor } from "./instructions.js";

export interface AgentDefinitionsHttpOptions {
  readonly host?: Pick<HostActionClients, "actionClient" | "homeActionClient"> & Pick<HostProjects, "lifecycle">;
  readonly assertAccountCurrent?: () => void;
  readonly assertHostRunning?: () => void;
}

interface PromptsEntry {
  readonly definitions: AgentDefinitions;
  readonly permissions: UnifiedPermissionService | undefined;
  readonly locale?: string;
}

const promptsDoor = webEntryDoor<PromptsEntry>("prompts");

function readAgentRoles(entry: PromptsEntry) {
  const words = agentDisplayModel(entry.definitions.registrations(), entry.locale, "role");
  return { roles: entry.definitions.roles().map(role => displayAgentRole(role, words)) };
}

export const promptsActions = {
  list: promptsDoor.define({
    capability_id: "prompts.list",
    scope: "home",
    effect: "read",
    title: "List editable prompts",
    description: "List prompts the person may inspect and edit; internal prompts are never exposed.",
    input_schema: { type: "object", properties: {} },
  }, (entry, _input, caller) => {
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return { prompts: entry.definitions.prompts.views(entry.locale) };
  }),
  read: promptsDoor.define({
    capability_id: "prompts.read",
    scope: "home",
    effect: "read",
    title: "Read prompt details",
    description: "Read one registered non-internal prompt and its person edit state.",
    input_schema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
  }, (entry, input, caller) => {
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return { prompt: entry.definitions.prompts.view(input.key, entry.locale) };
  }),
  save: promptsDoor.define({
    capability_id: "prompts.save",
    scope: "home",
    effect: "local_write",
    title: "Save prompt edit",
    description: "Save the person's override text for one editable prompt; internal prompts are always refused.",
    input_schema: { type: "object", properties: { key: { type: "string" }, body: { type: "string" } }, required: ["key"] },
  }, async (entry, input, caller) => {
    const by = promptEditor(caller, entry.permissions);
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return { prompt: entry.definitions.prompts.save(input.key, input.body, by, entry.locale) };
  }),
  reset: promptsDoor.define({
    capability_id: "prompts.reset",
    scope: "home",
    effect: "local_write",
    title: "Reset prompt to default",
    description: "Reset the person's override for one editable prompt back to its default text.",
    input_schema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
  }, async (entry, input, caller) => {
    const by = promptEditor(caller, entry.permissions);
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return { prompt: entry.definitions.prompts.reset(input.key, by, entry.locale) };
  }),
  listRoles: promptsDoor.define({
    capability_id: "agent-definitions.roles.list",
    scope: "home",
    effect: "read",
    title: "List registered agent roles",
    description: "List registered built-in and plugin agent roles and their editable prompt keys.",
    input_schema: { type: "object", properties: {} },
  }, (entry, _input, caller) => {
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return readAgentRoles(entry);
  }),
  readDiagnostics: promptsDoor.define({
    capability_id: "agent-definitions.diagnostics.read",
    scope: "home",
    effect: "read",
    title: "Read prompt and role diagnostics",
    description: "Read owner-level prompt, role, override, and usage diagnostics for this Home.",
    input_schema: { type: "object", properties: {} },
  }, (entry, _input, caller) => {
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return entry.definitions.diagnostics();
  }),
};

export const promptsActionProvider = (): ActionProviderRegistration =>
  webEntryProvider("system.prompts", "提示词与角色", Object.values(promptsActions), { owner: "workbench", key: "workbench.provider.agent-definitions" });

/**
 * `/api/agent-definitions/*`: the prompts a person may edit and every registered role, and their edits of prompts. A prompt
 * of class `internal` is not shown here at all (neither listed nor read), and every write to one is refused. Who may save or reset is the Home's permission service's answer for the person at this page. Editing text never changes what a role may do; the Host enforces that in code, and the page says so.
 */
export async function handleAgentDefinitionsHttp(request: IncomingMessage, response: ServerResponse, url: URL, definitions: AgentDefinitions,
  permissions: UnifiedPermissionService | undefined, locale?: string, options?: AgentDefinitionsHttpOptions): Promise<boolean> {
  // C-09: capture session authority synchronously before awaiting the request body so a logout,
  // space switch, session revocation, or host shutdown during body read can never persist writes.
  const sessionCurrent = captureWebSessionAuthority();
  const assertCurrent = () => {
    if (request.aborted || response.destroyed) throw new ActionError("actions.cancelled", "Request cancelled", { text_key: "common.error.cancelled" });
    sessionCurrent();
    requireSynchronous(options?.assertAccountCurrent?.());
    requireSynchronous(options?.assertHostRunning?.());
    if (options?.host && options.host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Action host closed", { text_key: "common.error.unavailable" });
  };
  const entry: PromptsEntry = { definitions, permissions, ...(locale !== undefined ? { locale } : {}) };
  const call = options?.host ? { host: options.host, request, entry, signal: responseAbortSignal(response), assertCurrent } : undefined;
  return dispatchNativePluginJsonHttp(request, response, url, { prefix: "/api/agent-definitions", maxBodyBytes: 200_000,
    async handle({ method, pathname, body }) {
      const path = pathname.slice("/api/agent-definitions".length);
      const key = url.searchParams.get("key") ?? (typeof body.key === "string" ? body.key : "");
      const { prompts } = definitions;
      // Read-only GET routes read directly so cold Home lookups never wake lazy home parts (CPK-13);
      // write routes (POST /prompt, POST /prompt/reset) route through promptsDoor -> ActionService.
      if (method === "GET" && path === "/prompts") {
        assertCurrent();
        const result = { prompts: prompts.views(locale) };
        assertCurrent();
        return { status: 200, body: result };
      }
      if (method === "GET" && path === "/roles") {
        assertCurrent();
        const result = readAgentRoles(entry);
        assertCurrent();
        return { status: 200, body: result };
      }
      if (method === "GET" && path === "/diagnostics") {
        assertCurrent();
        const result = definitions.diagnostics();
        assertCurrent();
        return { status: 200, body: result };
      }
      if (method === "GET" && path === "/prompt") {
        assertCurrent();
        const result = { prompt: prompts.view(key, locale) };
        assertCurrent();
        return { status: 200, body: result };
      }
      if (method !== "POST" || (path !== "/prompt" && path !== "/prompt/reset")) return null;
      if (call) {
        assertCurrent();
        const result = path === "/prompt"
          ? await promptsDoor.invoke(call, promptsActions.save.definition, { key, ...(typeof body.body === "string" ? { body: body.body } : {}) })
          : await promptsDoor.invoke(call, promptsActions.reset.definition, { key });
        assertCurrent();
        return { status: 200, body: result };
      }
      const by = promptEditor(localPersonCaller(undefined, []), permissions);
      assertCurrent();
      if (path === "/prompt") return { status: 200, body: { prompt: prompts.save(key, body.body, by, locale) } };
      return { status: 200, body: { prompt: prompts.reset(key, by, locale) } };
    },
  });
}

/** A Skill's known answers, trying, 「告诉助理怎么改」 and source; saving is under `/api/plugin-trust/skills/authored/save`. */
const WORKSHOP_ROUTES = new Map<string, ActionDefinition>([
  ["/api/skills/cases/list", skillWorkshopActions.listCases], ["/api/skills/cases/put", skillWorkshopActions.putCase], ["/api/skills/cases/remove", skillWorkshopActions.removeCase],
  ["/api/skills/trial", skillWorkshopActions.runTrial], ["/api/skills/revise", skillWorkshopActions.revise], ["/api/skills/sources/read", skillWorkshopActions.readSource],
] as Array<[string, ActionDefinition]>);
/** The routes that carry the form or a known answer: use the same physical JSON limit as the editor. */
const FORM_ROUTES = new Set(["/api/skills/trial", "/api/skills/revise", "/api/skills/cases/put"]);

/** The partition URL (including personal space) supplies the caller's project; the global URL supplies no project. */
export async function handleSkillSettingsHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  host: HostPersonEntry, project?: LocalHostProjectReference): Promise<boolean> {
  if (!url.pathname.startsWith("/api/skills/")) return false;
  const controller = new AbortController(), cancel = () => controller.abort(new ActionError("actions.cancelled", "Request cancelled", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel); response.once("close", disconnected);
  // Every other skills request names Skills and states, and gets no room the form needs (MR21-13).
  const maxBodyBytes = FORM_ROUTES.has(url.pathname) ? LOCAL_JSON_CONTROL_BYTES : 64_000;
  try { return await dispatchNativePluginJsonHttp(request, response, url, { prefix: "/api/skills", maxBodyBytes,
    async handle({ method, pathname, body }) {
      const definition = pathname === "/api/skills/list" ? skillCatalogActions.list : pathname === "/api/skills/set" ? skillCatalogActions.setState : pathname === "/api/skills/body" ? skillCatalogActions.readBodies
        : pathname === "/api/skills/source" ? skillAuthoringActions.read : WORKSHOP_ROUTES.get(pathname);
      if (!definition || method !== "POST") return null;
      if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot manage skills", { text_key: "workbench.skill-catalog.error.personal" });
      const caller = { ...await localWebActionContext(host, project, [...new Set([...SKILLS_PERMISSIONS, ...definition.action.permissions])], controller.signal),
        user_action: { source: "web" as const, conversation_ref: `web:${project?.project_id ?? "home"}`, message_ref: `web:${randomUUID()}` } };
      const client = project ? host.actionClient(project) : host.homeActionClient();
      const invoke = (context = caller) => client.invoke(context, { capability_id: definition.capability_id }, body);
      if (definition === skillCatalogActions.readBodies && Array.isArray(body.refs) && body.refs.length === 1) {
        // The person's protected click names exactly this Skill, so the Host freezes it as the named list of this one read (§2.3): a
        // `manual` Skill's body can be shown in one catalog snapshot without listing first. It is not a round: nothing is enabled and no use is recorded.
        return { status: 200, body: await invoke({ ...caller, skill_round: { named: [body.refs[0] as SkillSelection] } }) };
      }
      return { status: 200, body: await invoke() };
    } });
  } finally { request.off("aborted", cancel); response.off("close", disconnected); }
}
