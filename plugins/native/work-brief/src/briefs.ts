import { ACTION_ERROR_TEXT_KEYS, ActionError, actionErrorFromAvailability, actionViewFor, bindActionHandler, findSubjectReader, isSharedRefusalTextKey,
  type ActionDefinition, type ActionErrorText, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference, type ActionSubject, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginActionDirectory, PluginWriteOptions } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { type PresentationOverviewPage } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { actionCardRunInFlight, actionErrorBody, actionErrorKind, compareCodeUnits, definePublishedKind, draftActionCard, isRecord,
  readPresentationOverview, runActionCard, trackActionCardRun, type ActionCard, type CardStore, isExactAction, actionReferenceOf
} from "@molis-ai/molis-work-plugin-sdk";
import { isPresentationOverviewReader } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { PLATFORM_TEXT_OWNER, activeUiLocale, dateArg, numberArg, providerTextOwner, say, t, textArgs, tryOwnedTextRef, tryUiText, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { BRIEF_ARTIFACT_TYPE_ID, BRIEF_KIND, READ_WORD, WORK_BRIEF_NAME, WORK_BRIEF_PLUGIN_ID, briefFixed, briefSubjectKey, compareBriefBodies, copyBriefSubject, emptyBriefBody, sourceTurn,
  type AttentionItem, type BriefBody, type BriefRecord, type BriefVersion, type Cite, type Claim, type NextCard, type NextMark, type NextMarkState, type NextOption,
  type ProducedBy, type ProposalConflict, type SourceRow } from "./model.js";
import { WORK_BRIEF_READ, workBriefActions, workBriefErrors, type BriefSaved, type BriefStore, type BriefView, type StoredNextMark } from "./store.js";

/**
 * The Host's action directory as the running action's caller sees it (`actions:delegate`). Everything Work Brief knows of another
 * plugin comes through here: its home overview, its object readers, its actions. No table of another plugin is opened and no
 * plugin is named in this code, so a project without some plugin simply has one source fewer.
 */
export interface BriefDirectory {
  discover: PluginActionDirectory["discover"];
  invoke<Output = unknown>(reference: ActionReference, input: unknown): Promise<Output>;
  check(reference: ActionReference, input: unknown): Promise<void>;
}

const ownerOf = (view: ActionView) => view.provider.plugin_id ?? view.provider.provider_id;
const isReadable = (reads: Map<string, SubjectRead>, subject: ActionSubject) => reads.get(briefSubjectKey(subject))?.state === "ok";

/** Runs `work` over `items`, a few at a time, keeping their order. */
async function mapLimited<Item, Result>(items: readonly Item[], work: (item: Item) => Promise<Result>, limit = 6): Promise<Result[]> {
  const results = new Array<Result>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await work(items[index]!); }
  }));
  return results;
}

type SubjectRead = { state: "ok"; context: ActionSubjectContext; owner_plugin_id: string } | { state: "gone" | "unreadable" };

/** A saved basis belongs to its original owner. A different reader can have an unrelated object with the same kind and id. */
function readForItem(reads: Map<string, SubjectRead>, item: Cite | AttentionItem): SubjectRead | undefined {
  const found = reads.get(briefSubjectKey(item.subject));
  return found?.state === "ok" && item.owner_plugin_id && found.owner_plugin_id !== item.owner_plugin_id ? { state: "unreadable" } : found;
}

/** One object as its owner reads it for this caller now. A refusal or a missing reader is `unreadable`; an owner's "not found" is `gone`. */
async function readBriefSubject(directory: BriefDirectory, views: readonly ActionView[], subject: ActionSubject): Promise<SubjectRead> {
  const lookup = findSubjectReader(views, subject.kind);
  if (lookup.found !== "one" && lookup.found !== "ambiguous") return { state: "unreadable" };
  const candidates = lookup.found === "one" ? [lookup.view] : lookup.views;
  const matched: Array<{ context: ActionSubjectContext; owner_plugin_id: string }> = [];
  let allGone = true;
  for (const view of candidates) {
    try {
      const context = await directory.invoke<ActionSubjectContext>(actionReferenceOf(view), { subject_id: subject.id });
      if (isRecord(context) && isRecord(context.subject) && context.subject.kind === subject.kind && context.subject.id === subject.id) {
        matched.push({ context, owner_plugin_id: ownerOf(view) });
      } else {
        allGone = false;
      }
    } catch (error) {
      if (!(error instanceof ActionError)) throw error;
      if (actionErrorKind(error) !== "not_found") allGone = false;
    }
  }
  if (matched.length === 1) return { state: "ok", ...matched[0]! };
  return { state: matched.length === 0 && allGone ? "gone" : "unreadable" };
}

/** Reads each distinct object once. */
async function readBriefSubjects(directory: BriefDirectory, views: readonly ActionView[], subjects: readonly ActionSubject[]): Promise<Map<string, SubjectRead>> {
  const distinct = [...new Map(subjects.map(subject => [briefSubjectKey(subject), subject])).values()];
  const reads = await mapLimited(distinct, subject => readBriefSubject(directory, views, subject));
  return new Map(distinct.map((subject, index) => [briefSubjectKey(subject), reads[index]!]));
}

/** A step and its receipt require the same readers that supplied the original objects, even when the IDs match. */
function originalSource(reads: Map<string, SubjectRead>, subject: ActionSubject | undefined, owner: string | undefined): boolean {
  if (!subject) return true;
  const read = reads.get(briefSubjectKey(subject));
  return read?.state === "ok" && read.owner_plugin_id === owner;
}

/** Who offers a home overview to this caller now, other than Work Brief itself: a plugin by its id, a service of the platform by its provider id. */
function overviewReaders(views: readonly ActionView[]): Map<string, ActionView[]> {
  const readers = new Map<string, ActionView[]>();
  for (const view of views) {
    if (view.provider.kind !== "plugin" && view.provider.kind !== "system" || ownerOf(view) === WORK_BRIEF_PLUGIN_ID || !isPresentationOverviewReader(view)) continue;
    readers.set(ownerOf(view), [...readers.get(ownerOf(view)) ?? [], view]);
  }
  return readers;
}

function overviewOf(value: unknown, owner: TextOwner): Pick<SourceRow, "summary" | "subjects"> | null {
  if (!isRecord(value) || !Array.isArray(value.subjects)) return null;
  const summary = tryOwnedTextRef(value.summary, owner);
  const subjects = value.subjects.flatMap((subject: unknown) => isRecord(subject) && typeof subject.kind === "string" && typeof subject.id === "string"
    ? [{ kind: subject.kind, id: subject.id }] : []);
  return summary ? { summary, subjects } : null;
}

/** What a version keeps of one source to say later what came and went: the first the source itself would show, not everything it holds. */
const SOURCE_SUBJECTS = 20;

/**
 * How each source reads now, in parallel: one failing does not hold the others (WBR-12). A source that cannot be read keeps what the
 * version before knew, marked `stale` with that read's time; one never read is `unreadable`; one this caller may not read is
 * `unauthorized`. Nothing is made up for a source that gave nothing. `turn` is filled by the caller, which knows the brief's content.
 */
