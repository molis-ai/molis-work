import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { sameCarriedRecord, type ActionExecutionContext, type DeepReadonly, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionPluginDatabaseDeclaration, PluginSyncDeclaration, PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncAggregateDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { arraySchema as array, defineErrorCodes, definePluginSyncErrors, finishMappedPage, isIsoTimestamp, isRecord, mergeUnseenItems, objectSchema as object, ownPartitionStores, pageWindow, stampItems, syncAggregateDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { DEFAULT_PAGE_SIZE, PPT_PLUGIN_ID, PPT_SUBJECT_KIND, type PptOutline, type PptRecord, type PptSlide, type PptSlideInput } from "./contract.js";

/**
 * PPT's own error codes, every one `ppt.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status
 * (SDK `actionHttpStatus`), so PPT keeps no status table of its own. Every status is the one PPT's own route answered before.
 */
export const pptErrors = defineErrorCodes("ppt", {
  invalid: "invalid",
  not_found: "not_found",
  /** The record changed since the caller read it. */
  conflict: "conflict",
  unavailable: "conflict",
});

const syncError = definePluginSyncErrors("ppt", {
  "ppt.error.sync_record_invalid": "ppt.error.sync-record-invalid",
} as const);

export const text = { type: "string" } as const, id = { ...text, minLength: 1, pattern: "\\S" } as const, version = { type: "integer", minimum: 1 } as const;
export const identity = { id } as const;
export const color = { ...text, pattern: "^#[0-9a-fA-F]{6}$" } as const;
export const outlineSlide = { ...object({ title: text, bullets: array(text), notes: text }), additionalProperties: false } as const;
export const slideFields = { id: text, ...outlineSlide.properties } as const;

export const createInput = object({ title: text }, []);
export type PptCreate = InferActionInput<typeof createInput>;
/**
 * `read_version` is the deck version the page or tool read; slides saved with it keep what was added or changed after it.
 * `edited` names the slides the person added or changed since that read; without it, every sent slide that differs counts.
 */
export const updateInput = object({ ...identity, read_version: version, edited: array(text), title: text, description: text, color_primary: color, color_background: color, color_text: color,
  /** In the order they stand here. */
  slides: { ...array(object(slideFields, [])), minItems: 1 } }, ["id"]);
export type PptUpdate = InferActionInput<typeof updateInput>;

/** The PPT baseline defines the schema for new stores and the expected version and column order for existing stores. */
const PPT_SCHEMA = `
  CREATE TABLE presentations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    color_primary TEXT NOT NULL,
    color_background TEXT NOT NULL,
    color_text TEXT NOT NULL,
    slides_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL
  );
  CREATE INDEX presentations_page ON presentations (updated_at DESC, id DESC);
  CREATE TABLE presentation_copies (request_id TEXT PRIMARY KEY, version_uuid TEXT, target_id TEXT NOT NULL, created_at TEXT NOT NULL);
`;
/**
 * Each partition (the personal space or a project) has its own copy of this library (`<partition>/libraries/<plugin_uuid>.db`), so no row names
 * its project; deleting a project takes its whole library. The platform keeps fixed versions separately.
 */
export const PPT_DATABASE: PartitionPluginDatabaseDeclaration = { deletion: { label: { key: "ppt.project-deletion.data" }, order: 40 }, version: 1,
  read_permission: "ppt:read", write_permission: "ppt:write", schema: PPT_SCHEMA };

function checkSync(value: unknown): asserts value {
  if (!value) throw syncError("invalid", "ppt.error.sync_record_invalid");
}

export const pptAggregates: readonly SyncAggregateDefinition[] = [{
  kind: PPT_SUBJECT_KIND, copy: { kind: `${PPT_PLUGIN_ID}:${PPT_SUBJECT_KIND}` }, table: "presentations",
  columns: ["id", "title", "description", "color_primary", "color_background", "color_text", "slides_json", "created_at", "updated_at"],
  children: [], versionColumn: "version",
  validate({ record: r }) {
    for (const k of ["id", "title", "description", "slides_json"]) checkSync(typeof r[k] === "string");
    checkSync(String(r.id).trim().length > 0);
    for (const k of ["created_at", "updated_at"]) checkSync(isIsoTimestamp(r[k]));
    for (const k of ["color_primary", "color_background", "color_text"]) checkSync(typeof r[k] === "string" && /^#[0-9a-f]{6}$/i.test(r[k]));
    const slides: unknown = JSON.parse(String(r.slides_json)); checkSync(Array.isArray(slides) && slides.length > 0);
    const ids = new Set<string>();
    slides.forEach((s, i) => {
      // Decision 105: keep unknown extra fields on synced slide objects so newer versions' slide properties survive round-trip.
      checkSync(isRecord(s) && ["bullets", "id", "notes", "order", "title"].every(k => Object.hasOwn(s, k)));
      // The merge stamps (packages/plugin-sdk item-merge) and the mark on a copy kept from a save both sides changed.
      for (const k of ["added_at_version", "changed_at_version"]) checkSync(s[k] === undefined || (typeof s[k] === "number" && Number.isSafeInteger(s[k]) && s[k] >= 0));
      checkSync(s.copy_of === undefined || (typeof s.copy_of === "string" && s.copy_of.length > 0));
      checkSync(typeof s.id === "string" && s.id.trim().length > 0 && !exceedsCharacters(s.id, 80) && !ids.has(s.id)); ids.add(s.id);
      checkSync(s.order === i + 1 && typeof s.title === "string" && typeof s.notes === "string");
      checkSync(Array.isArray(s.bullets) && s.bullets.every((v: unknown) => typeof v === "string"));
    });
  },
}];

export const pptSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "presentations", title: "演示稿", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", availability: "active", local_copy: true, location: { surface: PPT_PLUGIN_ID, project: true, record: 2 } },
    aggregates: syncAggregateDeclaration(pptAggregates),
  }],
};

