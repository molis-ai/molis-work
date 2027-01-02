import { actionReferenceOf, resolveActionSubject, readPages } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import {
  ActionError,
  isSearchEntriesSource,
  isSubjectReader,
  retainActionAuthority,
  type ActionCallContext,
  type ActionReference,
  type ActionSubject,
  type ActionSubjectContext,
  type ActionView,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { projectDirectoryActions, projectDirectoryErrors, type ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { isSkippedFolder } from "@molis-ai/molis-work-contracts/services/materials";
import {
  KNOWLEDGE_CATALOG_RELATED,
  KNOWLEDGE_CATALOG_WHOLE_PIECES,
  KNOWLEDGE_PROVIDER_ID,
  KNOWLEDGE_READ_DEFAULT_CHARS,
  KNOWLEDGE_STANDING_WAIT_MS,
  knowledgeActions,
  knowledgeCatalogWhole,
  knowledgeStandingAction,
  type KnowledgeCard,
  type KnowledgeCardRecord,
  type KnowledgeCardStorePort,
  type KnowledgeGlobRequest,
  type KnowledgeGlobResponse,
  type KnowledgeGrepRequest,
  type KnowledgeGrepResponse,
  type KnowledgeListEntry,
  type KnowledgeListRequest,
  type KnowledgeListResponse,
  type KnowledgeTally,
  type PreparedKnowledgeCatalog,
  type KnowledgeLocatedSection,
  type KnowledgeLocateRequest,
  type KnowledgeLocateResponse,
  type KnowledgeMatchLayer,
  type KnowledgeOutline,
  type KnowledgeOutlineRequest,
  type KnowledgePieceName,
  type KnowledgeReadRequest,
  type KnowledgeReadResponse,
  type KnowledgeSearchRequest,
  type KnowledgeSearchResponse,
  type KnowledgeStanding,
  type KnowledgeStandingResponse,
} from "@molis-ai/molis-work-contracts/services/knowledge";
import { searchSourceKey, type SearchQueryRequest, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import {
  parseWorkspaceFileSubjectId,
  resolveWorkspaceFileSubject,
  workspaceFileSubjectId,
  workspaceReadActions,
  WORKSPACE_FILE_SUBJECT_KIND,
  type WorkspaceFileResult,
} from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { assertGivenToAi, excludedFromAi, type GoesWithout } from "./ai-reading.js";
import {
  apartFromPerson,
  failureReason,
  isAbortError,
  isAlone,
  isApart,
  knowledgeErrors,
  knowledgeReader,
  knowledgeRef,
  namedSubject,
  namedSubjects,
  reasonOf,
  requireProject,
  RoundBudget,
  roundOf,
  sameSubject,
  subjectKey,
  throwIfAborted,
  uniqueSubjects,
  type KnowledgeAccess,
} from "./context.js";
import { pathPattern } from "./glob.js";
import { knowledgeCardSource, type KnowledgeSource, type KnowledgeSourceState } from "./organize.js";
import { afterLines, grepLines, lineAt, lineStarts, outlineOf, rangeOf, RELATED_POOL, relatedCards, relatedFirst } from "./text.js";

export { knowledgeErrors, knowledgeReader, knowledgeRef, namedSubject, namedSubjects, RoundBudget, type KnowledgeAccess } from "./context.js";
export { aiReadingAuthority, isKept, isOrPart, type GoesWithout } from "./ai-reading.js";
export { grepLines, lineAt, lineStarts, outlineOf, rangeOf, PLAIN_SECTION_CHARS } from "./text.js";
export { KnowledgeCards, KnowledgeOrganizer, knowledgeCatalog, knowledgeCutPieces, ORGANIZE_TEXT_CHARS, OUTLINE_MIN_CHARS, cardFor, cardOrganized, cardSeen, draftInput,
  type KnowledgeCatalogSnapshot, type KnowledgeDraft, type KnowledgeDraftInput, type KnowledgeOrganizerOptions, type KnowledgePiece, type KnowledgeWriter, type KnowledgeSource, type KnowledgeSourceState, contentRevision, knowledgeCardSource } from "./organize.js";
export { pathPattern, nameMatches, type PathPattern } from "./glob.js";
export { excludedKnowledgeCards, KNOWLEDGE_HOME_TABLES, openKnowledgeCards, type ExcludedKnowledgeCard } from "./cards-store.js";

export interface KnowledgeServiceOptions {
  /** Current owner state of this bounded selection, checked with the original caller; no status is cached as authority. */
  sourceState?(access: KnowledgeAccess, subject: ActionSubject, source?: KnowledgeSource, views?: readonly ActionView[]): Promise<KnowledgeSourceState>;
  /** Narrow directory lookup for knowledge source/reader/state actions; defaults to `access.client.discover(knowledgeReader(access))`. */
  discoverViews?(access: KnowledgeAccess): Promise<readonly ActionView[]>;
  /** The system search, asked with the same access; it answers only from sources the caller may read. */
  search(access: KnowledgeAccess, input: SearchQueryRequest): Promise<SearchQueryResponse>;
  /** The cards organizing wrote and the person edited (spec §5), and the receipts of what was read. */
  cards: KnowledgeCardStorePort;
  /** Pieces whose text the search index holds only the start of: whole-project grep reads them too (PMAT-32). */
  cut?(projectId: string): readonly ActionSubject[];
  /** The project's indexed pieces that hold some of the words of a question, best first (§6.4); those `only` refuses take no place in `limit`. */
  related?(projectId: string, query: string, limit: number, options: { only(subject: ActionSubject): boolean; snippets?: boolean }): ReadonlyArray<ActionSubject & { snippet?: string }>;
  /** Whether a fixed version tells of something the caller goes without: no card of it is shown, nor counted. */
  goesWithout?: GoesWithout;
  budget?: RoundBudget;
  clock?: () => Date;
}

const DEFAULT_CARDS = 10;
/** How many hits a search asks for at once to fill the places of pieces kept from AI. */
const REFILL_HITS = 100;
const HINT_CHARS = 160;
const DEFAULT_GREP_LIMIT = 30;
const DEFAULT_LIST = 30;
const GREP_BATCH_SIZE = 20;
const STANDING_AT_ONCE = 8;
const UNKNOWN_SUBJECT_CODES = new Set(["actions.subject_unavailable", "actions.input_invalid", "actions.subject_mismatch"]);
const projectOf = (access: KnowledgeAccess) => requireProject(access.caller, "Knowledge read requires a project");

const cardBase = (card: KnowledgeCardRecord) => ({
  subject: card.subject, ref: knowledgeRef(card.subject), revision: card.revision, title: card.title,
  plugin_id: card.plugin_id, plugin_title: card.plugin_title, updated_at: card.updated_at,
  brief: card.brief || null, keywords: card.keywords, open: card.open,
});
/** A card search found only by the card's own words, or only by some of the words: what organizing wrote stands in for the hit. */
const cardHit = (card: KnowledgeCardRecord, matched: KnowledgeMatchLayer): KnowledgeCard => ({ ...cardBase(card), matched, hint: cutHead(card.brief, HINT_CHARS) });
/** A card as `list` shows it: no text, and section notes only when organized from this revision. */
const entryOf = (card: KnowledgeCardRecord): KnowledgeListEntry => ({ ...cardBase(card), sections: card.organized_revision === card.revision ? card.outline.length : 0 });
const matchesFilter = (card: KnowledgeCardRecord, filter: { kinds?: readonly string[]; plugins?: readonly string[] }): boolean =>
  (!filter.kinds?.length || filter.kinds.includes(card.subject.kind)) && (!filter.plugins?.length || filter.plugins.includes(card.plugin_id));

/**
 * Whether a caller may be shown a card, by the rule system search applies to its index: the source that lists the piece is in the
 * caller's directory now, and when the card was written from the piece's text, the caller can read that kind from its owner.
 */
function visibility(views: readonly ActionView[], projectId: string | null): (card: KnowledgeCardRecord) => boolean {
  const listed = new Map<string, Set<string>>(), readable = new Map<string, Set<string>>();
  for (const view of views) {
    if (!view.availability.available) continue;
    if (isSearchEntriesSource(view.action) && view.action.search_source?.kinds.length) {
      const project_id = view.provider.project_id ?? (view.action.scope === "project" ? projectId : null);
      listed.set(searchSourceKey({ project_id, provider_id: view.provider.provider_id, capability_id: view.capability_id }),
        new Set(view.action.search_source.kinds.map(entry => entry.kind)));
    }
    if (isSubjectReader(view.action)) {
      const kinds = readable.get(view.provider.provider_id) ?? new Set<string>();
      for (const kind of view.action.subject_kinds) kinds.add(kind);
      readable.set(view.provider.provider_id, kinds);
    }
  }
  return card => !!listed.get(card.source_key)?.has(card.subject.kind) && (card.content_policy === "summary" || !!readable.get(card.provider_id)?.has(card.subject.kind));
}

function knowledgeTally(cards: readonly KnowledgeCardRecord[]): KnowledgeTally {
  const counts = new Map<string, number>();
  for (const { plugin_title } of cards) counts.set(plugin_title, (counts.get(plugin_title) ?? 0) + 1);
  return { total: cards.length, sources: [...counts].map(([plugin_title, count]) => ({ plugin_title, count })) };
}

/**
 * Project knowledge (specs/project-knowledge): finds pieces through the system search and reads them from their owners, always
 * with the caller's own authority. It keeps no content: a card is a pointer, and every read goes to the owner's subject reader.
 */
export class KnowledgeService {
  private readonly lifetime = new AbortController();
  private readonly budget: RoundBudget;

  constructor(private readonly options: KnowledgeServiceOptions) {
    this.budget = options.budget ?? new RoundBudget();
  }

  close(): void { this.lifetime.abort(); }

  async search(access: KnowledgeAccess, input: KnowledgeSearchRequest): Promise<KnowledgeSearchResponse> {
    const project = projectOf(access), limit = Math.max(1, input.limit ?? DEFAULT_CARDS);
    const cards: KnowledgeCard[] = [], seen = new Set<string>();
    let status: KnowledgeSearchResponse["status"] | undefined;
    const pages = readPages(async ({ cursor }) => {
      const found = await this.options.search(access, { query: input.query, scope: "project", limit: cursor ? Math.max(limit, REFILL_HITS) : limit, cursor,
        ...(input.kinds?.length ? { kinds: input.kinds } : {}), ...(input.plugins?.length ? { plugins: input.plugins } : {}) });
      status ??= found.status;
      return { items: found.hits, next_cursor: found.next_cursor };
    }, this.signalOf(access));
    // A page with a next one falls short only by the pieces kept from AI on it: the next one fills their places.
    for await (const page of pages) {
      for (const hit of page.items) {
        if (cards.length === limit) break;
        const key = subjectKey(hit.subject);
        // A piece that changed between two pages can be on both.
        if (hit.project_id !== project || seen.has(key)) continue;
        const stored = storedCard(this.options, project, hit.subject, hit.plugin_id);
        if (stored?.excluded) continue;
        seen.add(key);
        cards.push({ subject: hit.subject, ref: knowledgeRef(hit.subject), revision: hit.revision, title: stored?.title || hit.title, plugin_id: hit.plugin_id, plugin_title: hit.plugin_title,
          updated_at: hit.updated_at, matched: hit.locator.field, hint: cutHead(hit.snippet, HINT_CHARS), brief: stored?.brief || null, keywords: stored?.keywords ?? [], open: hit.open });
      }
      if (cards.length === limit) break;
    }
    if (cards.length === limit) return { status: status!, cards: await this.activeResults(access, cards) };
    // What only a card's own words match (its brief, keywords, section notes), for a caller who may see the piece.
    const views = await discoverViewsFor(this.options, access);
    const shown = new Map(this.listed(project, this.shownTo(knowledgeReader(access), views, project))
      .filter(card => !seen.has(subjectKey(card.subject)) && matchesFilter(card, input)).map(card => [subjectKey(card.subject), card]));
    for (const match of this.options.cards.search(project, input.query, limit - cards.length, subject => shown.has(subjectKey(subject)))) {
      const key = subjectKey(match.subject);
      cards.push(cardHit(shown.get(key)!, "card"));
      shown.delete(key);
    }
    // Too few hold every word (a whole question rarely does): those that hold some of them, marked so (§6.4).
    if (cards.length < limit) {
      const { cards: related, ranked } = this.related(project, [...shown.values()], input.query, access.caller.audience === "user");
      const near = new Map(ranked.map(item => [subjectKey(item), item.snippet ?? ""]));
      for (const card of related.slice(0, limit - cards.length)) {
        const hit = cardHit(card, "related"), snippet = near.get(subjectKey(card.subject));
        cards.push(snippet ? { ...hit, hint: cutHead(snippet, HINT_CHARS) } : hit);
      }
    }
    return { status: status!, cards: await this.activeResults(access, cards, views) };
  }

  /** What the project holds, newest first, as cards the caller may see; pieces kept from agents are not listed. */
  async list(access: KnowledgeAccess, input: KnowledgeListRequest, listing = false): Promise<KnowledgeListResponse> {
    const project = projectOf(access), views = await discoverViewsFor(this.options, access);
    const seen = this.listed(project, this.shownTo(knowledgeReader(access), views, project));
    const sources = new Map<string, { plugin_id: string; plugin_title: string; count: number }>();
    for (const card of seen) {
      const source = sources.get(card.plugin_id) ?? { plugin_id: card.plugin_id, plugin_title: card.plugin_title, count: 0 };
      source.count += 1;
      sources.set(card.plugin_id, source);
    }
    const kept = seen.filter(card => matchesFilter(card, input));
    const all = relatedFirst(kept, input.related_to ? this.related(project, kept, input.related_to).cards : []);
    const offset = input.offset ?? 0, limit = input.limit ?? DEFAULT_LIST, next = offset + limit;
    // Counted in the catalog, not in what this page gives: a piece whose owner no longer has it active takes up a place and is left out.
    return { total: all.length, sources: [...sources.values()], more: listing || next < all.length, next_cursor: next < all.length ? next : null, pieces: await this.activeResults(access, all.slice(offset, offset + limit).map(entryOf), views) };
  }

  /** A round's catalog of the project's knowledge (§6.4): whole when small, otherwise most related to the round's words. */
  async catalog(projectId: string, views: readonly ActionView[], words: string, access?: KnowledgeAccess): Promise<PreparedKnowledgeCatalog["catalog"]> {
    const shown = this.listed(projectId, this.shownTo(access ? knowledgeReader(access) : {}, views, projectId));
    const newest = relatedFirst(shown, []).slice(0, KNOWLEDGE_CATALOG_WHOLE_PIECES).map(entryOf);
    const whole = knowledgeCatalogWhole({ pieces: newest, total: shown.length });
    const selected = whole ? newest : relatedFirst(shown, this.related(projectId, shown, words).cards).slice(0, KNOWLEDGE_CATALOG_RELATED).map(entryOf);
    const pieces = access ? await this.activeResults(access, selected, access.reader ? undefined : views) : selected;
    return { ...knowledgeTally(shown), whole: whole && pieces.length === selected.length, pieces };
  }

  /** How many pieces `list` would show a caller whose directory is `views`, by source (PMAT-33). Counts only. */
  tally(projectId: string, views: readonly ActionView[], reader: Pick<ActionCallContext, "reads_without"> = {}): KnowledgeTally {
    return knowledgeTally(this.listed(projectId, this.shownTo(reader, views, projectId)));
  }

  async outline(access: KnowledgeAccess, input: KnowledgeOutlineRequest): Promise<KnowledgeOutline> {
    const project = projectOf(access);
    const context = await readSubject(this.options, access, namedSubject(this.options.cards, project, input.subject), knowledgeActions.outline);
    await this.assertActive(access, context.subject);
    const card = storedCard(this.options, project, context.subject);
    assertGivenToAi(card);
    const notes = new Map(card?.organized_revision === context.revision ? card.outline.map(note => [note.anchor, note.summary]) : []);
    return { subject: context.subject, revision: context.revision, title: context.title, length: context.content.length, owner_truncated: context.truncated,
      sections: outlineOf(context.content).map(({ anchor, title, level, parent, start, line, length }) => ({ anchor, title, level, parent, start, line, length, summary: notes.get(anchor) ?? null })) };
  }

  /**
   * Which of these pieces this caller can still read. Each is asked of its owner as before a read: active, readable, and active still. Only its
   * heading is read, and one look at the directory serves them all; every call to an owner checks the caller's authority anew. Of several, those
   * not answered for in time are let go of and named `waiting`. They are taken a few at a time, so that a busy computer answers for some of them
   * rather than for none.
   */
  async standing(access: KnowledgeAccess, subjects: readonly ActionSubject[]): Promise<KnowledgeStandingResponse> {
    projectOf(access);
    const views = await discoverViewsFor(this.options, { ...access, reader: readingCaller(access, knowledgeStandingAction) });
    const said = new Map<ActionSubject, KnowledgeStanding>(), over = new AbortController(), asking = subjects.length > 1 ? stoppedBy(access, over.signal) : access;
    const look = async (subject: ActionSubject) => {
      try { await readSubject(this.options, asking, subject, knowledgeStandingAction, views); said.set(subject, { subject, refused: null }); }
      catch (error) {
        const { code, kind, details } = error instanceof ActionError ? error : new ActionError("knowledge.unreadable", "Knowledge source read failed", { kind: "internal", text_key: "workbench.knowledge.error.unreadable" });
        said.set(subject, { subject, refused: { code, kind: kind ?? null, state: typeof details?.state === "string" ? details.state : null } });
      }
    };
    const next = subjects.values(), all = Promise.all(Array.from({ length: Math.min(STANDING_AT_ONCE, subjects.length) }, async () => {
      for (let one = next.next(); !one.done && !over.signal.aborted; one = next.next()) await look(one.value);
    }));
    if (subjects.length > 1) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([all, new Promise(held => { timer = setTimeout(held, KNOWLEDGE_STANDING_WAIT_MS); })]);
      clearTimeout(timer);
    } else await all;
    throwIfAborted(access);
    const answer = { standing: subjects.flatMap(subject => said.get(subject) ?? []), waiting: subjects.filter(subject => !said.has(subject)) };
    over.abort(new ActionError("actions.cancelled", "Asked about again in a later call", { text_key: "common.error.cancelled" }));
    return answer;
  }

  async read(access: KnowledgeAccess, input: KnowledgeReadRequest): Promise<KnowledgeReadResponse> {
    if (input.line !== undefined && (input.anchor !== undefined || input.offset !== undefined)) throw knowledgeErrors.invalid("Line reads exclude anchor and offset", { key: "common.error.invalid" });
    const context = await readSubject(this.options, access, namedSubject(this.options.cards, projectOf(access), input.subject), knowledgeActions.read);
    if (input.expected_revision !== undefined && context.revision !== input.expected_revision) {
      throw knowledgeErrors.revision_changed("Knowledge source revision changed during the round", { key: "workbench.knowledge.error.revision-changed" },
        { subject: context.subject, expected_revision: input.expected_revision, actual_revision: context.revision });
    }
    const lines = lineStarts(context.content);
    if (input.line !== undefined && input.line > lines.length) throw knowledgeErrors.invalid("Requested line exceeds the source length", { key: "workbench.knowledge.error.line-missing", args: { count: lines.length } }, { line: input.line, total_lines: lines.length, revision: context.revision });
    const range = input.line !== undefined ? { start: lines[input.line - 1]!, end: context.content.length } : rangeOf(context.content, input.anchor);
    if (!range) throw knowledgeErrors.anchor_unknown("Knowledge section anchor not found", { key: "workbench.knowledge.error.section-missing" }, { anchor: input.anchor ?? null, revision: context.revision });
    const start = range.start + (input.offset ?? 0);
    if (start > range.end) throw knowledgeErrors.invalid("Offset exceeds the selected section", { key: "workbench.knowledge.error.offset-outside" }, { offset: input.offset ?? 0, length: range.end - range.start });
    await access.beforeEffect?.();
    await this.assertActive(access, context.subject);
    throwIfAborted(access);
    await access.beforeEffect?.();
    // The last caller check can yield to an exclusion. No await between this check, charging and delivery.
    throwIfAborted(access);
    assertGivenToAi(storedCard(this.options, projectOf(access), context.subject));
    const round = roundOf(access.caller), left = this.budget.left(round), asked = input.max_chars ?? KNOWLEDGE_READ_DEFAULT_CHARS;
    const until = input.max_lines === undefined ? range.end : Math.min(range.end, afterLines(lines, start, input.max_lines, context.content.length));
    const text = cutHead(context.content.slice(start, until), Math.min(asked, left ?? asked)), end = start + text.length;
    this.receipt(access, [{ context, via: "read", chars: text.length }]);
    this.budget.spend(round, text.length);
    const startLine = lineAt(lines, start);
    return { subject: context.subject, ref: cataloguedRef(this.options, projectOf(access), context.subject), revision: context.revision, title: context.title, layer: "original", text, start, end,
      start_line: startLine, end_line: end > start ? lineAt(lines, end - 1) : startLine, total_lines: lines.length,
      remaining: until - end, owner_truncated: context.truncated, round_chars_left: left === null ? null : left - text.length };
  }

  async grep(access: KnowledgeAccess, input: KnowledgeGrepRequest): Promise<KnowledgeGrepResponse> {
    const project = projectOf(access), named = namedSubjects(this.options.cards, project, input.subjects);
    const patterns = [input.pattern, ...input.alternatives ?? []].map(pattern => pattern.trim()).filter(Boolean);
    if (!patterns.length || !input.pattern.trim()) throw knowledgeErrors.invalid("Missing knowledge search pattern", { key: "workbench.knowledge.error.query-required" });
    const catalog = !named.length && !input.glob, lines = input.output !== "subjects", single = named.length === 1 && !input.glob;
    if (input.from_line !== undefined && !single) throw knowledgeErrors.invalid("Line continuation requires one subject and no glob", { key: "common.error.invalid" });
    const result: Omit<KnowledgeGrepResponse, "round_chars_left"> = { matches: [], found: [], searched: 0, catalog, more: false, next_line: null, unread: [] };
    const found = input.glob ? await workspaceGlob(access, { pattern: input.glob, ...(input.workspace_id ? { workspace_id: input.workspace_id } : {}) }, knowledgeActions.grep) : null;
    if (found) {
      result.more = found.more;
      for (const folder of found.unread) result.unread.push({ subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: `${folder.workspace_id}:${folder.path}` }, reason: folder.reason });
    }
    const picked = catalog ? await this.candidates(access, project, patterns) : null;
    result.more ||= !!picked?.more;
    const subjects = uniqueSubjects([...named, ...found?.files.map(file => file.subject) ?? [], ...picked?.subjects ?? []]);
    const read: ({ context: ActionSubjectContext } | { error: unknown })[] = [];
    for (let offset = 0; offset < subjects.length; offset += GREP_BATCH_SIZE) {
      throwIfAborted(access);
      read.push(...await Promise.all(subjects.slice(offset, offset + GREP_BATCH_SIZE).map(subject =>
        readSubject(this.options, access, subject, knowledgeActions.grep).then(context => ({ context }), (error: unknown) => ({ error })))));
    }
    const asked = new Set([...named, ...found?.files.map(file => file.subject) ?? []].map(subjectKey));
    read.forEach((outcome, index) => {
      if (!("error" in outcome)) return;
      throwIfAborted(access, outcome.error);
      // What was asked for by name is not left out as "could not be read": the person's press reads it.
      if (isApart(outcome.error) && asked.has(subjectKey(subjects[index]!))) throw outcome.error;
    });
    throwIfAborted(access);
    await access.beforeEffect?.();
    const needsRecheck = this.options.sourceState && read.some(outcome => !("error" in outcome) && outcome.context.subject.kind !== WORKSPACE_FILE_SUBJECT_KIND);
    let recheckViews: readonly ActionView[] | undefined;
    if (needsRecheck) {
      try { recheckViews = await discoverViewsFor(this.options, access); }
      catch (error) { throwIfAborted(access, error); }
    }
    for (let index = 0; index < read.length; index++) {
      const outcome = read[index]!;
      if ("error" in outcome) continue;
      try { await this.assertActive(access, outcome.context.subject, recheckViews); }
      catch (error) { throwIfAborted(access, error); read[index] = { error }; }
    }
    throwIfAborted(access);
    await access.beforeEffect?.();
    throwIfAborted(access);
    const round = roundOf(access.caller), fill = lines ? this.budget.left(round) : null;
    let left = input.limit ?? DEFAULT_GREP_LIMIT, chars = 0;
    const given: Array<{ context: ActionSubjectContext; via: "grep"; chars: number }> = [];
    read.forEach((outcome, index) => {
      if ("error" in outcome) { result.unread.push({ subject: subjects[index]!, reason: reasonOf(outcome.error) }); return; }
      // An earlier match may have been withdrawn while checking a later source.
      const subject = outcome.context.subject;
      if (storedCard(this.options, project, subject)?.excluded) {
        result.unread.push({ subject, reason: reasonOf(excludedFromAi()) });
        return;
      }
      result.searched += 1;
      const { hits, more, count } = grepLines(outcome.context.content, patterns, input.context_lines ?? 1, lines ? Math.max(0, left) : 0, input.from_line);
      if (count) result.found.push({ subject: outcome.context.subject, ref: cataloguedRef(this.options, project, outcome.context.subject), revision: outcome.context.revision, title: outcome.context.title, lines: count });
      if (!lines) return;
      result.more ||= more;
      let taken = 0;
      for (const hit of hits) {
        const size = [hit.text, ...hit.before, ...hit.after].join("\n").length;
        if (fill !== null && chars + size > fill) { result.more = true; result.next_line = single ? hit.line : null; break; }
        chars += size; taken += size; left -= 1;
        result.matches.push({ subject: outcome.context.subject, ref: cataloguedRef(this.options, project, outcome.context.subject), revision: outcome.context.revision, ...hit });
      }
      if (single && more && result.next_line === null) result.next_line = (hits.at(-1)?.line ?? (input.from_line ?? 1) - 1) + 1;
      given.push({ context: outcome.context, via: "grep", chars: taken });
    });
    result.found.sort((a, b) => b.lines - a.lines);
    this.receipt(access, given);
    this.budget.spend(round, chars);
    const roundLeft = lines ? fill : this.budget.left(round);
    return { ...result, round_chars_left: roundLeft === null ? null : roundLeft - chars };
  }

  /** Files in the project's linked folders by path pattern, read with the caller's own grant to the folders (K0b). */
  async glob(access: KnowledgeAccess, input: KnowledgeGlobRequest): Promise<KnowledgeGlobResponse> {
    projectOf(access);
    return workspaceGlob(access, input, knowledgeActions.glob);
  }

  async activeResults<T extends { subject: ActionSubject }>(access: KnowledgeAccess, selected: readonly T[], views?: readonly ActionView[]): Promise<T[]> {
    return filterActiveResults(this.options, access, selected, views);
  }

  async assertActive(access: KnowledgeAccess, subject: ActionSubject, views?: readonly ActionView[]): Promise<void> {
    await assertSubjectActive(this.options, access, subject, views);
  }

  /** Final synchronous check after the last asynchronous source or model preparation. */
  assertSelection(access: KnowledgeAccess, subjects: readonly ActionSubject[]): void {
    throwIfAborted(access);
    const project = projectOf(access);
    for (const subject of subjects) assertGivenToAi(storedCard(this.options, project, subject));
  }

  async locate(access: KnowledgeAccess, input: KnowledgeLocateRequest, locator: KnowledgeLocator | null): Promise<KnowledgeLocateResponse> {
    const project = projectOf(access), subjects = this.named(access, input.subjects);
    // Do not send unread trees, or let one of them block the other pieces. A tree that was
    // read and THEN withdrawn invalidates the prompt, including on model retries.
    const read: ActionSubject[] = [];
    const current = () => this.assertSelection(access, read);
    const outline = async (subject: ActionSubject) => {
      const tree = await this.outline(access, { subject });
      read.push(tree.subject);
      return tree;
    };
    const prepare = async () => {
      await access.beforeEffect?.();
      if (read.length) {
        const views = await discoverViewsFor(this.options, access);
        for (const subject of read) await this.assertActive(access, subject, views);
      }
      current();
    };
    const result = await locateSections({ ...input, subjects }, outline, locator
      ? (data, signal, before) => locator(data, signal, before, current) : null, prepare, access.caller.signal);
    current();
    for (const section of result.sections) section.ref = cataloguedRef(this.options, project, section.subject);
    return result;
  }

  /** The pieces a call names by subject or ref, in the caller's own project. */
  named(access: KnowledgeAccess, names: readonly KnowledgePieceName[]): ActionSubject[] {
    return namedSubjects(this.options.cards, projectOf(access), names);
  }

  private async candidates(access: KnowledgeAccess, project: string, patterns: readonly string[]): Promise<{ subjects: ActionSubject[]; more: boolean }> {
    const subjects = new Map<string, ActionSubject>();
    let more = false;
    for (const query of patterns) {
      const pages = readPages(async ({ cursor }) => {
        const found = await this.options.search(access, { query, scope: "project", cursor });
        more ||= found.status === "partial" || found.status === "indexing";
        return { items: found.hits, next_cursor: found.next_cursor };
      }, this.signalOf(access));
      for await (const page of pages) for (const hit of page.items) {
        if (hit.project_id === project && !storedCard(this.options, project, hit.subject, hit.plugin_id)?.excluded) subjects.set(subjectKey(hit.subject), hit.subject);
      }
    }
    const cut = new Set((this.options.cut?.(project) ?? []).map(subjectKey));
    if (cut.size) {
      const visible = this.shownTo(knowledgeReader(access), await discoverViewsFor(this.options, access), project);
      for (const card of this.listed(project, visible)) if (cut.has(subjectKey(card.subject))) subjects.set(subjectKey(card.subject), card.subject);
    }
    return { subjects: [...subjects.values()], more };
  }

  private signalOf(access: KnowledgeAccess): AbortSignal {
    return AbortSignal.any([this.lifetime.signal, access.caller.signal, access.reader?.signal].filter((item): item is AbortSignal => !!item));
  }

  private receipt(access: KnowledgeAccess, reads: Array<{ context: ActionSubjectContext; via: "read" | "grep"; chars: number }>): void {
    const { caller } = access, at = (this.options.clock?.() ?? new Date()).toISOString();
    for (const { context, via, chars } of reads) {
      if (chars <= 0) continue;
      this.options.cards.addReceipt({ project_id: caller.project_id!, at, subject: context.subject, revision: context.revision, via, chars, actor_id: caller.actor_id,
        agent: caller.audit_actor_id ?? null, audience: caller.audience, call_id: caller.call_id ?? null, runtime_session_id: caller.runtime_session_id ?? null });
    }
  }

  /** The cards among `shown` related to `words`, best first. Each ranking passes over what is not in `shown` before it is cut. */
  private related(project: string, shown: readonly KnowledgeCardRecord[], words: string, snippets = false) {
    const keys = new Set(shown.map(card => subjectKey(card.subject))), only = (subject: ActionSubject) => keys.has(subjectKey(subject));
    const ranked = this.options.related?.(project, words, RELATED_POOL, { only, snippets }) ?? [];
    return { ranked, cards: relatedCards(shown, [ranked, this.options.cards.related(project, words, RELATED_POOL, only)]) };
  }

  private shownTo(reader: Pick<ActionCallContext, "reads_without">, views: readonly ActionView[], project: string): (card: KnowledgeCardRecord) => boolean {
    const seen = visibility(views, project), { goesWithout } = this.options;
    if (!goesWithout || !reader.reads_without?.length) return seen;
    return card => seen(card) && !(card.subject.kind === ARTIFACT_SUBJECT_KIND && goesWithout(reader, project, card.subject.id));
  }

  private listed(project: string, visible: (card: KnowledgeCardRecord) => boolean): KnowledgeCardRecord[] {
    return this.options.cards.list(project).filter(card => !card.excluded && card.state !== "missing" && visible(card));
  }
}

type SourceReaderDeps = Pick<KnowledgeServiceOptions, "cards" | "sourceState" | "discoverViews">;
const storedCard = (deps: Pick<SourceReaderDeps, "cards">, project: string, subject: ActionSubject, pluginId?: string): KnowledgeCardRecord | null => {
  const card = deps.cards.get(project, subject);
  return card && (pluginId === undefined || card.plugin_id === pluginId) ? card : null;
};
/** A ref is looked up among the project's cards, so a piece with no card (a mail's attachment, say) is named by its subject alone. */
const cataloguedRef = (deps: Pick<SourceReaderDeps, "cards">, project: string, subject: ActionSubject): string | null =>
  subject.kind !== WORKSPACE_FILE_SUBJECT_KIND && storedCard(deps, project, subject) ? knowledgeRef(subject) : null;
const discoverViewsFor = async (deps: Pick<SourceReaderDeps, "discoverViews">, access: KnowledgeAccess): Promise<readonly ActionView[]> =>
  deps.discoverViews ? await deps.discoverViews(access) : await access.client.discover(knowledgeReader(access));

/** A bounded selection only; discovers once per call for this caller's views and never caches status as authority (C-09). */
async function filterActiveResults<T extends { subject: ActionSubject }>(deps: SourceReaderDeps, access: KnowledgeAccess, selected: readonly T[], views?: readonly ActionView[]): Promise<T[]> {
  if (!selected.length) return [];
  const project = projectOf(access);
  let sharedViews = views;
  if (!sharedViews && deps.sourceState && selected.some(item => item.subject.kind !== WORKSPACE_FILE_SUBJECT_KIND && !storedCard(deps, project, item.subject)?.excluded)) {
    try { sharedViews = await discoverViewsFor(deps, access); }
    catch (error) { throwIfAborted(access, error); }
  }
  const active: T[] = [];
  for (const item of selected) {
    throwIfAborted(access);
    try { await assertSubjectActive(deps, access, item.subject, sharedViews); active.push(item); }
    catch (error) { throwIfAborted(access, error); }
  }
  throwIfAborted(access);
  return active.filter(item => !storedCard(deps, project, item.subject)?.excluded);
}

async function assertSubjectActive(deps: SourceReaderDeps, access: KnowledgeAccess, subject: ActionSubject, views?: readonly ActionView[], known?: KnowledgeCardRecord | null): Promise<void> {
  if (subject.kind === WORKSPACE_FILE_SUBJECT_KIND) return;
  const card = known === undefined ? storedCard(deps, projectOf(access), subject) : known;
  assertGivenToAi(card);
  if (!deps.sourceState) return;
  const state = await deps.sourceState(access, subject, card ? knowledgeCardSource(card) : undefined, views);
  throwIfAborted(access);
  assertGivenToAi(storedCard(deps, projectOf(access), subject));
  if (state !== undefined && state !== "active") throw knowledgeErrors.unreadable("Knowledge source is not confirmed active", { key: "workbench.knowledge.error.inactive" }, { state });
}

async function isKindReadable(deps: Pick<SourceReaderDeps, "discoverViews">, caller: ActionCallContext, access: KnowledgeAccess, subject: ActionSubject, directory?: readonly ActionView[]): Promise<boolean> {
  try {
    const views = directory ? directory : deps.discoverViews ? await deps.discoverViews({ ...access, reader: caller }) : await access.client.discover(caller);
    return views.some(view => isSubjectReader(view.action) && view.action.subject_kinds.includes(subject.kind) && view.availability.available);
  } catch (error) {
    throwIfAborted(access, error);
    return false;
  }
}

/** The same access, whose calls also stop with `signal`. */
const stoppedBy = (access: KnowledgeAccess, signal: AbortSignal): KnowledgeAccess => {
  const by = (caller: ActionCallContext): ActionCallContext => ({ ...caller, signal: caller.signal ? AbortSignal.any([caller.signal, signal]) : signal });
  return { ...access, caller: by(access.caller), ...(access.reader ? { reader: by(access.reader) } : {}), ...(access.workspace ? { workspace: by(access.workspace) } : {}) };
};
const readingCaller = (access: KnowledgeAccess, { capability_id }: { capability_id: string }): ActionCallContext =>
  retainActionAuthority(knowledgeReader(access), { capability_id, provider_id: KNOWLEDGE_PROVIDER_ID });

/**
 * Reads the piece as its owner has it now for this caller; an owner's refusal keeps its own code. `heading`: the directory as this call found it,
 * for a caller who asks of many pieces at once whether they still stand, and wants no more of each than its heading.
 */
async function readSubject(deps: SourceReaderDeps, access: KnowledgeAccess, subject: ActionSubject, origin: { capability_id: string }, heading?: readonly ActionView[]): Promise<ActionSubjectContext> {
  if (subject.kind === WORKSPACE_FILE_SUBJECT_KIND) return workspaceFile(access, subject, origin);
  const caller = readingCaller(access, origin);
  try { return await readPiece(deps, access, subject, caller, heading); }
  catch (error) {
    throwIfAborted(access, error);
    // Whatever it looked like from here, its owner answers the person alone.
    if (isAlone(access) && !await isKindReadable(deps, caller, access, subject, heading)) throw apartFromPerson();
    throw error;
  }
}

async function readPiece(deps: SourceReaderDeps, access: KnowledgeAccess, subject: ActionSubject, caller: ActionCallContext, heading?: readonly ActionView[]): Promise<ActionSubjectContext> {
  const known = storedCard(deps, projectOf(access), subject);
  await assertSubjectActive(deps, access, subject, heading, known);
  try {
    const { context } = await resolveActionSubject(access.client, caller, subject, heading, undefined, heading ? "header" : "full");
    await assertSubjectActive(deps, access, subject, heading);
    return context;
  } catch (error) {
    throwIfAborted(access, error);
    if (!known && error instanceof ActionError && UNKNOWN_SUBJECT_CODES.has(error.code) && await isKindReadable(deps, caller, access, subject, heading)) {
      throw knowledgeErrors.unknown("Knowledge subject not found, use the exact catalog reference", { key: "workbench.knowledge.error.missing" });
    }
    if (error instanceof ActionError) throw error;
    throw knowledgeErrors.unreadable("Knowledge source read failed", { key: "workbench.knowledge.error.unreadable" });
  }
}

type Origin = { capability_id: string };
const NOT_TEXT = {
  "too-large": "workbench.knowledge.error.file-too-large",
  binary: "workbench.knowledge.error.binary",
  unsupported: "workbench.knowledge.error.not-text",
  missing: "workbench.native-files.file-no-longer-exists",
  denied: "workbench.knowledge.error.path-denied",
  changed: "workbench.knowledge.error.changed",
  directory: "workbench.knowledge.error.not-text",
  bytes: "workbench.knowledge.error.not-text",
} as const satisfies Record<Exclude<WorkspaceFileResult["outcome"], "text">, string>;

function checkWorkspaceAbort(access: KnowledgeAccess, error?: unknown): void {
  (access.workspace ?? access.caller).signal?.throwIfAborted();
  access.caller.signal?.throwIfAborted();
  if (isAbortError(error)) throw error;
}

function availableView(views: readonly ActionView[], definition: { capability_id: string }): ActionReference & { provider_id: string } | null {
  const view = views.find(item => item.capability_id === definition.capability_id && item.availability.available);
  return view ? actionReferenceOf(view) : null;
}

async function workspaceReader(access: KnowledgeAccess, origin: Origin, target: string | { workspace_id: string; path: string[] } | undefined, subject?: ActionSubject) {
  const caller = retainActionAuthority(access.workspace ?? access.caller, { ...origin, provider_id: KNOWLEDGE_PROVIDER_ID });
  const views = await access.client.discover(caller);
  const files = availableView(views, workspaceReadActions.file), get = availableView(views, projectDirectoryActions.get);
  if (!files || !get) throw isAlone(access) ? apartFromPerson() : knowledgeErrors.unreadable("Workspace file read not authorized", { key: "workbench.knowledge.error.workspace-denied" });
  const directories = await access.client.invoke(caller, get, {}) as ProjectDirectories;
  // A default location not made yet reads as an empty folder (SSC-24): nothing is found in it, and nobody is told to link one.
  const usable = directories.directories.filter(item => item.state !== "missing" && item.realpath_verified);
  let workspaceId = typeof target === "string" ? target : undefined;
  if (typeof target === "object") {
    const resolved = resolveWorkspaceFileSubject(subject!, directories);
    if (!resolved) throw projectDirectoryErrors.directory_unmapped("Workspace has no mapping on this device", { key: "workbench.knowledge.error.directory-unmapped" }, { source_workspace_id: target.workspace_id, path: target.path });
    workspaceId = resolved.workspace_id;
  }
  const folders = workspaceId === undefined ? usable : usable.filter(item => item.workspace_id === workspaceId);
  if (!folders.length) throw knowledgeErrors.unreadable("No matching workspace directory", {
    key: workspaceId === undefined ? "workbench.knowledge.error.directory-required" : "workbench.knowledge.error.directory-detached",
  });
  return { folders, invoke: (input: { workspace_id: string; path: readonly string[]; kind: "directory" | "words" }) => access.client.invoke(caller, files, input) as Promise<WorkspaceFileResult> };
}

/** Files whose path matches the pattern, walking only folders that could hold a match. */
async function workspaceGlob(access: KnowledgeAccess, input: KnowledgeGlobRequest, origin: Origin): Promise<KnowledgeGlobResponse> {
  const pattern = pathPattern(input.pattern);
  if (!pattern) throw knowledgeErrors.invalid("Invalid workspace glob", { key: "workbench.knowledge.error.relative-path" });
  const limit = input.limit ?? Infinity;
  const { invoke, folders } = await workspaceReader(access, origin, input.workspace_id);
  const result: KnowledgeGlobResponse = { files: [], more: pattern.more, unread: [] };
  for (const folder of folders) {
    const queue: string[][] = pattern.starts.map(start => [...start]);
    while (queue.length) {
      checkWorkspaceAbort(access);
      const path = queue.shift()!;
      if (result.files.length >= limit) { result.more = true; break; }
      const read = await invoke({ workspace_id: folder.workspace_id, path, kind: "directory" }).catch((error: unknown) => {
        checkWorkspaceAbort(access, error);
        return { outcome: "error" as const, error };
      });
      if (read.outcome !== "directory") {
        if (read.outcome !== "missing") result.unread.push({ workspace_id: folder.workspace_id, path: path.join("/"), reason: "error" in read ? reasonOf(read.error) : failureReason({
          code: "knowledge.unreadable", text_key: read.outcome === "text" ? "workbench.knowledge.error.unreadable" : NOT_TEXT[read.outcome],
        }) });
        continue;
      }
      result.more ||= read.truncated;
      for (const entry of read.entries) {
        if (entry.kind === "directory") {
          const hidden = isSkippedFolder(entry.name, "workspace");
          if ((!hidden || pattern.names(entry.name)) && pattern.mayContain(entry.path)) queue.push([...entry.path]);
        } else if (entry.kind === "file" && pattern.matches(entry.path)) {
          if (result.files.length >= limit) { result.more = true; break; }
          result.files.push({ subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(folder.workspace_id, entry.path) },
            workspace_id: folder.workspace_id, workspace_name: folder.display_name, path: entry.path.join("/") });
        }
      }
    }
  }
  return result;
}