export async function readBriefSources(directory: BriefDirectory, views: readonly ActionView[], before: readonly SourceRow[], at: string, signal: AbortSignal): Promise<SourceRow[]> {
  const known = new Map(before.map(row => [row.plugin_id, row]));
  const readers = [...overviewReaders(views)].sort(([a], [b]) => compareCodeUnits(a, b));
  const rows = await mapLimited(readers, async ([pluginId, matches]): Promise<SourceRow> => {
    const view = matches[0]!, name: OwnedTextRef = view.provider.title_text ?? { literal: view.provider.title }, old = known.get(pluginId);
    const names = view.provider.title_locales;
    const source = { plugin_id: pluginId, name, ...(names ? { names } : {}) };
    const failed = (read: "unreadable" | "unauthorized"): SourceRow => read === "unreadable" && old && (old.read === "ok" || old.read === "stale") && old.read_at
      ? { ...old, ...source, read: "stale", turn: "idle" } : { ...source, read, subjects: [], turn: "idle" };
    if (matches.length !== 1) return failed("unreadable");
    if (!view.availability.available) return failed(actionErrorKind(actionErrorFromAvailability(view.availability)) === "forbidden" ? "unauthorized" : "unreadable");
    try {
      const words = providerTextOwner(view.provider);
      const overview = words && overviewOf(await readPresentationOverview(page => directory.invoke<PresentationOverviewPage>(actionReferenceOf(view), { ...page }), signal, SOURCE_SUBJECTS), words);
      if (!overview) return failed("unreadable");
      return { ...source, read: overview.subjects.length || overview.summary ? "ok" : "none", read_at: at, ...overview, turn: "idle" };
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof ActionError)) throw error;
      return failed(actionErrorKind(error) === "forbidden" ? "unauthorized" : "unreadable");
    }
  });
  // The person put a plugin here, so it is told of whatever it says. A service of the platform is there in every project: it is a source once it has something, and stays one.
  const service = new Set(readers.flatMap(([id, [view]]) => view!.provider.kind === "system" ? [id] : []));
  return rows.filter(row => !service.has(row.plugin_id) || known.has(row.plugin_id) || row.subjects.length > 0);
}

/** What the brief actions need of the project half's start: its store, one transaction per write, the caller's directory, the clock. */
export interface BriefPorts {
  read<T>(run: (store: BriefStore) => T): T;
  write<T>(run: (store: BriefStore) => T, options?: PluginWriteOptions): Promise<T>;
  /** The directory as the running action's caller; absent when the installation does not hold `actions:delegate`. */
  directory(): BriefDirectory;
  invalidate(brief: BriefRecord, change: "version" | "proposal" | "pin"): void;
  now(): string;
  newId(prefix: string): string;
}

// Only the pinned document needs the translations. Keep action responses in their original shape.
function sourceView({ names: _names, ...source }: SourceRow): SourceRow { return source; }
function savedView(store: BriefStore, brief: BriefRecord): BriefSaved {
  const version = store.version(brief), proposal = store.proposal(brief.brief_id);
  const body = <T extends BriefBody>(value: T) => ({ ...value, sources: value.sources.map(sourceView) });
  return { brief, version: version && body(version), proposal: proposal && { ...proposal, body: body(proposal.body) } };
}
const targetBrief = (store: BriefStore, briefId: string | undefined) => briefId ? store.get(briefId) : store.home();
/** An issue tells of its own time. Only the person changes its sentences; a draft or a refresh would make it tell of another. */
function notIssue(brief: BriefRecord | null): BriefRecord | null {
  if (brief?.scope === "issue") throw workBriefErrors.invalid("An issue is not drafted or refreshed again", { key: "work-brief.error.issue-fixed" }, { brief_id: brief.brief_id });
  return brief;
}

type ShowBody = Awaited<ReturnType<typeof briefReader>>;
function shownSaved<Saved extends BriefSaved>(saved: Saved, show: ShowBody): Saved {
  const { version, proposal } = saved;
  return { ...saved, version: version && show(version), proposal: proposal && { ...proposal, body: show(proposal.body) } };
}

// Recheck access before a write so that a source failure cannot turn a committed edit into an apparent failure.
// Anything added while the read was in flight remains masked until the next read.
function editReader(ports: BriefPorts, briefId: string) {
  const { version, proposal } = ports.read(store => savedView(store, store.get(briefId)));
  return briefReader(ports.directory(), version, proposal?.body);
}

async function writeBrief<Saved extends BriefSaved>(ports: BriefPorts, show: ShowBody, update: (store: BriefStore) => { result: Saved; change?: "version" | "proposal" }): Promise<Saved> {
  const { result, change } = await ports.write(update);
  if (change) ports.invalidate(result.brief, change);
  return shownSaved(result, show);
}

/** Whether this call is the person acting directly (never a scene binding, plugin delegation, or non-human principal). */
function isDirectBriefHuman(caller: ActionExecutionContext): boolean {
  return caller.audience === "user" && isDirectHuman(caller);
}

/**
 * Who made a version: the person for their own call, the assistant for an agent's, the task when the caller names the one it runs
 * for. The task is the caller's word: it is kept only when the caller can read that object now (`readable`).
 */
function producedBy(caller: ActionExecutionContext, task: ActionSubject | undefined, readable: boolean): ProducedBy {
  const person = isDirectBriefHuman(caller);
  if (task && readable && !person) return { kind: "task", subject: copyBriefSubject(task) };
  return person ? { kind: "person" } : { kind: "assistant" };
}

export function withTurns(sources: readonly SourceRow[], attention: readonly AttentionItem[], before: readonly SourceRow[]): SourceRow[] {
  const was = new Map(before.map(row => [row.plugin_id, row]));
  return sources.map(row => ({ ...row, turn: sourceTurn(row, attention, was.get(row.plugin_id)) }));
}

const frozen = (subject: ActionSubject, read: Extract<SubjectRead, { state: "ok" }>, at: string): Cite =>
  ({ subject: copyBriefSubject(subject), owner_plugin_id: read.owner_plugin_id, revision: read.context.revision, title: read.context.title, read_at: at });

export type Draft = (typeof workBriefActions.save extends ActionDefinition<infer Input, unknown> ? Input : never)["draft"];

/**
 * Every cite, attention object and action of the draft, read as the caller. Nothing refuses the save (WBR-03): a sentence with no basis
 * is marked `no_basis`, a basis that cannot be read keeps its gap (`gone` or `unreadable`), an action that is not available is an
 * `unavailable` step. Each mark is stored with the version and shown where the sentence or the step is.
 */
