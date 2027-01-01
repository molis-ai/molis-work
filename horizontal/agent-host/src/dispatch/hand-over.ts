import { AsyncLocalStorage } from "node:async_hooks";
import { requireSynchronous, type WorkExecutorSession, type WorkExecutorSessionState } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRefKey, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { HandsTo } from "@molis-ai/molis-work-contracts/platform/permissions";
import { heldForPerson, openWaits, queuedByPerson, type AgentConversationBoardPort, type AgentHandout } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, isTerminalAgentPhase, type AgentActionReviewControl, type AgentChosenTaker, type AgentHandoutInput, type AgentHandoutOriginal, type AgentHandoutPermit, type AgentRunPhase, type AgentRunRef, type AgentRuntimeAdapter, type AgentToolOperationReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { DELEGATION_TOOLS } from "../gateway-prompts.js";
import { askInQueue, type Asking } from "../person-asks.js";
import { handWorkPermission, mayHandWork, reviewField, reviewText } from "../review-decisions.js";
import type { AgentReviewQueue } from "../reviews.js";
import { within } from "../within.js";
import { endLeftGoing } from "./left-going.js";
import { answering, boardsOf, handoutChanged, inHandoutEffect, theirOwn, worksFor } from "./parts.js";
import type { DispatchConversation, DispatchPlace, DispatchScene, DispatchSends, DispatchTaken, DispatchTaker, DispatchTakers, OutsideTool } from "./port.js";
import { dispatchRole, type DispatchRole, type RolePlaces } from "./roles.js";

/**
 * A part goes to another plugin (S-agent-handover): into which of its folders, and the person's yes, which is for this one part or, until they
 * take it back, for every one this plugin's AI hands to that one in this project. Asked for before the part exists and looked at again right
 * before it is opened and before it starts. What it does there is by that plugin's own settings and the person's permissions for it.
 */

/** The person said no to work that a plugin would hand to another. */
export const workDeclined = () => refusal.declined();
export const refusal = {
  declined: () => agentErrors.handout_scope("The person did not let this work go to another plugin", { key: "workbench.agent-host.error.handout-declined" }, { reason: "delegateDeclined", person_declined: true }),
  withdrawn: () => agentErrors.handout_scope("The person no longer lets work go to that plugin", { key: "workbench.agent-host.error.handout-let-withdrawn" }, { reason: "delegateDeclined" }),
  folder: () => agentErrors.handout_invalid("The plugin does not work in that folder", { key: "workbench.agent-host.error.handout-folder" }, { reason: "delegateFolder" }),
  looks: () => agentErrors.handout_scope("A round that changes nothing hands on only what changes nothing", { key: "workbench.agent-host.error.handout-looks" }, { reason: "delegateLooks" }),
  chosen: () => agentErrors.handout_scope("Nobody is there: work goes only to the plugin the person chose beforehand", { key: "workbench.agent-host.error.handout-chosen" }, { reason: "delegateChosen" }),
  running: () => agentErrors.handout_state("Subtask still running", { key: "workbench.agent-host.error.handout-running" }, { reason: "delegateRunning" }),
  followUps: (limit: number) => agentErrors.handout_limit("Delegation follow-up limit reached", { key: "workbench.agent-host.error.handout-follow-ups", args: { limit } }, { reason: "delegateFollowUps", limit }),
  toolGone: (tool: string) => agentErrors.handout_invalid("The tool takes no work now", { key: "workbench.agent-host.error.handout-tool", args: { tool } }, { reason: "delegateRoleUnavailable" }),
  gone: (title: string) => agentErrors.handout_invalid("The plugin takes no work now", { key: "workbench.agent-host.error.handout-role", args: { title } }, { reason: "delegateRoleUnavailable" }),
};

/** Who takes work where these conversations are. */
const placesOf = async (scene: DispatchScene, of: DispatchConversation): Promise<RolePlaces> => ({ plugin_id: scene.plugin_id, takers: await scene.takers?.list(of.space) ?? [], tools: await toolsOf(scene, of) });
/** The tools of this computer that take work there. While that cannot be told none is offered, and everything else still is. */
const toolsOf = async ({ outside, failures }: DispatchScene, { space }: DispatchConversation): Promise<readonly OutsideTool[]> => {
  const key = `tools:${space}`;
  return await outside?.list(space).then(tools => { failures.worked(key); return tools; }, (error: unknown) => { failures.failed(key, error); return []; }) ?? [];
};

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

/**
 * What counts as done for whoever does it elsewhere, in words: what the result must satisfy item by item is part of it, as nobody there reports against
 * it. `theirs`: said with each the person wants to look at themselves, which the card has a line of its own for.
 */