async function workspaceFile(access: KnowledgeAccess, subject: ActionSubject, origin: Origin): Promise<ActionSubjectContext> {
  const named = parseWorkspaceFileSubjectId(subject.id);
  if (!named) throw knowledgeErrors.invalid("Invalid workspace file reference", { key: "common.error.invalid" });
  const { invoke, folders } = await workspaceReader(access, origin, named, subject);
  const read = await invoke({ workspace_id: folders[0]!.workspace_id, path: named.path, kind: "words" });
  if (read.outcome !== "text") throw knowledgeErrors.unreadable(`Workspace text read returned ${read.outcome}`, { key: NOT_TEXT[read.outcome] });
  return { subject, revision: read.fingerprint, title: named.path.join("/"), content: read.text, truncated: read.truncated === true, next_cursor: null };
}

/** What the model is shown: the question and each piece's section tree by number, headings and notes only. */
export interface KnowledgeLocateDraftInput {
  question: string;
  pieces: Array<{ piece: number; title: string; sections: Array<{ anchor: string; title: string; level: number; summary: string | null }> }>;
}
export interface KnowledgeLocateDraft { sections: Array<{ piece: number; anchor: string; reason: string }> }
/** Check source authority during preparation and recheck exclusions synchronously at each actual dispatch. */
export type KnowledgeLocator = (input: KnowledgeLocateDraftInput, signal?: AbortSignal, beforeDispatch?: () => Promise<void>, assertCurrent?: () => void) => Promise<KnowledgeLocateDraft>;

