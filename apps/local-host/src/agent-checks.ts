import type { IncomingMessage, ServerResponse } from "node:http";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { directoryReadOnly } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { AGENT_CHECK_MOMENTS, type AgentCheckFolder, type AgentCheckInput, type AgentCheckRun, type AgentChecksAt, type AgentChecksCapability, type AgentChecksChange, type AgentChecksView, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { localizeActionErrorResponse, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { webEffectControl } from "./authorization-settings-control.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { HostActionClients, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import { readLocalWebBody, sendLocalWebJson, writeLocalJson } from "./web-http.js";

/**
 * The person's checks and hooks of a project's folders (115-3, S-42), read and changed on the platform's own surfaces: the list in a plugin's
 * settings page and the card in a conversation. A plugin's page only gives them a place; no Agent, client, workflow or plugin can call these.
 */
/** `prepare`: makes a default location that is not there yet, before something is run or written in it. */
type CheckFolder = AgentCheckFolder & { readonly at: AgentChecksAt; readonly prepare?: () => Promise<void> };
interface ChecksEntry {
  readonly desk: AgentChecksCapability;
  readonly folders: readonly CheckFolder[];
  readonly chosen: CheckFolder;
  /** The last round of the conversation asked about. */
  readonly run?: AgentRunRef;
  /** The plugin whose settings page has the list in this project. */
  readonly settings_page?: string;
  readonly page?: { assertCurrent(): void; beforeEffect(): Promise<void> };
}

const door = webEntryDoor<ChecksEntry>("agent:checks");

const shown = ({ workspace_id, name, read_only }: CheckFolder): AgentCheckFolder => ({ workspace_id, name, read_only });
const viewOf = async (entry: ChecksEntry): Promise<AgentChecksView> => ({ ...await entry.desk.read(entry.chosen.at), folders: entry.folders.map(shown), folder: shown(entry.chosen), ...(entry.settings_page ? { settings_page: entry.settings_page } : {}), ...(entry.run ? { round: await entry.desk.round(entry.chosen.at, entry.run) } : {}) });

const text = { type: "string" } as const, ids = { type: "array", maxItems: 200, items: text } as const;
const check = { type: "object", required: ["display_name", "when", "command"], properties: {
  display_name: text, when: { enum: [...AGENT_CHECK_MOMENTS] }, command: text, pace: { enum: ["batch", "file"] }, files: { type: "array", maxItems: 64, items: text },
  steps: { enum: ["edit", "command", "all"] }, edge: { enum: ["start", "end"] }, matcher: text, timeout_ms: { type: "integer", minimum: 1 } } } as const;
const write = { scope: "home", effect: "local_write" } as const;

export const agentChecksActions = {
  read: door.define({ capability_id: "agent_checks.read", scope: "home", effect: "read", title: "读取检查与 Hooks",
    description: "读取一个项目文件夹里本人自己的检查、仓库带来的检查和它们上次的结果。", input_schema: { type: "object", properties: {} },
  }, async (entry, _input, caller) => { requireSynchronous(caller.assert_authority_current?.()); entry.page?.assertCurrent(); return viewOf(entry); }),
  change: door.define({ capability_id: "agent_checks.change", ...write, title: "修改检查与 Hooks",
    description: "本人新增、修改、删除、开关检查，或决定仓库带来的检查要不要开。", input_schema: { type: "object", properties: {
      save: check, shared: { type: "boolean" }, replaces: text, remove: text, restore: text, turn: text, on: { type: "boolean" }, decide: ids, shown: ids, take: ids } },
  }, async (entry, input, caller) => {
    const change = changeOf(input);
    await caller.beforeEffect(); await entry.page?.beforeEffect();
    if ("save" in change && change.shared) await entry.chosen.prepare?.();
    await entry.desk.change(entry.chosen.at, caller, change);
    return viewOf(entry);
  }),
  tryOnce: door.define({ capability_id: "agent_checks.try", scope: "home", effect: "local_write", title: "试跑一条检查",
    description: "本人当场跑一次这条检查，看它通不通。", input_schema: { type: "object", required: ["check"], properties: { check } },
  }, async (entry, input, caller): Promise<AgentCheckRun> => {
    await caller.beforeEffect(); await entry.page?.beforeEffect();
    if (entry.chosen.read_only || entry.chosen.at.read_only) throw directoryReadOnly(entry.chosen.workspace_id);
    await entry.chosen.prepare?.();
    // Stopped with the request: the person pressed stop, or left the page they tried it from.
    return entry.desk.tryOnce(entry.chosen.at, input.check as AgentCheckInput, caller.signal);
  }),
  catchUp: door.define({ capability_id: "agent_checks.catch_up", ...write, title: "补跑检查",
    description: "本人开了检查以后，把刚才那一轮的改动补查一遍。", input_schema: { type: "object", required: ["session_id", "run_id", "checks"], properties: { session_id: text, run_id: text, checks: ids } },
  }, async (entry, input, caller) => {
    await caller.beforeEffect(); await entry.page?.beforeEffect();
    await entry.desk.catchUp({ session_id: input.session_id, run_id: input.run_id }, input.checks);
    return viewOf(entry);
  }),
};

export const agentChecksProvider = () => webEntryProvider("system.agent-checks", "检查与 Hooks", Object.values(agentChecksActions), { owner: "workbench", key: "workbench.provider.agent-checks" });

const invalid = () => new ActionError("actions.input_invalid", "Unknown change to the checks", { text_key: "common.error.invalid" });

/** Exactly one change: a body that says two things says neither. */
function changeOf(input: { readonly save?: unknown; readonly shared?: boolean; readonly replaces?: string; readonly remove?: string; readonly restore?: string; readonly turn?: string; readonly on?: boolean; readonly decide?: readonly string[]; readonly shown?: readonly string[]; readonly take?: readonly string[] }): AgentChecksChange {
  const said = ([["save", input.save], ["remove", input.remove], ["restore", input.restore], ["turn", input.turn], ["decide", input.decide], ["take", input.take]] as const).filter(([, value]) => value !== undefined);
  if (said.length !== 1) throw invalid();
  if (input.save !== undefined) return { save: input.save as AgentCheckInput, shared: input.shared === true, ...(input.replaces === undefined ? {} : { replaces: input.replaces }) };
  if (input.remove !== undefined) return { remove: input.remove };
  if (input.restore !== undefined) return { restore: input.restore };
  if (input.turn !== undefined) { if (typeof input.on !== "boolean") throw invalid(); return { turn: input.turn, on: input.on }; }
  if (input.take !== undefined) return { take: input.take };
  if (input.shown === undefined) throw invalid();
  return { decide: input.decide!, shown: input.shown };
}

export interface AgentChecksHttpPorts {
  readonly host: HostActionClients & HostAuthorizationAccess & HostHomeParts & HostProjects;
  readonly projectId: string;
  readonly agentHost: AgentHost;
  /** The project's folders as they stand now, the default one first. */
  readonly folders: () => Promise<readonly { readonly workspace_id: string; readonly display_name: string; readonly canonical_path: string; readonly read_only: boolean; readonly prepare?: () => Promise<void> }[]>;
  /** The plugin in use here whose settings page has a place for the list (`settings_checks`); none when there is none. */
  readonly settingsPage: () => string | undefined;
  readonly assertAccountCurrent?: () => void;
}

export const AGENT_CHECKS_PATH = "/api/agent/checks";
const RUNTIME = "prologue";

/**
 * `GET ?workspace=` reads one folder's checks (the default folder's without one, or the folder a conversation's last round worked in with
 * `?session=`); `POST` makes one change, `{ try: check }` runs one now, and `{ catch_up: run_id, checks }` has
 * the checks just turned on look at what that round of `?session=` changed; with none named it waits for such a run already under way.
 * A page request (`x-molis-context-page`, sent by the shell for its own part of the page) names only that page's project.
 */
export async function handleAgentChecksHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: AgentChecksHttpPorts): Promise<boolean> {
  if (url.pathname !== AGENT_CHECKS_PATH || request.method !== "GET" && request.method !== "POST") return false;
  const control = webEffectControl(request, response, ports.host, ports.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request) || request.headers["x-molis-plugin-page"] !== undefined) throw new ActionError("actions.forbidden", "Checks access denied", { text_key: "common.error.forbidden" });
    const desk = ports.agentHost.adapter(RUNTIME).checks;
    if (!desk) throw new ActionError("actions.service_unavailable", "This runtime runs no checks", { text_key: "common.error.unavailable" });
    const page = pluginPageRequest(request), session = url.searchParams.get("session") ?? undefined;
    const folders = (await ports.folders()).map(({ workspace_id, display_name, canonical_path, read_only, prepare }) =>
      ({ workspace_id, name: display_name, read_only, ...(prepare ? { prepare } : {}), at: { project_id: ports.projectId, workspace_id, folder: canonical_path, read_only } }));
    const worked = session === undefined ? undefined : await workedIn(ports, desk, session, page?.plugin_id), wanted = worked?.workspace_id ?? url.searchParams.get("workspace") ?? undefined;
    const chosen = checksFolder(folders, wanted, worked?.folder);
    if (!chosen) throw new ActionError("actions.missing", "The folder is not in this project", { text_key: folders.length ? "common.error.not-found" : "workbench.checks.refusal.no-folder" });
    const settings_page = ports.settingsPage(), entry: ChecksEntry = { desk, folders, chosen, ...(settings_page ? { settings_page } : {}), ...(worked ? { run: worked.run } : {}), ...(page ? { page } : {}) };
    const call = { host: ports.host, request, entry, signal: responseAbortSignal(response), assertCurrent: control.assertCurrent };
    const body = request.method === "POST" ? await readLocalWebBody(request) : undefined;
    const answer = body === undefined ? await door.invoke(call, agentChecksActions.read.definition, {})
      : body.try !== undefined ? await door.invoke(call, agentChecksActions.tryOnce.definition, { check: body.try as never })
      : typeof body.catch_up === "string" && session !== undefined ? await door.invoke(call, agentChecksActions.catchUp.definition, { session_id: session, run_id: body.catch_up, checks: body.checks as never })
      : await door.invoke(call, agentChecksActions.change.definition, body as never);
    control.assertCurrent();
    sendLocalWebJson(response, 200, answer);
  } catch (error) { const refusal = localizeActionErrorResponse(error); writeLocalJson(response, refusal.status, refusal.body); }
  return true;
}

