import { ActionError, actionSubjectKey, type ActionExecutionContext, type ActionSubject, type ActionSubjectContext, type ActionView, type ExactActionReference, findSubjectReaders } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { PROACTIVE_OCCASIONS, type ProactiveHandIn, proactiveHandInSchema, type ProactiveHold, type ProactiveSuggestion, type LookOutcome, type ProactiveStart } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { assistantRoundOpen, assistantStateUnknown, type AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { OBSERVATION_PROVIDER_ID, observationActions, type ObservationRecord } from "@molis-ai/molis-work-contracts/services/observation";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { actionReferenceOf, assertJsonMatches, type Passage, passageOf, plainText, readPassage, readSubjectContext, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import { type HoldFolder, hostedOutcome, type HostedPorts, onlyRead, openHostedWork } from "./assistant-hosted.js";
import type { LookEvent } from "./assistant-inputs.js";
import type { ProactiveAnswer, ProactiveGate, ProactiveLook, StoredSuggestion } from "./assistant-proactive.js";
import { belongsElsewhere, workPartition } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

/** Whose the conversations of these looks are: the Assistant's own. */
export const LOOK_SURFACE = "assistant-look";

/** What is kept of one suggestion. The passages say where each quote stood and how to know it again, never the words (MLN-12). */
export interface KeptSuggestion {
  readonly kind: { readonly skill: SkillSelection; readonly name: string };
  readonly words: string; readonly inferred?: string; readonly first_step: string;
  readonly sources: readonly { readonly subject: ActionSubject; readonly title: string; readonly passage: Passage }[];
  readonly occasions: readonly { readonly record_id: string; readonly at: string }[];
}
/** What it rests on, to know it again however it is worded. */
const passageKey = ({ subject, passage }: KeptSuggestion["sources"][number]) => JSON.stringify([subject.kind, subject.id, passage.digest]);
const restsOn = ({ sources, occasions }: KeptSuggestion): string =>
  sha256Json([sources.map(passageKey).sort(), occasions.map(({ record_id }) => record_id).sort()]);

/** What a suggestion's sources are read with: as the model in that conversation may read, or as the person on their own page. */
export interface LookReads { assertCurrent?(): void; discover(): Promise<readonly ActionView[]>; invoke(reference: ExactActionReference, input: unknown): Promise<unknown> }

export interface ProactiveLooksPorts extends HostedPorts {
  readonly store: AssistantStore;
  readonly gate: ProactiveGate;
  /** What is on for the Assistant in that project now. */
  skills(project: LocalHostProjectReference): Promise<readonly SkillCatalogEntry[]>;
  /** Until when everything that runs by itself there is held back (`automatic.hold`). */
  heldUntil(projectId: string): string | null;
  changes(project: LocalHostProjectReference, since: string): Promise<LookEvent["changed"] | null>;
  byHand(project: LocalHostProjectReference, since: string): Promise<LookEvent["by_hand"]>;
  /** Settles the use of rounds that ended, so that a limit is held against all of it. */
  settleUse(): Promise<unknown>;
  /** The Assistant's own reads there, without a model's round behind them. None: nothing can be read now. */
  reads(work: StoredWork): Promise<LookReads | undefined>;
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
async function checked(input: ProactiveHandIn, kinds: ReadonlyMap<string, SkillCatalogEntry>, reads: LookReads, project: string, signal: AbortSignal): Promise<KeptSuggestion[]> {
  const views = await reads.discover(), things = new Map<string, ReturnType<typeof readThing>>(), wrong: string[] = [];
  const thing = (subject: ActionSubject) => { const key = actionSubjectKey(subject), found = things.get(key) ?? readThing(reads, views, project, subject, signal); things.set(key, found); return found; };
  const ids = [...new Set(input.suggestions.flatMap(({ occasions }) => occasions ?? []))];
  const records = await readOccasions(reads, project, ids);
  const kept: KeptSuggestion[] = [];
  for (const [at, one] of input.suggestions.entries()) {
    const said = `Suggestion ${at + 1}`, occasions = [...new Set(one.occasions ?? [])], sources = new Map<string, KeptSuggestion["sources"][number]>();
    if (!one.sources.length && !occasions.length) wrong.push(`${said} names no source.`);
    for (const { kind, id, quote } of one.sources) {
      const found = await thing({ kind, id });
      if (!found || found === "gone") { wrong.push(`${said}: ${kind} ${id} cannot be read here.`); continue; }
      const passage = passageOf(found.content, { quote, mark: quote });
      if (!passage) wrong.push(`${said}: ${kind} ${id} does not say "${plainText(quote).slice(0, 80)}". Copy the passage word for word.`);
      else {
        const source = { subject: { kind, id }, title: found.title, passage };
        sources.set(passageKey(source), source);
      }
    }
    const habit = kinds.get(one.kind)!.proactive === "habit";
    if ((habit || occasions.length) && occasions.length < PROACTIVE_OCCASIONS) wrong.push(`${said} names ${occasions.length} occasions. What it says of how the person works needs at least ${PROACTIVE_OCCASIONS}: record ids of what they did themselves, as by_hand in the event lists them.`);
    const unfit = occasions.filter(id => { const record = records.get(id); return !record || !didByHand(record); });
    if (unfit.length) wrong.push(`${said}: ${unfit.join(", ")} ${unfit.length === 1 ? "is not a record" : "are not records"} of something the person did themselves.`);
    const skill = kinds.get(one.kind)!, inferred = one.inferred?.trim();
    kept.push({ kind: { skill: skill.ref, name: skill.name }, words: one.words.trim(), ...(inferred ? { inferred } : {}), first_step: one.first_step.trim(), sources: [...sources.values()],
      occasions: occasions.flatMap(id => { const record = records.get(id); return record ? [{ record_id: id, at: record.occurred_at }] : []; }) });
  }
  if (wrong.length) throw refused(`${wrong.join(" ")} Nothing was kept.`);
  return kept;
}

export const suggestionRequest = (id: string): string => `suggestion-${id}`;

export interface ProactiveLooks {
  /** The person opened the project's page, or came back to it: looks it over when the gate lets it. */
  arrive(project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder): Promise<ProactiveAnswer>;
  /** Which stand there and where each leads, without reading sources. A binding or a late receipt changes the card but not its id. */
  standing(project: LocalHostProjectReference): Promise<{ id: string; start: ProactiveStart["state"] | undefined }[]>;
  /** Those as the person is shown them. One whose source says something else since is withdrawn. */
  read(project: LocalHostProjectReference, reads: LookReads): Promise<ProactiveSuggestion[]>;
  /** A request that reached a conversation is never sent again, even when its evidence has changed. */
  previousStart(one: StoredSuggestion<KeptSuggestion>): ProactiveStart | undefined;
  /** Only those still supported when this window is about to announce them. */
  toSpeak(project: LocalHostProjectReference, ids: readonly string[], reads: LookReads): Promise<string[]>;
  /** One the person is about to act on, looked at again: whether it still holds. */
  holds(one: StoredSuggestion<KeptSuggestion>, reads: LookReads): Promise<boolean>;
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
  const outcome = (state: AssistantWorkState | undefined): LookOutcome =>
    state === "completed" ? "done" : state === "failed" || state === "stopped" ? state : "unknown";
  /** One whose end nobody heard of, as when its state could not be read just then, does not hold up the next for good. */
  const closeEnded = async () => {
    for (const { look_id, work_id } of gate.underWay()) {
      if (!work_id) continue;
      const work = whenThere(() => store.get(actorId, work_id)), state = work?.look && await ports.state(work);
      if (!state || !assistantStateUnknown(state) && !assistantRoundOpen(state)) gate.end(look_id, outcome(state));
    }
  };

  /**
   * Only the latest conversation of a project is kept, the one its row in the list of what runs by itself opens: nobody is shown an earlier one, so what
   * it read does not stay. Its use is counted first, and it stays while that cannot be told or while words of the person's wait in it.
   */
  let tidying: Promise<void> = Promise.resolve();
  const keepLatest = async (projectId: string) => {
    const [, ...earlier] = works(projectId).sort((a, b) => a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0);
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

  /** Share one catalog across the page. Returning to a bound conversation does not depend on its old readers. */
  const readers = (reads: LookReads) => {
    let catalog: ReturnType<LookReads["discover"]> | undefined;
    return () => catalog ??= reads.discover();
  };

  /** A missing source withdraws the suggestion. A failed read may be tried again and never authorizes a start or an announcement. */
  const shown = async (one: StoredSuggestion<KeptSuggestion>, reads: LookReads, discover: LookReads["discover"], use: "list" | "start" | "speak" = "list"): Promise<ProactiveSuggestion[]> => {
    const { suggestion_id, project_id, said_at, spoken_at, body: { kind, words, inferred, first_step, sources, occasions } } = one;
    const resume = (past: ProactiveStart): ProactiveSuggestion[] => use === "list" && past.state !== "gone"
      ? [{ suggestion_id, project_id, said_at, kind, words, first_step, occasions: [], sources: [], resume: past.state, unspoken: false }] : [];
    const past = previousStart(one);
    if (past) return resume(past);
    const views = sources.length ? await discover() : [];
    const found = await Promise.all(sources.map(async ({ subject, title, passage }) => { const thing = await readThing(reads, views, project_id, subject); return { subject, title, thing, said: thing && thing !== "gone" ? readPassage(thing.content, passage) : undefined }; }));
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
    return [{ suggestion_id, project_id, said_at, kind, words, ...(inferred ? { inferred } : {}), first_step, occasions, unspoken: spoken_at === null,
      sources: found.map(({ subject, title, thing, said }) => ({ subject, title: thing && thing !== "gone" ? thing.title : title, ...(said ? { quote: said.quote } : {}) })) }];
  };

  /** The one thing the round may do: a tool of its own, held to this look. */
  const handIn = (look: ProactiveLook, project: LocalHostProjectReference, kinds: ReadonlyMap<string, SkillCatalogEntry>, room: number, work: () => StoredWork, stands: () => void) => {
    const schema = proactiveHandInSchema([...kinds.keys()], room);
    let handed = false;
    const view = { capability_id: "assistant.proactive.hand-in", operation: "command", availability: { available: true }, provider: { provider_id: "system.assistant", kind: "system", title: "Assistant" },
      action: { title: "Hand in suggestions", description: "Hand in what is worth telling the person, once. It goes into their list of suggestions and nowhere else. An empty list is a complete answer.",
        effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: schema, output_schema: { type: "object" } } } as unknown as ActionView;
    return async () => ({ view, submit: async (input: unknown, signal: AbortSignal) => {
      if (handed) throw refused("This look has handed in already.");
      // Taken before anything is waited for, and given back when it is refused: two at once are not both the one.
      handed = true;
      try { return await take(input, signal); } catch (error) { handed = false; throw error; }
    } });
    async function take(input: unknown, signal: AbortSignal): Promise<{ kept: number; said_before: number; no_room: number }> {
      stands();
      assertJsonMatches(schema as never, input, (_kind, reason) => { throw refused(reason); });
      const reads = await ports.reads(work());
      if (!reads) throw assistantErrors.state("Nothing can be read now", { key: "common.error.unavailable" });
      const found = await checked(input as unknown as ProactiveHandIn, kinds, reads, project.project_id, signal);
      signal.throwIfAborted(); stands();
      // What still stands or was answered is not said again on the same grounds: these grounds have not changed. What nobody answered in its time may be.
      const before = new Set(gate.suggestions<KeptSuggestion>(project.project_id, false).filter(one => !gate.lapsed(one)).map(({ body }) => restsOn(body))), fresh = found.filter(one => { const key = restsOn(one), known = before.has(key); before.add(key); return !known; });
      const kept = gate.keep(look.look_id, fresh, preference());
      if (kept.length) attentionChanged(project.project_id);
      return { kept: kept.length, said_before: found.length - fresh.length, no_room: fresh.length - kept.length };
    }
  };

  return {
    async arrive(project, caller, holdFolder) {
      const { project_id } = project;
      if (!preference().enabled) return { hold: "off" };
      const kinds = kindsOf(await ports.skills(project));
      await ports.settleUse();
      await closeEnded();
      const from = store.preferences.lookbackStart(actorId, new Date()).toISOString();
      const changes = (at: string | null) => ports.changes(project, at && at > from ? at : from);
      let changed: LookEvent["changed"] | null = null;
      const chosen = preference(), answer = await gate.begin({ project_id, preference: chosen, skills: kinds.size > 0, held_until: ports.heldUntil(project_id),
        changedSince: async at => { changed = await changes(at); return changed && changed.length > 0; } });
      if ("hold" in answer) return answer;
      const { look, previous } = answer, room = chosen.daily_suggestions - gate.said(look.day), ofLook = () => works(project_id).find(one => one.look!.look_id === look.look_id);
      // Asked until the model has it, and again as it hands in: what the person switches off meanwhile does not begin after all.
      const stands = () => { if (stopped(project_id) || !gate.underWay().some(one => one.look_id === look.look_id)) throw assistantErrors.action_revoked("Proactive help was switched off", { key: "common.error.forbidden" }); };
      try {
        const held = holdFolder(project_id), said = gate.suggestions<KeptSuggestion>(project_id, false);
        // One whose source is gone or says something else took its words along: they are not told to a later round either.
        const event: LookEvent = { source: "look", looked_before: previous, room, kinds: [...kinds].map(([kind, skill]) => ({ kind, name: skill.name, what: skill.description, ...(skill.proactive === "habit" ? { habit: true as const } : {}) })),
          changed: changed ?? await changes(previous) ?? [], by_hand: await ports.byHand(project, from),
          said_before: said.filter(one => one.answer !== "withdrawn").slice(-SAID_BEFORE).map(one => ({ words: one.body.words, said_at: one.said_at, answer: one.answer ?? (gate.lapsed(one) ? "lapsed" : "none") })) };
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
    },

    standing: async project => (await standing(project)).map(({ one }) => ({ id: one.suggestion_id, start: previousStart(one)?.state })),
    async read(project, reads) {
      const kept = await standing(project);
      if (!kept.length) return [];
      const discover = readers(reads);
      return (await Promise.all(kept.map(async ({ one, name }) => (await shown(one, reads, discover)).map(said => ({ ...said, kind: { ...said.kind, name } }))))).flat();
    },
    previousStart,
    async toSpeak(project, ids, reads) {
      if (!ids.length || stopped(project.project_id)) return [];
      const candidates = gate.suggestions<KeptSuggestion>(project.project_id).filter(one => one.spoken_at === null && ids.includes(one.suggestion_id));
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
      gate.end(work.look.look_id, outcome(state));
      // One after another: a Host that starts hears of every kept look at once.
      const next = () => keepLatest(workPartition(work));
      ports.apart(() => tidying = tidying.then(next, next));
    },

    halt,
  };
}
/** The latest of what it said there, for the round to know: enough to tell what was declined, and the check above holds whatever it is not told. */
const SAID_BEFORE = 30;