export async function checkedDraft(draft: Draft, current: BriefVersion | null, views: readonly ActionView[], ports: BriefPorts, at: string): Promise<Omit<BriefBody, "sources">> {
  const directory = ports.directory();
  for (const [index, claim] of draft.claims.entries()) {
    if (claim.supplied_by === "owner" && claim.cites?.length) throw workBriefErrors.invalid("An owner-supplied claim cannot have citations", { key: "work-brief.error.owner-citations" }, { claim: index });
  }
  const subjects = [...draft.claims.flatMap(claim => claim.cites ?? []), ...(draft.attention ?? []).map(item => item.subject),
    ...(draft.next ?? []).flatMap(option => option.subject ? [option.subject] : [])];
  const reads = await readBriefSubjects(directory, views, subjects);
  const cited = (subject: ActionSubject): Cite => {
    const found = reads.get(briefSubjectKey(subject));
    return found?.state === "ok" ? frozen(subject, found, at)
      : { subject: copyBriefSubject(subject), owner_plugin_id: "", revision: "", title: "", read_at: at, gap: found?.state ?? "unreadable" };
  };
  const known = new Set(current?.claims.map(claim => claim.claim_id));
  const used = new Set<string>();
  const claims = draft.claims.map((claim): Claim => {
    const kept = claim.claim_id && known.has(claim.claim_id) && !used.has(claim.claim_id) ? claim.claim_id : ports.newId("c");
    used.add(kept);
    return { claim_id: kept, text: claim.text, cites: (claim.cites ?? []).map(cited),
      ...(claim.supplied_by ? { supplied_by: claim.supplied_by } : claim.cites?.length ? {} : { no_basis: true as const }) };
  });
  // An object the caller cannot read is kept with no owner: what is shown to a reader is only what that reader can read (`shownTo`).
  const attention = (draft.attention ?? []).map((item): AttentionItem => {
    const found = reads.get(briefSubjectKey(item.subject));
    return { item_id: ports.newId("a"), subject: copyBriefSubject(item.subject), owner_plugin_id: found?.state === "ok" ? found.owner_plugin_id : "",
      why: item.why, ...(item.blocked ? { blocked: true as const } : {}) };
  });
  const unavailableStep = () => workBriefErrors.unavailable("Draft action unavailable", { key: "work-brief.next.unavailable-note" }, { draft_unavailable: true });
  const next: NextOption[] = [];
  for (const option of draft.next ?? []) {
    const source = option.subject && reads.get(briefSubjectKey(option.subject));
    const base = { option_id: ports.newId("o"), text: option.text, why: option.why,
      ...(option.subject ? { subject: copyBriefSubject(option.subject), source_owner: source?.state === "ok" ? source.owner_plugin_id : "" } : {}) };
    if (option.act.kind === "assistant") { next.push({ ...base, act: { kind: "assistant" } }); continue; }
    try {
      let target_owner: string | undefined;
      const card = await draftActionCard(base.option_id, { title: option.text, summary: option.why, reference: option.act.reference, input: option.act.input }, views, {
        now: () => new Date(at), refuse: unavailableStep,
        check: async (view, input) => {
          try { await directory.check(actionReferenceOf(view), input); }
          catch (error) { throw error instanceof ActionError ? unavailableStep() : error; }
        },
        readSubject: async subject => {
          const key = briefSubjectKey(subject);
          const read = reads.get(key) ?? await readBriefSubject(directory, views, subject);
          reads.set(key, read);
          if (read.state !== "ok") return read.state === "gone" ? "missing" : null;
          target_owner = read.owner_plugin_id;
          return read.context;
        },
      });
      next.push({ ...base, act: { kind: "card", card, target_owner } });
    } catch (error) {
      if (!(error instanceof ActionError && error.details?.draft_unavailable === true)) throw error;
      next.push({ ...base, act: { kind: "unavailable" } });
    }
  }
  return { claims, attention, next };
}

/** Where a draft and the person's own changes disagree, sentence by sentence; an edit the draft already agrees with is not a conflict. */
function conflictsOf(store: BriefStore, briefId: string, claims: readonly Claim[]) {
  const drafted = new Map(claims.map(claim => [claim.claim_id, claim.text]));
  const conflicts: ProposalConflict[] = [], agreed: string[] = [];
  const edits = store.edits(briefId);
  for (const edit of edits) {
    const theirs = drafted.get(edit.claim_id) ?? null;
    if (theirs === edit.text) { agreed.push(edit.claim_id); continue; }
    conflicts.push({ claim_id: edit.claim_id, mine: edit.text, theirs });
  }
  return { conflicts, agreed, edits };
}

const cardSubjects = (card: ActionCard | undefined): ActionSubject[] => card?.target ? [copyBriefSubject(card.target)] : [];

function cardOffered(card: ActionCard, views: readonly ActionView[]): boolean {
  return views.some(view => isExactAction(view, card.reference) && view.availability.available);
}

/** What this caller may see of a stored version now: a source it cannot read keeps only its name, an object it cannot read only a gap. */
function shownTo<T extends BriefBody>(version: T, views: readonly ActionView[], reads: Map<string, SubjectRead>): T {
  const offered = overviewReaders(views), readable = (subject: ActionSubject) => isReadable(reads, subject);
  // The gap keeps its kind (gone from the owner, or unreadable here); only the title and the frozen words are withheld.
  const gap = (subject: ActionSubject): "gone" | "unreadable" => reads.get(briefSubjectKey(subject))?.state === "gone" ? "gone" : "unreadable";
  return { ...version,
    sources: version.sources.map(row => offered.get(row.plugin_id)?.some(view => view.availability.available)
      ? { ...sourceView(row), subjects: row.subjects.filter(readable) } : { plugin_id: row.plugin_id, name: row.name, read: "unauthorized", subjects: [], turn: "idle" }),
    claims: version.claims.map(claim => ({ ...claim, cites: claim.cites.map(cite => readForItem(reads, cite)?.state === "ok" ? cite
      : { subject: cite.subject, owner_plugin_id: "", revision: "", title: "", read_at: cite.read_at, gap: gap(cite.subject) }) })),
    attention: version.attention.filter(item => readForItem(reads, item)?.state === "ok"),
    next: version.next.map(({ subject, source_owner, act, ...words }): NextOption => {
      if (!originalSource(reads, subject, source_owner) || act.kind === "card" && !originalSource(reads, act.card.target, act.target_owner))
        return { ...words, source_unreadable: true, act: { kind: "unavailable" } };
      return { ...words, ...(subject ? { subject } : {}), act: act.kind !== "card" ? act
        : cardOffered(act.card, views) ? { kind: "card", card: act.card } : { kind: "unavailable" } };
    }) };
}

/** The receipt can outlive the option or appear when an earlier version is open. Check its own saved sources. */
function shownMarks(marks: readonly StoredNextMark[], views: readonly ActionView[], reads: Map<string, SubjectRead>): NextMark[] {
  return marks.map(({ card: saved, ...rest }) => {
    if (!saved) return rest;
    const { option_subject, source_owner, target_owner, ...card } = saved;
    return originalSource(reads, option_subject, source_owner) && originalSource(reads, card.target, target_owner) && cardOffered(card, views)
      ? { ...rest, card } : rest;
  });
}

/**
 * A refresh by a caller other than the person does not write its own narrower reach into the brief everyone reads: a source it may
 * not read, or is not offered, stays as the version before had it.
 */
