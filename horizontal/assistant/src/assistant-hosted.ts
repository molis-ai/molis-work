import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { type ActionCallContext, type ActionExecutionContext, type WorkExecutorTelling, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { CharacterTaskSelection } from "@molis-ai/molis-work-contracts/modules/characters";
import { agentRoundOver, type AgentCapabilityWords, type AgentChosenTaker, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantScheduledRead } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import type { AssistantContextSnapshot, AssistantMaterial, AssistantSendResult, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { homeBinding } from "@molis-ai/molis-work-host-base";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import type { SendIntent } from "./assistant-inputs.js";
import { activityFailure, stateOf, stopWords } from "./assistant-present.js";
import type { GivenWith } from "./assistant-service-shared.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";
import { PART_ENDED, type RoundsKeeper } from "./handed-conversation.js";
import { cameAlone, cameOf } from "@molis-ai/molis-work-service-agent-host";

/** Conversations the Host opens for something a plugin keeps: a time that came, a piece of its work. One request opens one, and its first round is that request's, with those the Host goes on with. */
export interface HostedPorts {
  readonly actorId: string;
  readonly store: Pick<AssistantStore, "addRound" | "create" | "discard" | "get" | "list" | "requests" | "rounds" | "update">;
  projectTitle(projectId: string): Promise<string | null | undefined>;
  /** How the conversation stands now. */
  state(work: StoredWork): Promise<AssistantWorkState>;
  /** Whether it goes on from the parts these rounds handed out, which its state leaves to them: by itself, or once the person says so. */
  goesOnFromParts(work: StoredWork, rounds: readonly string[]): Promise<Extract<HostedState, "running" | "waiting"> | null>;
  round(work: StoredWork, runId: string): Promise<Pick<AgentRunView, "phase" | "ended_at" | "turns" | "stop_category" | "model_failure" | "activity">>;
  /** The first round the runtime has of it, recorded here or not. */
  firstRun(work: StoredWork): Promise<Pick<AgentRunView, "ref" | "started_at"> | null>;
  /** A round whose start was cut off is its conversation's after all: it is followed, and how it ends is told, like any other's. */
  takenUp(work: StoredWork, run: AgentRunRef): void;
  start(work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, intent: SendIntent, caller: { beforeStart(): Promise<void>; assertBeforeStart(): void }): Promise<AssistantSendResult>;
}
/** The project's default folder, held for the round; none when the project has none the Assistant may read, or a plugin given what comes of it may not read the project's files, or they are left alone for it (decision 127). */
export type HoldFolder = (project: string, given?: GivenWith) => SendIntent["folder"];

/** The same folder for work a plugin handed over: each change, and each run of a check of the person's, waits for them. */
export const asksEach = (held: NonNullable<SendIntent["folder"]>): NonNullable<SendIntent["folder"]> => {
  const { authority } = held;
  return "directories" in authority && authority.directories
    ? { ...held, authority: { ...authority, directories: { ...authority.directories, review_each_change: true as const } } } : held;
};

/** The same folder for a round that only reads. */
export const onlyRead = (held: NonNullable<SendIntent["folder"]>): NonNullable<SendIntent["folder"]> => ({ ...held, folder: { ...held.folder, access: "read" }, directory: { ...held.directory, read_only: true },
  authority: { folder_for_round_only: true, readFolder: { canonical_path: held.directory.canonical_path, workspace_id: held.folder.workspace_id }, ...(held.authority.prepareFolder ? { prepareFolder: held.authority.prepareFolder } : {}) } });

export type HostedState = "running" | "waiting" | "succeeded" | "failed";
/** What a conversation's state says of its first round. One the Host cannot read now is not called over; one that ended on something only the person can check is, and says so (`problem`). */
export const HOSTED_STATE: Readonly<Record<AssistantWorkState, HostedState>> = {
  idle: "failed", queued: "running", running: "running", waiting: "running", "waiting-input": "waiting", "waiting-review": "waiting", paused: "waiting", completed: "succeeded",
  failed: "failed", stopped: "failed", "needs-check": "failed", unreadable: "running",
};

interface HostedRequest {
  /** What this kind of opening is called, and whose request it is: the same words from another plugin or project are another request. */
  readonly kind: string;
  /** The plugin that asks, or the Assistant itself for a look of its own (`mark.look`): then no plugin is behind the conversation. */
  readonly surface: string;
  readonly request_id: string;
  readonly title: string;
  readonly text: string;
  readonly materials?: AssistantMaterial[];
  readonly project: LocalHostProjectReference;
  readonly mark: Pick<StoredWork, "scheduled_by" | "scheduled_to" | "hands_in" | "opened_with" | "handed_by" | "handed_for" | "caller_tells" | "told_as" | "look">;
  readonly context: AssistantContextSnapshot | null;
  readonly intent: SendIntent;
  /** The conversation before its first round: the role it runs as. */
  prepare?(work: StoredWork): Promise<StoredWork>;
}

/**
 * A request that was claimed and that nobody is at any more: the Host stopped, or its start failed once the runtime had been asked. Where a round came of
 * it, that is what came of the request, and it is never run again. Where none did, what was left goes, and the request may be carried out.
 */
async function settleCutOff({ store, actorId, firstRun, takenUp }: HostedPorts, { text, context, intent }: HostedRequest, key: string): Promise<void> {
  const { requests } = store;
  if (requests.read(actorId, key).state !== "unknown") return;
  const id = requests.workOf(actorId, key), work = id ? whenThere(() => store.get(actorId, id)) : undefined;
  // Its conversation was deleted since: what the person put away does not come back by itself.
  if (id && !work) return;
  // What the person said there since is a round of theirs, and nothing that came of the request.
  const rounds = work ? store.rounds(work.work_id) : [];
  let run = rounds[0]?.written_by === "host" ? rounds[0].run_id : undefined;
  if (work?.session_id && !run) {
    const first = await firstRun(work);
    if (first && !rounds.some(round => round.run_id === first.ref.run_id)) {
      run = first.ref.run_id;
      store.addRound(work.work_id, { run_id: run, written_by: "host", started_at: first.started_at, text, materials: [], context, ...(intent.report_only ? { report_only: true as const } : {}),
        ...(intent.schedule_label ? { opening: { kind: "scheduled" as const, label: intent.schedule_label } } : {}), ...(intent.folder ? { folder: intent.folder.folder } : intent.no_folder ? { no_folder: intent.no_folder } : {}) }, "restore-first");
    }
  }
  if (work && run) {
    // One opened so is nobody's part.
    const { delegated_by: _none, ...own } = work;
    requests.finishRequest(actorId, key, { work: { ...own, state: "running" }, outcome: "started", run_id: run });
    takenUp(work, { session_id: work.session_id!, run_id: run });
    return;
  }
  requests.releaseRequest(actorId, key);
  if (work) store.discard(actorId, work.work_id);
}

/** Opens the conversation and starts its first round, once per request (`opened`: by this call). Nothing is left when nothing reached the model. */
export async function openHostedWork(ports: HostedPorts, request: HostedRequest, caller: Pick<ActionExecutionContext, "beforeEffect" | "signal" | "assert_authority_current">): Promise<{ work_id: string; opened: boolean }> {
  const { store, actorId } = ports, { project, surface, title } = request;
  await caller.beforeEffect();
  // The plugin's own words for this request, within its project, as an identifier the Assistant keeps.
  const key = `${request.kind}-${sha256Json([surface, project.project_id, request.request_id])}`;
  const { opening } = store.requests;
  if (opening.has(key)) throw assistantErrors.pending_request("The conversation is still being opened for this request", { key: "workbench.assistant.error.pending-request" });
  opening.add(key);
  let handed = false, opened: string | undefined, claimed = false;
  try {
    await settleCutOff(ports, request, key);
    const claim = store.requests.claimRequest(actorId, key);
    if (!claim.claimed) return { work_id: claim.result.work.work_id, opened: false };
    claimed = true;
    const scopeTitle = await ports.projectTitle(project.project_id).catch(() => null);
    let work = store.create({ actor_id: actorId, title: title.trim(), scope: project.project_id, origin: { surface, ...(request.mark.look ? {} : { plugin_id: surface }) }, project_ref: project, ...(request.mark.look ? {} : { opened_by: surface }), ...request.mark, ...(scopeTitle ? { scope_title: scopeTitle } : {}) });
    opened = work.work_id;
    store.requests.bindWork(actorId, key, opened);
    work = await request.prepare?.(work) ?? work;
    const result = await ports.start(work, request.text, request.materials ?? [], request.context, { ...request.intent, handed: () => { handed = true; } },
      { beforeStart: async () => { await caller.beforeEffect(); }, assertBeforeStart: () => { assertCallerCurrent(caller); } });
    store.requests.finishRequest(actorId, key, result);
    return { work_id: work.work_id, opened: true };
  } catch (error) {
    // Nothing reached the model: the empty conversation goes, and the plugin may ask again.
    if (claimed && !handed) {
      store.requests.releaseRequest(actorId, key);
      if (opened) store.discard(actorId, opened);
    }
    throw error;
  } finally { opening.delete(key); }
}

/** A round nobody but the Host or the Assistant itself asked for. */
export const goesOnWithIt = ({ written_by }: Pick<StoredRound, "written_by">): boolean => written_by === "host" || written_by === "assistant";
/** The rounds as of this one; none when it is not among them. */
export const upTo = <R extends Pick<StoredRound, "run_id">>(rounds: readonly R[], run: string | undefined): readonly R[] => rounds.slice(0, rounds.findIndex(round => round.run_id === run) + 1);
/** Each round with what it goes on from: what waited then or, for one the Host or the Assistant asked for besides, the round before it. */
const originsOf = (rounds: readonly StoredRound[]) => rounds.map((round, at) => {
  const from = round.goes_on_from ?? (at > 0 && goesOnWithIt(round) ? { rounds: [rounds[at - 1]!.run_id] } : undefined);
  return { run_id: round.run_id, ...(from ? { goes_on_from: from } : {}) };
});
/** What opens a round that is for nothing the person said before it: a time that came, a page's own message, a task no conversation began. */
const FOR_ITSELF: readonly (NonNullable<StoredRound["opening"]>["kind"] | undefined)[] = ["scheduled", "page", "report", "delegation", "look"];
/** The rounds the latest one belongs with, oldest first: itself and, where the Host only goes on with something, what it goes on from, back to the words that asked for it. */
export function roundsBehind(rounds: readonly StoredRound[]): StoredRound[] {
  const origins = new Map(originsOf(rounds).map(({ run_id, goes_on_from }) => [run_id, goes_on_from?.rounds ?? []])), found = new Set<string>();
  const walk = (run: string) => {
    const round = rounds.find(one => one.run_id === run);
    if (!round || found.has(run)) return;
    found.add(run);
    if (round.written_by === "host" && !FOR_ITSELF.includes(round.opening?.kind)) for (const from of origins.get(run)!) walk(from);
  };
  const last = rounds.at(-1);
  if (last) walk(last.run_id);
  return rounds.filter(round => found.has(round.run_id));
}
/** What begins with nobody there: its time came, a task ended that no conversation began, or somebody else's conversation handed it over. */
const NOBODY_THERE: readonly (NonNullable<StoredRound["opening"]>["kind"] | undefined)[] = ["scheduled", "report", "delegation", "look"];
/** Whether nobody asked for this round, so that nobody is there to answer it. One the Host only goes on with is for whoever asked for what it goes on from. */
export function nobodyAsked(rounds: readonly StoredRound[], run: string | undefined, origin?: { readonly source: "card" | "host"; readonly goes_on_from?: readonly string[] }): boolean {
  const its = run === undefined ? rounds : upTo(rounds, run), from = origin?.goes_on_from?.at(-1);
  // It can act a moment before it is on record: then what it goes on from is.
  if (!its.length) return origin?.source === "host" && (from === undefined || nobodyAsked(rounds, from, { source: "host" }));
  return roundsBehind(its).some(round => round.written_by === "host" && NOBODY_THERE.includes(round.opening?.kind));
}
/** Whether the conversation is at what it was opened for, now or as of its round `run`, and not at what somebody went on to say there. */
export const stillHosted = (store: Pick<AssistantStore, "rounds">, workId: string, run?: string): boolean => {
  const rounds = store.rounds(workId);
  return rounds[0] !== undefined && cameAlone(originsOf(rounds), rounds[0].run_id, run);
};
/**
 * Whom the round about to start may hand work to, of a conversation a time opened with nobody there (`StoredWork.scheduled_to`): its first round, and those
 * the Host goes on with from it. None once somebody speaks there: that round is theirs, with all a conversation of theirs has.
 */
export function chosenAt(store: Pick<AssistantStore, "rounds">, { work_id, scheduled_to }: StoredWork, by: { readonly host: boolean; readonly goes_on_from?: readonly string[] | undefined }): AgentChosenTaker | undefined {
  if (!scheduled_to || !by.host) return undefined;
  return !store.rounds(work_id, 1).length || (by.goes_on_from?.length ? by.goes_on_from : [undefined]).some(run => stillHosted(store, work_id, run)) ? scheduled_to : undefined;
}
/** What came of the request it was opened for (`cameOf`). */
const hostedRounds = (rounds: readonly StoredRound[]) => rounds[0] ? cameOf(originsOf(rounds), rounds[0].run_id) : [];
const problemOf = (read: Parameters<typeof stopWords>[0], now: AssistantWorkState): { problem?: OwnedTextRef } =>
  read.stop_category ? { problem: stopWords(read) } : now === "needs-check" ? { problem: stopWords({ stop_category: "outcome-unknown" }) } : {};
/** Whose records its own rounds looked up, as their steps were recorded. `except`: providers that hold no source, or are the asker itself. */
export async function hostedReads(ports: Pick<HostedPorts, "store" | "round">, work: StoredWork, except: (provider: AgentCapabilityWords["provider"]) => boolean): Promise<AssistantScheduledRead[]> {
  const views = await Promise.all(hostedRounds(ports.store.rounds(work.work_id)).map(round => ports.round(work, round.run_id).catch(() => null))), found = new Map<string, AssistantScheduledRead>();
  for (const step of views.flatMap(view => view?.activity ?? [])) {
    const { capability, state } = step, mistake = state === "started" || state === "completed" ? undefined : activityFailure(step)?.kind;
    if (!capability || except(capability.provider)) continue;
    // A look-up that named something wrong says nothing of the source: it answered.
    if (mistake === "invalid" || mistake === "not_found") continue;
    const { provider_id, plugin_id, title, title_text } = capability.provider, before = found.get(provider_id)?.state;
    const now = state === "started" ? "reading" : state === "completed" || before === "read" ? "read" : before === "reading" ? "reading" : mistake === "forbidden" && before !== "failed" ? "refused" : "failed";
    found.set(provider_id, { provider_id, ...(plugin_id ? { plugin_id } : {}), name: title_text ?? { literal: title }, state: now });
  }
  return [...found.values()];
}
/**
 * How the request went: the round it was asked in, those the Host went on with by itself, after a wait or a part handed back, and one of the person's
 * that took that up meanwhile. It is over with the last of them and what they handed out. What else they said there changes neither how it went nor
 * what it answered.
 */
export async function hostedOutcome(ports: HostedPorts, work: StoredWork, withReply: boolean): Promise<{ state: HostedState; reply: string | null; problem?: OwnedTextRef }> {
  const rounds = ports.store.rounds(work.work_id), came = hostedRounds(rounds), last = came.at(-1)?.run_id, latest = last === rounds.at(-1)?.run_id;
  const read = last !== undefined && (!latest || withReply) ? await ports.round(work, last).catch(() => null) : null;
  const now = latest ? await ports.state(work) : read ? stateOf(read.phase, false) : "unreadable";
  const state = now === "completed" && await ports.goesOnFromParts(work, came.map(round => round.run_id)) || HOSTED_STATE[now];
  const said = state === "running" ? undefined : read?.turns.filter(turn => turn.kind === "assistant" && turn.text?.trim()).at(-1);
  return { state, reply: withReply ? said?.text ?? null : null, ...(state === "failed" && read ? problemOf(read, now) : {}) };
}

/**
 * The work as a round of it acts: for whoever had it done in the round that does that, and as nobody's but the person's once they go on there. The Host
 * goes on with it by itself, after an answer or a part handed back, and so does the Assistant in a part it handed out. `goes_on_from`: the rounds one
 * about to start goes on from, where that is not the last.
 */
export function asHanded(store: Pick<AssistantStore, "rounds">, work: StoredWork, by: { readonly host: boolean; readonly goes_on_from?: readonly string[] | undefined }): StoredWork {
  if (!work.handed_for || !store.rounds(work.work_id, 1).length) return work;
  if (by.host && (by.goes_on_from ?? [undefined]).some(run => stillHosted(store, work.work_id, run))) return work;
  const { handed_for: _theirs, ...own } = work;
  return own;
}

/**
 * The plugin that is given what the next round here answers (`hostedOutcome`); none once the work is over and the person goes on there for themselves.
 * `from`: the rounds it goes on from, where that is not the last one. What the person says while the work is open is part of how that ends.
 */
export function answersPlugin(store: Pick<AssistantStore, "rounds">, { work_id, handed_by }: StoredWork, from?: readonly string[]): string | undefined {
  const rounds = handed_by ? store.rounds(work_id) : [], last = rounds.at(-1);
  if (!last) return handed_by;
  const came = hostedRounds(rounds);
  return (from ?? [last.run_id]).some(run => came.some(one => one.run_id === run)) ? handed_by : undefined;
}

/**
 * Work that leaves a plugin, on behalf of the person: into the Assistant, or to another plugin. The Assistant's call, an external tool's, or one the
 * Host makes for a time or a scene, would reach through it everything the person's Assistant may do (C-11), so it is refused.
 */
export const pressedByPerson = (caller: Pick<ActionCallContext, "principal" | "judgment_use">): boolean => caller.principal.kind === "human" && !caller.judgment_use;

/** A piece of a plugin's work the Assistant, or one of the person's roles, is to do (`services.agents.start`). */
export interface HostedWork {
  readonly plugin_id: string;
  readonly request_id: string;
  readonly title: string;
  readonly task: string;
  readonly materials: readonly { readonly title: string; readonly text: string }[];
  /** The role it was given to; none named, the default for new work. */
  readonly role?: CharacterTaskSelection | undefined;
  readonly pieces_of_work?: ActionCallContext["pieces_of_work"];
  readonly caller_tells?: readonly WorkExecutorTelling[] | undefined;
}

/** The Assistant as a place where a plugin has work done (`agent-works.ts`), which keeps whose it is and asks only about its own. */
export interface HostedPlace {
  /**
   * An ordinary conversation in that project, whose first round does the work with that role's own tools. The words are the person's; the round is still
   * one the Host started, so what it wants to change or send is asked in the conversation, and nothing here answers for the person.
   */
  start(work: HostedWork, project: LocalHostProjectReference, caller: Pick<ActionExecutionContext, "beforeEffect" | "signal" | "assert_authority_current">): Promise<{ work_id: string; session_id: string; run_id: string }>;
  /** Undefined once it was deleted. `last`: the round that says how it stands. `rounds`: those of what it was opened for, without what the person went on with there. */
  look(workId: string): Promise<{ readonly state: HostedState; readonly reply: string | null; readonly problem?: OwnedTextRef; readonly last: AgentRunRef; readonly rounds: readonly AgentRunRef[] } | undefined>;
  /** Whether a part of it stands still for the person: for their answer or their yes. */
  partsAsk(workId: string): Promise<boolean>;
  /** Whether the conversation is at what it was opened for, now or as of its round `runId`. */
  stillAt(workId: string, runId?: string): boolean;
  /** The round of this conversation that the part done in that session is at work for, now or as of its round `runId`; none for the person, and none when it is no part of it. */
  worksFor(workId: string, sessionId: string, runId?: string): Promise<AgentRunRef | undefined>;
  keeper(workId: string): RoundsKeeper;
}
export interface HostedPlacePorts extends HostedPorts {
  /** The conversation as the role it is given to, checked against the roles the person may choose there now; none named, the default for new work. */
  asRole(work: StoredWork, role: CharacterTaskSelection | undefined, assertCurrent: () => void): Promise<StoredWork>;
  readonly handedOut: AssistantDelegations["handedOut"];
  readonly worksFor: AssistantDelegations["worksFor"];
  readonly partsAsk: AssistantDelegations["partsAsk"];
  /** The rounds something still waits there for. */
  waitedFor(work: StoredWork): Promise<readonly string[]>;
  /** What its parts hand back waits for the person's next round. */
  readonly hold: AssistantDelegations["hold"];
  /** A part alone, as by the person's Stop there; nothing when it is at nothing. */
  stop(work: StoredWork): Promise<void>;
}

/** Bound by the Assistant of each Home while it is served. */
export const hostedPlaceOf = homeBinding<HostedPlace>("assistant-hosted");
export function hostedPlace(ports: HostedPlacePorts, holdFolder: HoldFolder): HostedPlace {
  const { store, actorId } = ports, there = (workId: string) => whenThere(() => store.get(actorId, workId));
  return {
    async start({ plugin_id, request_id, title, task, materials, role, pieces_of_work, caller_tells }, project, caller) {
      const held = holdFolder(project.project_id, { answers_plugins: [plugin_id] });
      const { work_id } = await openHostedWork(ports, { kind: "handed", surface: plugin_id, request_id, title: title.trim(), text: task, project, context: null,
        mark: { handed_by: plugin_id, ...(pieces_of_work?.length ? { handed_for: pieces_of_work } : {}), ...(caller_tells?.length ? { caller_tells } : {}) },
        materials: materials.map((item, index) => ({ material_id: `handed-${index}`, kind: "text" as const, title: item.title, text: item.text, explicit: false })),
        intent: { byHost: true, ...(held ? { folder: held } : { no_folder: { default: true } }) },
        prepare: work => ports.asRole(work, role, () => { assertCallerCurrent(caller); }) }, caller);
      const session_id = there(work_id)?.session_id, run_id = store.rounds(work_id)[0]?.run_id;
      if (!session_id || !run_id) throw assistantErrors.state("The conversation has no round", { key: "common.error.conflict" });
      return { work_id, session_id, run_id };
    },
    async look(workId) {
      const work = there(workId);
      if (!work) return undefined;
      const came = hostedRounds(store.rounds(workId)), ref = ({ run_id }: Pick<StoredRound, "run_id">) => ({ session_id: work.session_id!, run_id });
      return { ...await hostedOutcome(ports, work, true), last: ref(came.at(-1)!), rounds: came.filter(one => !one.said).map(ref) };
    },
    async partsAsk(workId) { const work = there(workId); return !!work && ports.partsAsk(work); },
    stillAt: (workId, runId) => stillHosted(store, workId, runId),
    async worksFor(workId, sessionId, runId) { const work = there(workId); return work ? ports.worksFor(work, sessionId, runId) : undefined; },
    keeper: workId => ({
      async parts() { const work = there(workId); return work ? ports.handedOut(work) : []; },
      async stopping(rounds) {
        const work = there(workId), last = store.rounds(workId).at(-1)?.run_id, ended = (run: string | undefined) => rounds.some(({ run_id }) => run_id === run);
        // A round of the person's that is on, or that something there still waits for, goes on, and is told of when it is done.
        if (!work || last === undefined || !ended(last) && !agentRoundOver(await ports.round(work, last))) return;
        if (!(await ports.waitedFor(work)).every(ended) || !(await ports.handedOut(work)).every(({ works_for, state }) => ended(works_for) || PART_ENDED.includes(state))) return;
        // Asked again as it is written: what the person said meanwhile, on its way or a round already, is theirs.
        if (there(workId)?.continuation_hold !== "input" && store.rounds(workId).at(-1)?.run_id === last)
          store.update(actorId, workId, null, { continuation_hold: "stopped" }, false);
      },
      async end(_session, control, rounds) {
        const work = there(workId);
        if (!work) return;
        const all = await ports.handedOut(work), theirs = all.filter(({ works_for }) => rounds.some(round => round.run_id === works_for));
        if (theirs.length && theirs.length === all.length) await ports.hold(work, control);
        for (const { part, state } of theirs) if (!PART_ENDED.includes(state)) await ports.stop(store.get(actorId, part.id));
      },
    }),
  };
}