export const doneWhen = ({ acceptance, requirements = [] }: Pick<AgentHandoutInput, "acceptance" | "requirements">, theirs = ""): string =>
  [acceptance, ...requirements.map(({ statement, expected, requires_person }) => `- ${statement}${expected ? ` (${expected})` : ""}${requires_person ? theirs : ""}`)].join("\n");

/** What the card says of it: `way`, how that plugin does it, in its own word for it. */
export type Asked = Pick<AgentHandoutInput, "title" | "brief"> & Partial<Pick<AgentHandoutInput, "materials" | "requirements">> & { readonly done?: string; readonly way?: string; /** What may go out from there with the same yes. */ readonly sends?: DispatchSends | undefined; /** What the person gave with it, which goes along as it is. */ readonly original?: AgentHandoutOriginal; /** Nothing goes there yet: it is for a round that is to come. */ readonly later?: true };

/** Whom a part goes to: a plugin that takes work, or another tool on this computer. */
export type Takes = Pick<DispatchTaker, "plugin_id" | "title" | "folders" | "folder"> & { readonly tool?: never } | OutsideTool;

/**
 * Where it is to be done. Nobody has to say for one that works in one folder or none, nor when the folder that was named is the one the
 * round that hands it out works in itself. Among several the person says (`asks`), beginning with the one that was named: a folder a model names is a guess.
 */
export async function folderFor(scene: DispatchScene, from: DispatchConversation, { folders, folder }: Takes, named: string | undefined): Promise<{ readonly folder: string | null; readonly asks?: true }> {
  const found = named === undefined ? undefined : folders.filter(one => one.workspace_id === named || one.name === named);
  if (found && found.length !== 1) throw refusal.folder();
  if (folders.length < 2) return { folder: folders[0]?.workspace_id ?? null };
  const chosen = found?.[0]!.workspace_id ?? folders.find(one => one.workspace_id === folder)?.workspace_id ?? folders[0]!.workspace_id;
  if (found && chosen === await ownFolder(scene, from)) return { folder: chosen };
  return { folder: chosen, asks: true };
}

async function latestIn(scene: Pick<DispatchScene, "host">, { session_id }: DispatchConversation) {
  const { adapter } = await boardsOf(scene);
  return { adapter, run: (await adapter.readSession({ runtime_id: "prologue", session_id: session_id! })).latest_run?.ref };
}
/** The folder the round that hands out works in; for one in a worktree, that worktree's. */
async function ownFolder(scene: DispatchScene, from: DispatchConversation): Promise<string | undefined> {
  const { adapter, run } = await latestIn(scene, from), directories = run && (await adapter.read(run)).frozen.directories;
  return directories?.execution.kind === "folder" ? directories.execution.workspace_id : directories?.default;
}

export async function maySend(scene: DispatchScene, from: DispatchConversation, to: HandsTo): Promise<() => boolean> {
  const { permissions } = (await scene.host()).reviews;
  return () => mayHandWork(permissions, { project_id: from.space, plugin_id: scene.plugin_id }, to);
}

/** The card: everything that goes there. */
const handCard = (to: Takes, { title, brief, done, way, original, later, sends, materials = [], requirements = [] }: Asked, { folder, asks }: Awaited<ReturnType<typeof folderFor>>): AgentToolOperationReviewDocument => {
  const look = requirements.flatMap(({ statement, requires_person }) => requires_person ? [`- ${statement}`] : []).join("\n");
  const place = asks ? undefined : to.folders.find(one => one.workspace_id === folder);
  return { kind: "tool-operation", tool: DELEGATION_TOOLS.start,
    summary_text: [reviewText(later ? "workbench.assistant-review.hand-over-later" : "workbench.assistant-review.hand-over", { title, plugin: to.title })],
    fields: [reviewField("hand-to", { value: to.title }), ...(way ? [reviewField("hand-way", { value: way })] : []), ...(place ? [reviewField("hand-folder", { value: place.name })] : []), ...(sends ? [reviewField("hand-sends", { value_text: [...sends.what.flatMap((one, index) => index ? [" · ", ...[one].flat()] : [one].flat()), " → ", sends.place] })] : []),
      ...(original ? [reviewField("hand-said", { value: original.said.map(({ text }) => text).join("\n\n") })] : []), reviewField("hand-task", { value: brief }), ...(done ? [reviewField("hand-done", { value: done })] : []), ...(look ? [reviewField("hand-look", { value: look })] : []),
      ...(original?.skills?.length ? [reviewField("hand-skill", { value: original.skills.map(skill => skill.title).join("\n") })] : []),
      ...(original?.materials ?? []).map(({ title: opens, text, at }) => reviewField("hand-given", text === undefined ? { value: opens, reads: at } : { value: text, opens })), ...materials.map(({ title: opens, text }) => reviewField("hand-material", { value: text, opens })),
      // What the person has to know of a tool they would otherwise start themselves.
      ...(to.tool === undefined ? [] : [reviewField("hand-tool", { value_text: [reviewText("workbench.assistant-review.hand-over-tool", { tool: to.title })] })])],
    ...(asks ? { folders: { chosen: folder!, items: to.folders.map(({ workspace_id, name }) => ({ workspace_id, name })) } } : {}), ...(later ? { lasting_only: true as const } : {}), ...(sends ? { sends: { place: sends.place, what: sends.what } } : {}) };
};

