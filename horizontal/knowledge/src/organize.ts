import { ActionError, type ActionCallContext, type ActionSubject, type SearchOpenTarget } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  knowledgeAdoption,
  type KnowledgeCardFields,
  type KnowledgeCardRecord,
  type KnowledgeCardsRequest,
  type KnowledgeCardsResponse,
  type KnowledgeCardStorePort,
  type KnowledgeEditableField,
  type KnowledgeEditRequest,
  type KnowledgeExcludeRequest,
  type KnowledgeOrganizeRequest,
  type KnowledgeOrganizeResponse,
  type KnowledgeQuota,
  type KnowledgeReceiptsRequest,
  type KnowledgeReceiptsResponse,
  type KnowledgeSectionNote,
} from "@molis-ai/molis-work-contracts/services/knowledge";
import type { SearchIndexPort } from "@molis-ai/molis-work-contracts/services/search";
import { failureReason, isAbortError, knowledgeErrors, knowledgeFailure, requireProject, sameSubject, subjectKey } from "./context.js";
import { outlineOf } from "./text.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { readTextRange } from "@molis-ai/molis-work-contracts/text-range";
import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";

/** One piece in a project's catalog, as the system search indexed it with the local person's access (spec §4.4). */
export interface KnowledgePiece {
  /** Captured by the trusted catalog owner; never persisted or supplied by a model. */
  assertCurrent?(): void;
  /** Validate the same indexed material before a later page leaves this process. */
  assertRevision?(): void;
  prepareRead?(): Promise<{ beforeDispatch(): Promise<() => void>; dispose(): void }>;
  subject: ActionSubject;
  source_key: string;
  provider_id: string;
  plugin_id: string;
  plugin_title: string;
  revision: string;
  title: string;
  summary: string;
  /** The text the owner let the index hold; empty for a `summary` source. */
  content: string;
  has_content?: boolean;
  content_chars?: number;
  content_truncated?: boolean;
  content_policy: "context" | "summary";
  updated_at: string | null;
  open: SearchOpenTarget | null;
}

function* catalogDocuments(index: Pick<SearchIndexPort, "catalog">, projectId: string) {
  let cursor: string | undefined;
  do {
    const page = index.catalog(projectId, cursor);
    yield* page.entries;
    cursor = page.next_cursor ?? undefined;
  } while (cursor !== undefined);
}

/** A project's catalog: every document the search index holds for it, with the source that lists it. */
export function knowledgeCatalog(index: Pick<SearchIndexPort, "catalog" | "document" | "sources">, projectId: string): KnowledgePiece[] {
  const sources = new Map(index.sources().filter(source => source.project_id === projectId).map(source => [source.source_key, source]));
  const pieces: KnowledgePiece[] = [];
  for (const document of catalogDocuments(index, projectId)) {
    const source = sources.get(document.source_key);
    if (!source) continue;
    let body: string | undefined;
    pieces.push({ subject: { kind: document.kind, id: document.object_id }, source_key: document.source_key, provider_id: source.provider_id, plugin_id: source.plugin_id,
      plugin_title: source.title, revision: document.revision, title: document.title, summary: document.summary,
      has_content: document.has_content, content_chars: document.content_chars,
      ...(document.content_truncated ? { content_truncated: true } : {}),
      assertRevision() {
        const current = index.document(document.source_key, document.kind, document.object_id);
        if (!current || current.revision !== document.revision || current.content_policy !== "context")
          throw new ActionError("actions.forbidden", "Knowledge source changed", { text_key: "workbench.knowledge.error.source-changed" });
      },
      get content() {
        if (body !== undefined) return body;
        const current = index.document(document.source_key, document.kind, document.object_id);
        if (!current || current.revision !== document.revision) throw new ActionError("actions.forbidden", "Knowledge source provider changed", { text_key: "workbench.knowledge.error.source-changed" });
        return body = current.content;
      },
      content_policy: document.content_policy, updated_at: document.updated_at, open: document.open });
  }
  return pieces;
}

/** Metadata suffices to find pieces whose indexed text was cut, without reading their bodies. */
export function knowledgeCutPieces(index: Pick<SearchIndexPort, "catalog">, projectId: string): ActionSubject[] {
  const subjects: ActionSubject[] = [];
  for (const document of catalogDocuments(index, projectId)) {
    if (document.content_truncated) subjects.push({ kind: document.kind, id: document.object_id });
  }
  return subjects;
}