type PptRow = {
  id: string;
  title: string;
  description: string;
  color_primary: string;
  color_background: string;
  color_text: string;
  slides_json: string;
  created_at: string;
  updated_at: string;
  version: number;
};

const DEFAULT_PRIMARY = "#5e6ad2";
const DEFAULT_BACKGROUND = "#fcfcfb";
const DEFAULT_TEXT = "#292a2e";

/** The SQL the store runs: its own connection, or the library the Runtime gives the plugin, read or inside one write transaction. */
export type PptSqlValue = string | number | null;
export interface PptSql {
  get(sql: string, parameters?: readonly PptSqlValue[]): Readonly<Record<string, unknown>> | null | undefined;
  all(sql: string, parameters?: readonly PptSqlValue[]): readonly Readonly<Record<string, unknown>>[];
  run(sql: string, parameters?: readonly PptSqlValue[]): { changes: number | bigint };
}

/** Where the actions read and write: reads run on their own; a write waits for the call's authority. Each writing Store operation is already one transaction through the injected `atomically`; the Runtime adapter will bind the Store inside its one `database.transaction`. */
export interface PptStores {
  readonly ui?: Pick<PluginUiClient, "invalidate">;
  read<T>(run: (store: PptStore) => T): T;
  write<T>(caller: ActionExecutionContext, run: (store: PptStore) => T): Promise<T>;
}

/** Reads and writes on a store opened for each run, for tests and maintenance; the caller's beforeEffect is awaited, and the Store's own `atomically` still wraps each business operation. */
export function ownPptStores(withStore: <T>(run: (store: PptStore) => T) => T): PptStores {
  return ownPartitionStores(withStore);
}