/** The person's own answer on the card, or a refusal. */
export async function ask(scene: DispatchScene, from: DispatchConversation, to: Takes, asked: Asked, place: Awaited<ReturnType<typeof folderFor>>, allowed: boolean, signal?: AbortSignal) {
  const { adapter, run } = await latestIn(scene, from), put = adapter.collaboration?.askHandout;
  signal?.throwIfAborted();
  if (!run || !put) throw refusal.declined();
  const answer = await put(run, { title: asked.title, document: handCard(to, asked, place), hands_to: to.tool === undefined ? { plugin_id: to.plugin_id, title: to.title } : { tool: to.tool, title: to.title }, lasting: !allowed || asked.sends !== undefined, ...(asked.later ? { later: true as const } : {}), ...(asked.sends ? { sends: asked.sends.sends } : {}) });
  signal?.throwIfAborted();
  if (!answer) throw refusal.declined();
  return answer;
}

/** What the person lets happen with a part whose role works in `to`: nothing is asked that they already said. */
export async function permitFor(scene: DispatchScene, from: DispatchConversation, to: DispatchTaker, { folder, ...given }: AgentHandoutInput & { readonly folder?: string; readonly original?: AgentHandoutOriginal }, role: { readonly id: string; readonly title: string }, signal?: AbortSignal): Promise<AgentHandoutPermit> {
  const place = await folderFor(scene, from, to, folder), allowed = (await maySend(scene, from, to))(), permit = { role: role.id, plugin_id: to.plugin_id, ...(given.original ? { original: given.original } : {}) };
  if (allowed && !place.asks) return { ...permit, workspace_id: place.folder, once: false };
  const answer = await ask(scene, from, to, { ...given, done: doneWhen(given), way: role.title }, place, allowed, signal);
  return { ...permit, workspace_id: answer.folder ?? place.folder, once: !allowed && !answer.lasting };
}

/**
 * Asked now for a round nobody may be there to answer in: the person's lasting yes for each plugin it is to hand work to (`wanted`: role ids; one that
 * works in the scene itself needs none). They are looked up at once, and asked about when what comes back is called, which never fails. It names those
 * the person may be asked about then: not let for good, or with several folders to choose from. `sending`: nobody is asked in that round at all (`asksNobody`),
 * so what the plugin would send out of that folder is put to them now, with the same yes.
 */
export async function permitAhead(scene: DispatchScene, from: DispatchConversation, asked: Pick<Asked, "title" | "brief"> & { readonly folder?: string }, wanted: readonly string[], signal?: AbortSignal, sending?: { readonly workspace_id: string | null }): Promise<() => Promise<string[]>> {
  const takers = new Map<string, DispatchTaker>(), tools: string[] = [];
  for (const id of new Set(wanted)) {
    // Another tool is started only where somebody is there to be asked, so for one they are always asked then.
    const tool = await scene.outside?.named(from.space, id), works = tool ? undefined : (await roleNamed(scene, from, id)).works;
    if (tool) tools.push(tool.title); else if (works) takers.set(works.plugin_id, works);
  }
  return async () => {
    const then: string[] = [...tools];
    for (const to of takers.values()) {
      const key = `ahead:${to.plugin_id}`, let_go = async () => {
        const lets = (await maySend(scene, from, to))(), sends = sending && await scene.takers!.sends?.(from.space, to.plugin_id, sending.workspace_id).catch(() => undefined);
        return lets && !sends || (await ask(scene, from, to, { ...asked, later: true, sends }, { folder: asked.folder ?? null }, lets, signal)).lasting;
      };
      const lets = await let_go().then(yes => { scene.failures.worked(key); return yes; }, (error: unknown) => {
        // That turn is set by now: a no, a stop, or a card that could not be shown only means they are asked then.
        if (!signal?.aborted && !(error as { details?: { person_declined?: unknown } } | undefined)?.details?.person_declined) scene.failures.failed(key, error);
        return false;
      });
      if (!lets || to.folders.length > 1) then.push(to.title);
    }
    return then;
  };
}