/** What the model is given for one piece: its title, its text (or each section's opening when it is long) and the section anchors. */
export interface KnowledgeDraftInput {
  title: string; summary: string; text: string; sections: Array<{ anchor: string; title: string; offset?: number }>;
  /** Total from this source revision when only a prefix of its anchors is shown. */
  section_count?: number;
  material?: { id: string; delivery: "on-demand"; length: number; owner_truncated?: true };
}
interface DraftReader {
  read(id: string, offset: number, length?: number): Promise<{ text: string; next: number | null }>;
  prepare(): Promise<void>;
  assertCurrent(): void;
}
/** What a model wrote for one piece: only a title and a brief are certain; keywords and section notes may be missing or partial. */
export interface KnowledgeDraft { unstructured_reply?: true; title: string; brief: string; keywords?: string[]; sections?: Array<{ anchor?: string; summary?: string }> }
export type KnowledgeWriter = (input: KnowledgeDraftInput, signal?: AbortSignal, beforeDispatch?: () => void, reader?: DraftReader) => Promise<KnowledgeDraft>;

export interface KnowledgeSource { provider_id: string; plugin_id: string; source_key: string; state_required?: true }
export type KnowledgeSourceState = "active" | "archived" | "deleted" | "unknown" | undefined;
/** This token selects conservative retention, never grants authority or proves an installation generation. */
export const contentRevision = (revision: string | null): boolean => revision?.startsWith("content-v1:") === true;
export function knowledgeCardSource(card: KnowledgeCardRecord): KnowledgeSource {
  return { provider_id: card.provider_id, plugin_id: card.plugin_id, source_key: card.source_key,
    ...(contentRevision(card.revision) || contentRevision(card.organized_revision) ? { state_required: true as const } : {}) };
}

/**
 * A project's catalog now, and which of its live sources it does not hold completely. `unsettled` names sources whose owner
 * lists them but whose complete pass the index does not hold yet (an emptied index after a Home restore or a rebuild, a first
 * pass that has not finished, a pass that failed): a card from one of them is neither removed nor marked missing.
 */
export interface KnowledgeCatalogSnapshot {
  pieces: KnowledgePiece[];
  unsettled: ReadonlySet<string>;
  /** Same-pass owner state check reusing this catalog snapshot's discovered directory views (still live-invokes owner state actions, C-09). */
  sourceState?(source: KnowledgeSource, subject: ActionSubject): Promise<KnowledgeSourceState>;
}

export interface KnowledgeOrganizerOptions {
  store: KnowledgeCardStorePort;
  /** The project's catalog now; null when there is none to judge by (no owner authority, closing). */
  catalog(projectId: string): Promise<KnowledgeCatalogSnapshot | null>;
  /** Undefined only for a current, available provider that does not adopt owner state. Failures are unknown. */
  sourceState?(projectId: string, source: KnowledgeSource, subject: ActionSubject): Promise<KnowledgeSourceState>;
  /** The model that writes a project's cards now; null when there is none, and pending cards wait for one. Which project it writes for goes on the usage record. */
  writer(projectId: string | null): KnowledgeWriter | null;
  /** An explicitly configured daily allowance. Without one, usage is recorded and organizing continues. */
  quota?: { pieces: number; chars: number };
  /** Which pieces of a project are the same content as another (a message, and the matters it stands as): the person keeps them from AI together. Nothing while the project is closed. */
  sameContent?(projectId: string): ((subject: ActionSubject) => (other: ActionSubject) => boolean) | undefined;
  clock?: () => Date;
  onError?(error: unknown, where: string): void;
}

/** Initial preview measured in K1 (§14); the full owner-provided text remains available for this Run. */
export const ORGANIZE_TEXT_CHARS = 12_000;
/** Text shorter than this gets a card but no outline. */
export const OUTLINE_MIN_CHARS = 2_000;
const MAX_NOTES = 60;
const MAX_SOURCE_CHANGED_RETRIES = 2;

/** What a model wrote for a card, folded onto one line. */
const cardText = (value: unknown) => (typeof value === "string" ? value : "").replace(/\s+/gu, " ").trim();
/** What the owner named and described a piece as (often the person's own title): kept as written, only the outer blank trimmed. */
const ownText = (value: string) => value.trim();
const sameFields = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A piece organizing has nothing to read in: its owner shares only a title and summary, or no text could be read out of it (an
 * image, a binary file). Its card is listed as its owner describes it, and nothing of it goes to the model.
 */
const bare = (piece: KnowledgePiece) => piece.content_policy === "summary" || !(piece.has_content ?? !!piece.content.trim());