/** One partition's decks: the library is that partition's own, so a record's `project_id` is the partition this store was opened for. */
export class PptStore {
  constructor(private readonly db: PptSql, readonly partition: string, private readonly atomically: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}, private readonly changed?: (id: string) => void) {}

  recording(changed: (id: string) => void): PptStore {
    return new PptStore(this.db, this.partition, this.atomically, this.release, changed);
  }

  close(): void {
    this.release();
  }

  list(): PptRecord[] {
    return this.rows("SELECT * FROM presentations ORDER BY datetime(updated_at) DESC, title COLLATE NOCASE").map(row => fromRow(row, this.partition));
  }

  listPage(request: PageRequest): Page<PptRecord> {
    const { size, after } = pageWindow(request, DEFAULT_PAGE_SIZE, ["string", "string"] as const, reason => {
      throw pptErrors.invalid(reason === "page_size" ? "Page size is not a safe integer" : "Page cursor is not valid", { key: "common.error.invalid" });
    });
    const where = after ? "WHERE (updated_at, id) < (?, ?)" : "";
    const rows = this.rows(`SELECT * FROM presentations ${where} ORDER BY updated_at DESC, id DESC LIMIT ?`, [...(after ?? []), size + 1]);
    return finishMappedPage(rows, size, row => [row.updated_at, row.id], row => fromRow(row, this.partition));
  }

  get(id: string): PptRecord {
    const row = this.rows("SELECT * FROM presentations WHERE id = ?", [id])[0];
    if (!row) throw pptErrors.not_found("Presentation not found", { key: "ppt.error.not-found" });
    return fromRow(row, this.partition);
  }

  createOnce(title: string, requestId?: string): PptRecord {
    return this.once(requestId && "create:" + requestId, null, () => this.create({ title }));
  }

  create(input: PptCreate): PptRecord {
    const now = new Date().toISOString();
    const record: PptRecord = {
      id: crypto.randomUUID(),
      project_id: this.partition,
      title: input.title?.trim() ?? "",
      description: "",
      color_primary: DEFAULT_PRIMARY,
      color_background: DEFAULT_BACKGROUND,
      color_text: DEFAULT_TEXT,
      slides: stampItems([], [blankSlide(1)], 1, sameSlide),
      created_at: now,
      updated_at: now,
      version: 1,
    };
    this.write(record, true);
    return record;
  }

  update(id: string, patch: DeepReadonly<Omit<PptUpdate, "id">>): PptRecord {
    const current = this.get(id);
    const version = current.version + 1;
    const colorOf = (next: string | undefined, prev: string) => next !== undefined ? checkedColor(next).toLowerCase() : prev;
    const next: PptRecord = {
      ...current, title: patch.title?.trim() ?? current.title,
      description: patch.description ?? current.description,
      color_primary: colorOf(patch.color_primary, current.color_primary),
      color_background: colorOf(patch.color_background, current.color_background),
      color_text: colorOf(patch.color_text, current.color_text),
      slides: patch.slides !== undefined ? mergeSlides(current.slides, patch.slides, patch.read_version, patch.edited, version) : current.slides,
      updated_at: new Date().toISOString(),
      version,
    };
    const unchanged = next.title === current.title && next.description === current.description
      && next.color_primary === current.color_primary && next.color_background === current.color_background
      && next.color_text === current.color_text && next.slides.length === current.slides.length
      && next.slides.every((slide, i) => {
        const old = current.slides[i]!;
        return slide.id === old.id && slide.copy_of === old.copy_of && slide.order === old.order && sameSlide(slide, old);
      });
    if (unchanged) return current;
    this.write(next, false, current.version);
    return next;
  }

  delete(id: string): void {
    this.atomically(() => {
      this.get(id);
      this.db.run("DELETE FROM presentations WHERE id = ?", [id]);
      this.changed?.(id);
    });
  }

  /** One deck as the record placement carries to another partition (`placement.export`); the platform carries fixed versions separately. */
  exportRecord(id: string): PlacementExport {
    const { title, description, color_primary, color_background, color_text, slides, created_at, updated_at, version } = this.get(id);
    return { subject: { kind: PPT_SUBJECT_KIND, id }, revision: String(version),
      record: { title, description, color_primary, color_background, color_text, slides_json: JSON.stringify(slides), created_at, updated_at, version } };
  }

  /**
   * Writes a carried deck here (`placement.put`). With `targetId` (a move) it keeps its id and version, so links and recorded versions still
   * find it, replacing what an earlier attempt of the same move put; without (a copy) it is a new deck, and the same request makes the same one.
   */
  putRecord(record: PlacementRecord, requestId: string, targetId?: string): PptRecord {
    const carried = carriedDeck(record);
    if (targetId === undefined) return this.copyDeck(fixedDeckContent(carried), requestId);
    return this.atomically(() => {
      // An earlier attempt of the same move already put it here: only that exact record is a replay; anything written since is kept (conflict).
      if (this.db.get("SELECT 1 FROM presentations WHERE id = ?", [targetId])) {
        // Compared with what this put would write (its own normalizing included), so a retry of the same move is found the same.
        const written = { ...record, title: carried.title, description: carried.description, color_primary: carried.color_primary,
          color_background: carried.color_background, color_text: carried.color_text, slides_json: JSON.stringify(carried.slides) };
        if (sameCarriedRecord(this.exportRecord(targetId).record, written)) return this.get(targetId);
        throw pptErrors.conflict("Destination presentation has different content", { key: "ppt.error.destination-conflict" });
      }
      this.write({ ...carried, id: targetId, project_id: this.partition }, true);
      return this.get(targetId);
    });
  }

  /** Lets a deck that went to another partition go from here (`placement.remove`), only while it is still the version carried. */
  removeCarried(id: string, revision: string): boolean {
    return this.atomically(() => {
      const row = this.db.get("SELECT version FROM presentations WHERE id = ?", [id]);
      if (!row) return false;
      if (String(row.version) !== revision) throw pptErrors.conflict("Presentation changed during the move", { key: "ppt.error.move-changed" });
      const removed = this.db.run("DELETE FROM presentations WHERE id = ? AND version = ?", [id, row.version as number]).changes === 1;
      if (removed) this.changed?.(id);
      return removed;
    });
  }

  /** Placement and fixed-version copies get their own slide identities and one receipt per request. */
  copyDeck(content: FixedDeck, requestId?: string, versionUuid: string | null = null): PptRecord {
    const key = requestId && (versionUuid ? "continue:" : "copy:") + requestId;
    return this.once(key, versionUuid, () => {
      const now = new Date().toISOString();
      const slides = content.slides.map(({ title, bullets, notes }, i) => ({ id: crypto.randomUUID(), title, bullets, notes, order: i + 1 }));
      const copy: PptRecord = { ...content, id: crypto.randomUUID(), project_id: this.partition, created_at: now, updated_at: now, version: 1,
        slides: stampItems([], slides, 1, sameSlide) };
      this.write(copy, true);
      return copy;
    });
  }

  /** A deck made from an outline another plugin hands over; one delivery makes one deck. */
  receive(requestId: string, title: string, slides: readonly PptSlideInput[]): PptRecord {
    return this.once("receive:" + requestId, null, () => this.update(this.create({ title }).id, { slides }));
  }

  private once(key: string | undefined, versionUuid: string | null, create: () => PptRecord): PptRecord {
    return this.atomically(() => {
      if (!key) return create();
      const prior = this.db.get("SELECT target_id, version_uuid FROM presentation_copies WHERE request_id = ?", [key]);
      if (prior) {
        if (prior.version_uuid !== versionUuid) throw pptErrors.conflict("Copy request already used for another presentation version", { key: "ppt.error.copy-conflict" });
        return this.get(String(prior.target_id));
      }
      const copy = create();
      this.db.run("INSERT INTO presentation_copies (request_id, version_uuid, target_id, created_at) VALUES (?, ?, ?, ?)", [key, versionUuid, copy.id, copy.updated_at]);
      return copy;
    });
  }

  /** The one cast from the SQL rows to this store's row shape: the columns are the schema's. */
  private rows(sql: string, parameters?: readonly PptSqlValue[]): PptRow[] {
    return this.db.all(sql, parameters) as unknown as PptRow[];
  }

  private write(record: PptRecord, insert: boolean, expectedVersion = record.version - 1): void {
    const body: PptSqlValue[] = [record.title, record.description, record.color_primary, record.color_background,
      record.color_text, JSON.stringify(record.slides), record.updated_at, record.version];
    if (insert) {
      this.db.run("INSERT INTO presentations (id, title, description, color_primary, color_background, color_text, slides_json, updated_at, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [record.id, ...body, record.created_at]);
      this.changed?.(record.id);
      return;
    }
    const result = this.db.run("UPDATE presentations SET title = ?, description = ?, color_primary = ?, color_background = ?, color_text = ?, slides_json = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?",
      [...body, record.id, expectedVersion]);
    if (result.changes !== 1) throw pptErrors.conflict("Presentation changed before saving", { key: "ppt.error.conflict" });
    this.changed?.(record.id);
  }
}

