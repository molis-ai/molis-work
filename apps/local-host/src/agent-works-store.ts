import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PluginAgentRole, PluginAgentWork } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentRoundOver, type AgentRunRef, type AgentRunView, type AgentTurnChanges } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  PROLOGUE_RUNTIME_ID,
  callerTells,
  cameAlone,
  catalogueRoles,
  givenIn,
  takenFor,
  type AgentHost,
  type DispatchTakers,
} from "@molis-ai/molis-work-service-agent-host";
import { withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { HOSTED_STATE, hostedPlaceOf, type HostedPlace } from "./assistant/assistant-hosted.js";
import { stateOf, stopWords } from "./assistant/assistant-present.js";
import { cameThere, endRounds, wroteInParts, type RoundsKeeper } from "./assistant/handed-conversation.js";
import { mayWork } from "./may-run-agents.js";
import { tellPart } from "./notifications/person-notices.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";

/**
 * Each piece of work a plugin has an AI do (`services.agents`), by the id the plugin knows it by: whose it is, and which conversation does it.
 * `place`: the Assistant, or the plugin whose conversation it is. `over`: `done` once it was done, `ended` when it was ended before that or did not get done,
 * `refused` when the person said no to it going to that plugin: then there is no conversation. `asked`: what the conversation was opened for, as a digest.
 * `work`: what the person let run with nobody there (`unattendedWorkId`) and began it, at `begun_at`; it ends with that permission.
 */
export const AGENT_WORKS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS agent_works (
    id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
    place TEXT NOT NULL, conversation_id TEXT NOT NULL, session_id TEXT NOT NULL, run_id TEXT, asked TEXT, over TEXT, work TEXT, begun_at TEXT NOT NULL,
    UNIQUE (plugin_id, project_id, request_id)
  );
  CREATE INDEX IF NOT EXISTS agent_works_session ON agent_works (session_id);`,
  forgetProject: { id: "agent-works", label: null, forget: (db, projectId) => { db.prepare("DELETE FROM agent_works WHERE project_id = ?").run(projectId); } },
};

/** One piece of work. */
export interface AgentWorkRow {
  readonly id: string; readonly plugin_id: string; readonly project_id: string; readonly request_id: string;
  readonly place: string; readonly conversation_id: string; readonly session_id: string;
  /** Its first round; none while it is being started, or when that was refused. */
  readonly run_id: string | null;
  readonly asked: string | null;
  readonly over: "done" | "ended" | "refused" | null;
  readonly work: string | null;
  readonly begun_at: string;
}

/** Where the Assistant does it; any other place is a plugin, by its id. */
export const AGENT_WORK_ASSISTANT = "assistant";
export const AGENT_WORK_RUNTIME = PROLOGUE_RUNTIME_ID;

export type BegunAgentWork = AgentWorkRow & { readonly run_id: string };
/** Whose work: a plugin's in a project. */
export type AgentWorkOwner = Pick<AgentWorkRow, "plugin_id" | "project_id">;
/** A piece of work by its id, or by the request it was asked for with. */
export type AgentWorkId = string | { readonly request_id: string };

/** How it stands, and the way to end what is still going of it. */
export interface AgentWorkLook extends PluginAgentWork {
  /** Nothing of it is going any more: what the person went on with there is theirs. */
  readonly settled: boolean;
  /** The last of the rounds that came of it. */
  readonly last: AgentRunRef;
  end(): Promise<void>;
  /** Tells the person that it did not get done, in the name of the plugin whose work it is; not where that said it tells them. */
  tellUndone?(): void;
  /** Whether the person goes on in that conversation in words of their own now. */
  goesOnThere?(): Promise<boolean>;
  /** What is done in that conversation now, the person's own rounds after it included. None of one that only answers a call. */
  there?(): Promise<Pick<PluginAgentWork, "doing" | "files" | "theirs">>;
  /** Ends what the person went on with there. */
  endTheirs?(): Promise<void>;
}

/** Read-only ports needed to project open agent work rows, session lineage and available roles. */
export interface AgentWorkReadPorts {
  readonly homeDirectory: string;
  readonly agentHost: AgentHost;
  readonly takers?: DispatchTakers | undefined;
  permissions(): UnifiedPermissionService;
  unattended(whose: { readonly plugin_id: string; readonly project_id: string }, work: string): string | null;
  hosted(): string;
}

export const agentWorkRefusal = {
  starting: () => new ActionError("actions.conflict", "This piece of work is being started", { text_key: "common.error.conflict" }),
  theirs: () => new ActionError("actions.conflict", "The person began to use this conversation: ask again, and the work is done in another one", { text_key: "common.error.conflict" }),
  unserved: () => new ActionError("actions.unavailable", "Nobody does this work here now", { text_key: "common.error.unavailable" }),
  denied: () => new ActionError("actions.plugin_permission", "Plugin lacks an action grant", { text_key: "workbench.kernel.error.plugin-permission" }),
  folder: () => new ActionError("actions.input_invalid", "Agent role does not accept a workspace", { text_key: "common.error.invalid" }),
  noFolder: () => new ActionError("actions.forbidden", "Project has no verified workspace for the agent", { text_key: "workbench.plugin-agent.error.workspace-required" }),
  role: () => new ActionError("actions.input_invalid", "The plugin takes no work as that role now", { text_key: "workbench.agent-host.error.role-unavailable" }),
};

const inWorks = <T>(home: string, work: Parameters<typeof withHomeDatabase<T>>[2]): T => withHomeDatabase<T>(home, AGENT_WORKS_HOME_TABLES, work);

export function agentWorkRows(home: string, where: string, ...values: readonly string[]): AgentWorkRow[] {
  return inWorks<AgentWorkRow[]>(home, ({ writer }) => writer.prepare(`SELECT * FROM agent_works WHERE ${where}`).all(...values) as unknown as AgentWorkRow[]);
}

export function keepAgentWork<R extends AgentWorkRow>(home: string, row: R): R {
  inWorks<void>(home, ({ writer }) => {
    writer.prepare("INSERT OR REPLACE INTO agent_works (id, plugin_id, project_id, request_id, place, conversation_id, session_id, run_id, asked, over, work, begun_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.id, row.plugin_id, row.project_id, row.request_id, row.place, row.conversation_id, row.session_id, row.run_id, row.asked, row.over, row.work, row.begun_at);
  });
  return row;
}

/** What was said first stands. */
export function settleAgentWork(home: string, { id }: Pick<AgentWorkRow, "id">, over: "done" | "ended"): void {
  inWorks<void>(home, ({ writer }) => { writer.prepare("UPDATE agent_works SET over = ? WHERE id = ? AND over IS NULL").run(over, id); });
}

/**
 * A plugin was uninstalled, from that project or everywhere: installed anew, it finds none of the work it had done before, by request or by id. What
 * was still going is kept under nobody's name, as ended, so that nothing goes on from it. Answers those, for whoever can end them.
 */
export function forgetAgentWorks(home: string, plugin_id: string, project_id: string | null): AgentWorkRow[] {
  const whose = `plugin_id = ?${project_id === null ? "" : " AND project_id = ?"}`, values = project_id === null ? [plugin_id] : [plugin_id, project_id];
  const open = agentWorkRows(home, `${whose} AND over IS NULL AND run_id IS NOT NULL`, ...values);
  inWorks<void>(home, ({ writer }) => {
    writer.prepare(`DELETE FROM agent_works WHERE ${whose} AND (over = 'done' OR run_id IS NULL)`).run(...values);
    writer.prepare(`UPDATE agent_works SET plugin_id = '', request_id = id, over = 'ended' WHERE ${whose}`).run(...values);
  });
  return open;
}

export const begunAgentWork = (row: AgentWorkRow): row is BegunAgentWork => row.run_id !== null;
/** How it stays, whatever becomes of the conversation: one that did not get done is not done later. */
export const overAs = ({ state }: Pick<AgentWorkLook, "state">) => state === "failed" ? "ended" : "done";

export function ownAgentWork(home: string, { plugin_id, project_id }: AgentWorkOwner, id: AgentWorkId): BegunAgentWork | undefined {
  return agentWorkRows(home, `${typeof id === "string" ? "id" : "request_id"} = ? AND plugin_id = ? AND project_id = ?`, typeof id === "string" ? id : id.request_id, plugin_id, project_id).find(begunAgentWork);
}

export function agentWorkAdapter(ports: Pick<AgentWorkReadPorts, "agentHost">) {
  return ports.agentHost.adapter(AGENT_WORK_RUNTIME);
}

export function agentWorkAssistant(home: string): HostedPlace {
  const place = hostedPlaceOf.get(home);
  if (!place) throw agentWorkRefusal.unserved();
  return place;
}

/** Undefined while nobody can tell. */
export function mayAgentWork(ports: Pick<AgentWorkReadPorts, "hosted" | "homeDirectory" | "permissions">, whose: AgentWorkOwner): boolean | undefined {
  return ports.hosted() === "running" ? mayWork(ports.homeDirectory, () => ports.permissions(), whose, true) : undefined;
}

/** Undefined while nobody can tell. */
function isPluginOn(ports: Pick<AgentWorkReadPorts, "hosted" | "homeDirectory">, plugin_id: string, { project_id }: AgentWorkOwner): boolean | undefined {
  return ports.hosted() === "running" ? existingPartitionPluginHost(ports.homeDirectory)?.isOn(plugin_id, project_id) : undefined;
}

/** The plugin that does it for another one was turned off. */
export function leftByPlace(ports: Pick<AgentWorkReadPorts, "hosted" | "homeDirectory">, row: AgentWorkRow): boolean {
  return row.place !== AGENT_WORK_ASSISTANT && row.place !== row.plugin_id && isPluginOn(ports, row.place, row) === false;
}

/** Taken back and given again is given for what comes after. */
export function unattendedStillAllowed(ports: Pick<AgentWorkReadPorts, "unattended">, { work, begun_at, ...row }: AgentWorkRow): boolean {
  const since = work === null ? begun_at : ports.unattended(row, work);
  return since !== null && Date.parse(since) <= Date.parse(begun_at);
}

/** The person has its plugin on in this project, up or asleep, and lets it run Agents, and so the one that does it. Throws while nobody can tell. */
export function agentWorkStands(ports: Pick<AgentWorkReadPorts, "hosted" | "homeDirectory" | "permissions" | "unattended">, row: AgentWorkRow): boolean {
  const may = mayAgentWork(ports, row);
  if (may === undefined) throw agentWorkRefusal.unserved();
  return may && !leftByPlace(ports, row) && unattendedStillAllowed(ports, row);
}

async function sessionRecord(ports: Pick<AgentWorkReadPorts, "agentHost">, session_id: string) {
  const handouts = agentWorkAdapter(ports).collaboration?.boards?.handouts;
  await handouts?.load(session_id);
  return handouts?.session(session_id);
}

async function sessionRounds(ports: Pick<AgentWorkReadPorts, "agentHost">, session_id: string) {
  return (await sessionRecord(ports, session_id))?.rounds ?? [];
}

/** The round it was opened for, which begins with the Host's words (`hostWords`). One the person began there is theirs, and no work of a plugin's. */
export async function firstAgentWorkRound(ports: Pick<AgentWorkReadPorts, "agentHost">, { session_id }: AgentWorkRow): Promise<AgentRunRef | undefined> {
  const [first] = await sessionRounds(ports, session_id);
  return first?.given?.person === false ? { session_id, run_id: first.run_id } : undefined;
}

/** Whether one that was opened for it is there as it was left: the person neither began to use it nor put it away. */
export async function unusedAgentWork(ports: Pick<AgentWorkReadPorts, "agentHost">, { session_id }: AgentWorkRow): Promise<boolean> {
  if ((await sessionRecord(ports, session_id))?.rounds.length !== 0) return false;
  return (await agentWorkAdapter(ports).sessionLifecycle!.read({ runtime_id: AGENT_WORK_RUNTIME, session_id })).view.state !== "archived";
}

/** Asked in the tick the work is sent there: the person may have begun the conversation meanwhile. */
export function assertAgentWorkNotTheirs(ports: Pick<AgentWorkReadPorts, "agentHost">, { session_id }: AgentWorkRow): void {
  const first = agentWorkAdapter(ports).collaboration?.boards?.handouts.session(session_id)?.rounds[0];
  if (first && first.given?.person !== false) throw agentWorkRefusal.theirs();
}

/** The piece of work a conversation is at, now or as of its round `run_id`: none in a round somebody began in words of their own, or that came of such a one. A part another plugin took is at the work it was handed out for. */
export async function workOfSession(ports: Pick<AgentWorkReadPorts, "homeDirectory" | "agentHost">, session_id: string, run_id?: string): Promise<BegunAgentWork | undefined> {
  const { collaboration } = agentWorkAdapter(ports), row = agentWorkRows(ports.homeDirectory, "session_id = ?", session_id).find(begunAgentWork);
  if (row?.place === AGENT_WORK_ASSISTANT) return agentWorkAssistant(ports.homeDirectory).stillAt(row.conversation_id, run_id) ? row : undefined;
  if (row) return cameAlone(await sessionRounds(ports, session_id), row.run_id, run_id) ? row : undefined;
  const boards = collaboration?.boards, taken = boards && await takenFor(boards, session_id, run_id), giver = boards && !taken?.round ? await givenIn(boards, session_id) : undefined;
  // Which of its parts a session does, the Assistant knows.
  const from = giver ? agentWorkRows(ports.homeDirectory, "session_id = ? AND place = ?", giver, AGENT_WORK_ASSISTANT).find(begunAgentWork) : undefined;
  const round = taken?.round ?? (from && await agentWorkAssistant(ports.homeDirectory).worksFor(from.conversation_id, session_id, run_id));
  return round && workOfSession(ports, round.session_id, round.run_id);
}

/**
 * The plugins given what comes of a conversation (S-observation-records ⑭): whoever had it taken up as a piece of work, and, for a part or a
 * helper, the conversation it was sent out from and whoever that one answers, up to the first. The Assistant is the person's and is none of them; a
 * plugin that opened a conversation there is carried by the work itself (`StoredWork.opened_by`).
 */
export async function answeredPlugins({ homeDirectory, agentHost }: Pick<AgentWorkReadPorts, "homeDirectory" | "agentHost">, runtime_id: string, session_id: string): Promise<ReadonlySet<string>> {
  const adapter = agentHost.adapter(runtime_id), boards = adapter.collaboration?.boards, found = new Set<string>(), seen = new Set<string>();
  for (let at: string | undefined = session_id; at !== undefined && !seen.has(at);) {
    seen.add(at);
    // A plugin that was removed is given nothing any more (`forgetAgentWorks`).
    for (const { plugin_id } of agentWorkRows(homeDirectory, "session_id = ? AND plugin_id <> ''", at)) found.add(plugin_id);
    at = adapter.subagents?.parentSession?.(at) ?? (boards && await givenIn(boards, at));
    if (at !== undefined) found.add((await adapter.readSession({ runtime_id, session_id: at })).owner.plugin_id);
  }
  found.delete(ASSISTANT_PLUGIN_ID);
  return found;
}

/** The one way it ends, in each place. */
function endAgentWorkRounds(ports: Pick<AgentWorkReadPorts, "agentHost">, row: BegunAgentWork, rounds: readonly AgentRunRef[], keeper: RoundsKeeper | undefined): Promise<void> {
  return endRounds(agentWorkAdapter(ports), { ...row, actor_id: LOCAL_PERSON_ACTOR_ID }, rounds, keeper);
}

const missing = (error: unknown): undefined => { if (error instanceof ActionError && error.kind === "not_found") return undefined; throw error; };
const DOING = { "file-read": "read", "file-change": "change", command: "command" } as const;
function doingOf({ phase, activity }: Pick<AgentRunView, "phase" | "activity">): PluginAgentWork["doing"] {
  const step = phase === "running" ? activity.filter(one => one.state === "started").at(-1) : undefined;
  if (!step) return undefined;
  const kind = step.activity_kind && step.activity_kind in DOING ? DOING[step.activity_kind as keyof typeof DOING] : "other";
  return { kind, file: kind === "read" || kind === "change" ? step.target || null : null };
}
/** Each file once, as it was last written, by whichever of its rounds. */
function filesOf(turns: readonly AgentTurnChanges[]): NonNullable<PluginAgentWork["files"]> {
  const files = new Map([...turns].sort((a, b) => (Date.parse(a.at ?? "") || 0) - (Date.parse(b.at ?? "") || 0)).flatMap(turn => turn.files).map(({ path, digest }) => [path, digest]));
  return [...files].map(([path, digest]) => ({ path, digest }));
}
const saidLast = ({ turns }: Pick<AgentRunView, "turns">): string | null => turns.filter(turn => turn.kind === "assistant" && turn.text?.trim()).at(-1)?.text ?? null;

/** Something it goes on from waits for the person, and so does the work: for their approval, however many steps down, or for what a part of it asks them. */
async function asksPerson(ports: Pick<AgentWorkReadPorts, "homeDirectory" | "agentHost">, { place, project_id, conversation_id }: BegunAgentWork, { session_id }: AgentRunRef): Promise<boolean> {
  const adapter = agentWorkAdapter(ports), [view] = await adapter.collaboration?.read(project_id, session_id) ?? [];
  if (view?.asks_approval) return true;
  if (place === AGENT_WORK_ASSISTANT) return agentWorkAssistant(ports.homeDirectory).partsAsk(conversation_id);
  const scene = view && ports.agentHost.dispatches((await adapter.readSession({ runtime_id: AGENT_WORK_RUNTIME, session_id })).owner);
  return (await scene?.seen(view!))?.asks !== undefined;
}

async function lookAtPlace(ports: Pick<AgentWorkReadPorts, "homeDirectory" | "agentHost">, row: BegunAgentWork): Promise<AgentWorkLook | undefined> {
  const over = (state: PluginAgentWork["state"]) => state === "succeeded" || state === "failed";
  if (row.place === AGENT_WORK_ASSISTANT) {
    const assistant = agentWorkAssistant(ports.homeDirectory), at = await assistant.look(row.conversation_id);
    return at && { state: at.state, reply: at.reply, ...(at.problem ? { problem: at.problem } : {}), open: { surface: AGENT_WORK_ASSISTANT, id: row.conversation_id }, settled: over(at.state), last: at.last, end: () => endAgentWorkRounds(ports, row, at.rounds, assistant.keeper(row.conversation_id)) };
  }
  const adapter = agentWorkAdapter(ports), session = await adapter.readSession({ runtime_id: AGENT_WORK_RUNTIME, session_id: row.session_id }).catch(missing);
  if (session?.owner.plugin_id !== row.place) return undefined;
  const keeper = ports.agentHost.dispatches(session.owner), { came, latest, next } = await cameThere(adapter, row, row.run_id, keeper);
  const ref = (run_id: string) => ({ session_id: row.session_id, run_id }), last = await adapter.read(ref(came.at(-1)?.run_id ?? row.run_id));
  const since = session.runs.slice(Math.max(0, session.runs.findIndex(run => run.run_id === row.run_id))), after = since.filter(run => !came.some(one => one.run_id === run.run_id));
  const goesOnThere = async () => { const now = since.at(-1); return after.some(run => run.run_id === now?.run_id) && !agentRoundOver(await adapter.read(now!)); };
  const recovery = latest && Boolean(session.recovery) && last.phase !== "awaiting-input";
  const home = ports.homeDirectory, of = { id: row.session_id, session_id: row.session_id, title: session.title }, undone = { what: "unfinished", key: `round-done:${last.ref.run_id}` } as const;
  const state = recovery || !agentRoundOver(last) ? HOSTED_STATE[stateOf(last.phase, recovery)] : next ?? HOSTED_STATE[stateOf(last.phase, false)];
  return { state, reply: state === "running" ? null : saidLast(last), ...(state === "failed" && last.stop_category ? { problem: stopWords(last) } : {}), ...(last.submitted_result ? { submitted_result: last.submitted_result } : {}),
    // One that only read answered a call of the plugin's: there is no conversation in it to open.
    open: last.frozen.one_call ? null : { surface: row.place, id: row.conversation_id }, settled: over(state), last: last.ref,
    // What somebody began there in words of their own is theirs, also while the work goes on with it.
    end: () => endAgentWorkRounds(ports, row, came.filter(one => !one.said).map(one => ref(one.run_id)), keeper),
    tellUndone: () => { if (!callerTells(undone, last.frozen.caller_tells ?? [])) tellPart(home, row, of, of, undone); },
    ...(last.frozen.one_call ? {} : { goesOnThere, endTheirs: () => endAgentWorkRounds(ports, row, after, keeper), there: async () => {
      const rounds = await Promise.all(since.map(run => adapter.read(run))), doing = doingOf(last);
      const files = last.frozen.directory && filesOf([...rounds.flatMap(round => round.turn_changes ?? []), ...await wroteInParts(adapter, row, since, keeper)]);
      return { ...(doing ? { doing } : {}), ...(files?.length ? { files } : {}), ...(await goesOnThere() ? { theirs: true as const } : {}) };
    } }) };
}

/** Projects the live status of a begun piece of work, folding pending approvals and abandoned waits into its state. */
export async function lookAtAgentWork(ports: Pick<AgentWorkReadPorts, "homeDirectory" | "agentHost">, row: BegunAgentWork): Promise<AgentWorkLook | undefined> {
  const at = await lookAtPlace(ports, row);
  if (at?.state === "running" && await asksPerson(ports, row, at.last)) return { ...at, state: "waiting" };
  // What its last round waited for was given up: it did not get done, however well that round ended.
  const gaveUp = at?.state === "succeeded" && row.over === null
    && (await sessionRounds(ports, at.last.session_id)).find(one => one.run_id === at.last.run_id)?.given_up !== undefined;
  return gaveUp ? { ...at, state: "failed" } : at;
}

/** Whom a piece of work can be given to there, of the roles whoever asks may read (`read`): the list an AI's round reads (`catalogueRoles`), and the person's own roles that are not in the project. */
export async function listAgentWorkRoles(
  takers: DispatchTakers | undefined,
  { plugin_id, project_id }: AgentWorkOwner,
  read: () => Promise<CharacterRoleCatalog>,
): Promise<PluginAgentRole[]> {
  if (!takers) throw agentWorkRefusal.unserved();
  // Who takes work first: asking wakes a plugin, and its roles are there from then on.
  const places = { plugin_id, takers: await takers.list(project_id, true) }, catalog = await read(), here = new Set(catalog.members.map(({ role }) => role.current.original.character_id));
  const own = catalog.in_project ? catalog.originals.filter(({ ref }) => !here.has(ref.character_id)) : [];
  return [...catalogueRoles(catalog, places).map(({ role: { ref, title, works }, purpose, available }) => {
    const way = ref.kind === "plugin" ? works?.roles.find(one => one.role_id === ref.role_id) : undefined, folders = works?.folders.map(one => one.workspace_id).sort((one, other) => Number(other === works.folder) - Number(one === works.folder));
    const plugin = works?.title ?? (ref.kind === "plugin" ? catalog.plugin_roles.find(one => one.ref.plugin_id === ref.plugin_id)?.plugin_title : undefined);
    return { role: ref, title, available, ...(purpose ? { purpose } : {}), ...(plugin ? { plugin } : {}), ...(folders?.length ? { folders } : {}), ...(way?.changes_files ? { changes_files: true as const } : {}) };
  }), ...places.takers.flatMap(({ plugin_id: taker, title: plugin, idle }) => taker === plugin_id || !idle ? [] : idle.roles.map(({ role_id, title, purpose, changes_files }) =>
    ({ role: { kind: "plugin" as const, plugin_id: taker, role_id }, title, plugin, available: false, problem: idle.problem, ...(purpose ? { purpose } : {}), ...(changes_files ? { changes_files } : {}) }))),
  ...own.map(({ ref, title, availability: { available } }) => ({ role: ref, title, available }))];
}