/**
 * The same yes for work a plugin's own call hands to another plugin (`services.agents.start`): nobody can tell whether the person meant it, so they
 * are asked the first time. It needs no round: the call stands still for it, and the card waits where that plugin keeps a place for it
 * (`UiPageReviewQuery.handing`). The folder is the one the plugin named, else the project's; where several could be meant the person picks on the card.
 * `declined` hears the person's own no, which nothing else is: a call that ended or a plugin that was turned off is none.
 */
export async function permitWork(queue: AgentReviewQueue, owner: Asking["owner"], to: DispatchTaker, { request_id, folder: named, ...asked }: Asked & { readonly request_id: string; readonly folder?: string | undefined },
  { signal, assertCurrent, declined }: Pick<Asking, "signal" | "assertCurrent"> & { declined?(): void }): Promise<{ readonly workspace_id: string | null; assertCurrent(): void }> {
  if (named !== undefined && !to.folders.some(one => one.workspace_id === named)) throw refusal.folder();
  const may = () => mayHandWork(queue.permissions, owner, to), [first, ...others] = to.folders, chosen = named ?? to.folder ?? (others.length ? null : first?.workspace_id ?? null);
  if (may()) return { workspace_id: chosen, assertCurrent: () => { if (!may()) throw refusal.withdrawn(); } };
  const shown = chosen ?? first?.workspace_id ?? null, { yes, decision, kept } = await askInQueue(queue, { owner, by: { operation: { operation_id: request_id, kind: "hand-work" } }, signal,
    // The answer comes in a call of the person's own; a plugin in a process of its own answers for the call that asked alone.
    assertCurrent: AsyncLocalStorage.bind(assertCurrent) },
    { about: "hand", document: handCard(to, asked, { folder: shown, ...(named === undefined && others.length ? { asks: true as const } : {}) }), target: asked.title, lasting: handWorkPermission(owner, to), ...(chosen !== null || !others.length ? { alone: true as const } : {}) });
  if (!yes && decision) declined?.();
  signal.throwIfAborted();
  if (!yes) throw refusal.declined();
  // Let for good on another card, it goes where one that is not asked for goes.
  return { workspace_id: decision ? decision.folder ?? shown : chosen, assertCurrent: () => { if ((kept || !decision) && !may()) throw refusal.withdrawn(); } };
}

/**
 * For a round nobody is there for: the person chose `chosen` before there was one (`AgentDelegation.chosen`), so nobody is asked, and only what they let
 * for good counts now. The folder is the one they chose then; one that is gone, or several with none chosen, is refused, never made up for by another.
 */
export async function permitChosen(scene: DispatchScene, from: DispatchConversation, to: DispatchTaker, chosen: AgentChosenTaker, role_id: string, original: AgentHandoutOriginal | undefined): Promise<AgentHandoutPermit> {
  if (!(await maySend(scene, from, to))()) throw refusal.withdrawn();
  const { workspace_id } = chosen, { folders } = to;
  if (workspace_id === undefined ? folders.length > 1 : !folders.some(one => one.workspace_id === workspace_id)) throw refusal.folder();
  return { role: role_id, plugin_id: to.plugin_id, workspace_id: workspace_id ?? folders[0]?.workspace_id ?? null, once: false, ...(original ? { original } : {}) };
}

/** What a round nobody is there for may hand on, tell more, answer or stop: only what that plugin does. */
export async function assertChosen(scene: DispatchScene, from: DispatchConversation, chosen: AgentChosenTaker, to: { readonly role: string | undefined } | { readonly part: DispatchConversation | undefined }): Promise<void> {
  const plugin_id = "role" in to ? to.role === undefined ? undefined : (await roleNamed(scene, from, to.role)).works?.plugin_id : to.part?.taken?.plugin_id;
  if (plugin_id !== chosen.plugin_id) throw refusal.chosen();
}

/**
 * The person's lasting yes for work that is to go to `to` at times nobody is there (`AgentDelegation.chosen`), asked while they set such a time on the page of
 * the plugin that keeps it (`asked_on`): the card stands there. It is the giver's own permission, the one a card in its conversations gives. True while it stands.
 */