/** A new card for a piece: a bare piece is listed as its owner describes it; the rest wait for organizing. */
export function cardFor(projectId: string, piece: KnowledgePiece): KnowledgeCardRecord {
  const listed = bare(piece);
  return { project_id: projectId, subject: piece.subject, source_key: piece.source_key, provider_id: piece.provider_id, plugin_id: piece.plugin_id, plugin_title: piece.plugin_title,
    content_policy: piece.content_policy, revision: piece.revision, organized_revision: null, state: listed ? "listed" : "pending",
    title: ownText(piece.title), brief: listed ? ownText(piece.summary) : "", keywords: [], outline: [], edited: [], suggestion: null,
    excluded: false, error: null, updated_at: piece.updated_at, organized_at: null, open: piece.open };
}

/** The card as the catalog lists the piece now: where it is and its revision; its state follows the revision. */
export function cardSeen(card: KnowledgeCardRecord, piece: KnowledgePiece): KnowledgeCardRecord {
  // Existing opaque organized cards have no proof that their old material equals this content token. A person's named
  // organize request clears organized_revision; only that existing explicit path adopts the current material.
  if (contentRevision(piece.revision) && card.organized_revision !== null && !contentRevision(card.organized_revision)) {
    return { ...card, state: "failed", error: JSON.stringify({ code: "knowledge.revision_changed", text_key: "workbench.knowledge.error.revision-unknown" }) };
  }
  const next: KnowledgeCardRecord = { ...card, source_key: piece.source_key, provider_id: piece.provider_id, plugin_id: piece.plugin_id, plugin_title: piece.plugin_title,
    content_policy: piece.content_policy, revision: piece.revision, updated_at: piece.updated_at, open: piece.open };
  if (bare(piece)) {
    // Nothing of its text was organized: the owner's own title and summary, unless the person wrote their own.
    const own = { title: ownText(piece.title), brief: ownText(piece.summary) };
    return { ...next, state: "listed", outline: [], organized_revision: null,
      title: card.edited.includes("title") ? card.title : own.title, brief: card.edited.includes("brief") ? card.brief : own.brief };
  }
  if (card.state === "listed" || card.state === "missing" || card.revision !== piece.revision || card.content_policy !== piece.content_policy) {
    return { ...next, state: next.organized_revision === piece.revision ? "ready" : "pending", error: null };
  }
  return next;
}

/** Short pieces travel whole. A long piece has an initial preview and positions in the same revision for later reads. */
export function draftInput(piece: KnowledgePiece): KnowledgeDraftInput {
  const outline = piece.content.length >= OUTLINE_MIN_CHARS ? outlineOf(piece.content) : [];
  const sections = outline.slice(0, MAX_NOTES);
  const long = piece.content.length > ORGANIZE_TEXT_CHARS;
  const heads = sections.length >= 2 ? sections.map(section => ({ anchor: section.anchor, title: section.title, ...(long ? { offset: section.start } : {}) })) : [];
  const sectionInfo = { sections: heads, ...(outline.length > sections.length ? { section_count: outline.length } : {}) };
  const material = long ? { material: { id: "source", delivery: "on-demand" as const, length: piece.content.length, ...(piece.content_truncated ? { owner_truncated: true as const } : {}) } } : {};
  if (piece.content.length <= ORGANIZE_TEXT_CHARS || heads.length < 2) {
    return { title: piece.title, summary: piece.summary, text: cutHead(piece.content, ORGANIZE_TEXT_CHARS), ...sectionInfo, ...material };
  }
  const each = Math.max(200, Math.floor(ORGANIZE_TEXT_CHARS / sections.length));
  const text = cutHead(sections.map(section => `[${section.anchor}] ${cutHead(piece.content.slice(section.start, section.start + section.own), each)}`).join("\n\n"), ORGANIZE_TEXT_CHARS);
  return { title: piece.title, summary: piece.summary, text, ...sectionInfo, ...material };
}

/**
 * The card after organizing one revision. Fields the person edited keep their words; what organizing would write for them,
 * when it differs, waits in `suggestion` for the person to adopt. `content` is the piece's text at that revision.
 */