/** Whether two slides say the same thing: position, stamps and the copy marker are not content. */
function sameSlide(a: PptSlide, b: PptSlide): boolean {
  return a.title === b.title && a.notes === b.notes && JSON.stringify(a.bullets) === JSON.stringify(b.bullets);
}

/**
 * A saved slide list on the latest record (decision 70): what another writer added or changed after the read stays, a
 * slide both changed is kept twice (the person's, then the other as a marked copy), and every slide is stamped.
 */
function mergeSlides(current: readonly PptSlide[], input: readonly PptSlideInput[], readVersion: number | undefined, edited: readonly string[] | undefined, version: number): PptSlide[] {
  const prior = new Map(current.map(slide => [slide.id, slide]));
  const body = normalizeSlides(input).map(({ copy_of: _copy, ...slide }) => {
    const old = prior.get(slide.id);
    return old?.copy_of && sameSlide(old, slide) ? { ...slide, copy_of: old.copy_of } : slide;
  });
  // A slide sent without an id is new: the id the store gives it counts as edited.
  const fresh = body.filter((_, index) => !input[index]?.id).map(slide => slide.id);
  const merged = mergeUnseenItems({ server: current, body, readVersion, edited: edited && new Set([...edited, ...fresh]), same: sameSlide, bothChanged: "keep_both", newId: () => crypto.randomUUID() }).items;
  return stampItems(current, merged.map((slide, index) => ({ ...slide, order: index + 1 })), version, sameSlide);
}