/** The folder asked for. A worktree has the switches of the folder it is of, and a `hooks.json` of its own: that is the one its rounds go by. */
export function checksFolder(folders: readonly CheckFolder[], wanted: string | undefined, worked: string | undefined): CheckFolder | undefined {
  const listed = folders.find(folder => wanted === undefined || folder.workspace_id === wanted);
  if (!listed || worked === undefined || worked === listed.at.folder) return listed;
  const { prepare: _prepare, ...folder } = listed;
  return { ...folder, at: { ...folder.at, folder: worked } };
}

/** Where a conversation of this project works; a page asks only about its own plugin's. */
async function workedIn({ agentHost, projectId }: AgentChecksHttpPorts, desk: AgentChecksCapability, session_id: string, pluginId: string | undefined): Promise<{ readonly workspace_id: string; readonly folder: string; readonly run: AgentRunRef }> {
  const missing = () => new ActionError("actions.missing", "Conversation not found here", { text_key: "common.error.not-found" });
  const adapter = agentHost.adapter(RUNTIME), { owner, runs } = await adapter.readSession({ runtime_id: RUNTIME, session_id }).catch(() => { throw missing(); });
  if (owner.project_id !== projectId || pluginId !== undefined && owner.plugin_id !== pluginId) throw missing();
  const last = runs.at(-1) as AgentRunRef | undefined, place = last && await desk.worksIn(last);
  if (!last || !place) throw new ActionError("actions.missing", "The conversation has no folder of this project", { text_key: "workbench.checks.refusal.no-folder" });
  return { ...place, run: last };
}