export async function letChosen(queue: AgentReviewQueue, owner: Asking["owner"], to: DispatchTaker, { request_id, asked_on, folder, ...asked }: Pick<Asked, "title" | "brief"> & { readonly request_id: string; readonly asked_on: string; readonly sends?: DispatchSends | undefined; readonly folder?: string | undefined },
  { signal, assertCurrent }: Pick<Asking, "signal" | "assertCurrent">): Promise<boolean> {
  const may = () => mayHandWork(queue.permissions, owner, to), { sends } = asked;
  if (may() && !sends) return true;
  await askInQueue(queue, { owner, by: { operation: { operation_id: request_id, kind: "hand-work", asked_on } }, signal, assertCurrent: AsyncLocalStorage.bind(assertCurrent) },
    { about: "hand", document: handCard(to, { ...asked, later: true }, { folder: folder ?? null }), target: asked.title, lasting: handWorkPermission(owner, to), ...(sends ? { sends: sends.sends } : { alone: true as const }) });
  return may();
}

/** A part that is there already is asked to do more: the yes it went out with holds for it, a lasting one only as long as it stands. */
export async function permitAgain(scene: DispatchScene, from: DispatchConversation, part: DispatchConversation & { readonly taken: DispatchTaken }, handout: AgentHandout, text: string, original: AgentHandoutOriginal | undefined, signal?: AbortSignal, unasked?: boolean): Promise<AgentHandoutPermit> {
  const { plugin_id } = part.taken, permit = { role: handout.role ?? "", plugin_id, workspace_id: null, ...(original ? { original } : {}) };
  if (handout.let_once) return { ...permit, once: true };
  const { takers } = await placesOf(scene, from), to = takers.find(taker => taker.plugin_id === plugin_id);
  if (!to?.roles.length) throw refusal.gone(to?.title ?? handout.title);
  if ((await maySend(scene, from, to))()) return { ...permit, once: false };
  if (unasked) throw refusal.withdrawn();
  const answer = await ask(scene, from, to, { title: handout.title, brief: text, ...(original ? { original } : {}) }, { folder: null }, false, signal);
  return { ...permit, once: !answer.lasting };
}

/** The yes still stands: in the tick it is asked in, right before the part is opened and right before each start of it (C-09). */
export async function holdPermit(scene: DispatchScene, from: DispatchConversation, permit: Pick<AgentHandoutPermit, "plugin_id" | "once">): Promise<() => void> {
  const standing = await scene.takers!.standing(from.space, permit.plugin_id), may = await maySend(scene, from, { plugin_id: permit.plugin_id, title: standing.title });
  return () => { standing.assertCurrent(); if (!permit.once && !may()) throw refusal.withdrawn(); };
}

/**
 * A round that may change nothing goes no further through others: a part goes only to a role another plugin declares to read only, and is told more,
 * answered or stopped only while its conversation there works as one; the person can have changed that on the plugin's own page since. Asked again as
 * what waited for its turn starts. The round's own helpers are no part, and not asked about here (`Dispatches.tools`).
 */
export async function assertLooks(scene: DispatchScene, from: DispatchConversation, to: { readonly role: string | undefined } | { readonly part: DispatchConversation | undefined }): Promise<void> {
  let way: DispatchTaker["roles"][number] | undefined;
  if ("role" in to) {
    const named = to.role === undefined ? undefined : await roleNamed(scene, from, to.role), { ref } = named ?? {};
    way = ref?.kind === "plugin" ? named!.works?.roles.find(({ role_id }) => role_id === ref.role_id) : undefined;
  } else if (to.part?.taken) {
    const { taken, space, title } = to.part, taker = (await placesOf(scene, from)).takers.find(({ plugin_id }) => plugin_id === taken.plugin_id);
    // It can take no work now, whatever its conversation is set to.
    if (!taker?.roles.length) throw refusal.gone(taker?.title ?? title);
    const { mode } = await scene.takers!.read(space, taken);
    way = mode === null ? undefined : taker.roles.find(one => one.mode === mode);
  }
  if (!way?.read_only) throw refusal.looks();
}

/** Where a part with this permit is done, as the plugin that takes it is now. */
export function placeOf(to: DispatchTaker | undefined, role_id: string, permit: AgentHandoutPermit): DispatchPlace {
  if (!to || to.plugin_id !== permit.plugin_id || !to.roles.some(role => role.role_id === role_id)) throw refusal.gone(to?.title ?? role_id);
  if (permit.workspace_id !== null && !to.folders.some(folder => folder.workspace_id === permit.workspace_id)) throw refusal.folder();
  return { plugin_id: to.plugin_id, title: to.title, role_id, workspace_id: permit.workspace_id };
}