type FixedDeck = PptOutline & Pick<PptRecord, "description" | "color_primary" | "color_background" | "color_text">;

function colorFields(deck: Record<string, unknown>) {
  return {
    color_primary: checkedColor(deck.color_primary),
    color_background: checkedColor(deck.color_background),
    color_text: checkedColor(deck.color_text),
  };
}

/** The same projection in both directions. Only slide order and authored content cross the partition boundary. */
export function fixedDeckContent(deck: unknown): FixedDeck {
  const invalid = () => pptErrors.invalid("Invalid fixed presentation content", { key: "common.error.invalid" });
  if (!isRecord(deck) || typeof deck.title !== "string" || typeof deck.description !== "string" ||
    !Array.isArray(deck.slides) || !deck.slides.length) throw invalid();
  const slides = deck.slides.map(slide => {
    if (!isRecord(slide) || typeof slide.title !== "string" || typeof slide.notes !== "string" ||
      !Array.isArray(slide.bullets) || !slide.bullets.every(b => typeof b === "string")) throw invalid();
    return { title: slide.title, bullets: slide.bullets, notes: slide.notes };
  });
  return { title: deck.title, description: deck.description, slides, ...colorFields(deck) };
}

function fromRow(row: PptRow, partition: string): PptRecord {
  const { slides_json, ...fields } = row;
  return { ...fields, project_id: partition, slides: JSON.parse(slides_json) as PptSlide[] };
}

function blankSlide(order: number): PptSlide {
  return { id: crypto.randomUUID(), title: "", bullets: [], notes: "", order };
}

function checkedColor(value: unknown): string {
  if (typeof value !== "string" || !/^#[0-9A-Fa-f]{6}$/u.test(value)) throw pptErrors.invalid("Presentation color must be #RRGGBB", { key: "ppt.error.color-invalid" });
  return value;
}

const stamp = (key: "added_at_version" | "changed_at_version", value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? { [key]: value as number } : {};

function normalizeSlides(value: readonly PptSlideInput[]): PptSlide[] {
  if (!Array.isArray(value)) throw pptErrors.invalid("Expected an array of slides", { key: "common.error.invalid" });
  if (value.length === 0) throw pptErrors.invalid("A presentation needs at least one slide", { key: "ppt.slide.keep-one" });
  const identities = value.map((slide: PptSlideInput) => slide.id).filter(Boolean);
  if (new Set(identities).size !== identities.length) throw pptErrors.invalid("Duplicate slide ID", { key: "common.error.invalid" });
  return value.map((slide: PptSlideInput, index) => ({
    id: slide.id || crypto.randomUUID(),
    title: String(slide.title ?? "").trim(),
    bullets: normalizeBullets(slide.bullets),
    notes: String(slide.notes ?? ""),
    order: index + 1,
    // A carried or stored list keeps its stamps; a save restamps through `stampItems`.
    ...stamp("added_at_version", slide.added_at_version), ...stamp("changed_at_version", slide.changed_at_version),
    ...(typeof slide.copy_of === "string" && slide.copy_of ? { copy_of: slide.copy_of } : {}),
  }));
}

function normalizeBullets(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw pptErrors.invalid("Expected an array of slide bullets", { key: "common.error.invalid" });
  return value.map((item) => String(item ?? "").trim()).filter((item) => item.length > 0);
}

/** A carried deck's record, as `exportRecord` wrote it; checked by the same rules an edit is, before a row is written. */
function carriedDeck(record: PlacementRecord): Omit<PptRecord, "id" | "project_id"> {
  const { title, description, color_primary, color_background, color_text, slides_json, created_at, updated_at, version } = record;
  if (typeof title !== "string" || typeof description !== "string" || typeof color_primary !== "string" || typeof color_background !== "string"
    || typeof color_text !== "string" || typeof slides_json !== "string" || typeof created_at !== "string" || typeof updated_at !== "string"
    || !Number.isSafeInteger(version) || (version as number) < 1) throw pptErrors.invalid("Invalid carried presentation fields", { key: "common.error.invalid" });
  let slides: unknown;
  try { slides = JSON.parse(slides_json); } catch { throw pptErrors.invalid("Carried slides are not valid JSON", { key: "common.error.invalid" }); }
  return { title: title.trim(), description, ...colorFields(record), slides: normalizeSlides(slides as PptSlideInput[]),
    created_at, updated_at, version: version as number };
}
