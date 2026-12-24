import type { WorkExecutorSession } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRefKey, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AgentConversationBoardPort, AgentHandout } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { isTerminalAgentPhase, type AgentHandoutPermit, type AgentRunPhase, type AgentRunRef, type AgentRuntimeAdapter, type AgentToolOperationReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { DELEGATION_TOOLS } from "../gateway-prompts.js";
import { mayHandWork, reviewField, reviewText } from "../review-decisions.js";
import { boardsOf, handoutChanged, worksFor } from "./parts.js";
import type { DispatchConversation, DispatchPlace, DispatchScene, DispatchTaken, DispatchTaker, DispatchTakers } from "./port.js";
import { dispatchRole, type DispatchRole, type RolePlaces } from "./roles.js";

/**
 * A part goes to another plugin (S-agent-handover): into which of its folders, and the person's yes, which is for this one part or, until they
 * take it back, for every one this plugin's AI hands to that one in this project. Asked for before the part exists and looked at again right
 * before it is opened and before it starts. What it does there is by that plugin's own settings and the person's permissions for it.
 */

const refusal = {
  declined: () => agentErrors.handout_scope("The person did not let this work go to another plugin", { key: "workbench.agent-host.error.handout-declined" }, { reason: "delegateDeclined" }),
  withdrawn: () => agentErrors.handout_scope("The person no longer lets work go to that plugin", { key: "workbench.agent-host.error.handout-let-withdrawn" }, { reason: "delegateDeclined" }),
  folder: () => agentErrors.handout_invalid("The plugin does not work in that folder", { key: "workbench.agent-host.error.handout-folder" }, { reason: "delegateFolder" }),
  gone: (title: string) => agentErrors.handout_invalid("The plugin takes no work now", { key: "workbench.agent-host.error.handout-role", args: { title } }, { reason: "delegateRoleUnavailable" }),
};

/** Who takes work where these conversations are. */
const placesOf = async (scene: DispatchScene, of: DispatchConversation): Promise<RolePlaces> => ({ plugin_id: scene.plugin_id, takers: await scene.takers?.list(of.space) ?? [] });

/**
 * Read together for what a round may choose from, who takes work first: asking wakes a plugin, and its roles are there from then on. While it
 * cannot be told, no role of another plugin is listed: it would be done in the wrong place.
 */
export async function rolesFor(scene: DispatchScene, of: DispatchConversation): Promise<{ catalog: CharacterRoleCatalog; places?: RolePlaces } | undefined> {
  if (!scene.roles) return undefined;
  const key = `takers:${of.space}`, places = await placesOf(scene, of).then(read => { scene.failures.worked(key); return read; }, error => { scene.failures.failed(key, error); return undefined; });
  const catalog = await scene.roles(of);
  return catalog ? places ? { catalog, places } : { catalog: { ...catalog, plugin_roles: catalog.plugin_roles.filter(({ ref }) => ref.plugin_id === scene.plugin_id) } } : undefined;
}

/** The role that was named, as it can be chosen now. Who takes work is read only for one another plugin brings. */
export async function roleNamed(scene: DispatchScene, from: DispatchConversation, wanted: string): Promise<DispatchRole> {
  const places = wanted.startsWith("plugin:") && !wanted.startsWith(`plugin:${scene.plugin_id}/`) ? await placesOf(scene, from) : undefined;
  return dispatchRole(await scene.roles?.(from) ?? null, wanted, places);
}

type Asked = { readonly title: string; readonly brief: string; readonly acceptance?: string; readonly role: string };

/** The folder nobody has to be asked about: the only one, or the one that was named. `null`: it works in none. `undefined`: the person says. */
function settledFolder({ folders }: DispatchTaker, named: string | undefined): string | null | undefined {
  if (!folders.length) return null;
  if (named === undefined) return folders.length === 1 ? folders[0]!.workspace_id : undefined;
  const found = folders.filter(folder => folder.workspace_id === named || folder.name === named);
  if (found.length !== 1) throw refusal.folder();
  return found[0]!.workspace_id;
}

async function maySend(scene: DispatchScene, from: DispatchConversation, to: Pick<DispatchTaker, "plugin_id" | "title">): Promise<() => boolean> {
  const { permissions } = (await scene.host()).reviews;
  return () => mayHandWork(permissions, { project_id: from.space, plugin_id: scene.plugin_id }, to);
}

/** The person's own answer on the card, or a refusal. `folder`: settled, or undefined for them to pick. */
async function ask(scene: DispatchScene, from: DispatchConversation, to: DispatchTaker, asked: Asked, folder: string | null | undefined, allowed: boolean, signal?: AbortSignal) {
  const { adapter } = await boardsOf(scene), run = (await adapter.readSession({ runtime_id: "prologue", session_id: from.session_id! })).latest_run?.ref, put = adapter.collaboration?.askHandout;
  signal?.throwIfAborted();
  if (!run || !put) throw refusal.declined();
  const place = to.folders.find(one => one.workspace_id === folder), chosen = to.folders.find(one => one.workspace_id === to.folder) ?? to.folders[0];
  const document: AgentToolOperationReviewDocument = { kind: "tool-operation", tool: DELEGATION_TOOLS.start,
    summary_text: [reviewText("workbench.assistant-review.hand-over", { title: asked.title, plugin: to.title })],
    fields: [reviewField("hand-role", { value: asked.role }), ...(place ? [reviewField("hand-folder", { value: place.name })] : []),
      reviewField("hand-task", { value: asked.brief }), ...(asked.acceptance ? [reviewField("hand-done", { value: asked.acceptance })] : [])],
    ...(folder === undefined && chosen ? { folders: { chosen: chosen.workspace_id, items: to.folders.map(({ workspace_id, name }) => ({ workspace_id, name })) } } : {}) };
  const answer = await put(run, { title: asked.title, document, ...(allowed ? {} : { hands_to: { plugin_id: to.plugin_id, title: to.title } }) });
  signal?.throwIfAborted();
  if (!answer) throw refusal.declined();
  return answer;
}

/** What the person lets happen with a part whose role works in `to`: nothing is asked that they already said. */
export async function permitFor(scene: DispatchScene, from: DispatchConversation, to: DispatchTaker, asked: Asked & { readonly role_id: string; readonly folder?: string }, signal?: AbortSignal): Promise<AgentHandoutPermit> {
  const folder = settledFolder(to, asked.folder), allowed = (await maySend(scene, from, to))();
  if (allowed && folder !== undefined) return { role: asked.role_id, plugin_id: to.plugin_id, workspace_id: folder, once: false };
  const answer = await ask(scene, from, to, asked, folder, allowed, signal);
  return { role: asked.role_id, plugin_id: to.plugin_id, workspace_id: folder === undefined ? answer.folder ?? null : folder, once: !allowed && !answer.lasting };
}

/** A part that is there already is asked to do more: the yes it went out with holds for it, a lasting one only as long as it stands. */
export async function permitAgain(scene: DispatchScene, from: DispatchConversation, part: DispatchConversation & { readonly taken: NonNullable<DispatchConversation["taken"]> }, handout: AgentHandout, text: string, signal?: AbortSignal): Promise<AgentHandoutPermit> {
  const { plugin_id } = part.taken, permit = { role: handout.role ?? "", plugin_id, workspace_id: null };
  if (handout.let_once) return { ...permit, once: true };
  const { takers } = await placesOf(scene, from), to = takers.find(taker => taker.plugin_id === plugin_id);
  if (!to?.roles.length) throw refusal.gone(to?.title ?? handout.title);
  if ((await maySend(scene, from, to))()) return { ...permit, once: false };
  const answer = await ask(scene, from, to, { title: handout.title, brief: text, role: to.title }, null, false, signal);
  return { ...permit, once: !answer.lasting };
}

/** The yes still stands: in the tick it is asked in, right before the part is opened and right before each start of it (C-09). */
export async function holdPermit(scene: DispatchScene, from: DispatchConversation, permit: Pick<AgentHandoutPermit, "plugin_id" | "once">): Promise<() => void> {
  const standing = await scene.takers!.standing(from.space, permit.plugin_id), may = await maySend(scene, from, { plugin_id: permit.plugin_id, title: standing.title });
  return () => { standing.assertCurrent(); if (!permit.once && !may()) throw refusal.withdrawn(); };
}

/** Where a part with this permit is done, as the plugin that takes it is now. */
export function placeOf(to: DispatchTaker | undefined, role_id: string, permit: AgentHandoutPermit): DispatchPlace {
  if (!to || to.plugin_id !== permit.plugin_id || !to.roles.some(role => role.role_id === role_id)) throw refusal.gone(to?.title ?? role_id);
  if (permit.workspace_id !== null && !to.folders.some(folder => folder.workspace_id === permit.workspace_id)) throw refusal.folder();
  return { plugin_id: to.plugin_id, title: to.title, role_id, workspace_id: permit.workspace_id };
}

/** How a conversation of another plugin's stands, in the words every part has, as that plugin says it. */
export function takenState({ state, runs }: Pick<WorkExecutorSession, "state" | "runs">) {
  const phase = runs.at(-1)?.phase;
  switch (state) {
    case "waiting-person": return phase === "awaiting-review" ? "waiting-review" : phase === "paused" ? "paused" : "waiting-input";
    // It goes on by itself: nobody has to do anything, and it is not over.
    case "waiting": return "running";
    case "ended": return phase === "failed" ? "failed" : phase === "stopped" || phase === "cancelled" ? "stopped" : "completed";
    default: return state;
  }
}

/**
 * Open a part in the plugin that takes it, and keep whose part it is with the session its rounds will run in, before anything of it runs:
 * its rounds stand on the step it was handed out as, and it hands nothing on.
 */
export async function openThere(scene: Pick<DispatchScene, "host" | "takers">, from: DispatchConversation, given: { readonly title: string; readonly acceptance: string }, as: DispatchRole, there: DispatchPlace,
  assertCurrent: () => void): Promise<DispatchTaken & { readonly runtime_session_id: string }> {
  const { boards } = await boardsOf(scene);
  assertCurrent();
  const { session_id, runtime_session_id } = await scene.takers!.open(from.space, there, { title: given.title, done_when: given.acceptance }, assertCurrent);
  await boards.handouts.load(runtime_session_id);
  await boards.handouts.adopt(runtime_session_id, { board: from.board!, role_id: there.role_id, as: { id: characterRefKey(as.ref), character_id: as.character_id, title: as.title }, taken_as: session_id });
  return { plugin_id: there.plugin_id, session_id, runtime_session_id };
}

/**
 * For a conversation another plugin took: whose part it is, and the round there it is at work for, if not for the person. None for any other
 * conversation. Its own plugin goes on with it by itself, and what may still go on is asked where the work came from (S-executor-handed).
 */
export async function takenFor(boards: AgentConversationBoardPort, session: string): Promise<{ readonly plugin_id: string; readonly round?: AgentRunRef } | undefined> {
  const { handouts } = boards;
  await handouts.load(session);
  const from = handouts.session(session)?.handed_from;
  if (!from?.taken_as) return undefined;
  const giver = handouts.conversationOf(from.board);
  if (giver) await handouts.load(giver);
  const owner = giver && handouts.session(giver)?.owner;
  if (!owner) throw handoutChanged("Whose part it is cannot be told");
  const handout = handouts.of(giver).find(one => one.part_id === session), round = handout && worksFor(boards, session, handout);
  return { plugin_id: owner.plugin_id, ...(round ? { round } : {}) };
}

/** How a round of a part ended or stands, and what it said last in its own words. */
export async function replyIn(adapter: Pick<AgentRuntimeAdapter, "read">, run: AgentRunRef): Promise<{ readonly run_id: string; readonly phase: AgentRunPhase; readonly text?: string }> {
  const { phase, turns } = await adapter.read(run), said = turns.filter(turn => turn.kind === "assistant" && turn.text.trim()).at(-1);
  return { run_id: run.run_id, phase, ...(said ? { text: said.text } : {}) };
}

/**
 * Hear each round of a part another plugin runs, whoever starts it there: it holds a step of the board it was handed out on, which changes
 * whenever a round of it takes that up. The round it has now is told at once. That plugin stays up until the round is over: with the project
 * closed nobody else keeps it, and one that stands idle is stopped with what it does.
 */
export function eachRound({ adapter, boards, takers }: { readonly adapter: Pick<AgentRuntimeAdapter, "observe" | "readSession">; readonly boards: Pick<AgentConversationBoardPort, "watch">; readonly takers: Pick<DispatchTakers, "awake"> },
  { space, handed_on, session_id, taken }: Pick<DispatchConversation, "space" | "handed_on" | "session_id" | "taken">, began: (run: AgentRunRef) => void, failed: (error: unknown) => void): () => void {
  let seen: string | undefined, over = false, letGo = () => {};
  const hold = (run: AgentRunRef) => {
    letGo();
    const held = takers.awake(space, taken!.plugin_id).catch(error => { if (!over) failed(error); return undefined; });
    let done = false, off = () => {};
    const release = letGo = () => { if (done) return; done = true; off(); void held.then(lease => lease?.release()); };
    off = adapter.observe(run, ({ phase }) => { if (isTerminalAgentPhase(phase)) release(); });
    if (done) off();
  };
  const look = () => void adapter.readSession({ runtime_id: "prologue", session_id: session_id! }).then(({ latest_run }) => {
    if (over || !latest_run || latest_run.ref.run_id === seen) return;
    seen = latest_run.ref.run_id;
    if (!isTerminalAgentPhase(latest_run.phase)) hold(latest_run.ref);
    began(latest_run.ref);
  }).catch(error => { if (!over) failed(error); });
  const off = boards.watch(handed_on!, look);
  look();
  return () => { over = true; off(); letGo(); };
}