/** How a conversation of another plugin's stands, in the words every part has, as that plugin says it. */
export function takenState({ state, runs }: Pick<WorkExecutorSession, "state"> & { readonly runs: readonly { readonly phase: AgentRunPhase }[] }) {
  const phase = runs.at(-1)?.phase;
  switch (state) {
    case "waiting-person": return phase === "awaiting-review" ? "waiting-review" : phase === "paused" ? "paused" : "waiting-input";
    // It goes on by itself: nobody has to do anything, and it is not over.
    case "waiting": return "running";
    case "ended": return phase === "failed" ? "failed" : phase === "stopped" || phase === "cancelled" ? "stopped" : "completed";
    default: return state;
  }
}

/** What is open in a conversation: its latest round, or what it waits for after it (`held`: until the person says so; `decided`: they did, by stopping it; `run_id`: the round that waits; `settled_at`: when what it waited for was over). */
export interface OpenThere { readonly run: AgentRunRef; readonly wait?: { readonly wait_id: string; readonly run_id?: string; readonly settled_at?: string; readonly held: boolean; readonly decided: boolean } }

/** What of a conversation there is meant: all of it, or what is the part's and not the person's own business there (`theirOwn`). */
export type There = "all" | "part";
type Runtime = Pick<AgentRuntimeAdapter, "readSession" | "collaboration">;

/**
 * What is open in a conversation of another plugin's, by the runtime its rounds run in: that plugin may be off long after all of it ended.
 * None when nothing goes on there any more. A round the person queued there is theirs, and keeps nothing open.
 */
export async function openThere(adapter: Runtime, space: string, session_id: string, what: There = "all"): Promise<OpenThere | undefined> {
  const { latest_run, going, waits: [view] } = await lookThere(adapter, space, session_id, what);
  if (going) return { run: going };
  return latest_run && view ? { run: latest_run.ref, wait: { wait_id: view.wait.wait_id, ...(view.wait.run_id ? { run_id: view.wait.run_id } : {}), ...(view.wait.settled_at ? { settled_at: view.wait.settled_at } : {}), held: heldForPerson(view), decided: ["agent.stopped_by_person", "agent.continuation_stopped"].includes(view.continuation?.reason?.code ?? "") } } : undefined;
}
async function lookThere(adapter: Runtime, space: string, session_id: string, what: There) {
  const boards = adapter.collaboration?.boards;
  if (what === "part") await boards?.handouts.load(session_id);
  const meant = (run_id: string | undefined) => what === "all" || !boards || run_id === undefined || !theirOwn(boards, session_id, run_id);
  // In this order: a round that begins meanwhile has let go of the wait, and then is the latest.
  const waits = openWaits((await adapter.collaboration?.read(space, session_id))?.[0]).filter(({ wait }) => !queuedByPerson(wait) && meant(wait.run_id));
  const { latest_run, recovery, runs, owner } = await adapter.readSession({ runtime_id: "prologue", session_id });
  return { waits, latest_run, recovery, owner, rounds: (runs ?? []).filter(run => meant(run.run_id)), going: latest_run && !agentRoundOver(latest_run) && meant(latest_run.ref.run_id) ? latest_run.ref : undefined };
}

/** Where a whole conversation stands, by its latest round, whether it has to be checked, and what it waits for after that round. */
export const standing = (phase: AgentRunPhase | null | undefined, recovery: boolean, wait: { readonly held: boolean } | undefined): WorkExecutorSessionState =>
  !phase ? "idle" : phase === "awaiting-input" || phase === "awaiting-review" || phase === "paused" || isTerminalAgentPhase(phase) && wait?.held ? "waiting-person"
    : recovery || phase === "reconcile-required" ? "needs-check" : !isTerminalAgentPhase(phase) ? "running" : wait ? "waiting" : "ended";

/** The same of one conversation, by the runtime that keeps it, with its latest round's phase. */
export async function standsAt(adapter: Runtime, space: string, session_id: string): Promise<{ readonly state: WorkExecutorSessionState; readonly phase?: AgentRunPhase }> {
  const { waits: [wait], latest_run, recovery } = await lookThere(adapter, space, session_id, "all"), phase = latest_run?.phase;
  return { state: standing(phase, Boolean(recovery), wait && { held: heldForPerson(wait) }), ...(phase ? { phase } : {}) };
}

/** How it stands by the same record, where its plugin cannot be asked. */
export async function standingThere(adapter: Runtime, space: string, session_id: string) {
  const { state, phase } = await standsAt(adapter, space, session_id);
  return takenState({ state, runs: phase ? [{ phase }] : [] });
}