export function cardOrganized(card: KnowledgeCardRecord, input: KnowledgeDraftInput, draft: KnowledgeDraft, at: string, content = ""): KnowledgeCardRecord {
  const proposed: KnowledgeCardFields = { title: cardText(draft.title) || card.title, brief: draft.unstructured_reply ? draft.brief : cardText(draft.brief),
    keywords: [...new Set((Array.isArray(draft.keywords) ? draft.keywords : []).map(word => cardText(word)).filter(Boolean))] };
  const heads = new Map(input.sections.map(section => [section.anchor, section.title]));
  const outline: KnowledgeSectionNote[] = [];
  for (const note of Array.isArray(draft.sections) ? draft.sections : []) {
    const anchor = note?.anchor, title = anchor === undefined ? undefined : heads.get(anchor), summary = cardText(note?.summary);
    if (anchor === undefined || title === undefined || !summary || outline.some(item => item.anchor === anchor)) continue;
    outline.push({ anchor, title, summary });
  }
  // A long piece's later sections were not put to the model: they are listed by their titles, so the card's contents run to the end.
  if (input.section_count) outline.push(...outlineOf(content).slice(input.sections.length).map(({ anchor, title }) => ({ anchor, title, summary: "" })));
  const kept = (field: KnowledgeEditableField) => card.edited.includes(field);
  const next: KnowledgeCardRecord = { ...card, outline, unstructured_reply: draft.unstructured_reply === true, organized_revision: card.revision, state: "ready", error: null, organized_at: at,
    title: kept("title") ? card.title : proposed.title, brief: kept("brief") ? card.brief : proposed.brief, keywords: kept("keywords") ? card.keywords : proposed.keywords };
  const suggestion: Partial<KnowledgeCardFields> = {};
  if (kept("title") && card.title !== proposed.title) suggestion.title = proposed.title;
  if (kept("brief") && card.brief !== proposed.brief) suggestion.brief = proposed.brief;
  if (kept("keywords") && !sameFields(card.keywords, proposed.keywords)) suggestion.keywords = proposed.keywords;
  next.suggestion = Object.keys(suggestion).length ? suggestion : null;
  return next;
}

/**
 * Organizes a project's pieces into cards (spec §5): the catalog decides what is there, a piece is organized once per revision,
 * one at a time per project, within the day's allowance. Nothing is organized without a model; a `summary` piece never reaches one.
 */
export class KnowledgeOrganizer {
  private readonly running = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();
  private readonly removed = new Set<string>();
  private readonly controllers = new Map<string, AbortController>();
  private closed = false;

  constructor(private readonly options: KnowledgeOrganizerOptions) {}

  /** Bring cards in line with the catalog, then organize what waits. Calls for a project that is already running fold into one more pass. */
  kick(projectId: string): Promise<void> {
    if (this.closed || this.removed.has(projectId)) return Promise.resolve();
    const current = this.running.get(projectId);
    if (current) { this.again.add(projectId); return current; }
    const controller = new AbortController();
    this.controllers.set(projectId, controller);
    const pass = (async () => {
      let retries = 0;
      do {
        this.again.delete(projectId);
        try {
          const initialCatalog = await this.reconcilePass(projectId);
          if (!controller.signal.aborted) await this.organizePending(projectId, controller.signal, initialCatalog ?? undefined);
          retries = 0;
        } catch (error) {
          if (controller.signal.aborted || this.closed || this.removed.has(projectId)) return;
          if (error instanceof ActionError && error.code === "knowledge.source_changed" && retries < MAX_SOURCE_CHANGED_RETRIES) {
            retries += 1;
            this.again.add(projectId);
            continue;
          }
          this.options.onError?.(error, "knowledge.organize");
        }
      } while (this.again.has(projectId) && !controller.signal.aborted);
    })().finally(() => {
      this.running.delete(projectId); this.controllers.delete(projectId);
    });
    this.running.set(projectId, pass);
    return pass;
  }

  /** Resolves once no pass runs for the project, including a pass a `kick` folded in while it waited. */
  async idle(projectId: string): Promise<void> {
    for (let pass = this.running.get(projectId); pass; pass = this.running.get(projectId)) await pass.catch(() => undefined);
  }

  /**
   * Cards for every piece in the catalog; a card whose piece left a completely listed source goes, unless the person edited or
   * kept it back. A source not completely listed now says nothing about what left it, so its cards stay as they are.
   */
  async reconcile(projectId: string): Promise<void> {
    await this.reconcilePass(projectId);
  }