function keptSources(read: readonly SourceRow[], before: readonly SourceRow[]): SourceRow[] {
  const now = new Map(read.map(row => [row.plugin_id, row]));
  const kept = before.map(old => { const row = now.get(old.plugin_id); now.delete(old.plugin_id); return !row || row.read === "unauthorized" ? old : row; });
  return [...kept, ...now.values()].sort((a, b) => compareCodeUnits(a.plugin_id, b.plugin_id));
}
const subjectsOf = (version: BriefBody) => [
  ...version.sources.flatMap(row => row.subjects),
  ...version.claims.flatMap(claim => claim.cites.map(cite => cite.subject)),
  ...version.attention.map(item => item.subject),
  ...version.next.flatMap(option => [...(option.subject ? [option.subject] : []), ...(option.act.kind === "card" ? cardSubjects(option.act.card) : [])]),
];

async function briefViewReader(directory: BriefDirectory, bodies: readonly (BriefBody | null | undefined)[], marks: readonly StoredNextMark[] = []) {
  const views = await directory.discover();
  const subjects = [...bodies.flatMap(body => body ? subjectsOf(body) : []),
    ...marks.flatMap(({ card }) => [...cardSubjects(card), ...(card?.option_subject ? [card.option_subject] : [])])];
  const reads = await readBriefSubjects(directory, views, subjects);
  return {
    body: <T extends BriefBody>(body: T) => shownTo(body, views, reads),
    marks: (items: readonly StoredNextMark[]) => shownMarks(items, views, reads),
  };
}

/** Read and pin through the same current permissions, checking each distinct subject just once per call. */
export async function briefReader(directory: BriefDirectory, ...bodies: (BriefBody | null | undefined)[]) {
  return (await briefViewReader(directory, bodies)).body;
}

type SaveInput = typeof workBriefActions.save extends ActionDefinition<infer Input, unknown> ? Input : never;
type RefreshInput = typeof workBriefActions.refresh extends ActionDefinition<infer Input, unknown> ? Input : never;
type EditInput = typeof workBriefActions.edit extends ActionDefinition<infer Input, unknown> ? Input : never;
type ResolveInput = typeof workBriefActions.resolve extends ActionDefinition<infer Input, unknown> ? Input : never;

async function saveBrief(ports: BriefPorts, input: SaveInput, caller: ActionExecutionContext): Promise<BriefSaved & { change_id: string }> {
  const request = JSON.stringify([caller.actor_id, input.request_id]), at = ports.now();
  const before = ports.read(store => {
    if (store.wasAnswered(request)) return null;
    const brief = input.new_topic ? null : notIssue(targetBrief(store, input.brief_id));
    if (input.new_topic && (input.brief_id || !input.title)) throw workBriefErrors.invalid("A new topic needs a title and no brief_id", { key: "work-brief.error.new-topic" });
    return { brief, current: brief && store.version(brief) };
  });
  if (!before) {
    // A replay keeps the original version, even when the caller can no longer read some of its sources.
    const saved = await ports.write(store => store.answerOnce<BriefSaved & { change_id: string }>(request, input, () => {
      throw workBriefErrors.unavailable("The answer of this request is gone", { key: "common.error.unavailable" });
    }));
    return shownSaved(saved, await briefReader(ports.directory(), saved.version, saved.proposal?.body));
  }
  const directory = ports.directory(), views = await directory.discover(undefined, { provider_titles: "all-locales" });
  const drafted = await checkedDraft(input.draft, before.current, views, ports, at);
  const sources = withTurns(await readBriefSources(directory, views, before.current?.sources ?? [], at, caller.execution_signal ?? caller.signal!), drafted.attention, before.current?.sources ?? []);
  const named = input.task ? isReadable(await readBriefSubjects(directory, views, [input.task]), input.task) : false;
  const body: BriefBody = { sources, ...drafted }, made = producedBy(caller, input.task, named);
  let change: "version" | "proposal" | undefined;
  const show = await briefReader(directory, before.current, body);
  return writeBrief(ports, show, store => ({ result: store.answerOnce(request, input, () => {
    // The draft lands on the brief as it is now: a sentence the person changed meanwhile is measured here, in the write, so it goes to a
    // proposal instead of being laid over (WBR-05); every other version stays in the list.
    const existing = input.new_topic ? null : targetBrief(store, input.brief_id);
    const was = existing && { title: existing.title, version: existing.current_version, proposal: store.proposal(existing.brief_id), edits: store.edits(existing.brief_id) };
    let brief = existing ?? store.create({ brief_id: ports.newId("brief"), scope: input.new_topic ? "topic" : "home", title: input.new_topic ? input.title! : input.title ?? "" }, at);
    const { conflicts, agreed } = conflictsOf(store, brief.brief_id, body.claims);
    // A proposal that still waits does not hold this draft back: the newer draft supersedes it. One that disagrees with the person takes
    // the one proposal place; one that does not is saved as a new version, and the older proposal goes (WBR-05).
    if (existing && store.proposal(existing.brief_id)) store.dropProposal(existing.brief_id);
    if (conflicts.length) {
      store.putProposal(brief.brief_id, { proposal_id: ports.newId("proposal"), base_version: brief.current_version, created_at: at, produced_by: made, body, conflicts });
    } else {
      brief = store.append(brief, brief.revision, body, made, at, existing && input.title ? input.title : undefined);
      store.clearEdits(brief.brief_id, agreed);
    }
    change = conflicts.length ? "proposal" : "version";
    return { ...savedView(store, brief), change_id: store.keepUndo(brief, was, at) };
  }), ...(change ? { change } : {}) }));
}

async function refreshBrief(ports: BriefPorts, { brief_id, task }: RefreshInput, caller: ActionExecutionContext) {
  const at = ports.now(), person = isDirectBriefHuman(caller);
  const before = ports.read(store => { const brief = notIssue(targetBrief(store, brief_id)); return { brief, current: brief && store.version(brief) }; });
  const directory = ports.directory(), views = await directory.discover(undefined, { provider_titles: "all-locales" }), current = before.current;
  const reads = await readBriefSubjects(directory, views, [...current ? subjectsOf(current) : [], ...task ? [task] : []]);
  // What this caller gets back is what it may see (contract-design §5), whatever is stored.
  const shown = async (version: BriefVersion) => shownTo(version, views, version === current ? reads : await readBriefSubjects(directory, views, subjectsOf(version)));
  // What each sentence stands on, as it is now: a changed object is frozen anew, one gone or unreadable keeps its last words with the gap named.
  const asked = new Set(current ? subjectsOf(current).map(briefSubjectKey) : []);
  const restated = (claim: Claim): Claim => ({ ...claim, cites: claim.cites.map((cite): Cite => {
    const key = briefSubjectKey(cite.subject), now = readForItem(reads, cite);
    // A cite this refresh did not ask for (a sentence added while it read) stays as it was.
    if (!asked.has(key)) return cite;
    // Only the person's own refresh records a gap: another caller's narrower reach is not the brief's.
    if (now?.state !== "ok") return person ? { ...cite, gap: now?.state ?? "unreadable" } : cite;
    const { gap: _gap, ...rest } = cite;
    return now.context.revision === cite.revision && now.context.title === cite.title ? rest : frozen(cite.subject, now, at);
  }) });
  const rows = await readBriefSources(directory, views, current?.sources ?? [], at, caller.execution_signal ?? caller.signal!);
  // The refresh is laid over the version as it is when written, so a sentence the person changed while it read is kept.
  const bodyOf = (latest: BriefVersion | null | undefined): BriefBody => {
    const attention = latest?.attention ?? [];
    return { sources: withTurns(person ? rows : keptSources(rows, latest?.sources ?? []), attention, latest?.sources ?? []),
      claims: (latest?.claims ?? []).map(restated), attention, next: latest?.next ?? [] };
  };
  if (before.brief && current && !compareBriefBodies(current, bodyOf(current)).length) return { brief: before.brief, version: await shown(current), changed: false, changes: [] };
  const made = producedBy(caller, task, task ? isReadable(reads, task) : false);
  const stored = await ports.write(store => {
    const existing = targetBrief(store, brief_id), latest = existing && store.version(existing), body = bodyOf(latest);
    if (existing && latest && !compareBriefBodies(latest, body).length) return { brief: existing, version: latest, changed: false };
    const brief = store.append(existing ?? store.create({ brief_id: ports.newId("brief"), scope: "home", title: "" }, at), existing?.revision ?? 1, body, made, at);
    return { brief, version: store.version(brief)!, changed: true };
  });
  if (stored.changed) ports.invalidate(stored.brief, "version");
  const version = await shown(stored.version);
  const changes = stored.changed ? compareBriefBodies(current && await shown(current), version) : [];
  return { brief: stored.brief, version, changed: stored.changed, changes, ...(stored.changed ? { revision: stored.brief.revision } : {}) };
}