/** How long the rounds that are asked to stop are waited for in all, before what they left is ended all the same. */
const ENDS_WITHIN_MS = 5_000;
/** The stop was taken: nobody else is asked for what is part of it. */
const DECIDED = { beforeEffect: async () => {}, assertCurrent: () => {} };
/** Once a round is over. */
const roundEnded = (adapter: Pick<AgentRuntimeAdapter, "observe">, run: AgentRunRef) => new Promise<void>(resolve => {
  let off = () => {};
  off = adapter.observe(run, view => { if (agentRoundOver(view)) { resolve(); queueMicrotask(() => off()); } });
});

/** Hears of the round before it is stopped. What it answers takes that back, where the round could not be told to stop. */
type Stopping = (run: AgentRunRef) => () => void;

/**
 * Stop it there: a round is its plugin's to stop, and all the conversation waits for is taken back by the runtime that keeps it, what is held for
 * the person included, so nothing of it is left there to go on. Its plugin stops one reply, as on its own page; the work is ended here, so what its
 * rounds left going beside themselves ends too. `actor_id`: the person, where it is their doing; what a part waited for ends its step with
 * that. `patience`: how long to wait for its rounds to end; null where the caller has a limit of its own. Answers whether a round was stopped.
 */
export async function stopThere(adapter: AgentRuntimeAdapter, { takers, actor_id }: { readonly takers: Pick<DispatchTakers, "control">; readonly actor_id: string | undefined }, { space, session_id, taken }: Pick<DispatchConversation, "space" | "session_id" | "taken">,
  control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, what: There, running: Stopping = () => () => {}, patience: number | null = ENDS_WITHIN_MS): Promise<"round" | "wait" | undefined> {
  const asked = new Set<string>(), failures: unknown[] = [], began = performance.now();
  // Only once a round is over is it known what it leaves: one that came to wait for something as it was stopped would go on from that by itself, and so would one that began meanwhile.
  let stopped: "round" | "wait" | undefined, may = control;
  for (let more = true; more;) {
    let run: AgentRunRef | undefined, now: typeof stopped;
    try {
      now = await stopAll(adapter, { space, session_id, actor_id }, may, what,
        going => takers.control(space, taken!, going.run_id, { kind: "stop" }, () => { requireSynchronous(may.assertCurrent()); }), going => { run = going; return running(going); }, asked);
    } catch (error) { if (!stopped) throw error; failures.push(error); }
    if (now && stopped !== "round") stopped = now;
    // The stop was taken, and what whoever asked for it was sure of may have changed by it: the rest of it is theirs all the same.
    may = DECIDED;
    const left = patience === null ? null : Math.max(1, Math.round(patience - (performance.now() - began)));
    if (run) { const ended = roundEnded(adapter, run); asked.add(run.run_id); await (left === null ? ended : within(left, () => ended).catch(() => undefined)); }
    more = now !== undefined && (patience === null || performance.now() - began < patience);
  }
  if (!stopped) return undefined;
  const { rounds, owner } = await lookThere(adapter, space, session_id!, what);
  failures.push(...await endLeftGoing(adapter, { project_id: space, actor_id: actor_id ?? owner?.actor_id ?? "" }, rounds));
  if (failures.length) throw failures[0];
  return stopped;
}

/** The same wherever its rounds are run: `stop` ends the one that is on, unless it was `asked` to before. */
export async function stopAll(adapter: AgentRuntimeAdapter, { space, session_id, actor_id }: Pick<DispatchConversation, "space" | "session_id"> & { readonly actor_id: string | undefined },
  control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, what: There, stop: (run: AgentRunRef) => Promise<void>, running: Stopping = () => () => {}, asked: ReadonlySet<string> = new Set()): Promise<"round" | "wait" | undefined> {
  let stopped = false;
  const end = async (run: AgentRunRef) => {
    const takeBack = running(run);
    try { await stop(run); } catch (error) { takeBack(); throw error; }
    stopped = true;
  };
  // What it waits for goes first, all of it: a round that is stopped would be an answer to it. A round that begins meanwhile is seen after it. What the round at work
  // has yet to take up is that round's until it is stopped, so it goes last, with the stop, which is under the round's own checks and not those of the wait.
  const { waits, going: at_work } = await lookThere(adapter, space, session_id!, what);
  const stopping = at_work && { run_id: at_work.run_id, stop: AsyncLocalStorage.bind(async () => { if (!asked.has(at_work.run_id)) await end(at_work); }) };
  const taken = ({ continuation }: (typeof waits)[number]) => Number(continuation?.state === "claimed");
  for (const { wait: { wait_id } } of [...waits].sort((a, b) => taken(a) - taken(b)))
    await inHandoutEffect(adapter, control, () => adapter.collaboration!.control(space, { kind: "cancel-wait", wait_id }, actor_id, undefined, stopping));
  if (stopped) return "round";
  const { going } = await lookThere(adapter, space, session_id!, what);
  if (!going || asked.has(going.run_id)) return waits.length ? "wait" : undefined;
  await end(going);
  return "round";
}