  private async reconcilePass(projectId: string): Promise<KnowledgeCatalogSnapshot | null> {
    if (this.closed || this.removed.has(projectId)) return null;
    const store = this.options.store;
    const catalog = await this.options.catalog(projectId);
    if (!catalog || this.closed || this.removed.has(projectId)) return null;
    const { pieces, unsettled } = catalog;
    const cards = new Map(store.list(projectId).map(card => [subjectKey(card.subject), card]));
    const kept = [...cards.values()].filter(card => card.excluded);
    let same: ReturnType<NonNullable<KnowledgeOrganizerOptions["sameContent"]>> | null = null;
    /** A piece that comes in later is kept from AI too when it is the content of one that is. */
    const keptWith = (subject: ActionSubject) => {
      if (!kept.length) return false;
      if (same === null) same = this.options.sameContent?.(projectId);
      const is = same?.(subject);
      return is !== undefined && kept.some(card => is(card.subject));
    };
    // The pieces of one catalog share their check, and nothing can be taken back while this loop runs: it never pauses. Each check runs once.
    for (const check of new Set(pieces.map(piece => piece.assertCurrent))) check?.();
    // The search index inserts sources concurrently. Its row order is not a stable order for new card IDs.
    for (const piece of [...pieces].sort((left, right) =>
      compareCodeUnits(left.subject.kind, right.subject.kind)
      || compareCodeUnits(left.subject.id, right.subject.id)
      || compareCodeUnits(left.source_key, right.source_key))) {
      const card = cards.get(subjectKey(piece.subject));
      cards.delete(subjectKey(piece.subject));
      const next = card
        ? (card.excluded ? cardSeen(card, piece) : { ...cardSeen(card, piece), excluded: keptWith(piece.subject) })
        : { ...cardFor(projectId, piece), excluded: keptWith(piece.subject) };
      if (!card || !sameFields(card, next)) store.put(next);
    }
    let yielded = false;
    for (const card of cards.values()) {
      if (unsettled.has(card.source_key)) continue;
      yielded = true;
      const state = await this.state(projectId, knowledgeCardSource(card), card.subject, catalog);
      if (this.closed || this.removed.has(projectId)) return null;
      const current = store.get(projectId, card.subject);
      if (!current || current.source_key !== card.source_key) continue;
      if (state === "deleted" || state === undefined && !current.edited.length && !current.excluded) store.remove(projectId, card.subject);
      else if (current.state !== "missing") store.put({ ...current, state: "missing" });
    }
    return yielded ? null : catalog;
  }

  sameContent(projectId: string, subject: ActionSubject): ((other: ActionSubject) => boolean) | undefined { return this.options.sameContent?.(projectId)?.(subject); }

  /**
   * Named pieces are organized again from their text now. Without names, the ones that did not get done (failed, or stopped at
   * the day's allowance) wait again. `confirm` lets one more day's allowance be used today.
   */
  queue(projectId: string, subjects: readonly ActionSubject[] | undefined, confirm: boolean): number {
    if (this.closed || this.removed.has(projectId) || subjects?.length === 0) return 0;
    const store = this.options.store;
    if (confirm && this.options.quota) { const limits = this.options.quota; store.addUsage(projectId, this.day(), { extra_pieces: limits.pieces, extra_chars: limits.chars }); }
    const named = subjects === undefined ? null : new Set(subjects.map(subjectKey));
    let queued = 0;
    for (const card of store.list(projectId)) {
      if (card.state === "listed" || card.state === "missing" || card.excluded) continue;
      if (named ? !named.has(subjectKey(card.subject)) : card.state !== "failed" && card.state !== "over_quota") continue;
      store.put({ ...card, state: "pending", organized_revision: named ? null : card.organized_revision, error: null });
      queued += 1;
    }
    return queued;
  }

  quota(projectId: string): KnowledgeQuota {
    const usage = this.options.store.usage(projectId, this.day()), limits = this.options.quota;
    const limit_pieces = limits ? limits.pieces + usage.extra_pieces : null, limit_chars = limits ? limits.chars + usage.extra_chars : null;
    return { day: usage.day, used_pieces: usage.pieces, used_chars: usage.chars, limit_pieces, limit_chars, reached: (limit_pieces !== null && usage.pieces >= limit_pieces) || (limit_chars !== null && usage.chars >= limit_chars) };
  }

  /** Whether there is a text model to organize with now. */
  modelReady(): boolean { return this.options.writer(null) !== null; }