async function editBrief(ports: BriefPorts, { request_id, ...input }: EditInput, caller: ActionExecutionContext): Promise<BriefSaved> {
  if (!isDirectBriefHuman(caller)) throw new ActionError("actions.forbidden", "Editing a brief requires a direct human caller", { text_key: "work-brief.error.edit-person-only" });
  const { brief_id, claim_id, text } = input;
  return writeBrief(ports, await editReader(ports, brief_id), store => {
    const brief = store.get(brief_id), at = ports.now();
    const edited = store.editOnce(caller.actor_id, request_id, input, () => {
      // The change lands on the current version: a sentence a refresh or a draft took out meanwhile comes back as the person's own words.
      const current = store.version(brief) ?? emptyBriefBody();
      const existing = claim_id ? current.claims.find(claim => claim.claim_id === claim_id) : undefined;
      if (!claim_id && text === null) throw workBriefErrors.invalid("A new claim needs text", { key: "work-brief.claim.empty" });
      if (claim_id && !existing && text === null) return;
      const id = claim_id ?? ports.newId("c");
      const claims = !existing ? [...current.claims, { claim_id: id, text: text!, cites: [], supplied_by: "owner" as const, edited: true as const }]
        : text === null ? current.claims.filter(claim => claim.claim_id !== id) : current.claims.map(claim => claim.claim_id === id ? { ...claim, text, edited: true as const } : claim);
      const next = store.append(brief, brief.revision, { sources: current.sources, attention: current.attention, next: current.next, claims }, { kind: "person" }, at);
      store.recordEdit(brief_id, { edit_id: ports.newId("edit"), claim_id: id, text, base_version: next.current_version, actor_id: caller.actor_id, at });
      // A proposal that waits is measured against the person's changes as they are now, so this one is neither lost nor an old wording (WBR-05).
      const waiting = store.proposal(brief_id);
      if (waiting) { store.dropProposal(brief_id); store.putProposal(brief_id, { ...waiting, conflicts: conflictsOf(store, brief_id, waiting.body.claims).conflicts }); }
      return next;
    });
    return edited ? { result: savedView(store, edited), change: "version" } : { result: savedView(store, brief) };
  });
}

async function resolveBrief(ports: BriefPorts, { brief_id, proposal_id, discard, choices }: ResolveInput, caller: ActionExecutionContext): Promise<BriefSaved> {
  if (!isDirectBriefHuman(caller)) throw new ActionError("actions.forbidden", "Resolving a brief proposal requires a direct human caller", { text_key: "work-brief.error.proposal-person-only" });
  return writeBrief(ports, await editReader(ports, brief_id), store => {
    const brief = store.get(brief_id), proposal = store.proposal(brief_id), at = ports.now();
    if (!proposal || proposal.proposal_id !== proposal_id) throw workBriefErrors.not_found("Brief proposal not found", { key: "work-brief.error.proposal-not-found" }, { proposal_id });
    // Every change of the person since the draft is in `conflicts` (an edit re-measures the proposal); one that is not would be lost, so it is refused.
    const open = conflictsOf(store, brief_id, proposal.body.claims);
    if (JSON.stringify(open.conflicts) !== JSON.stringify(proposal.conflicts)) throw workBriefErrors.conflict("Brief edits changed since the proposal was prepared", { key: "work-brief.error.changed" }, { brief_id });
    if (discard) {
      store.dropProposal(brief_id);
      return { result: savedView(store, brief), change: "proposal" };
    }
    const taken = new Map((choices ?? []).map(choice => [choice.claim_id, choice]));
    if (taken.size !== (choices?.length ?? 0) || taken.size !== proposal.conflicts.length || proposal.conflicts.some(conflict => !taken.has(conflict.claim_id)))
      throw workBriefErrors.invalid("Choices must cover exactly the proposal conflicts", { key: "work-brief.proposal.pick-all" }, { conflicts: proposal.conflicts.map(conflict => conflict.claim_id) });
    // Rewording a sentence updates the proposal in place. Only a choice made on that edit can replace it.
    for (const edit of open.edits) {
      const choice = taken.get(edit.claim_id);
      if (choice && choice.expected_edit_id !== edit.edit_id)
        throw workBriefErrors.conflict("A sentence changed after review", { key: "work-brief.error.changed" }, { brief_id });
    }
    const current = store.version(brief) ?? emptyBriefBody();
    let claims = proposal.body.claims;
    for (const conflict of proposal.conflicts) {
      if (taken.get(conflict.claim_id)?.take === "theirs") continue;
      if (conflict.mine === null) { claims = claims.filter(claim => claim.claim_id !== conflict.claim_id); continue; }
      const base = current.claims.find(claim => claim.claim_id === conflict.claim_id) ?? { claim_id: conflict.claim_id, cites: [], supplied_by: "owner" as const };
      const kept = { ...base, text: conflict.mine, edited: true as const };
      claims = claims.some(claim => claim.claim_id === conflict.claim_id) ? claims.map(claim => claim.claim_id === conflict.claim_id ? kept : claim) : [...claims, kept];
    }
    store.dropProposal(brief_id);
    // The sources are the newest read, not the proposal's: a refresh may have run while it waited.
    const next = store.append(brief, brief.revision, { ...proposal.body, sources: withTurns(current.sources, proposal.body.attention, []), claims }, proposal.produced_by, at);
    store.clearEdits(brief_id, [...open.agreed, ...proposal.conflicts.filter(conflict => taken.get(conflict.claim_id)?.take === "theirs").map(conflict => conflict.claim_id)]);
    return { result: savedView(store, next), change: "version" };
  });
}