/**
 * Open a part in the plugin that takes it, and keep whose part it is with the session its rounds will run in, before anything of it runs:
 * its rounds stand on the step it was handed out as, and it hands nothing on.
 */
export async function openPart(scene: Pick<DispatchScene, "host" | "takers">, from: DispatchConversation, given: Pick<AgentHandoutInput, "title" | "acceptance" | "requirements">, as: DispatchRole, there: DispatchPlace,
  assertCurrent: () => void): Promise<DispatchTaken & { readonly runtime_session_id: string }> {
  const { boards } = await boardsOf(scene);
  assertCurrent();
  const { session_id, runtime_session_id } = await scene.takers!.open(from.space, there, { title: given.title, done_when: doneWhen(given, " (the user looks at this one themselves: say where they find it)") }, assertCurrent);
  await boards.handouts.load(runtime_session_id);
  await boards.handouts.adopt(runtime_session_id, { board: from.board!, role_id: there.role_id, as: { id: characterRefKey(as.ref), character_id: as.character_id, title: as.title }, taken_as: session_id, ...answering(boards, from) });
  return { plugin_id: there.plugin_id, session_id, runtime_session_id };
}

/** The conversation that a part, done in this session, was handed out in; none for any other, and once that was deleted. */
export async function givenIn({ handouts }: AgentConversationBoardPort, session: string): Promise<string | undefined> {
  await handouts.load(session);
  const from = handouts.session(session)?.handed_from;
  return (from && handouts.conversationOf(from.board)) ?? undefined;
}

/**
 * For a conversation another plugin took: whose part it is, and the round there it is at work for (as of its round `upTo`), if not for the
 * person. None for any other conversation, and for one whose conversation was deleted: what is left there is the person's. Its own plugin
 * goes on with it by itself, and what may still go on is asked where the work came from (S-agent-works).
 */
export async function takenFor(boards: AgentConversationBoardPort, session: string, upTo?: string): Promise<{ readonly plugin_id: string; readonly round?: AgentRunRef } | undefined> {
  const { handouts } = boards;
  await handouts.load(session);
  const from = handouts.session(session)?.handed_from, giver = from?.taken_as ? handouts.conversationOf(from.board) : null;
  if (giver === null) return undefined;
  if (giver) await handouts.load(giver);
  const owner = giver && handouts.session(giver)?.owner;
  if (!owner) throw handoutChanged("Whose part it is cannot be told");
  const handout = handouts.of(giver).find(one => one.part_id === session), round = handout && worksFor(handouts.session(session)?.rounds, handout, upTo);
  return { plugin_id: owner.plugin_id, ...(round ? { round } : {}) };
}

/** Whether a round of a part is over, and what it said last in its own words. */
export async function replyIn(adapter: Pick<AgentRuntimeAdapter, "read">, run: AgentRunRef): Promise<{ readonly run_id: string; readonly over: boolean; readonly text?: string }> {
  const round = await adapter.read(run), said = round.turns.filter(turn => turn.kind === "assistant" && turn.text.trim()).at(-1);
  return { run_id: run.run_id, over: agentRoundOver(round), ...(said ? { text: said.text } : {}) };
}

/**
 * Hear each round of a part another plugin runs, whoever starts it there: it holds a step of the board it was handed out on, which changes
 * whenever a round of it takes that up. The round it has now is told at once.
 */
export function eachRound({ adapter, boards }: { readonly adapter: Pick<AgentRuntimeAdapter, "readSession">; readonly boards: Pick<AgentConversationBoardPort, "watch"> },
  { handed_on, session_id }: Pick<DispatchConversation, "handed_on" | "session_id">, began: (run: AgentRunRef) => void, failed: (error: unknown) => void): () => void {
  let seen: string | undefined, over = false;
  const look = () => void adapter.readSession({ runtime_id: "prologue", session_id: session_id! }).then(({ latest_run }) => {
    if (over || !latest_run || latest_run.ref.run_id === seen) return;
    seen = latest_run.ref.run_id;
    began(latest_run.ref);
  }).catch(error => { if (!over) failed(error); });
  const off = boards.watch(handed_on!, look);
  look();
  return () => { over = true; off(); };
}