  /** Stop this deleted project's queued and running work before its owner clears the records. */
  removeProject(projectId: string): void {
    this.removed.add(projectId);
    this.again.delete(projectId);
    this.controllers.get(projectId)?.abort();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const controller of this.controllers.values()) controller.abort();
    await Promise.allSettled([...this.running.values()]);
  }

  private async organizePending(projectId: string, signal: AbortSignal, initialCatalog?: KnowledgeCatalogSnapshot): Promise<void> {
    const writer = this.options.writer(projectId);
    if (!writer) return;
    // Reuse the immediately preceding catalog snapshot only across zero-yield transitions (reconcile -> card 0, skipped cards,
    // or a post-writer fresh catalog when no external state query yielded after it); always refresh after every `writer()` call (C-09).
    let currentCatalog: KnowledgeCatalogSnapshot | null | undefined = initialCatalog;
    const getCatalog = async () => currentCatalog !== undefined ? currentCatalog : (currentCatalog = await this.options.catalog(projectId));
    // A piece kept from agents waits: its text goes to no model until the person lets agents have it again.
    for (const queued of this.options.store.list(projectId).filter(card => card.state === "pending" && !card.excluded)) {
      if (signal.aborted) return;
      const catalog = await getCatalog();
      if (signal.aborted) return;
      const piece = catalog?.pieces.find(item => subjectKey(item.subject) === subjectKey(queued.subject));
      const waiting = this.options.store.get(projectId, queued.subject);
      if (!waiting || !piece || !pendingFor(waiting, piece) || bare(piece)) continue;
      const state = await this.state(projectId, knowledgeCardSource(waiting), waiting.subject, catalog);
      if (signal.aborted || this.closed || this.removed.has(projectId)) return;
      if (state !== undefined && state !== "active") {
        currentCatalog = undefined;
        piece.assertCurrent?.();
        const current = this.options.store.get(projectId, waiting.subject);
        if (current && pendingFor(current, piece)) this.options.store.put({ ...current, state: "missing" });
        continue;
      }
      piece.assertCurrent?.();
      // Owner availability can yield to a change in the person's access setting.
      if (!pendingFor(this.options.store.get(projectId, piece.subject), piece)) continue;
      const input = draftInput(piece);
      const quota = this.quota(projectId);
      if ((quota.limit_pieces !== null && quota.used_pieces + 1 > quota.limit_pieces) || (quota.limit_chars !== null && quota.used_chars + input.text.length > quota.limit_chars)) {
        // Stop for the person: every card still waiting says so, and nothing more goes to the model today.
        this.waitForQuota(projectId);
        return;
      }
      this.options.store.addUsage(projectId, this.day(), { pieces: 1, chars: input.text.length });
      currentCatalog = undefined;
      const outcome = await this.write(projectId, piece, input, writer, signal, catalog ?? undefined).then(draft => ({ draft }), (error: unknown) => ({ error }));
      if (signal.aborted) return;
      // Refresh availability and revision, then fence the original source before any success or failure record.
      const freshCatalog = await this.options.catalog(projectId);
      if (signal.aborted) return;
      const fresh = freshCatalog?.pieces.find(item => subjectKey(item.subject) === subjectKey(piece.subject));
      piece.assertCurrent?.();
      if (!fresh || fresh.provider_id !== piece.provider_id || fresh.plugin_id !== piece.plugin_id
          || fresh.source_key !== piece.source_key || fresh.revision !== piece.revision || fresh.content_policy !== piece.content_policy) {
        currentCatalog = freshCatalog;
        continue;
      }
      fresh.assertCurrent?.();
      // The owner may have archived or removed the subject while the model wrote: then this draft is for nothing.
      const finalState = await this.state(projectId, knowledgeCardSource(waiting), waiting.subject, freshCatalog);
      if (signal.aborted || this.closed || this.removed.has(projectId)) return;
      if (finalState !== undefined && finalState !== "active") continue;
      piece.assertCurrent?.();
      fresh.assertCurrent?.();
      // The person may have queued or excluded it while the model wrote.
      const now = this.options.store.get(projectId, waiting.subject);
      if (!now || !pendingFor(now, piece)) continue;
      if ("error" in outcome && outcome.error instanceof MaterialQuotaReached) { this.waitForQuota(projectId); return; }
      this.options.store.put("draft" in outcome ? cardOrganized(now, input, outcome.draft, this.clock().toISOString(), piece.content)
        : { ...now, state: "failed", error: JSON.stringify(knowledgeFailure(outcome.error)) });
      // Carry `freshCatalog` into the next card only when `finalState` returned `undefined` without awaiting an external owner query.
      if (finalState === undefined && (!this.options.sourceState || Boolean(freshCatalog?.sourceState))) currentCatalog = freshCatalog;
    }
  }

  private waitForQuota(projectId: string): void {
    for (const card of this.options.store.list(projectId)) {
      if (card.state === "pending" && !card.excluded) this.options.store.put({ ...card, state: "over_quota" });
    }
  }

  private async write(projectId: string, piece: KnowledgePiece, input: KnowledgeDraftInput, writer: KnowledgeWriter, signal: AbortSignal, catalog?: KnowledgeCatalogSnapshot): Promise<KnowledgeDraft> {
    const check = () => { signal.throwIfAborted(); piece.assertCurrent?.(); };
    const material = input.material;
    // Only the on-demand path acquires a retained reader. Inline text revalidates its owner
    // and the card at dispatch without requiring the owner to support a second read.
    const control = material ? await piece.prepareRead?.() : undefined;
    let fence: (() => void) | undefined, overQuota = false, finished = false;
    const requirePending = () => {
      check();
      if (finished) throw new ActionError("actions.forbidden", "Knowledge organization round ended", { text_key: "workbench.knowledge.error.ended" });
      const card = this.options.store.get(projectId, piece.subject);
      if (!card || !pendingFor(card, piece))
        throw new ActionError("actions.forbidden", "Source unavailable for organization", { text_key: "workbench.knowledge.error.source-unavailable" });
      piece.assertRevision?.();
      fence?.();
      if (overQuota) throw new MaterialQuotaReached();
      return card;
    };
    const assertCurrent = () => { requirePending(); };
    const prepare = async () => {
      const card = requirePending();
      if (control) fence = await control.beforeDispatch();
      else if (catalog?.sourceState || this.options.sourceState) {
        const state = await this.state(projectId, knowledgeCardSource(card), piece.subject, catalog);
        if (state !== undefined && state !== "active") throw new ActionError("actions.forbidden", "Source unavailable for organization", { text_key: "workbench.knowledge.error.source-unavailable" });
      }
      assertCurrent();
    };
    try {
      assertCurrent();
      const draft = await writer(input, signal, assertCurrent, { prepare, assertCurrent, read: async (id, offset, length) => {
        await prepare();
        if (!material || id !== material.id) throw new ActionError("actions.input_invalid", "Material outside the organization round", { text_key: "common.error.invalid" });
        piece.assertRevision?.();
        const page = readTextRange(piece.content, offset, length);
        const quota = this.quota(projectId);
        if (quota.limit_chars !== null && quota.used_chars + page.text.length > quota.limit_chars) { overQuota = true; throw new MaterialQuotaReached(); }
        this.options.store.addUsage(projectId, this.day(), { pieces: 0, chars: page.text.length });
        return page;
      } });
      assertCurrent();
      return draft;
    } catch (error) {
      if (overQuota) throw new MaterialQuotaReached();
      throw error;
    } finally {
      finished = true;
      control?.dispose();
    }
  }

  private async state(projectId: string, source: KnowledgeSource, subject: ActionSubject, catalog?: KnowledgeCatalogSnapshot | null): Promise<KnowledgeSourceState> {
    const check = catalog?.sourceState
      ? () => catalog.sourceState!(source, subject)
      : this.options.sourceState
        ? () => this.options.sourceState!(projectId, source, subject)
        : undefined;
    if (!check) return undefined;
    try { return await check(); }
    catch (error) {
      if (isAbortError(error)) throw error;
      this.options.onError?.(error, "knowledge.source_state");
      return "unknown";
    }
  }

  private clock(): Date { return this.options.clock?.() ?? new Date(); }
  /** The day the allowance counts, on this computer's calendar (the person's day, not UTC's). */
  private day(): string { return formatLocalDate(this.clock()); }
}