export function createBriefHandlers(ports: BriefPorts): ActionHandlerBinding[] {
  return [
    bindActionHandler(workBriefActions.list, input => ports.read(store => store.list(input))),
    bindActionHandler(workBriefActions.versions, ({ brief_id, ...page }) => ports.read(store => {
      const brief = targetBrief(store, brief_id);
      return brief ? store.versions(brief, page) : { items: [], next_cursor: null };
    })),
    bindActionHandler(workBriefActions.get, async ({ brief_id, version, compare_with }, caller): Promise<BriefView> => {
      const stored = ports.read(store => {
        const brief = targetBrief(store, brief_id);
        if (!brief) return null;
        const shown = store.version(brief, version ?? brief.current_version), compared = compare_with ? store.version(brief, compare_with) : null;
        if (version && !shown || compare_with && !compared) throw workBriefErrors.not_found("Brief version not found", { key: "work-brief.error.version-not-found" }, { brief_id: brief.brief_id, version: shown ? compare_with : version });
        return { brief, shown, compared, work_id: brief.issue && isDirectBriefHuman(caller) ? store.issues.run(brief.brief_id)?.work_id : undefined, proposal: store.proposal(brief.brief_id), edits: store.edits(brief.brief_id), marks: settledMarks(brief.brief_id, store.marks(brief.brief_id)) };
      });
      if (!stored) return { brief: null, version: null, proposal: null, edits: [], marks: [] };
      const { brief, shown, compared, work_id, proposal, edits, marks } = stored;
      const visibleToCaller = await briefViewReader(ports.directory(), [shown, compared, proposal?.body], marks);
      const visible = shown && visibleToCaller.body(shown), before = compared && visibleToCaller.body(compared);
      return { brief, version: visible, edits, marks: visibleToCaller.marks(marks),
        proposal: proposal && { ...proposal, body: visibleToCaller.body(proposal.body) }, ...(work_id ? { work_id } : {}),
        ...(before && visible ? { compared: before, changes: compareBriefBodies(before, visible) } : {}) };
    }),
    bindActionHandler(workBriefActions.save, (input, caller) => saveBrief(ports, input, caller)),
    bindActionHandler(workBriefActions.revert, async ({ change_id }) => {
      ports.invalidate(await ports.write(store => store.revertSave(change_id, ports.now())), "version");
      return { reverted: true as const };
    }),
    bindActionHandler(workBriefActions.refresh, (input, caller) => refreshBrief(ports, input, caller)),
    bindActionHandler(workBriefActions.edit, (input, caller) => editBrief(ports, input, caller)),
    bindActionHandler(workBriefActions.resolve, (input, caller) => resolveBrief(ports, input, caller)),
  ];
}

// Next-step execution and decision marks.

/** A card kept in memory for one run: the claim and the result are written to the library around it, each in its own transaction. */
const memoryCards = (): CardStore => ({ update(card, expected, patch) {
  if (card.revision !== expected) throw workBriefErrors.conflict("Next step revision changed", { key: "work-brief.error.step-changed" });
  return { ...card, ...patch, revision: card.revision + 1 };
} });
const stateOf = (card: ActionCard): NextMarkState => card.status === "done" ? "done" : card.status === "failed" ? "failed" : card.status === "stale" ? "stale" : "unknown";

/** Keep the called action's refusal, but show only words this page can read. An unconfirmed call must be checked before another run. */
function failedCard(card: ActionCard, error: unknown): NextCard {
  const body = actionErrorBody(error), shared = ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)];
  const failure = { code: body.code, text_key: body.text_key ?? shared, ...(body.text_args ? { text_args: body.text_args } : {}) };
  if (card.status === "unknown") return { ...card, failure, outcome: { owner: WORK_BRIEF_PLUGIN_ID, key: "work-brief.next.unknown-note" } };
  const outcome = isSharedRefusalTextKey(failure.text_key)
    ? { owner: PLATFORM_TEXT_OWNER, key: failure.text_key, ...(failure.text_args ? { args: textArgs(failure.text_args) } : {}) }
    : { owner: PLATFORM_TEXT_OWNER, key: shared };
  return { ...card, failure, outcome };
}

/** The card's saved explanation can include a date or a target. A refusal takes only plain arguments and names the step as written. */
function staleStepText(card: NextCard, invoked: boolean): ActionErrorText {
  const reason = card.outcome && "key" in card.outcome ? card.outcome.key : undefined;
  if (reason === "common.action-card.time-passed" || reason === "common.action-card.date-passed")
    return { key: "work-brief.error.step-expired", args: { step: card.title } };
  if (reason === "common.action-card.target-deleted") return { key: "work-brief.error.step-target-gone", args: { step: card.title } };
  if (reason === "common.action-card.unavailable" || (card.failure && !invoked)) return { key: "work-brief.next.unavailable-note" };
  return { key: "work-brief.next.stale-note" };
}

// A next step's run is in flight under its brief and option, through the SDK's one record of the runs in this process: a `running`
// mark with no run here is one whose call ended without a result (cancelled, revoked, the process stopped). Nothing more was written
// for it, and it reads as `unknown`, as an action card does (`actionCardStatus`).
const flight = (briefId: string, optionId: string) => JSON.stringify(["work-brief.next", briefId, optionId]);
/** The marks as they stand now: a `running` one that nothing is running any more is `unknown` (the stored row is not rewritten by a read). */
const settledMarks = (briefId: string, marks: readonly StoredNextMark[]): StoredNextMark[] =>
  marks.map(mark => mark.state === "running" && !actionCardRunInFlight(flight(briefId, mark.option_id)) ? { ...mark, state: "unknown" } : mark);

/**
 * The next steps of a brief: the person's click runs the prepared action once, as the person, through the directory (SDK action card);
 * 「暂不」 and 「交给助理」 are only marks on this brief. Work Brief records how the option was dealt with here, never the outcome's facts.
 */
