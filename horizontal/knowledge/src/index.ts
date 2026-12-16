import { resolveActionSubject, readPages } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import {
  ActionError,
  isSearchEntriesSource,
  isSubjectReader,
  retainActionAuthority,
  type ActionCallContext,
  type ActionClient,
  type ActionSubject,
  type ActionSubjectContext,
  type ActionView,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  KNOWLEDGE_CATALOG_RELATED,
  KNOWLEDGE_CATALOG_WHOLE_PIECES,
  KNOWLEDGE_PROVIDER_ID,
  KNOWLEDGE_READ_DEFAULT_CHARS,
  knowledgeActions,
  knowledgeCatalogWhole,
  type KnowledgeCard,
  type KnowledgeCardRecord,
  type KnowledgeCardStorePort,
  type KnowledgeGlobRequest,
  type KnowledgeGlobResponse,
  type KnowledgeGrepRequest,
  type KnowledgeGrepResponse,
  type KnowledgeListEntry,
  type KnowledgeListRequest,
  type KnowledgeMatchLayer,
  type KnowledgeListResponse,
  type KnowledgeOutline,
  type KnowledgeOutlineRequest,
  type KnowledgePieceName,
  type KnowledgeReadRequest,
  type KnowledgeReadResponse,
  type KnowledgeSearchRequest,
  type KnowledgeSearchResponse,
} from "@molis-ai/molis-work-contracts/services/knowledge";
import { searchSourceKey, type SearchQueryRequest, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { knowledgeErrors, reasonOf } from "./errors.js";
import { afterLines, grepLines, lineAt, lineStarts, outlineOf, rangeOf } from "./text.js";
import { KnowledgeWorkspace } from "./workspace.js";
import { RoundBudget, roundOf } from "./budget.js";
import { RELATED_POOL, relatedCards, relatedFirst } from "./related.js";
import { knowledgeRef, namedSubject, namedSubjects } from "./refs.js";
import { knowledgeCardSource, type KnowledgeSource, type KnowledgeSourceState } from "./organize.js";

export { knowledgeErrors, type KnowledgeErrorCode } from "./errors.js";
export { grepLines, lineAt, lineStarts, outlineOf, rangeOf, PLAIN_SECTION_CHARS } from "./text.js";
export { KnowledgeOrganizer, knowledgeCatalog, knowledgeCutPieces, ORGANIZE_TEXT_CHARS, OUTLINE_MIN_CHARS, cardFor, cardOrganized, cardSeen, draftInput,
  type KnowledgeCatalogSnapshot, type KnowledgeDraft, type KnowledgeDraftInput, type KnowledgeOrganizerOptions, type KnowledgePiece, type KnowledgeWriter, type KnowledgeSource, type KnowledgeSourceState, contentRevision, knowledgeCardSource } from "./organize.js";
export { KnowledgeCards } from "./manage.js";
export { pathPattern, nameMatches, type PathPattern } from "./glob.js";
export { RoundBudget } from "./budget.js";
export { knowledgeRef, namedSubject, namedSubjects } from "./refs.js";
export { knowledgeLocateData, locateSections, type KnowledgeLocateDraft, type KnowledgeLocateDraftInput, type KnowledgeLocator } from "./locate.js";

/**
 * One caller's way into its project: the client of that project and the caller's own trusted context. `beforeEffect` is the
 * handler's own check that the call is still current, run right before a receipt is written (a cancelled or revoked read leaves
 * none); without it receipts are written as the call returns.
 */
/**
 * Who asks (`caller`: the project, the round's fill, the receipt), whose authority sources are read with when it differs
 * (`reader`: a Plugin holding `knowledge:read` reads the project's knowledge as indexing does, with the project owner's),
 * and whose authority workspace files are read with (`workspace`: always the caller, S-41).
 */
export interface KnowledgeAccess { client: ActionClient; caller: ActionCallContext; reader?: ActionCallContext; workspace?: ActionCallContext; beforeEffect?: () => Promise<void> }
/** The authority sources are read and searched with. */
export const knowledgeReader = (access: KnowledgeAccess): ActionCallContext => access.reader ?? access.caller;
export interface KnowledgeServiceOptions {
  /** Current owner state of this bounded selection, checked with the original caller; no status is cached as authority. */
  sourceState?(access: KnowledgeAccess, subject: ActionSubject, source?: KnowledgeSource, views?: readonly ActionView[]): Promise<KnowledgeSourceState>;
  /** Narrow directory lookup for knowledge source/reader/state actions; defaults to `access.client.discover(knowledgeReader(access))`. */
  discoverViews?(access: KnowledgeAccess): Promise<readonly ActionView[]>;
  /** The system search, asked with the same access; it answers only from sources the caller may read. */
  search(access: KnowledgeAccess, input: SearchQueryRequest): Promise<SearchQueryResponse>;
  /** The cards organizing wrote and the person edited (spec §5), and the receipts of what was read. */
  cards: KnowledgeCardStorePort;
  /**
   * Pieces whose text the search index holds only the start of: a grep over the whole project reads them as well, since a word
   * past what the index holds would otherwise never make its piece a candidate (PMAT-32).
   */
  cut?(projectId: string): readonly ActionSubject[];
  /** The project's indexed pieces that hold some of the words of a question, best first (the loose ranking of §6.4). */
  related?(projectId: string, query: string, limit: number, snippets?: boolean): ReadonlyArray<ActionSubject & { snippet?: string }>;
  budget?: RoundBudget;
  clock?: () => Date;
}

const DEFAULT_CARDS = 10;
const HINT_CHARS = 160;
const DEFAULT_GREP_LIMIT = 30;
const DEFAULT_LIST = 30;
const sameSubject = (a: ActionSubject, b: ActionSubject) => a.kind === b.kind && a.id === b.id;
function throwIfAborted(access: KnowledgeAccess, error?: unknown): void {
  access.caller.signal?.throwIfAborted();
  access.reader?.signal?.throwIfAborted();
  if (error instanceof Error && error.name === "AbortError") throw error;
}
/** How an owner refuses a subject it does not have: no reader for the kind, an id it cannot parse, or another object. */
const UNKNOWN_SUBJECT_CODES = new Set(["actions.subject_unavailable", "actions.input_invalid", "actions.subject_mismatch"]);
/** A card search found only by the card's own words, or only by some of the words: what organizing wrote stands in for the hit. */
const cardHit = (card: KnowledgeCardRecord, matched: KnowledgeMatchLayer): KnowledgeCard => ({ subject: card.subject, ref: knowledgeRef(card.subject), revision: card.revision, title: card.title,
  plugin_id: card.plugin_id, plugin_title: card.plugin_title, updated_at: card.updated_at, matched, hint: cutHead(card.brief, HINT_CHARS), brief: card.brief || null, keywords: card.keywords, open: card.open });

/** A card as `list` shows it: no text, and section notes only when organized from this revision. */
const entryOf = (card: KnowledgeCardRecord): KnowledgeListEntry => ({ subject: card.subject, ref: knowledgeRef(card.subject), revision: card.revision, title: card.title, plugin_id: card.plugin_id,
  plugin_title: card.plugin_title, updated_at: card.updated_at, brief: card.brief || null, keywords: card.keywords, sections: card.organized_revision === card.revision ? card.outline.length : 0, open: card.open });

/**
 * Whether a caller may be shown a card, by the rule the system search applies to its index (system-search §5): the source
 * that lists the piece is in the caller's directory now, and when the card was written from the piece's text, the caller can
 * also read that kind from its owner.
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

/**
 * Project knowledge (specs/project-knowledge): finds pieces through the system search and reads them from their owners, always
 * with the caller's own authority. It keeps no content: a card is a pointer, and every read goes to the owner's subject reader.
 */
export class KnowledgeService {
  private readonly lifetime = new AbortController();
  close(): void { this.lifetime.abort(); }
  private readonly workspace = new KnowledgeWorkspace();
  private readonly budget: RoundBudget;
  private readonly originals: KnowledgeSourceReader;

  constructor(private readonly options: KnowledgeServiceOptions) {
    this.budget = options.budget ?? new RoundBudget();
    this.originals = new KnowledgeSourceReader(options, this.workspace);
  }

  async search(access: KnowledgeAccess, input: KnowledgeSearchRequest): Promise<KnowledgeSearchResponse> {
    const project = this.project(access);
    const limit = Math.max(1, input.limit ?? DEFAULT_CARDS);
    const found = await this.options.search(access, { query: input.query, scope: "project", limit,
      ...(input.kinds?.length ? { kinds: input.kinds } : {}), ...(input.plugins?.length ? { plugins: input.plugins } : {}) });
    const cards: KnowledgeCard[] = [];
    for (const hit of found.hits) {
      if (hit.project_id !== project) continue;
      const stored = this.stored(project, hit.subject, hit.plugin_id);
      if (stored?.excluded) continue;
      cards.push({ subject: hit.subject, ref: knowledgeRef(hit.subject), revision: hit.revision, title: stored?.title || hit.title, plugin_id: hit.plugin_id, plugin_title: hit.plugin_title,
        updated_at: hit.updated_at, matched: hit.locator.field, hint: cutHead(hit.snippet, HINT_CHARS), brief: stored?.brief || null, keywords: stored?.keywords ?? [], open: hit.open });
    }
    // What only a card's own words match (its brief, keywords, section notes), for a caller who may see the piece.
    const more = this.options.cards.search(project, input.query, limit * 2).map(match => this.options.cards.get(project, match.subject))
      .filter((card): card is KnowledgeCardRecord => !!card && !card.excluded && card.state !== "missing" && !cards.some(item => sameSubject(item.subject, card.subject))
        && (!input.kinds?.length || input.kinds.includes(card.subject.kind)) && (!input.plugins?.length || input.plugins.includes(card.plugin_id)));
    if (cards.length >= limit) return { status: found.status, cards: await this.activeResults(access, cards) };
    const views = await this.discoverViews(access);
    const visible = visibility(views, knowledgeReader(access).project_id ?? null);
    for (const card of more.filter(visible).slice(0, limit - cards.length)) cards.push(cardHit(card, "card"));
    // Too few hold every word (a whole question rarely does): those that hold some of them, marked so (§6.4).
    const shown = this.listed(project, visible).filter(card => !cards.some(item => sameSubject(item.subject, card.subject))
      && (!input.kinds?.length || input.kinds.includes(card.subject.kind)) && (!input.plugins?.length || input.plugins.includes(card.plugin_id)));
    // An agent is shown each one's brief, so what it quotes it reads first (§5); the person sees where most of the words meet in
    // its text, when the index has that text, to tell which piece to open.
    const person = access.caller.audience === "user", ranked = this.options.related?.(project, input.query, RELATED_POOL, person) ?? [];
    const near = new Map(ranked.map(item => [`${item.kind}\u0000${item.id}`, item.snippet ?? ""]));
    for (const card of relatedCards(shown, [ranked, this.options.cards.related(project, input.query, RELATED_POOL)]).slice(0, limit - cards.length)) {
      const hit = cardHit(card, "related"), snippet = near.get(`${card.subject.kind}\u0000${card.subject.id}`);
      cards.push(snippet ? { ...hit, hint: cutHead(snippet, HINT_CHARS) } : hit);
    }
    return { status: found.status, cards: await this.activeResults(access, cards, views) };
  }

  /**
   * Brings this project's sources in the search index current, the way a search does (a search is the only door into the
   * index's catch-up, and SearchService may not grow). The management page and the side panel ask it before listing cards, so a
   * project nobody has searched yet still shows its pieces. The word asked is not used: only the catch-up matters.
   */
  async catchUp(access: KnowledgeAccess): Promise<{ listing: boolean }> {
    this.project(access);
    const found = await this.options.search(access, { query: "资料", scope: "project", limit: 1 });
    // The search waits only so long; a source it has not listed yet is still being listed, and its pieces come after.
    return { listing: found.sources.some(source => source.state === "indexing") };
  }

  /**
   * What the project holds, newest first, as cards the caller may see (the rule search applies); pieces kept from agents are not
   * listed. The way an agent looks around before it searches, as `ls` is before `grep`. No original text, so no receipts.
   */
  async list(access: KnowledgeAccess, input: KnowledgeListRequest, listing = false): Promise<KnowledgeListResponse> {
    const project = this.project(access);
    const views = await this.discoverViews(access);
    const seen = this.listed(project, visibility(views, knowledgeReader(access).project_id ?? null));
    const sources = new Map<string, { plugin_id: string; plugin_title: string; count: number }>();
    for (const card of seen) {
      const source = sources.get(card.plugin_id) ?? { plugin_id: card.plugin_id, plugin_title: card.plugin_title, count: 0 };
      source.count += 1;
      sources.set(card.plugin_id, source);
    }
    const kept = seen.filter(card => (!input.plugins?.length || input.plugins.includes(card.plugin_id)) && (!input.kinds?.length || input.kinds.includes(card.subject.kind)));
    const all = relatedFirst(kept, input.related_to ? this.related(project, kept, input.related_to) : []);
    const offset = input.offset ?? 0, limit = input.limit ?? DEFAULT_LIST;
    return { total: all.length, sources: [...sources.values()], listing, pieces: await this.activeResults(access, all.slice(offset, offset + limit).map(entryOf), views) };
  }

  /**
   * A round's catalog of the project's knowledge for a caller whose directory is `views` (§6.4): the whole of it when it is small,
   * otherwise the pieces most related to the round's words. Cards only; `total` says how many there are in all.
   */
  async catalog(projectId: string, views: readonly ActionView[], words: string, access?: KnowledgeAccess): Promise<{ total: number; whole: boolean; pieces: KnowledgeListEntry[] }> {
    const shown = this.listed(projectId, visibility(views, projectId));
    const newest = relatedFirst(shown, []).slice(0, KNOWLEDGE_CATALOG_WHOLE_PIECES).map(entryOf);
    const whole = knowledgeCatalogWhole({ pieces: newest, total: shown.length });
    const selected = whole ? newest : relatedFirst(shown, this.related(projectId, shown, words)).slice(0, KNOWLEDGE_CATALOG_RELATED).map(entryOf);
    const pieces = access ? await this.activeResults(access, selected, access.reader ? undefined : views) : selected;
    return { total: shown.length, whole: whole && pieces.length === selected.length, pieces };
  }

  /**
   * How many pieces `list` would show a caller whose directory is `views`, by source: a round starts knowing there is something
   * here to look in (PMAT-33). Counts only, no titles or text.
   */
  tally(projectId: string, views: readonly ActionView[]): { total: number; sources: Array<{ plugin_title: string; count: number }> } {
    const counts = new Map<string, number>();
    for (const card of this.listed(projectId, visibility(views, projectId))) counts.set(card.plugin_title, (counts.get(card.plugin_title) ?? 0) + 1);
    return { total: [...counts.values()].reduce((sum, count) => sum + count, 0), sources: [...counts].map(([plugin_title, count]) => ({ plugin_title, count })) };
  }

  async outline(access: KnowledgeAccess, input: KnowledgeOutlineRequest): Promise<KnowledgeOutline> {
    const context = await this.originals.read(access, namedSubject(this.options.cards, this.project(access), input.subject), knowledgeActions.outline);
    await this.assertActive(access, context.subject);
    const card = this.stored(access.caller.project_id!, context.subject);
    // Section notes are for this very text only: a card organized from another revision says nothing about it.
    const notes = new Map(card?.organized_revision === context.revision ? card.outline.map(note => [note.anchor, note.summary]) : []);
    return { subject: context.subject, revision: context.revision, title: context.title, length: context.content.length, owner_truncated: context.truncated,
      sections: outlineOf(context.content).map(({ anchor, title, level, parent, start, line, length }) => ({ anchor, title, level, parent, start, line, length, summary: notes.get(anchor) ?? null })) };
  }

  async read(access: KnowledgeAccess, input: KnowledgeReadRequest): Promise<KnowledgeReadResponse> {
    if (input.line !== undefined && (input.anchor !== undefined || input.offset !== undefined)) throw knowledgeErrors.invalid("Line reads exclude anchor and offset", { key: "common.error.invalid" });
    const context = await this.originals.read(access, namedSubject(this.options.cards, this.project(access), input.subject), knowledgeActions.read);
    if (input.expected_revision !== undefined && context.revision !== input.expected_revision) {
      throw knowledgeErrors.revision_changed("Knowledge source revision changed during the round", { key: "workbench.knowledge.error.revision-changed" }, {
        subject: context.subject,
        expected_revision: input.expected_revision,
        actual_revision: context.revision,
      });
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
    const round = roundOf(access.caller), left = this.budget.left(round), asked = input.max_chars ?? KNOWLEDGE_READ_DEFAULT_CHARS;
    const until = input.max_lines === undefined ? range.end : Math.min(range.end, afterLines(lines, start, input.max_lines, context.content.length));
    const text = cutHead(context.content.slice(start, until), Math.min(asked, left ?? asked));
    const end = start + text.length;
    this.receipt(access, [{ context, via: "read", chars: text.length }]);
    this.budget.spend(round, text.length);
    const startLine = lineAt(lines, start);
    return { subject: context.subject, ref: knowledgeRef(context.subject, "allow"), revision: context.revision, title: context.title, layer: "original", text, start, end,
      start_line: startLine, end_line: end > start ? lineAt(lines, end - 1) : startLine, total_lines: lines.length,
      remaining: until - end, owner_truncated: context.truncated, round_chars_left: left === null ? null : left - text.length };
  }

  async grep(access: KnowledgeAccess, input: KnowledgeGrepRequest): Promise<KnowledgeGrepResponse> {
    const project = this.project(access);
    const named = namedSubjects(this.options.cards, project, input.subjects);
    const patterns = [input.pattern, ...input.alternatives ?? []].map(pattern => pattern.trim()).filter(Boolean);
    if (!patterns.length || !input.pattern.trim()) throw knowledgeErrors.invalid("Missing knowledge search pattern", { key: "workbench.knowledge.error.query-required" });
    const catalog = !named.length && !input.glob, lines = input.output !== "subjects", single = named.length === 1 && !input.glob;
    if (input.from_line !== undefined && !single) throw knowledgeErrors.invalid("Line continuation requires one subject and no glob", { key: "common.error.invalid" });
    const result: Omit<KnowledgeGrepResponse, "round_chars_left"> = { matches: [], found: [], searched: 0, catalog, more: false, next_line: null, unread: [] };
    const found = input.glob ? await this.workspace.glob(access, { pattern: input.glob, ...(input.workspace_id ? { workspace_id: input.workspace_id } : {}) }, knowledgeActions.grep) : null;
    if (found) {
      result.more = found.more;
      for (const folder of found.unread) result.unread.push({ subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: `${folder.workspace_id}:${folder.path}` }, reason: folder.reason });
    }
    const picked = catalog ? await this.candidates(access, project, patterns) : null;
    result.more ||= !!picked?.more;
    const all = [...named, ...found?.files.map(file => file.subject) ?? [], ...picked?.subjects ?? []];
    const subjects = [...new Map(all.map(subject => [JSON.stringify([subject.kind, subject.id]), subject])).values()];
    const read: ({ context: ActionSubjectContext } | { error: unknown })[] = [];
    // Bound concurrent owner calls while continuing through every selected subject.
    const batchSize = 20;
    for (let offset = 0; offset < subjects.length; offset += batchSize) {
      throwIfAborted(access);
      const batch = await Promise.all(subjects.slice(offset, offset + batchSize).map(subject =>
        this.originals.read(access, subject, knowledgeActions.grep).then(context => ({ context }), (error: unknown) => ({ error }))));
      read.push(...batch);
    }
    for (const outcome of read) if ("error" in outcome) throwIfAborted(access, outcome.error);
    throwIfAborted(access);
    let left = input.limit ?? DEFAULT_GREP_LIMIT;
    // Lines found are original text: they count toward the round's fill, and the rest is left with `more`. Counts are not text.
    await access.beforeEffect?.();
    // Recheck after the other reads and the receipt's async authority check; stale text is never assembled into a result.
    const needsRecheck = this.options.sourceState && read.some(outcome => !("error" in outcome) && outcome.context.subject.kind !== WORKSPACE_FILE_SUBJECT_KIND);
    let recheckViews: readonly ActionView[] | undefined;
    if (needsRecheck) {
      try { recheckViews = await this.discoverViews(access); }
      catch (error) { throwIfAborted(access, error); }
    }
    for (let index = 0; index < read.length; index++) {
      const outcome = read[index]!;
      if ("error" in outcome) continue;
      try { await this.assertActive(access, outcome.context.subject, recheckViews); }
      catch (error) {
        throwIfAborted(access, error);
        read[index] = { error };
      }
    }
    throwIfAborted(access);
    await access.beforeEffect?.();
    const round = roundOf(access.caller), fill = lines ? this.budget.left(round) : null;
    let chars = 0;
    const given: Array<{ context: ActionSubjectContext; via: "grep"; chars: number }> = [];
    read.forEach((outcome, index) => {
      if ("error" in outcome) { result.unread.push({ subject: subjects[index]!, reason: reasonOf(outcome.error) }); return; }
      result.searched += 1;
      const { hits, more, count } = grepLines(outcome.context.content, patterns, input.context_lines ?? 1, lines ? Math.max(0, left) : 0, input.from_line);
      if (count) result.found.push({ subject: outcome.context.subject, ref: knowledgeRef(outcome.context.subject, "allow"), revision: outcome.context.revision, title: outcome.context.title, lines: count });
      if (!lines) return;
      result.more ||= more;
      let taken = 0;
      for (const hit of hits) {
        const size = [hit.text, ...hit.before, ...hit.after].join("\n").length;
        if (fill !== null && chars + size > fill) { result.more = true; result.next_line = single ? hit.line : null; break; }
        chars += size; taken += size; left -= 1;
        result.matches.push({ subject: outcome.context.subject, ref: knowledgeRef(outcome.context.subject, "allow"), revision: outcome.context.revision, ...hit });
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

  /**
   * The pieces a grep over the whole project reads: those whose indexed text the system search finds for any of the wordings,
   * in its order across all pages. Pieces kept from agents are left out rather than reported unreadable.
   */
  private async candidates(access: KnowledgeAccess, project: string, patterns: readonly string[]): Promise<{ subjects: ActionSubject[]; more: boolean }> {
    const subjects = new Map<string, ActionSubject>();
    const key = (subject: ActionSubject) => JSON.stringify([subject.kind, subject.id]);
    let more = false;
    const signals = [this.lifetime.signal, access.caller.signal, access.reader?.signal].filter((signal): signal is AbortSignal => !!signal);
    const signal = AbortSignal.any(signals);
    for (const query of patterns) {
      const pages = readPages(async ({ cursor }) => {
        const found = await this.options.search(access, { query, scope: "project", cursor });
        more ||= found.status === "partial" || found.status === "indexing";
        return { items: found.hits, next_cursor: found.next_cursor };
      }, signal);
      for await (const page of pages) for (const hit of page.items) {
        if (hit.project_id === project && !this.stored(project, hit.subject, hit.plugin_id)?.excluded) subjects.set(key(hit.subject), hit.subject);
      }
    }
    const cut = new Set((this.options.cut?.(project) ?? []).map(key));
    if (cut.size) {
      const visible = await this.visible(access);
      for (const card of this.listed(project, visible)) {
        if (cut.has(key(card.subject))) subjects.set(key(card.subject), card.subject);
      }
    }
    return { subjects: [...subjects.values()], more };
  }

  /** Files in the project's linked folders by path pattern, read with the caller's own grant to the folders (K0b). */
  async glob(access: KnowledgeAccess, input: KnowledgeGlobRequest): Promise<KnowledgeGlobResponse> {
    this.project(access);
    return this.workspace.glob(access, input, knowledgeActions.glob);
  }

  async activeResults<T extends { subject: ActionSubject }>(access: KnowledgeAccess, selected: readonly T[], views?: readonly ActionView[]): Promise<T[]> {
    return this.originals.activeResults(access, selected, views);
  }
  async assertActive(access: KnowledgeAccess, subject: ActionSubject, views?: readonly ActionView[]): Promise<void> {
    await this.originals.assertActive(access, subject, views);
  }

  /** Who got original text of which piece, written once the call is still current right before it (PMAT-12). */
  private receipt(access: KnowledgeAccess, reads: Array<{ context: ActionSubjectContext; via: "read" | "grep"; chars: number }>): void {
    const given = reads.filter(item => item.chars > 0);
    const { caller } = access, at = (this.options.clock?.() ?? new Date()).toISOString();
    for (const { context, via, chars } of given) {
      this.options.cards.addReceipt({ project_id: caller.project_id!, at, subject: context.subject, revision: context.revision, via, chars, actor_id: caller.actor_id,
        agent: caller.audit_actor_id ?? null, audience: caller.audience, call_id: caller.call_id ?? null, runtime_session_id: caller.runtime_session_id ?? null });
    }
  }

  /** The piece's card, when there is one for that owner. */
  private stored(project: string, subject: ActionSubject, pluginId?: string): KnowledgeCardRecord | null {
    const card = this.options.cards.get(project, subject);
    return card && (pluginId === undefined || card.plugin_id === pluginId) ? card : null;
  }

  /** The rule a caller may be shown a card by, from the directory of the authority it reads with. */
  private async visible(access: KnowledgeAccess): Promise<(card: KnowledgeCardRecord) => boolean> {
    const reader = knowledgeReader(access);
    return visibility(await this.discoverViews(access), reader.project_id ?? null);
  }

  private async discoverViews(access: KnowledgeAccess): Promise<readonly ActionView[]> {
    return this.options.discoverViews ? await this.options.discoverViews(access) : await access.client.discover(knowledgeReader(access));
  }

  /** The pieces a call names by subject or ref, in the caller's own project (none: refused before anything is read). */
  named(access: KnowledgeAccess, names: readonly KnowledgePieceName[]): ActionSubject[] {
    return namedSubjects(this.options.cards, this.project(access), names);
  }

  /** Those of `shown` that hold some of the words, by the indexed text and the cards' own words together. */
  private related(project: string, shown: readonly KnowledgeCardRecord[], words: string): KnowledgeCardRecord[] {
    return relatedCards(shown, [this.options.related?.(project, words, RELATED_POOL) ?? [], this.options.cards.related(project, words, RELATED_POOL)]);
  }

  /** The project's pieces as `list` shows them: not kept from agents, still in the catalog, and visible to the caller. */
  private listed(project: string, visible: (card: KnowledgeCardRecord) => boolean): KnowledgeCardRecord[] {
    return this.options.cards.list(project).filter(card => !card.excluded && card.state !== "missing" && visible(card));
  }

  /** The caller's own project; knowledge has no personal or cross-project scope. */
  private project(access: KnowledgeAccess): string {
    if (!access.caller.project_id) throw knowledgeErrors.scope("Knowledge read requires a project", { key: "workbench.knowledge.error.project-required" });
    return access.caller.project_id;
  }

}

/** Owns original-source access and its current-state boundary; listing/ranking and round budgets stay in KnowledgeService. */
class KnowledgeSourceReader {
  constructor(private readonly options: Pick<KnowledgeServiceOptions, "cards" | "sourceState" | "discoverViews">, private readonly workspace: KnowledgeWorkspace) {}
  private project(access: KnowledgeAccess): string {
    if (!access.caller.project_id) throw knowledgeErrors.scope("Knowledge read requires a project", { key: "workbench.knowledge.error.project-required" });
    return access.caller.project_id;
  }
  private stored(project: string, subject: ActionSubject): KnowledgeCardRecord | null { return this.options.cards.get(project, subject); }
  private async discoverViews(access: KnowledgeAccess): Promise<readonly ActionView[]> {
    return this.options.discoverViews ? await this.options.discoverViews(access) : await access.client.discover(knowledgeReader(access));
  }
  /** A bounded selection only; discovers once per call for this caller's views and never caches status as authority (C-09). */
  async activeResults<T extends { subject: ActionSubject }>(access: KnowledgeAccess, selected: readonly T[], views?: readonly ActionView[]): Promise<T[]> {
    if (!selected.length) return [];
    const project = this.project(access);
    let sharedViews = views;
    if (!sharedViews && this.options.sourceState && selected.some(item => item.subject.kind !== WORKSPACE_FILE_SUBJECT_KIND && !this.stored(project, item.subject)?.excluded)) {
      try { sharedViews = await this.discoverViews(access); }
      catch (error) { throwIfAborted(access, error); }
    }
    const active: T[] = [];
    for (const item of selected) {
      throwIfAborted(access);
      try { await this.assertActive(access, item.subject, sharedViews); active.push(item); }
      catch (error) {
        throwIfAborted(access, error);
        /* Unknown, archived and refused results are withheld alike. */
      }
    }
    return active;
  }

  async assertActive(access: KnowledgeAccess, subject: ActionSubject, views?: readonly ActionView[]): Promise<void> {
    if (subject.kind === WORKSPACE_FILE_SUBJECT_KIND) return;
    const card = this.stored(this.project(access), subject);
    if (card?.excluded) throw knowledgeErrors.excluded("Knowledge source excluded from AI access", { key: "workbench.knowledge.error.excluded" });
    if (!this.options.sourceState) return;
    const state = await this.options.sourceState(access, subject, card ? knowledgeCardSource(card) : undefined, views);
    if (state !== undefined && state !== "active") throw knowledgeErrors.unreadable("Knowledge source is not confirmed active", { key: "workbench.knowledge.error.inactive" });
  }

  /** Whether a reader of this kind is offered to the caller, so a refusal is about the id and not about the kind. */
  private async readable(caller: ActionCallContext, access: KnowledgeAccess, subject: ActionSubject): Promise<boolean> {
    let views: readonly ActionView[];
    try {
      views = this.options.discoverViews ? await this.options.discoverViews({ ...access, reader: caller }) : await access.client.discover(caller);
    } catch (error) {
      throwIfAborted(access, error);
      return false;
    }
    return views.some(view => isSubjectReader(view.action) && view.action.subject_kinds.includes(subject.kind) && view.availability.available);
  }

  /**
   * The piece as its owner has it now for this caller; an owner's refusal keeps its own code. A reader that returns a continuation is
   * read until the final page, all pages from one revision; one that does not gives its first page.
   */
  async read(access: KnowledgeAccess, subject: ActionSubject, origin: { capability_id: string }): Promise<ActionSubjectContext> {
    const project = this.project(access);
    if (subject.kind === WORKSPACE_FILE_SUBJECT_KIND) return this.workspace.file(access, subject, origin);
    const known = this.stored(project, subject);
    if (known?.excluded) throw knowledgeErrors.excluded("Knowledge source excluded from AI access", { key: "workbench.knowledge.error.excluded" });
    await this.assertActive(access, subject);
    const caller = retainActionAuthority(knowledgeReader(access), { capability_id: origin.capability_id, provider_id: KNOWLEDGE_PROVIDER_ID });
    try {
      const { context } = await resolveActionSubject(access.client, caller, subject);
      await this.assertActive(access, subject);
      return context;
    } catch (error) {
      throwIfAborted(access, error);
      // A subject no card knows, of a kind this caller may read, that its owner does not take is not a piece here: most often
      // one written differently from how it was given. Said as that, so the caller does not take the owner's refusal of the id
      // for a fault in its other arguments. A kind the caller may not read keeps the directory's own refusal (S-41).
      if (!known && error instanceof ActionError && UNKNOWN_SUBJECT_CODES.has(error.code) && await this.readable(caller, access, subject)) {
        throw knowledgeErrors.unknown("Knowledge subject not found, use the exact catalog reference", { key: "workbench.knowledge.error.missing" });
      }
      if (error instanceof ActionError) throw error;
      throw knowledgeErrors.unreadable("Knowledge source read failed", { key: "workbench.knowledge.error.unreadable" });
    }
  }
}
export { KNOWLEDGE_HOME_TABLES, openKnowledgeCards } from "./cards-store.js";