const LOCATE_BOUNDARY_HEX_CHARS = 16;
const codePoints = (text: string) => [...text].length;

/** The data the Host's text model reads after the locate instruction: fenced untrusted JSON when a boundary is given, or one raw JSON line. */
export function knowledgeLocateData(input: KnowledgeLocateDraftInput, boundary?: string): string {
  return boundary === undefined ? JSON.stringify(input) : fencedMaterials(input, boundary);
}

/** Include whole headings and sections, sharing the model input among the caller's readable trees. */
function shownPieces(question: string, trees: readonly KnowledgeOutline[], maxChars?: number): { pieces: KnowledgeLocateDraftInput["pieces"]; omitted: number } {
  if (maxChars === undefined) {
    return { pieces: trees.map((tree, index) => ({ piece: index + 1, title: tree.title,
      sections: tree.sections.map(({ anchor, title, level, summary }) => ({ anchor, title, level, summary })) })), omitted: 0 };
  }
  const pieces: KnowledgeLocateDraftInput["pieces"] = [];
  let size = codePoints(knowledgeLocateData({ question, pieces }, "0".repeat(LOCATE_BOUNDARY_HEX_CHARS)));
  for (const [index, tree] of trees.entries()) {
    const piece = { piece: index + 1, title: tree.title, sections: [] };
    const added = codePoints(JSON.stringify(piece)) + (pieces.length ? 1 : 0);
    if (size + added <= maxChars) { pieces.push(piece); size += added; }
  }
  let omitted = trees.reduce((count, tree) => count + tree.sections.length, 0);
  const open = new Set(pieces);
  for (let turn = 0; open.size; turn++) {
    for (const piece of open) {
      const section = trees[piece.piece - 1]!.sections[turn];
      if (!section) { open.delete(piece); continue; }
      const { anchor, title, level, summary } = section;
      const entry = { anchor, title, level, summary };
      const added = codePoints(JSON.stringify(entry)) + (turn ? 1 : 0);
      if (size + added > maxChars) { open.delete(piece); continue; }
      piece.sections.push(entry);
      omitted--;
      size += added;
    }
  }
  return { pieces, omitted };
}