export function createNextHandlers(ports: BriefPorts): ActionHandlerBinding[] {
  const { read, write } = ports;
  const option = (store: BriefStore, briefId: string, optionId: string) => {
    const brief = store.get(briefId), found = store.version(brief)?.next.find(entry => entry.option_id === optionId);
    if (!found) throw workBriefErrors.option_stale("Step missing from the current brief version", { key: "work-brief.error.step-removed" }, { brief_id: briefId, option_id: optionId });
    return found;
  };
  const refuseDealt = (optionId: string, state: NextMarkState) => state === "unknown"
    ? workBriefErrors.option_stale("Previous step outcome is unconfirmed", { key: "work-brief.next.unknown-note" }, { option_id: optionId, state })
    : workBriefErrors.option_stale("Step already claimed", { key: state === "running" ? "work-brief.next.state.running" : "work-brief.error.step-handled" }, { option_id: optionId, state });
  return [
    bindActionHandler(workBriefActions.runNext, async ({ brief_id, option_id }, caller) => {
      if (!isDirectBriefHuman(caller)) throw new ActionError("actions.forbidden", "Running a brief step requires a direct human caller", { text_key: "work-brief.error.step-person-only" });
      const directory = ports.directory(), key = flight(brief_id, option_id);
      if (actionCardRunInFlight(key)) throw refuseDealt(option_id, "running");
      return trackActionCardRun(key, async () => {
        // Read the current step and claim it in one write. A replacement draft may have removed it while the write waited.
        const { start, sources, prior } = await write(store => {
          const found = option(store, brief_id, option_id);
          if (found.act.kind === "unavailable") throw workBriefErrors.option_stale("Step was unavailable when the brief was saved", { key: "work-brief.next.unavailable-note" }, { option_id });
          if (found.act.kind !== "card") throw workBriefErrors.invalid("An assistant handoff has no runnable action", { key: "work-brief.error.step-handoff" }, { option_id });
          const now = store.marks(brief_id).find(entry => entry.option_id === option_id);
          if (now && now.state !== "later" && now.state !== "failed") throw refuseDealt(option_id, now.state === "running" ? "unknown" : now.state);
          const { failure: _previous, option_subject: _subject, source_owner: _source, target_owner: _target, ...start }: NonNullable<StoredNextMark["card"]> = now?.card ?? found.act.card;
          const sources = { option_subject: found.subject, source_owner: found.source_owner, target_owner: found.act.target_owner };
          store.mark(brief_id, { option_id, state: "running", card: { ...start, ...sources }, actor_id: caller.actor_id, at: ports.now() });
          return { start, sources, prior: now };
        });
        let card: NextCard, invoked = false, failure: unknown;
        try {
          const views = await directory.discover();
          // Recheck both readers independently of any page read. The SDK checks the target revision against this same reading.
          const reads = await readBriefSubjects(directory, views, [...cardSubjects(start), ...(sources.option_subject ? [sources.option_subject] : [])]);
          if (!originalSource(reads, sources.option_subject, sources.source_owner) || !originalSource(reads, start.target, sources.target_owner))
            throw workBriefErrors.option_stale("Step source is no longer readable", { key: "work-brief.next.unavailable-note" }, { option_id });
          card = await runActionCard(start, { revision: start.revision, values: {} }, { store: memoryCards(), now: () => new Date(ports.now()),
            authority: async () => ({ discover: async () => views, invoke: async (reference, input) => {
              invoked = true;
              try { return await directory.invoke(reference, input); }
              catch (error) { failure = error; throw error; }
            }, check: (view, input) => directory.check(actionReferenceOf(view), input) }),
            readSubject: async subject => {
              const read = reads.get(briefSubjectKey(subject));
              return read?.state === "ok" ? read.context : null;
            },
            refuse: reason => reason === "conflict" ? workBriefErrors.conflict("Prepared step changed", { key: "work-brief.error.step-changed" })
              : workBriefErrors.option_stale("Prepared step cannot run", { key: reason === "invalid" ? "work-brief.error.step-invalid" : "work-brief.next.unavailable-note" }, { option_id, reason }) });
          // The card runner settles the status. Replace diagnostics from the call or the directory before returning or saving the card.
          if (invoked && card.status !== "done") card = failedCard(card, failure);
          else if (card.status === "stale" && card.outcome && "literal" in card.outcome) {
            const availability = actionViewFor(views, card.reference)?.availability;
            if (availability && !availability.available) card = failedCard(card, actionErrorFromAvailability(availability));
          }
        } catch (error) {
          // Refused before anything ran: the option is free again (only while still active). Once invoked or aborted, write nothing more (C-09).
          const aborted = Boolean(caller.signal?.aborted || caller.execution_signal?.aborted);
          if (!invoked && !aborted) await write(store => store.mark(brief_id, prior ?? { option_id, state: null })).catch(() => undefined);
          throw error;
        }
        const mark: NextMark = { option_id, state: stateOf(card), actor_id: caller.actor_id, at: ports.now() };
        const result = { ...mark, card: { ...card, ...sources } };
        // `unknown` is a read-time state, not a stored one: keep the `running` claim until the person clears it after checking at the owner's.
        if (result.state !== "unknown") await write(store => store.mark(brief_id, result));
        if (card.status === "stale") throw workBriefErrors.option_stale("Prepared brief step is stale", staleStepText(card, invoked), { option_id });
        // Access can change while the owner handles the request. Only return the receipt the caller can still read.
        // A failed lookup after the write must not suggest running the action again.
        try {
          const visible = await briefViewReader(directory, [], [result]);
          return { brief_id, mark: visible.marks([result])[0]! };
        } catch (error) {
          if (!(error instanceof ActionError) || caller.signal?.aborted || caller.execution_signal?.aborted) throw error;
          return { brief_id, mark };
        }
      });
    }),
    bindActionHandler(workBriefActions.setNext, async ({ brief_id, option_id, state }, caller) => {
      if (!isDirectBriefHuman(caller)) throw new ActionError("actions.forbidden", "Marking a brief step requires a direct human caller", { text_key: "work-brief.error.step-person-only" });
      const prior = read(store => ({ version: store.version(store.get(brief_id)), marks: store.marks(brief_id) }));
      const visible = await briefViewReader(ports.directory(), [prior.version], prior.marks);
      return write(store => {
        const version = store.version(store.get(brief_id));
        const mark = settledMarks(brief_id, store.marks(brief_id)).find(entry => entry.option_id === option_id);
        const clearingUnknown = state === null && mark?.state === "unknown";
        if (!clearingUnknown && !version?.next.some(entry => entry.option_id === option_id)) throw workBriefErrors.option_stale("Step missing from the current brief version", { key: "work-brief.error.step-removed" }, { brief_id, option_id });
        if (state === "handed" && version && visible.body(version).next.find(entry => entry.option_id === option_id)?.source_unreadable)
          throw workBriefErrors.option_stale("Step source is no longer readable", { key: "work-brief.next.source-unreadable" }, { option_id });
        // An unconfirmed run can only be cleared, by the person, after they checked at the owner's: the option is then free again.
        if (mark && mark.state !== "later" && mark.state !== "handed" && !clearingUnknown)
          throw workBriefErrors.conflict("Cannot change the mark after a step has started", { key: "work-brief.error.step-locked" }, { option_id, state: mark.state });
        store.mark(brief_id, state === null ? { option_id, state } : { option_id, state, actor_id: caller.actor_id, at: ports.now() });
        return { brief_id, marks: visible.marks(settledMarks(brief_id, store.marks(brief_id))) };
      });
    }),
  ];
}

// Fixed-version pinning and published artifact representation.

/** An index refresh can finish after the owner is unmounted. Without a reader locale use its stable manifest name. */
export const briefDisplayTitle = (title: string) => title || tryUiText("work-brief.presentation.home-title") || WORK_BRIEF_NAME;

/** What a fixed version keeps: the words and what they stood on then. Everything is stored data; nothing is read again to show it. */
type FixedCite = { kind: string; title: string; revision: string } | { gap: "gone" | "unreadable" };
interface FixedPayload { title: string; version: number; edition_id: string; as_of: string; claims: Array<{ text: string; cites: FixedCite[]; supplied_by?: "owner" }>;
  sources: Array<{ name: string; names?: Readonly<Record<string, string>>; read: SourceRow["read"]; read_at?: string }>; attention: Array<{ kind: string; why: string }>; next: Array<{ text: string; why: string }> }