function pendingFor(card: KnowledgeCardRecord | null, piece: KnowledgePiece): boolean {
  return !!card && card.state === "pending" && !card.excluded && card.source_key === piece.source_key
    && card.revision === piece.revision && card.provider_id === piece.provider_id && card.plugin_id === piece.plugin_id;
}

class MaterialQuotaReached extends Error {}

const DEFAULT_PAGE = 50;
/** The store keeps the refusal in its text column. Resolve it only for the person reading the card. */
const cardForReader = (card: KnowledgeCardRecord): KnowledgeCardRecord =>
  card.error === null ? card : { ...card, error: failureReason(JSON.parse(card.error)) };
/** The person's keywords as typed: only the outer blank of each is trimmed, and an empty or repeated one is not kept twice. */
const words = (values: readonly string[]) => [...new Set(values.map(value => value.trim()).filter(Boolean))];
const projectOf = (caller: ActionCallContext) => requireProject(caller, "Knowledge management requires a project");

/**
 * The person's management of a project's cards (spec §8.3). What the person writes on a card is theirs: the edited fields
 * are marked and organizing never writes over them; adopting a suggestion hands those fields back to organizing.
 */
export class KnowledgeCards {
  constructor(private readonly store: KnowledgeCardStorePort, private readonly organizer: KnowledgeOrganizer) {}

