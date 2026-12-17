import { createHash } from "node:crypto";
import { ActionError, bindActionHandler, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { canonicalJsonText, compareCodeUnits, draftActionCard, type ActionCard } from "@molis-ai/molis-work-plugin-sdk";
import { workBriefActions, type BriefSaved, type BriefView } from "./actions.js";
import { workBriefErrors } from "./error.js";
import { compareBriefBodies, briefSubjectKey, sourceTurn, type AttentionItem, type BriefBody, type BriefRecord, type BriefVersion, type Cite, type Claim, type NextMark, type NextOption,
  type ProducedBy, type ProposalConflict, type SourceRow } from "./model.js";
import { settledMarks } from "./next.js";
import { overviewReaders, readBriefSources, readBriefSubjects, type BriefDirectory, type SubjectRead } from "./reading.js";
import type { BriefStore } from "./store.js";

/** What the brief actions need of the project half's start: its store, one transaction per write, the caller's directory, the clock. */
export interface BriefPorts {
  read<T>(run: (store: BriefStore) => T): T;
  write<T>(caller: ActionExecutionContext, run: (store: BriefStore) => T): Promise<T>;
  /** The directory as the running action's caller; absent when the installation does not hold `actions:delegate`. */
  directory(): BriefDirectory;
  invalidate(brief: BriefRecord, change: "version" | "proposal" | "pin"): void;
  now(): string;
  newId(prefix: string): string;
}

const EMPTY: BriefBody = { sources: [], claims: [], attention: [], next: [] };
const digest = (value: unknown) => createHash("sha256").update(canonicalJsonText(value, "null")).digest("hex");

/** Whether this call is the person acting directly (never a scene binding, plugin delegation, or non-human principal). */
export function isDirectBriefHuman(caller: ActionExecutionContext): boolean {
  return caller.audience === "user" && isDirectHuman(caller);
}

/**
 * Who made a version: the person for their own call, the assistant for an agent's, the task when the caller names the one it runs
 * for. The task is the caller's word: it is kept only when the caller can read that object now (`readable`).
 */
function producedBy(caller: ActionExecutionContext, task: ActionSubject | undefined, readable: boolean): ProducedBy {
  const person = isDirectBriefHuman(caller);
  if (task && readable && !person) return { kind: "task", subject: { kind: task.kind, id: task.id } };
  return person ? { kind: "person" } : { kind: "assistant" };
}

function withTurns(sources: readonly SourceRow[], attention: readonly AttentionItem[], before: readonly SourceRow[]): SourceRow[] {
  const was = new Map(before.map(row => [row.plugin_id, row]));
  return sources.map(row => ({ ...row, turn: sourceTurn(row, attention, was.get(row.plugin_id)) }));
}

const frozen = (subject: ActionSubject, read: Extract<SubjectRead, { state: "ok" }>, at: string): Cite =>
  ({ subject: { kind: subject.kind, id: subject.id }, owner_plugin_id: read.owner_plugin_id, revision: read.context.revision, title: read.context.title, read_at: at });

type Draft = (typeof workBriefActions.save extends ActionDefinition<infer Input, unknown> ? Input : never)["draft"];

/** Something of the draft that cannot be used as given: the step is kept and marked, the brief is saved (decision 70, no refusing a draft). */
class Unavailable extends Error {}

/**
 * Every cite, attention object and action of the draft, read as the caller. Nothing refuses the save (WBR-03): a sentence with no basis
 * is marked `no_basis`, a basis that cannot be read keeps its gap (`gone` or `unreadable`), an action that is not available is an
 * `unavailable` step. Each mark is stored with the version and shown where the sentence or the step is.
 */
async function checkedDraft(draft: Draft, current: BriefVersion | null, views: readonly ActionView[], ports: BriefPorts, at: string): Promise<Omit<BriefBody, "sources">> {
  const directory = ports.directory();
  for (const [index, claim] of draft.claims.entries()) {
    if (claim.supplied_by === "owner" && claim.cites?.length) throw workBriefErrors.invalid("An owner-supplied claim cannot have citations", { key: "work-brief.error.owner-citations" }, { claim: index });
  }
  const subjects = [...draft.claims.flatMap(claim => claim.cites ?? []), ...(draft.attention ?? []).map(item => item.subject)];
  const reads = await readBriefSubjects(directory, views, subjects);
  const cited = (subject: ActionSubject): Cite => {
    const found = reads.get(briefSubjectKey(subject));
    return found?.state === "ok" ? frozen(subject, found, at)
      : { subject: { kind: subject.kind, id: subject.id }, owner_plugin_id: "", revision: "", title: "", read_at: at, gap: found?.state ?? "unreadable" };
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
    return { item_id: ports.newId("a"), subject: { kind: item.subject.kind, id: item.subject.id }, owner_plugin_id: found?.state === "ok" ? found.owner_plugin_id : "",
      why: item.why, ...(item.blocked ? { blocked: true as const } : {}) };
  });
  const next: NextOption[] = [];
  for (const option of draft.next ?? []) {
    const base = { option_id: ports.newId("o"), text: option.text, why: option.why, ...(option.subject ? { subject: { kind: option.subject.kind, id: option.subject.id } } : {}) };
    if (option.act.kind === "assistant") { next.push({ ...base, act: { kind: "assistant" } }); continue; }
    const offer = option.act;
    try {
      const card = await draftActionCard(base.option_id, { title: option.text, summary: option.why, reference: offer.reference, input: offer.input }, views, {
        now: () => new Date(at), refuse: () => new Unavailable(),
        check: async (view, input) => {
          try { await directory.check({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, input); }
          catch (error) { throw error instanceof ActionError ? new Unavailable() : error; }
        },
        readSubject: async subject => { const found = (await readBriefSubjects(directory, views, [subject])).get(briefSubjectKey(subject)); return found?.state === "ok" ? found.context : found?.state === "gone" ? "missing" : null; },
      });
      next.push({ ...base, act: { kind: "card", card } });
    } catch (error) {
      if (!(error instanceof Unavailable)) throw error;
      next.push({ ...base, act: { kind: "unavailable" } });
    }
  }
  return { claims, attention, next };
}

/** Where a draft and the person's own changes disagree, sentence by sentence; an edit the draft already agrees with is not a conflict. */
function conflictsOf(store: BriefStore, briefId: string, claims: readonly Claim[]): { conflicts: ProposalConflict[]; agreed: string[] } {
  const drafted = new Map(claims.map(claim => [claim.claim_id, claim.text]));
  const conflicts: ProposalConflict[] = [], agreed: string[] = [];
  for (const edit of store.edits(briefId)) {
    const theirs = drafted.get(edit.claim_id) ?? null;
    if (theirs === edit.text) agreed.push(edit.claim_id); else conflicts.push({ claim_id: edit.claim_id, mine: edit.text, theirs });
  }
  return { conflicts, agreed };
}

function cardSubjects(card: ActionCard | undefined): ActionSubject[] {
  return card?.target ? [{ kind: card.target.kind, id: card.target.id }] : [];
}

function cardVisible(card: ActionCard, optionSubject: ActionSubject | undefined, views: readonly ActionView[], readable: (subject: ActionSubject) => boolean): boolean {
  if (optionSubject && !readable(optionSubject)) return false;
  if (card.target && !readable(card.target)) return false;
  return views.some(view => view.capability_id === card.reference.capability_id
    && view.provider.provider_id === card.reference.provider_id
    && view.availability.available);
}

/** What this caller may see of a stored version now: a source it cannot read keeps only its name, an object it cannot read only a gap. */
function shownTo<T extends BriefBody>(version: T, views: readonly ActionView[], reads: Map<string, SubjectRead>): T {
  const offered = overviewReaders(views);
  const readable = (subject: ActionSubject) => reads.get(briefSubjectKey(subject))?.state === "ok";
  // The gap keeps its kind (gone from the owner, or unreadable here); only the title and the frozen words are withheld.
  const gap = (subject: ActionSubject): "gone" | "unreadable" => reads.get(briefSubjectKey(subject))?.state === "gone" ? "gone" : "unreadable";
  return { ...version,
    sources: version.sources.map(row => offered.get(row.plugin_id)?.some(view => view.availability.available)
      ? { ...row, subjects: row.subjects.filter(readable) } : { plugin_id: row.plugin_id, name: row.name, read: "unauthorized", subjects: [], turn: "idle" }),
    claims: version.claims.map(claim => ({ ...claim, cites: claim.cites.map(cite => readable(cite.subject) ? cite
      : { subject: cite.subject, owner_plugin_id: "", revision: "", title: "", read_at: cite.read_at, gap: gap(cite.subject) }) })),
    attention: version.attention.filter(item => readable(item.subject)),
    next: version.next.map(option => {
      const subject = option.subject && !readable(option.subject) ? undefined : option.subject;
      const act = option.act.kind === "card" && !cardVisible(option.act.card, option.subject, views, readable)
        ? { kind: "unavailable" as const }
        : option.act;
      return subject === option.subject && act === option.act ? option : { ...option, subject, act };
    }) };
}

/** Strip action card payloads from marks targeting objects or providers this caller may not read. */
function shownMarks(marks: readonly NextMark[], options: readonly NextOption[] | undefined, views: readonly ActionView[], reads: Map<string, SubjectRead>): NextMark[] {
  const readable = (subject: ActionSubject) => reads.get(briefSubjectKey(subject))?.state === "ok";
  const optionById = new Map((options ?? []).map(option => [option.option_id, option]));
  return marks.map(mark => {
    if (!mark.card) return mark;
    if (cardVisible(mark.card, optionById.get(mark.option_id)?.subject, views, readable)) return mark;
    const { card: _hidden, ...rest } = mark;
    return rest;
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
const subjectsOf = (version: BriefBody, marks: readonly NextMark[] = []) => [
  ...version.sources.flatMap(row => row.subjects),
  ...version.claims.flatMap(claim => claim.cites.map(cite => cite.subject)),
  ...version.attention.map(item => item.subject),
  ...version.next.flatMap(option => [...(option.subject ? [option.subject] : []), ...(option.act.kind === "card" ? cardSubjects(option.act.card) : [])]),
  ...marks.flatMap(mark => cardSubjects(mark.card)),
];

async function briefViewReader(directory: BriefDirectory, bodies: readonly (BriefBody | null | undefined)[], marks: readonly NextMark[] = []) {
  const views = await directory.discover();
  const subjects = [...bodies.flatMap(body => body ? subjectsOf(body) : []), ...marks.flatMap(mark => cardSubjects(mark.card))];
  const reads = await readBriefSubjects(directory, views, subjects);
  return {
    body: <T extends BriefBody>(body: T) => shownTo(body, views, reads),
    marks: (items: readonly NextMark[], options?: readonly NextOption[]) => shownMarks(items, options, views, reads),
  };
}

/** Read and pin through the same current permissions, checking each distinct subject just once per call. */
export async function briefReader(directory: BriefDirectory, ...bodies: (BriefBody | null | undefined)[]) {
  return (await briefViewReader(directory, bodies)).body;
}

export function createBriefHandlers(ports: BriefPorts): ActionHandlerBinding[] {
  const { read, write } = ports;
  const saved = (store: BriefStore, brief: BriefRecord): BriefSaved => ({ brief, version: store.version(brief), proposal: store.proposal(brief.brief_id) });
  const target = (store: BriefStore, briefId: string | undefined) => briefId ? store.get(briefId) : store.home();
  const writeBrief = async (caller: ActionExecutionContext, update: (store: BriefStore) => { result: BriefSaved; change?: "version" | "proposal" }) => {
    const { result, change } = await write(caller, update);
    if (change) ports.invalidate(result.brief, change);
    return result;
  };

  return [
    bindActionHandler(workBriefActions.list, input => read(store => store.list(input))),
    bindActionHandler(workBriefActions.versions, ({ brief_id, ...page }) => read(store => {
      const brief = target(store, brief_id);
      return brief ? store.versions(brief, page) : { items: [], next_cursor: null };
    })),

    bindActionHandler(workBriefActions.get, async ({ brief_id, version, compare_with }): Promise<BriefView> => {
      const stored = read(store => {
        const brief = target(store, brief_id);
        if (!brief) return null;
        const shown = store.version(brief, version ?? brief.current_version), compared = compare_with ? store.version(brief, compare_with) : null;
        if (version && !shown || compare_with && !compared) throw workBriefErrors.not_found("Brief version not found", { key: "work-brief.error.version-not-found" }, { brief_id: brief.brief_id, version: shown ? compare_with : version });
        return { brief, shown, compared, proposal: store.proposal(brief.brief_id), edits: store.edits(brief.brief_id), marks: settledMarks(brief.brief_id, store.marks(brief.brief_id)) };
      });
      if (!stored) return { brief: null, version: null, proposal: null, edits: [], marks: [] };
      const { brief, shown, compared, proposal, edits, marks } = stored;
      const visibleToCaller = await briefViewReader(ports.directory(), [shown, compared, proposal?.body], marks);
      const visible = shown && visibleToCaller.body(shown), before = compared && visibleToCaller.body(compared);
      return { brief, version: visible, edits, marks: visibleToCaller.marks(marks, shown?.next),
        proposal: proposal && { ...proposal, body: visibleToCaller.body(proposal.body) },
        ...(before && visible ? { compared: before, changes: compareBriefBodies(before, visible) } : {}) };
    }),

    bindActionHandler(workBriefActions.save, async (input, caller) => {
      const hash = digest(input), at = ports.now();
      const before = read(store => {
        const answered = store.answered<BriefSaved>(caller.actor_id, input.request_id, hash);
        if (answered) return { answered };
        const brief = input.new_topic ? null : target(store, input.brief_id);
        if (input.new_topic && (input.brief_id || !input.title)) throw workBriefErrors.invalid("A new topic needs a title and no brief_id", { key: "work-brief.error.new-topic" });
        return { brief, current: brief && store.version(brief) };
      });
      if ("answered" in before) return before.answered!;
      const directory = ports.directory(), views = await directory.discover();
      const drafted = await checkedDraft(input.draft, before.current, views, ports, at);
      const sources = withTurns(await readBriefSources(directory, views, before.current?.sources ?? [], at, caller.execution_signal ?? caller.signal!), drafted.attention, before.current?.sources ?? []);
      const named = input.task ? (await readBriefSubjects(directory, views, [input.task])).get(briefSubjectKey(input.task))?.state === "ok" : false;
      const body: BriefBody = { sources, ...drafted }, made = producedBy(caller, input.task, named);
      return writeBrief(caller, store => {
        const again = store.answered<BriefSaved>(caller.actor_id, input.request_id, hash);
        if (again) return { result: again };
        // The draft lands on the brief as it is now: a sentence the person changed meanwhile is measured here, in the write, so it goes to a
        // proposal instead of being laid over (WBR-05); every other version stays in the list.
        const existing = input.new_topic ? null : target(store, input.brief_id);
        let brief = existing ?? store.create({ brief_id: ports.newId("brief"), scope: input.new_topic ? "topic" : "home", title: input.new_topic ? input.title! : input.title ?? "" }, at);
        const { conflicts, agreed } = conflictsOf(store, brief.brief_id, body.claims);
        // A proposal that still waits does not hold this draft back: the newer draft supersedes it. One that disagrees with the person takes
        // the one proposal place; one that does not is saved as a new version, and the older proposal goes, since adopting it later would
        // lay the older draft over the newer one (WBR-05).
        if (existing && store.proposal(existing.brief_id)) store.dropProposal(existing.brief_id);
        if (conflicts.length) {
          store.putProposal(brief.brief_id, { proposal_id: ports.newId("proposal"), base_version: brief.current_version, created_at: at, produced_by: made, body, conflicts });
        } else {
          brief = store.append(brief, brief.revision, body, made, at, existing && input.title ? input.title : undefined);
          store.clearEdits(brief.brief_id, agreed);
        }
        const result = saved(store, brief);
        store.answer(caller.actor_id, input.request_id, hash, result, at);
        return { result, change: conflicts.length ? "proposal" : "version" };
      });
    }),

    bindActionHandler(workBriefActions.refresh, async ({ brief_id, task }, caller) => {
      const at = ports.now(), person = isDirectBriefHuman(caller);
      const before = read(store => { const brief = target(store, brief_id); return { brief, current: brief && store.version(brief) }; });
      const directory = ports.directory(), views = await directory.discover(), current = before.current;
      const reads = await readBriefSubjects(directory, views, [...current ? subjectsOf(current) : [], ...task ? [task] : []]);
      // What this caller gets back is what it may see (contract-design §5), whatever is stored.
      const shown = async (version: BriefVersion) => shownTo(version, views, version === current ? reads : await readBriefSubjects(directory, views, subjectsOf(version)));
      // What each sentence stands on, as it is now: a changed object is frozen anew, one gone or unreadable keeps its last words with the gap named.
      const asked = new Set(current ? subjectsOf(current).map(briefSubjectKey) : []);
      const restated = (claim: Claim): Claim => ({ ...claim, cites: claim.cites.map((cite): Cite => {
        const key = briefSubjectKey(cite.subject), now = reads.get(key);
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
      const made = producedBy(caller, task, task ? reads.get(briefSubjectKey(task))?.state === "ok" : false);
      const stored = await write(caller, store => {
        const existing = target(store, brief_id), latest = existing && store.version(existing), body = bodyOf(latest);
        if (existing && latest && !compareBriefBodies(latest, body).length) return { brief: existing, version: latest, changed: false };
        const brief = store.append(existing ?? store.create({ brief_id: ports.newId("brief"), scope: "home", title: "" }, at), existing?.revision ?? 1, body, made, at);
        return { brief, version: store.version(brief)!, changed: true };
      });
      if (stored.changed) ports.invalidate(stored.brief, "version");
      const version = await shown(stored.version);
      const changes = stored.changed ? compareBriefBodies(current && await shown(current), version) : [];
      return { brief: stored.brief, version, changed: stored.changed, changes };
    }),

    bindActionHandler(workBriefActions.edit, ({ brief_id, claim_id, text }, caller) => {
      if (!isDirectBriefHuman(caller)) throw new ActionError("actions.forbidden", "Editing a brief requires a direct human caller", { text_key: "work-brief.error.edit-person-only" });
      return writeBrief(caller, store => {
      const brief = store.get(brief_id), at = ports.now();
      // The change lands on the current version: a sentence a refresh or a draft took out meanwhile comes back as the person's own words.
      const current = store.version(brief) ?? { ...EMPTY };
      const existing = claim_id ? current.claims.find(claim => claim.claim_id === claim_id) : undefined;
      if (!claim_id && text === null) throw workBriefErrors.invalid("A new claim needs text", { key: "work-brief.claim.empty" });
      if (claim_id && !existing && text === null) return { result: saved(store, brief) };
      const id = claim_id ?? ports.newId("c");
      const claims = !existing ? [...current.claims, { claim_id: id, text: text!, cites: [], supplied_by: "owner" as const, edited: true as const }]
        : text === null ? current.claims.filter(claim => claim.claim_id !== id) : current.claims.map(claim => claim.claim_id === id ? { ...claim, text, edited: true as const } : claim);
      const next = store.append(brief, brief.revision, { sources: current.sources, attention: current.attention, next: current.next, claims }, { kind: "person" }, at);
      store.recordEdit(brief_id, { edit_id: ports.newId("edit"), claim_id: id, text, base_version: next.current_version, actor_id: caller.actor_id, at });
      // A proposal that waits is measured against the person's changes as they are now, so this one is neither lost nor an old wording (WBR-05).
      const waiting = store.proposal(brief_id);
      if (waiting) { store.dropProposal(brief_id); store.putProposal(brief_id, { ...waiting, conflicts: conflictsOf(store, brief_id, waiting.body.claims).conflicts }); }
      return { result: saved(store, next), change: "version" };
    }); }),

    bindActionHandler(workBriefActions.resolve, ({ brief_id, proposal_id, discard, choices }, caller) => {
      if (!isDirectBriefHuman(caller)) throw new ActionError("actions.forbidden", "Resolving a brief proposal requires a direct human caller", { text_key: "work-brief.error.proposal-person-only" });
      return writeBrief(caller, store => {
      const brief = store.get(brief_id), proposal = store.proposal(brief_id), at = ports.now();
      if (!proposal || proposal.proposal_id !== proposal_id) throw workBriefErrors.not_found("Brief proposal not found", { key: "work-brief.error.proposal-not-found" }, { proposal_id });
      // Every change of the person since the draft is in `conflicts` (an edit re-measures the proposal); one that is not would be lost, so it is refused.
      const open = conflictsOf(store, brief_id, proposal.body.claims);
      if (JSON.stringify(open.conflicts) !== JSON.stringify(proposal.conflicts)) throw workBriefErrors.conflict("Brief edits changed since the proposal was prepared", { key: "work-brief.error.changed" }, { brief_id });
      if (discard) {
        store.dropProposal(brief_id);
        return { result: saved(store, brief), change: "proposal" };
      }
      const taken = new Map((choices ?? []).map(choice => [choice.claim_id, choice.take]));
      if (taken.size !== proposal.conflicts.length || proposal.conflicts.some(conflict => !taken.has(conflict.claim_id)))
        throw workBriefErrors.invalid("Choices must cover exactly the proposal conflicts", { key: "work-brief.proposal.pick-all" }, { conflicts: proposal.conflicts.map(conflict => conflict.claim_id) });
      const current = store.version(brief) ?? { ...EMPTY };
      let claims = proposal.body.claims;
      for (const conflict of proposal.conflicts) {
        if (taken.get(conflict.claim_id) === "theirs") continue;
        const mine = current.claims.find(claim => claim.claim_id === conflict.claim_id);
        if (conflict.mine === null) claims = claims.filter(claim => claim.claim_id !== conflict.claim_id);
        else if (claims.some(claim => claim.claim_id === conflict.claim_id)) claims = claims.map(claim => claim.claim_id === conflict.claim_id ? { ...(mine ?? { claim_id: conflict.claim_id, cites: [], supplied_by: "owner" as const }), text: conflict.mine!, edited: true as const } : claim);
        else claims = [...claims, { ...(mine ?? { claim_id: conflict.claim_id, cites: [], supplied_by: "owner" as const }), text: conflict.mine, edited: true as const }];
      }
      store.dropProposal(brief_id);
      // The sources are the newest read, not the proposal's: a refresh may have run while it waited.
      const next = store.append(brief, brief.revision, { ...proposal.body, sources: withTurns(current.sources, proposal.body.attention, []), claims }, proposal.produced_by, at);
      store.clearEdits(brief_id, [...open.agreed, ...proposal.conflicts.filter(conflict => taken.get(conflict.claim_id) === "theirs").map(conflict => conflict.claim_id)]);
      return { result: saved(store, next), change: "version" };
    }); }),
  ];
}