function payloadOf(title: string, version: BriefVersion, stored: readonly SourceRow[]): FixedPayload {
  const labels = new Map(stored.map(row => [row.plugin_id, row.names]));
  return { title, version: version.version, edition_id: version.edition_id, as_of: version.as_of,
    claims: version.claims.map(claim => ({ text: claim.text, cites: claim.cites.map((cite): FixedCite => cite.owner_plugin_id
      ? { kind: cite.subject.kind, title: cite.title, revision: cite.revision } : { gap: cite.gap === "gone" ? "gone" : "unreadable" }),
      ...(claim.supplied_by ? { supplied_by: claim.supplied_by } : {}) })),
    // A receiving project may not have the source plugin. Freeze its public names with the visible facts, independent of the caller's locale.
    sources: version.sources.map(row => {
      const name = "literal" in row.name ? row.name.literal : row.name.fallback ?? say.text(row.name);
      const names = labels.get(row.plugin_id);
      return { name, ...(names ? { names } : {}), read: row.read, ...(row.read_at ? { read_at: row.read_at } : {}) };
    }),
    attention: version.attention.map(item => ({ kind: item.subject.kind, why: item.why })), next: version.next.map(option => ({ text: option.text, why: option.why })) };
}

/** The fixed version as Markdown: sentences with their numbered bases, then what waited and what was proposed. Text only, no markup of its own. */
function markdownOf(payload: FixedPayload): string {
  const lines = [`# ${briefDisplayTitle(payload.title)}`, "", t.text("work-brief.fixed.heading", { time: dateArg(payload.as_of, "datetime"), version: numberArg(payload.version) }), ""];
  const notes: string[] = [];
  for (const claim of payload.claims) {
    const marks = claim.cites.map(cite => {
      const note = "gap" in cite
        ? cite.gap === "gone" ? t.text("work-brief.cite.gone") : t.text("work-brief.cite.unreadable")
        : t.text("work-brief.fixed.citation", { title: cite.title, revision: cite.revision });
      notes.push(`${notes.length + 1}. ${note}`);
      return `[${notes.length}]`;
    }).join("");
    const status = claim.supplied_by === "owner" ? t.text("work-brief.claim.owner") : !marks ? t.text("work-brief.claim.no-basis") : "";
    lines.push(`- ${claim.text}${marks ? " " + marks : ""}${status ? " · " + status : ""}`);
  }
  if (payload.attention.length) lines.push("", ...payload.attention.map(item => `- ! ${item.why}`));
  if (payload.next.length) lines.push("", ...payload.next.map(option => `- → ${option.text}: ${option.why}`));
  const locale = activeUiLocale();
  if (payload.sources.length) lines.push("", ...payload.sources.map(row => {
    const name = (locale ? row.names?.[locale] : undefined) ?? row.name;
    const source = { name, status: t.text(READ_WORD[row.read]) };
    const line = row.read_at ? t.text("work-brief.fixed.source-read", { ...source, time: dateArg(row.read_at, "datetime") })
      : t.text("work-brief.fixed.source", source);
    return `- ${line}`;
  }));
  if (notes.length) lines.push("", ...notes);
  return lines.join("\n") + "\n";
}

export const briefPublication = definePublishedKind<FixedPayload>({
  kind: BRIEF_KIND, artifact_type_id: BRIEF_ARTIFACT_TYPE_ID, title: "简报", title_text: { key: "work-brief.artifacts.type-title" },
  read: WORK_BRIEF_READ, write: ["work-brief:write"],
});

/** Both the version menu and publication pin the requested immutable edition. Its marks come from fixedVersions. */
export function createFixHandlers(ports: BriefPorts, versions: Pick<PluginFixedVersionsClient, "fix" | "readJson" | "matchesJson">) {
  // An untitled home brief stays untitled in the portable JSON. Locale changes must not produce a new pin.
  const fixed: typeof versions = {
    readJson: (id, type) => versions.readJson(id, type),
    matchesJson: (id, type, value) => versions.matchesJson(id, type, value),
    fix: input => {
      const data = "json" in input.content ? input.content.json : null;
      return versions.fix(isRecord(data) && data.title === "" ? { ...input, title: briefDisplayTitle(data.title) } : input);
    },
  };
  const read = async (id: string, version?: number) => {
    const { brief, stored } = ports.read(store => {
      const found = store.get(id), entry = store.version(found, version);
      if (!entry) throw workBriefErrors.not_found("Brief version not found", { key: "work-brief.error.version-not-found" }, { brief_id: id, version });
      return { brief: found, stored: entry };
    });
    const shown = (await briefReader(ports.directory(), stored))(stored);
    return { brief, shown, json: payloadOf(brief.title, shown, stored.sources) };
  };
  return [
    bindActionHandler(workBriefActions.fix, async ({ brief_id, version }, caller) => {
      if (!isDirectBriefHuman(caller)) throw new ActionError("actions.forbidden", "Pinning a brief version requires a direct human caller", { text_key: "work-brief.error.pin-person-only" });
      const { brief, shown, json } = await read(brief_id, version);
      const { artifact_type_id, schema_version } = briefPublication.produces;
      // The same edition can now show fewer sources. Let the platform compare what this caller can see.
      const kept = await fixed.fix({ artifact_type_id, schema_version, object_kind: BRIEF_KIND, object_id: brief_id,
        source_revision: json.edition_id, title: json.title, content: { json } });
      if (kept.created) ports.invalidate(brief, "pin");
      const pin = briefFixed(kept.version);
      return { brief: { ...brief, fixed: { ...brief.fixed, [shown.version]: pin } }, version: { ...shown, fixed: pin }, artifact: { version_uuid: pin.version_uuid } };
    }),
    ...briefPublication.bind(fixed, {
      snapshot: id => read(id).then(({ json }) => json),
      sourceRevision: value => value.edition_id,
      preview: value => ({ media_type: "text/markdown", text: markdownOf(value) }),
      async save(value, _caller, copyId) {
        const saved = await ports.write(store => {
          const prior = store.find(copyId);
          if (prior) return { brief: prior, created: false };
          const at = ports.now();
          const topic = store.create({ brief_id: copyId, scope: "topic", title: briefDisplayTitle(value.title) }, at);
          const brief = store.append(topic, topic.revision, {
            sources: [], attention: [],
            claims: [...value.claims.map(claim => claim.text), ...value.attention.map(item => item.why)]
              .map(text => ({ claim_id: ports.newId("claim"), text, cites: [], no_basis: true })),
            next: value.next.map(step => ({ text: step.text, why: step.why, option_id: ports.newId("option"), act: { kind: "unavailable" } })),
          }, { kind: "person" }, at);
          return { brief, created: true };
        });
        if (saved.created) ports.invalidate(saved.brief, "version");
        return { surface: WORK_BRIEF_PLUGIN_ID, id: saved.brief.brief_id, title: saved.brief.title };
      },
    }),
  ];
}