  /** `listing`: whether the catch-up before this list left a source still being listed (the caller's to know). */
  list(caller: ActionCallContext, input: KnowledgeCardsRequest, listing = false): KnowledgeCardsResponse {
    const project = projectOf(caller);
    const page = this.store.page(project, { ...input, limit: input.limit ?? DEFAULT_PAGE });
    return { ...page, cards: page.cards.map(cardForReader), quota: this.organizer.quota(project), model_ready: this.organizer.modelReady(), listing };
  }

  edit(caller: ActionCallContext, input: KnowledgeEditRequest): KnowledgeCardRecord {
    const card = this.card(caller, input);
    // Accept only the choices shown. Unrelated edits and ordinary saves do not depend on the card's age.
    const adopted = (input.adopt ?? []).map(({ field, seen }) => {
      if (card.suggestion?.[field] === undefined || knowledgeAdoption(card, field).seen !== seen)
        throw knowledgeErrors.revision_changed("Card field or suggestion changed", { key: "workbench.knowledge.error.suggestion-changed" });
      return field;
    });
    const next: KnowledgeCardRecord = { ...card, edited: [...card.edited] };
    const mark = (field: KnowledgeEditableField) => { if (!next.edited.includes(field)) next.edited.push(field); };
    // What the person writes is stored as written (decision 91): only the outer blank is trimmed, line breaks and spacing stay.
    if (input.title !== undefined) { next.title = input.title.trim(); mark("title"); }
    if (input.brief !== undefined) { next.brief = input.brief.trim(); mark("brief"); }
    if (input.keywords !== undefined) { next.keywords = words(input.keywords); mark("keywords"); }
    if (!next.title) throw knowledgeErrors.invalid("Knowledge card title is empty", { key: "workbench.knowledge.error.title-required" });
    // Adopting gives the field back to organizing: its suggestion becomes the field, and later organizing may change it again.
    for (const field of adopted) {
      const proposed = card.suggestion![field];
      if (field === "keywords" && Array.isArray(proposed)) next.keywords = proposed;
      else if (field === "title" && typeof proposed === "string") next.title = proposed;
      else if (field === "brief" && typeof proposed === "string") next.brief = proposed;
      next.edited = next.edited.filter(item => item !== field);
    }
    const left = { ...card.suggestion };
    for (const field of [...adopted, ...next.edited.filter(field => input[field] !== undefined)]) delete left[field];
    next.suggestion = Object.keys(left).length ? left : null;
    this.store.put(next);
    return cardForReader(next);
  }

  /**
   * A piece let back to agents that waited is organized now; one kept back waits (its text goes to no model meanwhile). Whatever else is the same
   * content goes with it, both ways.
   */
  exclude(caller: ActionCallContext, input: KnowledgeExcludeRequest): KnowledgeCardRecord {
    const next = { ...this.card(caller, input), excluded: input.excluded }, same = this.organizer.sameContent(next.project_id, next.subject);
    const others = same ? this.store.list(next.project_id).filter(card => card.excluded !== input.excluded && same(card.subject) && !sameSubject(card.subject, next.subject)) : [];
    for (const card of [next, ...others]) this.store.put({ ...card, excluded: input.excluded });
    if (!next.excluded && [next, ...others].some(card => card.state === "pending")) void this.organizer.kick(next.project_id);
    return cardForReader(next);
  }

  organize(caller: ActionCallContext, input: KnowledgeOrganizeRequest): KnowledgeOrganizeResponse {
    const project = projectOf(caller);
    if (input.subjects?.length === 0) return { queued: 0, quota: this.organizer.quota(project) };
    const queued = this.organizer.queue(project, input.subjects, input.confirm_over_quota === true);
    void this.organizer.kick(project);
    return { queued, quota: this.organizer.quota(project) };
  }

  /** Who read which piece's original text, newest first (PMAT-12). */
  receipts(caller: ActionCallContext, input: KnowledgeReceiptsRequest): KnowledgeReceiptsResponse {
    return this.store.receipts(projectOf(caller), { ...(input.subject ? { subject: input.subject } : {}), limit: input.limit ?? DEFAULT_PAGE, offset: input.offset ?? 0 });
  }

  private card(caller: ActionCallContext, input: { subject: KnowledgeCardRecord["subject"] }): KnowledgeCardRecord {
    const card = this.store.get(projectOf(caller), input.subject);
    if (!card) throw knowledgeErrors.unknown("Knowledge card not found", { key: "workbench.knowledge.error.no-card" });
    return card;
  }
}