/**
 * `knowledge.locate` (specs/project-knowledge §6.4, PMAT-38): the model reads the requested section trees and names the sections
 * likely to hold the answer. Only sections that exist come back, with the line `read` starts from; no body text is sent or returned.
 */
export async function locateSections(input: { question: string; subjects: readonly ActionSubject[]; max_data_chars?: number }, outline: (subject: ActionSubject) => Promise<KnowledgeOutline>, locator: KnowledgeLocator | null,
  beforeEffect?: () => Promise<void>, signal?: AbortSignal): Promise<KnowledgeLocateResponse> {
  if (!locator) throw new ActionError("actions.model_required", "Section selection requires a text model", { text_key: "common.error.model-required" });
  const subjects = uniqueSubjects(input.subjects);
  if (!subjects.length) throw knowledgeErrors.invalid("Section lookup requires a source", { key: "workbench.knowledge.error.select-material" });
  const trees: KnowledgeOutline[] = [], unread: KnowledgeLocateResponse["unread"] = [];
  for (const subject of subjects) {
    try { trees.push(await outline(subject)); }
    catch (error) {
      if (isAbortError(error) || (error instanceof ActionError && (error.code === "actions.cancelled" || error.code === "actions.host_closed"))) throw error;
      unread.push({ subject, reason: reasonOf(error) });
    }
  }
  const unsummarized = trees.filter(tree => !tree.sections.some(section => section.summary)).map(tree => tree.subject);
  if (!trees.length) {
    try { await beforeEffect?.(); }
    catch (error) {
      if (!(error instanceof ActionError && (error.code === "knowledge.unreadable" || error.code === "knowledge.excluded"))) throw error;
    }
    return { sections: [], unread, unsummarized, omitted: 0 };
  }
  const shown = shownPieces(input.question, trees, input.max_data_chars);
  const draft = shown.pieces.length ? await locator({ question: input.question, pieces: shown.pieces }, signal, beforeEffect) : { sections: [] };
  const sections: KnowledgeLocatedSection[] = [];
  for (const chosen of Array.isArray(draft?.sections) ? draft.sections : []) {
    const piece = shown.pieces.find(item => item.piece === chosen?.piece);
    const index = piece?.sections.findIndex(item => item.anchor === chosen.anchor) ?? -1;
    if (!piece || index < 0) continue;
    const tree = trees[piece.piece - 1]!, section = tree.sections[index]!;
    if (sections.some(item => sameSubject(item.subject, tree.subject) && item.anchor === section.anchor)) continue;
    sections.push({ subject: tree.subject, ref: knowledgeRef(tree.subject, "allow"), revision: tree.revision, anchor: section.anchor, title: section.title, line: section.line, reason: String(chosen.reason ?? "") });
  }
  await beforeEffect?.();
  return { sections, unread, unsummarized, omitted: shown.omitted };
}
