import { createHash, randomUUID } from "node:crypto";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginAgentRole, PluginAgentWork } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { agentRoundOver, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { PROLOGUE_RUNTIME_ID, callerTells, cameAlone, catalogueRoles, givenIn, takenFor, type AgentHost, type DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import { withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { HOSTED_STATE, hostedPlaceOf, type HostedPlace } from "./assistant/assistant-hosted.js";
import { stateOf, stopWords } from "./assistant/assistant-present.js";
import { cameThere, endRounds, type RoundsKeeper } from "./assistant/handed-conversation.js";
import { mayWork } from "./may-run-agents.js";
import { tellPart } from "./notifications/parts.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";

/** Where the Assistant does it; any other place is a plugin, by its id. */
export const ASSISTANT = "assistant";
export const RUNTIME = PROLOGUE_RUNTIME_ID;

/**
 * Each piece of work a plugin has an AI do (`services.agents`), by the id the plugin knows it by: whose it is, and which conversation does it.
 * `place`: the Assistant, or the plugin whose conversation it is. `over`: `done` once it was done, `ended` when it was ended before that or did not get done,
 * `refused` when the person said no to it going to that plugin: then there is no conversation. `asked`: what the conversation was opened for, as a digest.
 */
export const AGENT_WORKS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS agent_works (
    id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
    place TEXT NOT NULL, conversation_id TEXT NOT NULL, session_id TEXT NOT NULL, run_id TEXT, asked TEXT, over TEXT,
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
}

export type BegunAgentWork = AgentWorkRow & { readonly run_id: string };
/** Whose work: a plugin's in a project. */
export type AgentWorkWhose = Pick<AgentWorkRow, "plugin_id" | "project_id">;

/** How it stands, and the way to end what is still going of it. */
export interface AgentWorkLook extends PluginAgentWork {
  /** Nothing of it is going any more: what the person went on with there is theirs. */
  readonly settled: boolean;
  /** The last of the rounds that came of it. */
  readonly last: AgentRunRef;
  end(): Promise<void>;
  /** Tells the person that it did not get done, in the name of the plugin whose work it is; not where that said it tells them. */
  tellUndone?(): void;
}

export interface AgentWorkQueryPorts {
  readonly homeDirectory: string;
  readonly agentHost: AgentHost;
  readonly takers?: DispatchTakers | undefined;
  permissions(): UnifiedPermissionService;
  hosted(): string;
}

const inWorks = <T>(home: string, work: Parameters<typeof withHomeDatabase<T>>[2]): T => withHomeDatabase<T>(home, AGENT_WORKS_HOME_TABLES, work);

export function agentWorkRows(home: string, where: string, ...values: readonly string[]): AgentWorkRow[] {
  return inWorks<AgentWorkRow[]>(home, ({ writer }) => writer.prepare(`SELECT * FROM agent_works WHERE ${where}`).all(...values) as unknown as AgentWorkRow[]);
}

export function keepAgentWork<R extends AgentWorkRow>(home: string, row: R): R {
  inWorks<void>(home, ({ writer }) => {
    writer.prepare("INSERT OR REPLACE INTO agent_works (id, plugin_id, project_id, request_id, place, conversation_id, session_id, run_id, asked, over) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.id, row.plugin_id, row.project_id, row.request_id, row.place, row.conversation_id, row.session_id, row.run_id, row.asked, row.over);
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

/* ---- Read projections, session queries & standing checks ---- */

export const begunAgentWork = (row: AgentWorkRow): row is BegunAgentWork => row.run_id !== null;
/** How it stays, whatever becomes of the conversation: one that did not get done is not done later. */
export const overAs = ({ state }: Pick<AgentWorkLook, "state">): "done" | "ended" => state === "failed" ? "ended" : "done";
/** While nobody can tell, whatever goes on from it asks again. */
export const stands = (ask: () => boolean): boolean => { try { return ask(); } catch { return true; } };
/** The words it starts with are the plugin's, never the person's: nobody is told that they said them. */
export const hostWords = (text: string) => ({ input_id: randomUUID(), text, written_by: "host" as const, occurred_at: new Date().toISOString() });
/** What a conversation is opened for. The same words for another role or folder are something else. */
export const askedAs = (...what: readonly unknown[]): string => createHash("sha256").update(JSON.stringify(what.map(one => one ?? null))).digest("hex");
/** The one opened for this request before and not started, where it was opened there and for the very same. */
export const sameAs = (before: AgentWorkRow | undefined, place: string, asked: string): AgentWorkRow | undefined =>
  before?.place === place && before.asked === asked ? before : undefined;

const missing = (error: unknown): undefined => { if (error instanceof ActionError && error.kind === "not_found") return undefined; throw error; };
const saidLast = ({ turns }: Pick<AgentRunView, "turns">): string | null => turns.filter(turn => turn.kind === "assistant" && turn.text?.trim()).at(-1)?.text ?? null;

export const agentWorkAdapter = (ports: Pick<AgentWorkQueryPorts, "agentHost">) => ports.agentHost.adapter(RUNTIME);

export function agentWorkAssistant(home: string, unserved: () => ActionError): HostedPlace {
  const place = hostedPlaceOf.get(home);
  if (!place) throw unserved();
  return place;
}

export function ownAgentWork(home: string, { plugin_id, project_id }: AgentWorkWhose, id: string): BegunAgentWork | undefined {
  return agentWorkRows(home, "id = ? AND plugin_id = ? AND project_id = ?", id, plugin_id, project_id).find(begunAgentWork);
}

/** Undefined while nobody can tell. */
export function mayRunAgentWork(ports: AgentWorkQueryPorts, whose: AgentWorkWhose): boolean | undefined {
  return ports.hosted() === "running" ? mayWork(ports.homeDirectory, () => ports.permissions(), whose, true) : undefined;
}

/** Undefined while nobody can tell. */
function pluginIsOn(ports: AgentWorkQueryPorts, plugin_id: string, { project_id }: AgentWorkWhose): boolean | undefined {
  return ports.hosted() === "running" ? existingPartitionPluginHost(ports.homeDirectory)?.isOn(plugin_id, project_id) : undefined;
}

/** The plugin that does it for another one was turned off. */
export function leftByTaker(ports: AgentWorkQueryPorts, row: AgentWorkRow): boolean {
  return row.place !== ASSISTANT && row.place !== row.plugin_id && pluginIsOn(ports, row.place, row) === false;
}

/** The person has its plugin on in this project, up or asleep, and lets it run Agents, and so the one that does it. Throws while nobody can tell. */
export function agentWorkStands(ports: AgentWorkQueryPorts, row: AgentWorkRow, unserved: () => ActionError): boolean {
  const may = mayRunAgentWork(ports, row);
  if (may === undefined) throw unserved();
  return may && !leftByTaker(ports, row);
}

export async function sessionHandoutRecord(ports: Pick<AgentWorkQueryPorts, "agentHost">, session_id: string) {
  const handouts = agentWorkAdapter(ports).collaboration?.boards?.handouts;
  await handouts?.load(session_id);
  return handouts?.session(session_id);
}

export async function sessionHandoutRounds(ports: Pick<AgentWorkQueryPorts, "agentHost">, session_id: string) {
  return (await sessionHandoutRecord(ports, session_id))?.rounds ?? [];
}

/** The round it was opened for, which begins with the Host's words (`hostWords`). One the person began there is theirs, and no work of a plugin's. */
export async function firstWorkRound(ports: Pick<AgentWorkQueryPorts, "agentHost">, { session_id }: AgentWorkRow): Promise<AgentRunRef | undefined> {
  const [first] = await sessionHandoutRounds(ports, session_id);
  return first?.given?.person === false ? { session_id, run_id: first.run_id } : undefined;
}

/** Whether one that was opened for it is there as it was left: the person neither began to use it nor put it away. */
export async function isWorkSessionUnused(ports: Pick<AgentWorkQueryPorts, "agentHost">, { session_id }: AgentWorkRow): Promise<boolean> {
  if ((await sessionHandoutRecord(ports, session_id))?.rounds.length !== 0) return false;
  return (await agentWorkAdapter(ports).sessionLifecycle!.read({ runtime_id: RUNTIME, session_id })).view.state !== "archived";
}

/** Asked in the tick the work is sent there: the person may have begun the conversation meanwhile. */
export function assertSessionNotTheirs(ports: Pick<AgentWorkQueryPorts, "agentHost">, { session_id }: AgentWorkRow, theirs: () => ActionError): void {
  const first = agentWorkAdapter(ports).collaboration?.boards?.handouts.session(session_id)?.rounds[0];
  if (first && first.given?.person !== false) throw theirs();
}

/** The one way it ends, in each place. */
export function endAgentWorkRounds(ports: Pick<AgentWorkQueryPorts, "agentHost">, row: BegunAgentWork, rounds: readonly AgentRunRef[], keeper: RoundsKeeper | undefined): Promise<void> {
  return endRounds(agentWorkAdapter(ports), { ...row, actor_id: LOCAL_PERSON_ACTOR_ID }, rounds, keeper);
}

/** The piece of work a conversation is at, now or as of its round `run_id`: none in a round somebody began in words of their own, or that came of such a one. A part another plugin took is at the work it was handed out for. */
export async function workOfSession(ports: AgentWorkQueryPorts, unserved: () => ActionError, session_id: string, run_id?: string): Promise<BegunAgentWork | undefined> {
  const { collaboration } = agentWorkAdapter(ports), row = agentWorkRows(ports.homeDirectory, "session_id = ?", session_id).find(begunAgentWork);
  if (row?.place === ASSISTANT) return agentWorkAssistant(ports.homeDirectory, unserved).stillAt(row.conversation_id, run_id) ? row : undefined;
  if (row) return cameAlone(await sessionHandoutRounds(ports, session_id), row.run_id, run_id) ? row : undefined;
  const boards = collaboration?.boards, taken = boards && await takenFor(boards, session_id, run_id), giver = boards && !taken?.round ? await givenIn(boards, session_id) : undefined;
  // Which of its parts a session does, the Assistant knows.
  const from = giver ? agentWorkRows(ports.homeDirectory, "session_id = ? AND place = ?", giver, ASSISTANT).find(begunAgentWork) : undefined;
  const round = taken?.round ?? (from && await agentWorkAssistant(ports.homeDirectory, unserved).worksFor(from.conversation_id, session_id, run_id));
  return round && workOfSession(ports, unserved, round.session_id, round.run_id);
}

/** Something it goes on from waits for the person, and so does the work: for their approval, however many steps down, or for what a part of it asks them. */
async function asksPerson(ports: AgentWorkQueryPorts, unserved: () => ActionError, { place, project_id, conversation_id }: BegunAgentWork, { session_id }: AgentRunRef): Promise<boolean> {
  const adapter = agentWorkAdapter(ports), [view] = await adapter.collaboration?.read(project_id, session_id) ?? [];
  if (view?.asks_approval) return true;
  if (place === ASSISTANT) return agentWorkAssistant(ports.homeDirectory, unserved).partsAsk(conversation_id);
  const scene = view && ports.agentHost.dispatches((await adapter.readSession({ runtime_id: RUNTIME, session_id })).owner);
  return (await scene?.seen(view!))?.asks !== undefined;
}

async function lookAtRow(ports: AgentWorkQueryPorts, unserved: () => ActionError, row: BegunAgentWork): Promise<AgentWorkLook | undefined> {
  const over = (state: PluginAgentWork["state"]) => state === "succeeded" || state === "failed";
  if (row.place === ASSISTANT) {
    const assistant = agentWorkAssistant(ports.homeDirectory, unserved), at = await assistant.look(row.conversation_id);
    return at && {
      state: at.state, reply: at.reply, ...(at.problem ? { problem: at.problem } : {}), open: { surface: ASSISTANT, id: row.conversation_id },
      settled: over(at.state), last: at.last, end: () => endAgentWorkRounds(ports, row, at.rounds, assistant.keeper(row.conversation_id)),
    };
  }
  const adapter = agentWorkAdapter(ports), session = await adapter.readSession({ runtime_id: RUNTIME, session_id: row.session_id }).catch(missing);
  if (session?.owner.plugin_id !== row.place) return undefined;
  const keeper = ports.agentHost.dispatches(session.owner), { came, latest, next } = await cameThere(adapter, row, row.run_id, keeper);
  const ref = (run_id: string) => ({ session_id: row.session_id, run_id }), last = await adapter.read(ref(came.at(-1)?.run_id ?? row.run_id));
  const recovery = latest && Boolean(session.recovery) && last.phase !== "awaiting-input";
  const home = ports.homeDirectory, of = { id: row.session_id, session_id: row.session_id, title: session.title }, undone = { what: "unfinished", key: `round-done:${last.ref.run_id}` } as const;
  const state = recovery || !agentRoundOver(last) ? HOSTED_STATE[stateOf(last.phase, recovery)] : next ?? HOSTED_STATE[stateOf(last.phase, false)];
  return {
    state, reply: state === "running" ? null : saidLast(last), ...(state === "failed" && last.stop_category ? { problem: stopWords(last) } : {}), ...(last.submitted_result ? { submitted_result: last.submitted_result } : {}),
    // One that only read answered a call of the plugin's: there is no conversation in it to open.
    open: last.frozen.one_call ? null : { surface: row.place, id: row.conversation_id }, settled: over(state), last: last.ref,
    // What somebody began there in words of their own is theirs, also while the work goes on with it.
    end: () => endAgentWorkRounds(ports, row, came.filter(one => !one.said).map(one => ref(one.run_id)), keeper),
    tellUndone: () => { if (!callerTells(undone, last.frozen.caller_tells ?? [])) tellPart(home, row, of, of, undone); },
  };
}

export async function lookAgentWork(ports: AgentWorkQueryPorts, unserved: () => ActionError, row: BegunAgentWork): Promise<AgentWorkLook | undefined> {
  const at = await lookAtRow(ports, unserved, row);
  if (at?.state === "running" && await asksPerson(ports, unserved, row, at.last)) return { ...at, state: "waiting" };
  // What its last round waited for was given up: it did not get done, however well that round ended.
  if (at?.state === "succeeded" && row.over === null && (await sessionHandoutRounds(ports, at.last.session_id)).find(one => one.run_id === at.last.run_id)?.given_up !== undefined) {
    return { ...at, state: "failed" };
  }
  return at;
}

/** Whom a piece of work can be given to there, of the roles whoever asks may read (`read`): the list an AI's round reads (`catalogueRoles`), and the person's own roles that are not in the project. */
export async function availableAgentWorkRoles(
  ports: AgentWorkQueryPorts,
  unserved: () => ActionError,
  { plugin_id, project_id }: AgentWorkWhose,
  read: () => Promise<CharacterRoleCatalog>,
): Promise<PluginAgentRole[]> {
  const { takers } = ports;
  if (!takers) throw unserved();
  // Who takes work first: asking wakes a plugin, and its roles are there from then on.
  const places = { plugin_id, takers: await takers.list(project_id) }, catalog = await read(), here = new Set(catalog.members.map(({ role }) => role.current.original.character_id));
  const own = catalog.in_project ? catalog.originals.filter(({ ref }) => !here.has(ref.character_id)) : [];
  return [...catalogueRoles(catalog, places).map(({ role: { ref, title, works }, purpose, available }) => {
    const plugin = works?.title ?? (ref.kind === "plugin" ? catalog.plugin_roles.find(one => one.ref.plugin_id === ref.plugin_id)?.plugin_title : undefined);
    return { role: ref, title, available, ...(purpose ? { purpose } : {}), ...(plugin ? { plugin } : {}) };
  }), ...own.map(({ ref, title, availability: { available } }) => ({ role: ref, title, available }))];
}
