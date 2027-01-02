import { ActionError, actionSubjectKey, type ActionExecutionContext, type ActionSubject, type ActionSubjectContext, type ActionView, type ExactActionReference, findSubjectReaders } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { PROACTIVE_OCCASIONS, type ProactiveDraft, type ProactiveDraftHandIn, type ProactiveHandIn, proactiveHandInSchema, type ProactiveHold, type ProactiveSuggestion, type LookOutcome, type ProactiveStart } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { assistantRoundOpen, assistantStateUnknown, assistantUnderWay, type AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { MAINLINE_PROVIDER_ID, mainlineItemActions, type MainlineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import type { ObjectChange } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { AgentJudgment } from "@molis-ai/molis-work-service-agent-host";
import { OBSERVATION_PROVIDER_ID, observationActions, type ObservationRecord } from "@molis-ai/molis-work-contracts/services/observation";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { actionReferenceOf, assertJsonMatches, createKeyedQueue, type Passage, passageOf, plainText, readPassage, readSubjectContext, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { GLANCE, GLANCE_CANNOT_TELL, GLANCE_NOT_WORTH, GLANCE_WORTH } from "./assistant-agent.js";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import { type HoldFolder, hostedOutcome, type HostedPorts, onlyRead, openHostedWork } from "./assistant-hosted.js";
import type { CameOf, LookEvent } from "./assistant-inputs.js";
import { overviewContent, overviewThing, overviewTime, readOverviews } from "./assistant-overview-sources.js";
import type { ProactiveAnswer, ProactiveGate, ProactiveGlance, ProactiveLook, SettlingChanges, StoredSuggestion } from "./assistant-proactive.js";
import { callUsage, GLANCE_USE } from "./assistant-usage-ledger.js";
import { belongsElsewhere, workPartition } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

/** Whose the conversations of these looks are: the Assistant's own. */
export const LOOK_SURFACE = "assistant-look";

/** What is kept of one suggestion. The passages say where each quote stood and how to know it again, never the words (MLN-12). */
export interface KeptSuggestion {
  readonly kind: { readonly skill: SkillSelection; readonly name: string };
  readonly words: string; readonly inferred?: string; readonly first_step: string;
  /** `space`: a row of that project's overview. Its passage is all the row says, so any of it changing takes the suggestion along. */
  readonly sources: readonly { readonly subject: ActionSubject; readonly title: string; readonly passage: Passage; readonly space?: string }[];
  readonly occasions: readonly { readonly record_id: string; readonly at: string }[];
  /** It reminds of something the person started from this earlier suggestion; `state`: how that stood when it was said. */
  readonly unfinished?: { readonly suggestion_id: string; readonly work_id: string; readonly state: Unfinished };
}
/** What is kept of what a look wrote ahead: the text whole, and how each thing it was written from read then, never its words. */
export interface KeptDraft {
  readonly title: string; readonly text: string; readonly missing: readonly string[]; readonly next_step: string;
  /** `digest`: none where it has no text. `space`: a row of that project's overview. */
  readonly sources: readonly { readonly subject: ActionSubject; readonly title: string; readonly digest: string | null; readonly space?: string }[];
}
/** What goes along into the conversation the person starts: the draft, the objects of this space it was written from, and the names of what says something else since. */
export interface CarriedDraft extends Pick<KeptDraft, "title" | "text" | "missing" | "next_step"> { /** What it was written from; `space`: a row of that project's overview. */ readonly subjects: readonly (ActionSubject & { readonly space?: string })[]; readonly changed: readonly string[] }
type Unfinished = Extract<CameOf, "waiting" | "open">;
/** What it rests on, to know it again however it is worded. */
const passageKey = ({ subject, passage, space }: KeptSuggestion["sources"][number]) => JSON.stringify([subject.kind, subject.id, passage.digest, ...(space ? [space] : [])]);
const restsOn = ({ sources, occasions, unfinished }: KeptSuggestion): string => unfinished ? sha256Json([unfinished.suggestion_id, unfinished.state])
  : sha256Json([sources.map(passageKey).sort(), occasions.map(({ record_id }) => record_id).sort()]);

/** What changed in a project, as the host's register has it, the first to change first. */
export interface ChangedSince extends SettlingChanges { readonly changed: readonly ObjectChange[] }
/** With what changed in the overviews of the projects joined to the personal space, where it is that one. */
interface LookChanges extends ChangedSince { readonly elsewhere: NonNullable<LookEvent["elsewhere"]> }
/** How much of what changed a glance is told of by name, how many other things it is told the person has open, and how much of each one's text it reads. */
const GLANCED = 20, OPEN_TOLD = 12, GLANCED_CHARS = 400;
/** How much of what changed a look starts from; the rest it looks up itself. */
const CHANGED_TOLD = 40, RECENT_MS = 7 * 86_400_000;

/** What a suggestion's sources are read with: as the model in that conversation may read, or as the person on their own page. */
export interface LookReads { assertCurrent?(): void; discover(): Promise<readonly ActionView[]>; invoke(reference: ExactActionReference, input: unknown): Promise<unknown> }

export interface ProactiveLooksPorts extends HostedPorts {
  readonly store: AssistantStore;
  readonly gate: ProactiveGate;
  /** What is on for the Assistant in that project now. */
  skills(project: LocalHostProjectReference): Promise<readonly SkillCatalogEntry[]>;
  /** Until when everything that runs by itself there is held back (`automatic.hold`). */
  heldUntil(projectId: string): string | null;
  /** What changed there since, without what the Assistant did itself; null where nothing did or nobody can tell. */
  changes(project: LocalHostProjectReference, since: string): Promise<ChangedSince | null>;
  byHand(project: LocalHostProjectReference, since: string): Promise<LookEvent["by_hand"]>;
  /** Settles the use of rounds that ended, so that a limit is held against all of it. */
  settleUse(): Promise<unknown>;
  /** The Assistant's own reads there, without a model's round behind them. None: nothing can be read now. */
  reads(work: StoredWork): Promise<LookReads | undefined>;
  /** Whether the person keeps that from AI there. */
  keptFromAi(projectId: string, subject: ActionSubject): boolean;
  /** The person's default text model, for one short judgment. None: nothing can be judged here. */
  judge(work: StoredWork): AgentJudgment | undefined;
  stop(work: StoredWork): Promise<void>;
  /** Erases what the runtime keeps of that conversation: what was read there too. One already erased is fine. */
  erase(work: StoredWork): Promise<void>;
  /** Carries it on apart from the caller; what goes wrong is logged, and taken up again after the next look. */
  apart(run: () => Promise<void>): void;
}

/** Which kind it is, whatever version of its Skill said it. */
const kindKey = ({ install_id, skill_id }: Pick<SkillSelection, "install_id" | "skill_id">): string => JSON.stringify([install_id, skill_id]);
const proactive = (skill: SkillCatalogEntry): boolean => skill.proactive !== undefined && skill.state === "auto" && skill.availability.available;
/** The kinds that are on, each under a short name of its own: two packs may call theirs the same. */
function kindsOf(skills: readonly SkillCatalogEntry[]): ReadonlyMap<string, SkillCatalogEntry> {
  const kinds = new Map<string, SkillCatalogEntry>();
  for (const skill of skills.filter(proactive)) {
    let key = skill.ref.skill_id;
    for (let n = 2; kinds.has(key); n += 1) key = `${skill.ref.skill_id}-${n}`;
    kinds.set(key, skill);
  }
  return kinds;
}

const draftShown = ({ written_at, changed, body: { title, text, missing, next_step } }: { readonly written_at: string; readonly changed: string[]; readonly body: KeptDraft }): ProactiveDraft => ({ title, text, missing, next_step, changed, written_at });

/** The round reads the message and corrects itself by it: the hand-in is a tool of the Host's own, whose words go on to the model. */
const refused = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });

/** One object's whole text as it stands now, read as the model may read it; "gone" when its owner says so, undefined when it could not be read. `why`: what an outside service refuses it with is thrown. */
export async function lookAtThing(reads: LookReads, views: readonly ActionView[], project: string, subject: ActionSubject, signal?: AbortSignal, /** Whose kind it is, where that is known: another plugin may have one of that name. */ owner?: string, why?: true): Promise<ActionSubjectContext | "gone" | "no-text" | undefined> {
  const readers = findSubjectReaders(views, subject.kind, owner === undefined ? undefined : { plugin_id: owner }).filter(view => view.availability.available);
  if (readers.length !== 1) return undefined;
  try {
    const context = await readSubjectContext({ invoke: (_caller: unknown, reference: Parameters<LookReads["invoke"]>[0], input: unknown) => reads.invoke(reference, input) } as never, { ...(signal ? { signal } : {}) } as never, subject, actionReferenceOf(readers[0]!));
    return belongsElsewhere(project, context) ? undefined : context;
  } catch (error) {
    signal?.throwIfAborted();
    if (why && error instanceof ActionError && error.kind !== "not_found" && error.code.startsWith("service.")) throw error;
    return !(error instanceof ActionError) ? undefined : error.kind === "not_found" ? "gone" : error.code === "actions.subject_incompatible" ? "no-text" : undefined;
  }
}
/** As `lookAtThing`, where only what it says is of use. */
export const readThing = async (...of: Parameters<typeof lookAtThing>): Promise<ActionSubjectContext | "gone" | undefined> => { const found = await lookAtThing(...of); return found === "no-text" ? undefined : found; };

type OccasionRecord = Pick<ObservationRecord, "record_id" | "entry" | "occurred_at" | "actor" | "fact" | "outcome" | "detail">;
const BY_HAND = new Set(["workbench", "desktop"]);
/** A change the person made in the workbench themselves, as `readHandiwork` counts them. What they only looked at is no such thing, nor what an AI, a workflow or a schedule did in their name. */
const didByHand = ({ fact, outcome, detail, entry, actor }: OccasionRecord): boolean =>
  fact === "action.call" && outcome === "succeeded" && detail.operation === "command" && BY_HAND.has(entry) && actor.principal_kind === "human";

/** Something the person started from an earlier suggestion and that is not finished: what it rests on is in hand. */
interface InHand { readonly suggestion_id: string; readonly state: Exclude<CameOf, "finished" | "gone">; readonly sources: KeptSuggestion["sources"] }
/** Whether that passage and this one, just found in `content`, share any words of it. */
const overlaps = (content: string, earlier: Passage, now: Passage): boolean => {
  const still = readPassage(content, earlier), at = still && passageOf(content, still)?.at;
  return at !== undefined && at < now.at + now.length && now.at < at + earlier.length;
};

/** The same project and observation use apply when a suggestion is checked again on the person's page. */
async function readOccasions(reads: LookReads, project: string, ids: readonly string[]): Promise<Map<string, OccasionRecord>> {
  if (!ids.length) return new Map();
  const { records } = await reads.invoke({ capability_id: observationActions.recordsQuery.capability_id, provider_id: OBSERVATION_PROVIDER_ID },
    { project_id: project, record_ids: ids, use: "assistant", limit: ids.length }) as { records: readonly OccasionRecord[] };
  return new Map(records.map(record => [record.record_id, record]));
}

/**
 * Checks what a look hands in against what is there now, and keeps nothing on the model's word: each quote stands in the object it names, and each
 * occasion is a record of something the person did by hand in this project. Refused as a whole, with what is wrong, so that the round can correct it.
 */
async function checked(input: Required<Pick<ProactiveHandIn, "suggestions">>, kinds: ReadonlyMap<string, SkillCatalogEntry>, reads: LookReads, project: string, unfinished: (id: string) => Promise<KeptSuggestion["unfinished"]>, inHand: readonly InHand[], signal: AbortSignal): Promise<KeptSuggestion[]> {
  const views = await reads.discover(), things = new Map<string, ReturnType<typeof readThing>>(), wrong: string[] = [];
  const thing = (subject: ActionSubject) => { const key = actionSubjectKey(subject), found = things.get(key) ?? readThing(reads, views, project, subject, signal); things.set(key, found); return found; };
  // In the personal space it may also be a row of an overview, its own or a joined project's. Which project is not the model's to say: the row is looked for.
  const elsewhere = project === PERSONAL_SPACE_PROJECT_ID && input.suggestions.some(one => one.sources.length) ? (await readOverviews(reads)).things : [];
  const ids = [...new Set(input.suggestions.flatMap(({ occasions }) => occasions ?? []))];
  const records = await readOccasions(reads, project, ids);
  const kept: KeptSuggestion[] = [];
  for (const [at, one] of input.suggestions.entries()) {
    const said = `Suggestion ${at + 1}`, occasions = [...new Set(one.occasions ?? [])], sources = new Map<string, KeptSuggestion["sources"][number]>();
    const earlier = one.unfinished === undefined ? undefined : await unfinished(one.unfinished);
    if (one.unfinished !== undefined && !earlier) wrong.push(`${said}: ${one.unfinished} is not something the person started that is still unfinished. Use an id from said_before, or leave unfinished out.`);
    if (!one.sources.length && !occasions.length && one.unfinished === undefined) wrong.push(`${said} names no source.`);
    for (const { kind, id, quote } of one.sources) {
      const row = overviewThing(elsewhere, { kind, id }), space = row?.row.partition_id;
      const found = row ? { title: row.title, content: overviewContent(row) } : await thing({ kind, id });
      if (!found || found === "gone") { wrong.push(`${said}: ${kind} ${id} cannot be read here.`); continue; }
      const passage = row && !passageOf(row.title, { quote, mark: quote }) ? undefined : passageOf(found.content, row ? { quote: found.content, mark: found.content } : { quote, mark: quote });
      if (!passage) wrong.push(`${said}: ${kind} ${id} does not say "${plainText(quote).slice(0, 80)}". Copy the passage word for word.`);
      else {
        const source = { subject: { kind, id }, title: found.title, passage, ...(space === undefined ? {} : { space }) };
        sources.set(passageKey(source), source);
        // Started again as something new, the same work would be done twice.
        const begun = one.unfinished === undefined ? inHand.find(({ sources }) => sources.some(({ subject, passage: earlier, space: there }) => subject.kind === kind && subject.id === id && there === space && overlaps(found.content, earlier, passage))) : undefined;
        if (begun) wrong.push(`${said}: what it quotes of ${kind} ${id} is what the person already started on (${begun.suggestion_id}), and that is ${begun.state === "under_way" ? "under way. Leave it out." : `not finished. Hand it in with unfinished set to ${begun.suggestion_id} if a reminder is worth it, or leave it out.`} If this is another matter, quote the words that show it.`);
      }
    }
    const habit = kinds.get(one.kind)!.proactive === "habit";
    if ((habit || occasions.length) && occasions.length < PROACTIVE_OCCASIONS) wrong.push(`${said} names ${occasions.length} occasions. What it says of how the person works needs at least ${PROACTIVE_OCCASIONS}: record ids of what they did themselves, as by_hand in the event lists them.`);
    const unfit = occasions.filter(id => { const record = records.get(id); return !record || !didByHand(record); });
    if (unfit.length) wrong.push(`${said}: ${unfit.join(", ")} ${unfit.length === 1 ? "is not a record" : "are not records"} of something the person did themselves.`);
    const skill = kinds.get(one.kind)!, inferred = one.inferred?.trim();
    kept.push({ kind: { skill: skill.ref, name: skill.name }, words: one.words.trim(), ...(inferred ? { inferred } : {}), ...(earlier ? { unfinished: earlier } : {}), first_step: one.first_step.trim(), sources: [...sources.values()],
      occasions: occasions.flatMap(id => { const record = records.get(id); return record ? [{ record_id: id, at: record.occurred_at }] : []; }) });
  }
  if (wrong.length) throw refused(`${wrong.join(" ")} Nothing was kept.`);
  return kept;
}

export const suggestionRequest = (id: string): string => `suggestion-${id}`;

export interface ProactiveLooks {
  /** The person opened the project's page or came back to it, or it stands open and something changed (`opened`: false): looks it over when the gate lets it. */
  arrive(project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder, opened?: boolean): Promise<ProactiveAnswer>;
  /** What became of one the person started; none where they did not. */
  cameOf(one: StoredSuggestion<KeptSuggestion>): Promise<{ readonly state: CameOf; readonly work?: StoredWork } | undefined>;
  /** Which stand there, where each leads and what is written ahead for it, without reading sources. A binding, a late receipt or a draft changes the card but not its id. */
  standing(project: LocalHostProjectReference): Promise<{ id: string; start: ProactiveStart["state"] | undefined; draft?: string; writing?: true }[]>;
  /** Those as the person is shown them. One whose source says something else since is withdrawn. */
  read(project: LocalHostProjectReference, reads: LookReads): Promise<ProactiveSuggestion[]>;
  /** A request that reached a conversation is never sent again, even when its evidence has changed. */
  previousStart(one: StoredSuggestion<KeptSuggestion>): ProactiveStart | undefined;
  /** Only those still supported when this window is about to announce them. */
  toSpeak(project: LocalHostProjectReference, ids: readonly string[], reads: LookReads): Promise<string[]>;
  /** One the person is about to act on, looked at again: whether it still holds. */
  holds(one: StoredSuggestion<KeptSuggestion>, reads: LookReads): Promise<boolean>;
  /** What was written ahead for that one, read against its sources as the Assistant may read them at this moment; none where one of them is gone, kept from AI or cannot be read now. */
  carried(one: StoredSuggestion<KeptSuggestion>): Promise<CarriedDraft | undefined>;
  /** The round of a look is over, however it ended. */
  over(work: StoredWork, state: AssistantWorkState): void;
  /** Stops the looks under way: the person switched it off or paused it, for all projects or for one. */
  halt(projectId?: string): Promise<void>;
}

/**
 * Looks the Assistant takes by itself (decision 141, S-task-report-read-only): the gate says whether, an unlisted conversation is opened for the one round,
 * and that round reads what is already here (`reportOnlyAuthority`, `inside`) and may only hand in its few sentences, which go to the gate's own list.
 */
export function createProactiveLooks(ports: ProactiveLooksPorts): ProactiveLooks {
  const { gate, store, actorId } = ports, preference = () => store.preferences.proactive(actorId);
  const works = (projectId?: string): StoredWork[] => store.list(actorId, { archived: "any" }).filter(work => work.look && (projectId === undefined || workPartition(work) === projectId));

  const halt = async (projectId?: string) => { gate.endOpen(projectId, "stopped"); for (const work of works(projectId)) if ((await hostedOutcome(ports, work, false)).state === "running") await ports.stop(work); };

  /** Why nothing may begin or go on in that project now, by what the person chose. */
  const stopped = (projectId: string): ProactiveHold | null => !preference().enabled ? "off" : gate.pausedUntil() ? "paused" : gate.leftOut(projectId) ? "left_out" : null;
  /** The looks of a project, the latest first. */
  const lately = (projectId: string) => works(projectId).sort((a, b) => a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0);
  const asking = createKeyedQueue();
  const outcome = (state: AssistantWorkState | undefined): LookOutcome =>
    state === "completed" ? "done" : state === "failed" || state === "stopped" ? state : "unknown";
  /** What it said waited for what it was writing ahead: once it is over, the page may say it. */
  const ended = (lookId: string, project: string, how: LookOutcome) => { gate.end(lookId, how); if (gate.suggestions(project).some(one => one.look_id === lookId)) attentionChanged(project); };
  /** One whose end nobody heard of, as when its state could not be read just then, does not hold up the next for good. */
  const closeEnded = async () => {
    for (const { look_id, work_id, project_id } of gate.underWay()) {
      if (!work_id) continue;
      const work = whenThere(() => store.get(actorId, work_id)), state = work?.look && await ports.state(work);
      if (!state || !assistantStateUnknown(state) && !assistantRoundOpen(state)) ended(look_id, project_id, outcome(state));
    }
  };

  /**
   * Only the latest conversation of a project is kept, the one its row in the list of what runs by itself opens: nobody is shown an earlier one, so what
   * it read does not stay. Its use is counted first, and it stays while that cannot be told or while words of the person's wait in it.
   */
  let tidying: Promise<void> = Promise.resolve();
  const keepLatest = async (projectId: string) => {
    const [, ...earlier] = lately(projectId);
    if (!earlier.length) return;
    await ports.settleUse();
    for (const { work_id } of earlier) {
      const now = () => whenThere(() => store.get(actorId, work_id)), idle = (work: StoredWork | null): work is StoredWork => !!work?.look && !work.draft.trim() && !work.held_drafts?.length;
      const work = now();
      if (!idle(work) || store.permissionTransitions.takesInput(work_id) || store.usage.unrecorded(actorId, [work_id]).length) continue;
      // Nothing is sent into it from here on. The runtime's part goes first: cut short here, the next look finds the work and finishes it.
      const letGo = store.permissionTransitions.holdWorkPermissions([work_id]);
      try {
        await ports.erase(work);
        if (idle(now())) store.forget(work, "assistant.look_replaced");
      } finally { letGo(); }
    }
  };

  /** A kind goes by its Skill's name in the language the page is read in now. */
  const standing = async (project: LocalHostProjectReference): Promise<{ one: StoredSuggestion<KeptSuggestion>; name: string }[]> => {
    gate.tidyDrafts(false);
    const kept = preference().enabled && !gate.leftOut(project.project_id) ? gate.suggestions<KeptSuggestion>(project.project_id) : [];
    if (!kept.length) return [];
    const on = new Map((await ports.skills(project)).filter(proactive).map(({ ref, name }) => [kindKey(ref), name]));
    return kept.flatMap(one => { const name = on.get(kindKey(one.body.kind.skill)); return name === undefined ? [] : [{ one, name }]; });
  };

  const previousStart = (one: Pick<StoredSuggestion, "suggestion_id" | "project_id">): ProactiveStart | undefined => {
    const request = suggestionRequest(one.suggestion_id), past = store.requests.read(actorId, request);
    if (past.state === "not-sent") return undefined;
    const id = store.requests.workOf(actorId, request);
    if (!id) return undefined;
    const work = whenThere(() => store.get(actorId, id));
    if (!work || workPartition(work) !== one.project_id) return { state: "gone" };
    return { state: past.state === "sent" ? "started" : "unconfirmed", work_id: id };
  };

  const cameOf: ProactiveLooks["cameOf"] = async one => {
    if (one.body.unfinished) return undefined;
    const start = previousStart(one);
    if (!start) return undefined;
    const work = start.state === "gone" ? null : whenThere(() => store.get(actorId, start.work_id));
    if (!work) return { state: "gone" };
    const state = await ports.state(work);
    // One that was stopped or failed is not finished either, nor one said to have more to do (decision 142); what asks the person there is under way and already waits for them.
    return { work, state: state === "waiting" ? "waiting" : assistantUnderWay(state) ? "under_way" : work.archived || work.goes_on === false || state === "completed" && !work.goes_on ? "finished" : "open" };
  };
  /** Its look is still at it, and may be writing something ahead for it. */
  const writing = ({ look_id }: Pick<StoredSuggestion, "look_id">): boolean => gate.underWay().some(look => look.look_id === look_id);

  /** How one thing a draft is written from reads now, with nothing of its words: a whole object, or a row of an overview. */
  const readerOf = (project: string, reads: LookReads, signal?: AbortSignal) => {
    let views: ReturnType<LookReads["discover"]> | undefined, rows: ReturnType<typeof readOverviews> | undefined;
    return async ({ subject, space }: Pick<KeptDraft["sources"][number], "subject" | "space">): Promise<Pick<KeptDraft["sources"][number], "title" | "digest"> | "gone" | undefined> => {
      if (ports.keptFromAi(space ?? project, subject)) return "gone";
      if (space !== undefined) {
        const found = await (rows ??= readOverviews(reads)).catch(() => undefined), row = found && overviewThing(found.things, subject, space);
        return row ? { title: row.title, digest: sha256Json(overviewContent(row)) } : found?.whole ? "gone" : undefined;
      }
      const thing = await lookAtThing(reads, await (views ??= reads.discover()), project, subject, signal);
      return thing === undefined || thing === "gone" ? thing : thing === "no-text" ? { title: "", digest: null } : { title: thing.title, digest: sha256Json(thing.content) };
    };
  };
  /**
   * What is written ahead for that one, and what of its sources says something else since, read as the Assistant may read it: the page shows it to the person, but
   * pressing Start hands it to a model. What the person deleted or keeps from AI takes the draft along for good; what cannot be read just now only holds it back.
   */
  const draftOf = async (suggestionId: string, project: string, reads: LookReads | undefined): Promise<{ readonly written_at: string; readonly body: KeptDraft; readonly changed: string[] } | "gone" | undefined> => {
    const kept = gate.draft<KeptDraft>(suggestionId);
    if (!kept || !reads) return undefined;
    const read = readerOf(project, reads), now = await Promise.all(kept.body.sources.map(async source => ({ source, found: await read(source) })));
    if (now.some(({ found }) => found === "gone")) { gate.dropDraft(suggestionId, kept.written_at); return "gone"; }
    if (now.some(({ found }) => found === undefined)) return undefined;
    return { written_at: kept.written_at, body: kept.body, changed: now.flatMap(({ source, found }) => found && found !== "gone" && found.digest !== source.digest ? [found.title || source.title] : []) };
  };

  /** One the person started and that is not finished, as another suggestion may remind them of it. */
  const unfinishedIn = (project: string) => async (id: string): Promise<KeptSuggestion["unfinished"]> => {
    const one = gate.suggestion<KeptSuggestion>(project, id), came = one && await cameOf(one);
    return came?.work && (came.state === "waiting" || came.state === "open") ? { suggestion_id: id, work_id: came.work.work_id, state: came.state } : undefined;
  };

  const inHandIn = async (project: string): Promise<InHand[]> => (await Promise.all(gate.suggestions<KeptSuggestion>(project, false).filter(one => one.answer === "started").map(async one => {
    const came = await cameOf(one);
    return came && came.state !== "finished" && came.state !== "gone" ? [{ suggestion_id: one.suggestion_id, state: came.state, sources: one.body.sources }] : [];
  }))).flat();

  /** What the Assistant may read there now, going by the conversation of its last look: there is none before the first one. */
  const readsThere = async (projectId: string) => { const [work] = lately(projectId), reads = work && await ports.reads(work); return work && reads ? { work, reads } : undefined; };
  /** The same for what was written ahead there, which stands also where the person went on in that conversation and made it theirs. One they deleted or moved leaves nobody to read as until the next look. */
  const readsDrafts = async (projectId: string): Promise<LookReads | undefined> => {
    const there = await readsThere(projectId);
    if (there) return there.reads;
    const id = gate.lastWork(projectId), work = id === null ? null : whenThere(() => store.get(actorId, id));
    return work && workPartition(work) === projectId ? await ports.reads(work) : undefined;
  };
  /** What changed since in the overviews the Assistant may read from the personal space. No project is opened for it. */
  const overviews = async (since: string): Promise<LookChanges["elsewhere"]> => {
    const there = await readsThere(PERSONAL_SPACE_PROJECT_ID);
    if (!there) return [];
    return (await readOverviews(there.reads)).things.flatMap(({ row: { partition_id, kind, fields: { updated_at } }, title, space }) => partition_id !== PERSONAL_SPACE_PROJECT_ID && typeof updated_at === "string" && updated_at > since ? [{ space, kind, title, at: updated_at }] : []).sort((a, b) => a.at < b.at ? 1 : -1);
  };
  const changesIn = async (project: LocalHostProjectReference, since: string): Promise<LookChanges | null> => {
    const here = await ports.changes(project, since);
    // Overviews that cannot be read just now are no reason to leave out what changed here.
    const elsewhere = project.project_id === PERSONAL_SPACE_PROJECT_ID ? await overviews(since).catch(() => []) : [];
    const times = [...(here ? [here.first_at, here.last_at] : []), ...elsewhere.map(({ at }) => at)].sort();
    return times.length ? { changed: here?.changed ?? [], elsewhere, first_at: times[0]!, last_at: times.at(-1)! } : null;
  };

  /**
   * One short judgment of whether what changed is worth a look (decision 161 ①): by name, state and the beginning of what it says now, beside the names of what the person has
   * open, all read as the Assistant may read it now. Null where it cannot be asked: the project is looked at then.
   */
  const glance = async (project: LocalHostProjectReference, { changed, elsewhere }: LookChanges, signal?: AbortSignal): Promise<ProactiveGlance | null> => {
    const { project_id } = project, there = await readsThere(project_id), judgment = there && ports.judge(there.work);
    if (!there || !judgment) return null;
    const { work, reads } = there, views = await reads.discover();
    const told = async ({ subject: { plugin_uuid, kind, id }, what, state, at }: ObjectChange) => {
      if (what === "gone") return { kind, happened: "deleted", at, ...(state ? { state } : {}) };
      const thing = await lookAtThing(reads, views, project_id, { kind, id }, signal, plugin_uuid);
      return !thing || thing === "gone" ? undefined : { kind, happened: what === "made" ? "appeared" : "changed", at, ...(state ? { state } : {}), ...(thing === "no-text" ? {} : { title: thing.title, text_now: thing.content.slice(0, GLANCED_CHARS), ...(thing.content.length > GLANCED_CHARS ? { text_goes_on: true } : {}) }) };
    };
    const changes = [...(await Promise.all([...changed].reverse().slice(0, GLANCED).map(told))).flatMap(one => one ?? []), ...elsewhere.slice(0, GLANCED)];
    // Nothing of it may be read: a whole look could not say anything of it either.
    if (!changes.length) return { answer: "not_worth", run_id: null };
    const matters = await reads.invoke({ capability_id: mainlineItemActions.read.capability_id, provider_id: MAINLINE_PROVIDER_ID }, {}).then(answer => { const { items, groups } = (answer as MainlineReadResult).mainline, open = new Set(groups.flatMap(group => group.items.map(({ item_id }) => item_id))); return items.flatMap(({ item_id, name }) => name && open.has(item_id) ? [name] : []); }, () => []);
    const key = ({ subject }: ObjectChange) => JSON.stringify([subject.plugin_uuid, subject.kind, subject.id]), now = new Set(changed.map(key)), recent = (await ports.changes(project, new Date(Date.now() - RECENT_MS).toISOString()))?.changed ?? [];
    const others = await Promise.all([...recent].reverse().filter(one => one.what !== "gone" && !now.has(key(one))).slice(0, OPEN_TOLD).map(async ({ subject: { plugin_uuid, kind, id } }) => { const thing = await lookAtThing(reads, views, project_id, { kind, id }, signal, plugin_uuid); return thing && typeof thing === "object" ? [thing.title] : []; }));
    let run_id: string | null = null;
    const reply = await judgment({ questions: { look: { instructions: GLANCE.body, options: { worth: GLANCE_WORTH.body, not_worth: GLANCE_NOT_WORTH.body, cannot_tell: GLANCE_CANNOT_TELL.body } } },
      material: JSON.stringify({ changes, more_changes: Math.max(0, changed.length - GLANCED) + Math.max(0, elsewhere.length - GLANCED), open_now: [...new Set([...matters, ...others.flat()])].slice(0, 2 * OPEN_TOLD) }), ...(signal ? { signal } : {}),
      beforeDispatch: () => { if (stopped(project_id)) throw assistantErrors.action_revoked("Proactive help was switched off", { key: "common.error.forbidden" }); reads.assertCurrent?.(); },
      onReceipt: receipt => { run_id = receipt.run_ref.id; store.usage.record(actorId, { work_id: work.work_id, run_id: `${GLANCE_USE}${run_id}`, ended_at: new Date().toISOString(), ...callUsage(receipt.usage) }); } });
    return { answer: reply.answers?.look as ProactiveGlance["answer"] | undefined ?? "cannot_tell", run_id };
  };

  /** Share one catalog across the page. Returning to a bound conversation does not depend on its old readers. */
  const readers = (reads: LookReads) => {
    let catalog: ReturnType<LookReads["discover"]> | undefined;
    return () => catalog ??= reads.discover();
  };

  /** A missing source withdraws the suggestion. A failed read may be tried again and never authorizes a start or an announcement. */
  const shown = async (one: StoredSuggestion<KeptSuggestion>, reads: LookReads, discover: LookReads["discover"], use: "list" | "start" | "speak" = "list"): Promise<ProactiveSuggestion[]> => {
    const { suggestion_id, project_id, said_at, spoken_at, put_off, body: { kind, words, inferred, first_step, sources, occasions, unfinished } } = one;
    const resume = (past: ProactiveStart): ProactiveSuggestion[] => use === "list" && past.state !== "gone"
      ? [{ suggestion_id, project_id, said_at, kind, words, first_step, occasions: [], sources: [], resume: past.state, unspoken: false }] : [];
    const past = previousStart(one);
    if (past) return resume(past);
    // What it reminds of went on or is over by now: there is nothing left to remind of.
    const left = unfinished && await unfinishedIn(project_id)(unfinished.suggestion_id), begun = unfinished && gate.suggestion<KeptSuggestion>(project_id, unfinished.suggestion_id);
    if (unfinished && left?.state !== unfinished.state) { gate.answer(suggestion_id, "withdrawn"); return []; }
    const views = sources.some(({ space }) => space === undefined) ? await discover() : [], rows = sources.some(({ space }) => space !== undefined) ? await readOverviews(reads).catch(() => undefined) : undefined;
    const found = await Promise.all(sources.map(async ({ subject, title, passage, space }) => {
      const row = space === undefined ? undefined : overviewThing(rows?.things ?? [], subject, space);
      const thing = space === undefined ? await readThing(reads, views, project_id, subject) : row ? { title: row.title, content: overviewContent(row) } : rows?.whole ? "gone" as const : undefined;
      return { subject, title, thing, said: thing && thing !== "gone" ? readPassage(thing.content, passage) : undefined, ...(row ? { elsewhere: { project_id: row.row.partition_id, title: row.space, surface: row.row.plugin_id, ...overviewTime(row) } } : {}) };
    }));
    let records: Map<string, OccasionRecord>;
    try { records = await readOccasions(reads, project_id, occasions.map(one => one.record_id)); }
    catch (error) {
      if (use === "speak" || use === "list" && error instanceof ActionError && error.code === "observation.use_disabled") return [];
      throw error;
    }
    reads.assertCurrent?.();
    const started = previousStart(one);
    if (started) return resume(started);
    if (found.some(({ thing, said }) => thing === "gone" || thing && !said) || occasions.some(({ record_id, at }) => {
      const record = records.get(record_id);
      return !record || !didByHand(record) || record.occurred_at !== at;
    })) { gate.answer(suggestion_id, "withdrawn"); return []; }
    if (use !== "list" && found.some(({ thing }) => !thing)) {
      if (use === "speak") return [];
      throw assistantErrors.state("A suggestion source is unavailable", { key: "workbench.suggestions.source-unread" });
    }
    return [{ suggestion_id, project_id, said_at, kind, words, ...(inferred ? { inferred } : {}), first_step, occasions, unspoken: spoken_at === null && !writing(one), ...(one.seen_at === null ? { unseen: true as const } : {}), ...(put_off ? { put_off: true as const } : {}),
      ...(left && begun ? { unfinished: { work_id: left.work_id, title: store.get(actorId, left.work_id).title, state: left.state, started_at: begun.answered_at ?? begun.said_at } } : {}),
      sources: found.map(({ subject, title, thing, said, elsewhere }) => ({ subject, title: thing && thing !== "gone" ? thing.title : title, ...(elsewhere ? { elsewhere } : said ? { quote: said.quote } : {}) })) }];
  };

  /** The one thing the round may do: a tool of its own, held to this look. */
  const handIn = (look: ProactiveLook, project: LocalHostProjectReference, kinds: ReadonlyMap<string, SkillCatalogEntry>, room: number, work: () => StoredWork, stands: () => void) => {
    const schema = proactiveHandInSchema([...kinds.keys()], room, project.project_id === PERSONAL_SPACE_PROJECT_ID);
    let handed = false, accepted = false;
    /** The kind under the name the round knows it by: whether anything is to be had ready is in its Skill. */
    const nameOf = ({ kind: { skill } }: KeptSuggestion): string => [...kinds].find(([, one]) => kindKey(one.ref) === kindKey(skill))?.[0] ?? skill.skill_id;
    const view = { capability_id: "assistant.proactive.hand-in", operation: "command", availability: { available: true }, provider: { provider_id: "system.assistant", kind: "system", title: "Assistant" },
      action: { title: "Hand in suggestions", description: "Hand in what is worth telling the person, once, as `suggestions`. It goes into their list of suggestions and nowhere else. An empty list with `quiet` is a complete answer. The result names each one that was kept with its id. After that, hand in what you wrote ahead for those, one `draft` in each call.",
        effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: schema, output_schema: { type: "object" } } } as unknown as ActionView;
    return async () => ({ view, submit: async (input: unknown, signal: AbortSignal) => {
      const { draft, suggestions } = Object(input) as ProactiveHandIn;
      if (draft !== undefined) {
        if (suggestions !== undefined || !accepted) throw refused("Hand in the suggestions first, by themselves, and then each draft in a call of its own.");
        return await write(input, signal);
      }
      if (handed) throw refused("This look has handed in already. Only a draft may follow.");
      // Taken before anything is waited for, and given back when it is refused: two at once are not both the one.
      handed = true;
      try { const kept = await take(input, signal); accepted = true; return kept; } catch (error) { handed = false; throw error; }
    } });
    /** One thing written ahead (decision 163): only for a suggestion that stands here unanswered, and only from what the Assistant may read now. */
    async function write(input: unknown, signal: AbortSignal): Promise<{ draft: "kept" | "not_wanted" }> {
      stands();
      assertJsonMatches(schema as never, input, (_kind, reason) => { throw refused(reason); });
      const { project_id } = project, { suggestion_id, title, text, missing = [], next_step, sources: named = [] } = (input as unknown as { draft: ProactiveDraftHandIn }).draft;
      const one = gate.suggestions<KeptSuggestion>(project_id).find(each => each.suggestion_id === suggestion_id);
      if (!one || one.body.unfinished || previousStart(one)) {
        if (gate.suggestion(project_id, suggestion_id)) return { draft: "not_wanted" };
        throw refused(`${suggestion_id} is no suggestion that stands here. Use an id your suggestions came back with, or one under rewrite in said_before.`);
      }
      const reads = await ports.reads(work());
      if (!reads) throw assistantErrors.state("Nothing can be read now", { key: "common.error.unavailable" });
      const elsewhere = project_id === PERSONAL_SPACE_PROJECT_ID && named.length ? (await readOverviews(reads)).things : [];
      const from = new Map<string, Pick<KeptDraft["sources"][number], "subject" | "space">>();
      for (const { subject, space } of [...one.body.sources, ...named.map(subject => ({ subject, space: overviewThing(elsewhere, subject)?.row.partition_id }))]) from.set(JSON.stringify([subject.kind, subject.id, space ?? null]), { subject: { kind: subject.kind, id: subject.id }, ...(space === undefined ? {} : { space }) });
      const read = readerOf(project_id, reads, signal), found = await Promise.all([...from.values()].map(async source => ({ source, now: await read(source) })));
      const unread = found.flatMap(({ source: { subject }, now }) => !now || now === "gone" ? [`${subject.kind} ${subject.id}`] : []);
      if (unread.length) throw refused(`${unread.join(", ")} cannot be read here. Write it without that, or leave this draft out. Nothing was kept.`);
      signal.throwIfAborted(); stands();
      const body: KeptDraft = { title: title.trim(), text: text.trim(), missing: missing.map(each => each.trim()).filter(Boolean), next_step: next_step.trim(), sources: found.flatMap(({ source, now }) => now && now !== "gone" ? [{ ...source, ...now }] : []) };
      if (!gate.keepDraft(look.look_id, suggestion_id, body, preference())) return { draft: "not_wanted" };
      attentionChanged(project_id);
      return { draft: "kept" };
    }
    async function take(input: unknown, signal: AbortSignal): Promise<{ kept: number; said_before: number; no_room: number; suggestions: { id: string; kind: string; words: string }[] }> {
      stands();
      assertJsonMatches(schema as never, input, (_kind, reason) => { throw refused(reason); });
      const reads = await ports.reads(work());
      if (!reads) throw assistantErrors.state("Nothing can be read now", { key: "common.error.unavailable" });
      const { suggestions = [], quiet } = input as unknown as ProactiveHandIn;
      if (!suggestions.length && !quiet) throw refused("The list is empty and quiet does not say why. Hand in again with quiet.");
      const found = await checked({ suggestions }, kinds, reads, project.project_id, unfinishedIn(project.project_id), await inHandIn(project.project_id), signal);
      signal.throwIfAborted(); stands();
      // What still stands or was answered is not said again on the same grounds: these grounds have not changed. What nobody answered in its time may be.
      const before = new Set(gate.suggestions<KeptSuggestion>(project.project_id, false).filter(one => !gate.lapsed(one)).map(({ body }) => restsOn(body))), fresh = found.filter(one => { const key = restsOn(one), known = before.has(key); before.add(key); return !known; });
      const kept = gate.keep(look.look_id, fresh, preference(), suggestions.length ? null : quiet);
      if (kept.length) attentionChanged(project.project_id);
      return { kept: kept.length, said_before: found.length - fresh.length, no_room: fresh.length - kept.length, suggestions: kept.map(({ suggestion_id, body }) => ({ id: suggestion_id, kind: nameOf(body), words: body.words })) };
    }
  };

  return {
    // Two windows of one project ask one after the other: what changed is judged once.
    arrive: (project, caller, holdFolder, opened = true) => asking.run(project.project_id, async () => {
      const { project_id } = project;
      if (!preference().enabled) return { hold: "off" };
      const kinds = kindsOf(await ports.skills(project));
      await ports.settleUse();
      await closeEnded();
      const from = store.preferences.lookbackStart(actorId, new Date()).toISOString();
      const chosen = preference();
      let answer: ProactiveAnswer<LookChanges>;
      try {
        answer = await gate.begin<LookChanges>({ project_id, opened, from, preference: chosen, skills: kinds.size > 0, held_until: ports.heldUntil(project_id),
          changes: since => changesIn(project, since), glance: changes => glance(project, changes, caller.signal) });
      } catch (error) {
        const hold = stopped(project_id);
        if (hold) return { hold };
        throw error;
      }
      if ("hold" in answer) return answer;
      const { look, previous } = answer, room = chosen.daily_suggestions - gate.said(look.day), ofLook = () => works(project_id).find(one => one.look!.look_id === look.look_id);
      // Asked until the model has it, and again as it hands in: what the person switches off meanwhile does not begin after all.
      const stands = () => { if (stopped(project_id) || !gate.underWay().some(one => one.look_id === look.look_id)) throw assistantErrors.action_revoked("Proactive help was switched off", { key: "common.error.forbidden" }); };
      try {
        const held = holdFolder(project_id), said = gate.suggestions<KeptSuggestion>(project_id, false), stand = new Set(gate.suggestions(project_id).map(one => one.suggestion_id)), drafts = await readsDrafts(project_id);
        /** What was written ahead for one that still stands, and no longer goes by what its sources say. Where one of them is gone, or kept from AI, the draft went for good: that is no reason to write another. */
        const outdated = async (id: string): Promise<boolean> => { const draft = stand.has(id) ? await draftOf(id, project_id, drafts) : undefined; return draft !== undefined && draft !== "gone" && draft.changed.length > 0; };
        // One whose source is gone or says something else took its words along: they are not told to a later round either.
        const changes = answer.changes ?? await changesIn(project, previous && previous > from ? previous : from);
        const event: LookEvent = { source: "look", looked_before: previous, room, kinds: [...kinds].map(([kind, skill]) => ({ kind, name: skill.name, what: skill.description, ...(skill.proactive === "habit" ? { habit: true as const } : {}) })),
          changed: (changes?.changed ?? []).slice(-CHANGED_TOLD).reverse().map(({ subject: { kind, id }, at, what, state }) => ({ kind, id, at, what, ...(state ? { state } : {}) })), by_hand: await ports.byHand(project, from),
          ...(changes?.elsewhere.length ? { elsewhere: changes.elsewhere.slice(0, CHANGED_TOLD) } : {}),
          said_before: await Promise.all(said.filter(one => one.answer !== "withdrawn" && !one.body.unfinished).slice(-SAID_BEFORE).map(async one => {
            const came = await cameOf(one);
            return { words: one.body.words, said_at: one.said_at, answer: one.answer ?? (gate.lapsed(one) ? "lapsed" as const : "none" as const),
              ...(came ? { came_of: came.state, ...(came.work ? { since: came.work.updated_at } : {}), ...(came.state === "waiting" || came.state === "open" ? { id: one.suggestion_id } : {}) } : await outdated(one.suggestion_id) ? { rewrite: one.suggestion_id } : {}) };
          })) };
        const title = readWorkbenchText("workbench.assistant-proactive.look-title");
        // Each kind's Skill goes along whole, as one the person would bring with “/”: when to keep quiet is in its body, and a round left to open it by itself does not.
        const materials = [...kinds.values()].map((skill, index) => ({ material_id: `kind-${index}`, kind: "method" as const, title: skill.name, explicit: false, method: { kind: "skill" as const, ref: skill.ref, name: skill.name } }));
        const { work_id } = await openHostedWork(ports, { kind: "look", surface: LOOK_SURFACE, request_id: look.look_id, title, text: title, project, mark: { look: { look_id: look.look_id } }, materials, context: null,
          intent: { byHost: true, report_only: true, event, report: handIn(look, project, kinds, room, () => ofLook()!, stands), ...(held ? { folder: onlyRead(held) } : { no_folder: { default: true } }) } },
          { ...(caller.signal ? { signal: caller.signal } : {}), beforeEffect: async () => { await caller.beforeEffect(); stands(); }, assert_authority_current: (...asked) => { const own = caller.assert_authority_current?.(...asked); stands(); return own; } });
        gate.runsIn(look.look_id, work_id, store.rounds(work_id)[0]?.run_id ?? null);
        return answer;
      } catch (error) {
        // Once the model had it, it took place, however it ended. One cancelled before it was a round has no use to tell, and is not waited for to tell any.
        const left = ofLook(), round = left && store.rounds(left.work_id)[0];
        if (left && round) gate.runsIn(look.look_id, left.work_id, round.run_id);
        if (left) gate.end(look.look_id, "unknown"); else gate.drop(look.look_id);
        const hold = stopped(project_id);
        if (hold) return { hold };
        throw error;
      }
    }),
    cameOf,

    standing: async project => (await standing(project)).map(({ one }) => { const draft = gate.draft(one.suggestion_id)?.written_at; return { id: one.suggestion_id, start: previousStart(one)?.state, ...(draft ? { draft } : {}), ...(writing(one) ? { writing: true as const } : {}) }; }),
    async read(project, reads) {
      const kept = await standing(project);
      if (!kept.length) return [];
      const discover = readers(reads), { project_id } = project, drafts = kept.some(({ one }) => gate.draft(one.suggestion_id)) ? await readsDrafts(project_id) : undefined;
      return (await Promise.all(kept.map(async ({ one, name }) => (await Promise.all((await shown(one, reads, discover)).map(async (said): Promise<ProactiveSuggestion> => {
        const draft = said.resume ? undefined : await draftOf(one.suggestion_id, project_id, drafts);
        return { ...said, kind: { ...said.kind, name }, ...(draft && draft !== "gone" ? { draft: draftShown(draft) } : {}) };
      })))))).flat();
    },
    async carried(one) {
      const draft = await draftOf(one.suggestion_id, one.project_id, await readsDrafts(one.project_id));
      if (!draft || draft === "gone") return undefined;
      const { body: { title, text, missing, next_step, sources }, changed } = draft;
      return { title, text, missing, next_step, changed, subjects: sources.map(({ subject, space }) => ({ ...subject, ...(space === undefined ? {} : { space }) })) };
    },
    previousStart,
    async toSpeak(project, ids, reads) {
      if (!ids.length || stopped(project.project_id)) return [];
      const candidates = gate.suggestions<KeptSuggestion>(project.project_id).filter(one => one.spoken_at === null && ids.includes(one.suggestion_id) && !writing(one));
      if (!candidates.length) return [];
      const discover = readers(reads);
      const verified = (await Promise.all(candidates.map(one => shown(one, reads, discover, "speak")))).flat();
      if (!verified.length) return [];
      const on = new Set((await standing(project)).map(({ one }) => one.suggestion_id));
      if (stopped(project.project_id)) return [];
      return verified.filter(one => on.has(one.suggestion_id) && !previousStart(one)).map(one => one.suggestion_id);
    },
    async holds(one, reads) { return (await shown(one, reads, readers(reads), "start")).length > 0; },

    over(work, state) {
      if (!work.look) return;
      const { look_id } = work.look, project = workPartition(work);
      ended(look_id, project, outcome(state));
      // One after another: a Host that starts hears of every kept look at once.
      const next = () => keepLatest(project);
      ports.apart(() => tidying = tidying.then(next, next));
    },

    halt,
  };
}
/** The latest of what it said there, for the round to know: enough to tell what was declined, and the check above holds whatever it is not told. */
const SAID_BEFORE = 30;
