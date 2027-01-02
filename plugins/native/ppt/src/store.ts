import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { sameCarriedRecord, type DeepReadonly, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRequestWriter, PartitionPluginDatabaseDeclaration, PluginSyncDeclaration, PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncAggregateDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { madeOnce, arraySchema as array, defineErrorCodes, definePluginSyncErrors, finishMappedPage, isDecimal, isIsoTimestamp, isRecord, mergeUnseenItems, objectSchema as object, pageWindow, stampItems, syncAggregateDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { PPT_PLUGIN_ID, PPT_SUBJECT_KIND, type PptChart, type PptFixedDeck, type PptFixedSlide, type PptImage, type PptPicture, type PptRecord, type PptSlide, type PptSlideInput } from "./contract.js";
import { DEFAULT_PAGE_SIZE } from "./outline-helpers.js";
import { readPicture } from "./pictures.js";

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
  /** What the caller was shown is not what the deck says any more. */
  seen_changed: "conflict",
  /** A chart's table, or one of the two columns it is drawn from, is gone. */
  chart_source_missing: "conflict",
  /** The plugin that keeps a chart's table is off or cannot be asked by this caller. */
  chart_source_stopped: "conflict",
});

const syncError = definePluginSyncErrors("ppt", {
  "ppt.error.sync_record_invalid": "ppt.error.sync-record-invalid",
} as const);

export const text = { type: "string" } as const, id = { ...text, minLength: 1, pattern: "\\S" } as const, version = { type: "integer", minimum: 1 } as const;
export const identity = { id } as const;
export const color = { ...text, pattern: "^#[0-9a-fA-F]{6}$" } as const;
export const outlineSlide = { ...object({ title: text, bullets: array(text), notes: text }), additionalProperties: false } as const;
/**
 * What a save says about a slide's picture and chart: left out, they stay; null takes them off; an object keeps them and may say them
 * differently (the picture's `alt`, the chart's `title`). New ones come from ppt.images.add and ppt.charts.set, never from here.
 */
const slideImage = { anyOf: [{ type: "null" }, object({ id: text, alt: text }, ["id"])] } as const;
const slideChart = { anyOf: [{ type: "null" }, object({ title: text }, [])] } as const;
export const slideFields = { id: text, ...outlineSlide.properties, image: slideImage, chart: slideChart } as const;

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

/** Longer than the page offers to undo a removal. */
const REMOVED_SLIDE_KEPT_MS = 10 * 60_000;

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
  CREATE TABLE presentation_pictures (
    presentation_id TEXT NOT NULL,
    id TEXT NOT NULL,
    media_type TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (presentation_id, id)
  );
  CREATE TABLE presentation_removed_slides (
    presentation_id TEXT NOT NULL,
    slide_id TEXT NOT NULL,
    slide_json TEXT NOT NULL,
    media_type TEXT,
    data TEXT,
    removed_at INTEGER NOT NULL,
    PRIMARY KEY (presentation_id, slide_id)
  );
  -- What the last write of a deck replaced, or the whole of a deleted one, to take exactly that write back. This device's own: it is not synced.
  CREATE TABLE presentation_undos (
    presentation_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    kept_at INTEGER NOT NULL,
    body_json TEXT NOT NULL
  );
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

// The same structural id must round-trip through a local edit, a move and personal sync.
const slideId = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim()) && !exceedsCharacters(value, 80);

export const pptAggregates: readonly SyncAggregateDefinition[] = [{
  kind: PPT_SUBJECT_KIND, copy: { kind: `${PPT_PLUGIN_ID}:${PPT_SUBJECT_KIND}` }, table: "presentations",
  columns: ["id", "title", "description", "color_primary", "color_background", "color_text", "slides_json", "created_at", "updated_at"],
  children: [{ table: "presentation_pictures", parent: "presentation_id", columns: ["presentation_id", "id", "media_type", "data"], orderBy: "id" }], versionColumn: "version",
  validate({ record: r, children }) {
    const pictures = new Map<string, { width: number; height: number }>();
    for (const row of children.presentation_pictures ?? []) {
      const picture = readPicture(row.data);
      checkSync(typeof row.id === "string" && row.id && !pictures.has(row.id) && picture && picture.media_type === row.media_type);
      pictures.set(row.id, { width: picture.width, height: picture.height });
    }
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
      checkSync(slideId(s.id) && !ids.has(s.id)); ids.add(s.id);
      checkSync(s.order === i + 1 && typeof s.title === "string" && typeof s.notes === "string");
      checkSync(Array.isArray(s.bullets) && s.bullets.every((v: unknown) => typeof v === "string"));
      if (s.image !== undefined) {
        const image = imageOf(s.image), picture = image && pictures.get(image.id);
        checkSync(image && picture && image.width === picture.width && image.height === picture.height);
      }
      checkSync(s.chart === undefined || chartOf(s.chart));
    });
  },
}];

export const pptSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "presentations", history_preview: "slides", title: "演示稿", schema_version: 1, requires: [],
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

/** How long a write can be taken back, and a deleted deck is kept. */
const UNDO_KEPT_MS = 30 * 24 * 60 * 60_000;

/** The deck as it was, with the pictures that write took out (a deletion: all of them). `made`: the write made the deck. */
type KeptUndo = { readonly made: true } | { readonly before: PptRow; readonly pictures: readonly (PptPicture & { readonly id: string })[]; readonly deleted?: true };

const DEFAULT_PRIMARY = "#5e6ad2";
const DEFAULT_BACKGROUND = "#fcfcfb";
const DEFAULT_TEXT = "#292a2e";

/** The SQL the store runs: its own connection, or the library the Runtime gives the plugin, read or inside one write transaction. */
export type PptSqlValue = string | number | null;
export interface PptSql {
  get(sql: string, parameters?: readonly PptSqlValue[]): Readonly<Record<string, unknown>> | null | undefined;
  all(sql: string, parameters?: readonly PptSqlValue[]): readonly Readonly<Record<string, unknown>>[];
  run(sql: string, parameters?: readonly PptSqlValue[]): { changes: number | bigint };
  readonly requests: PluginRequestWriter;
}

/** Where the actions read and write: reads run on their own; a write waits for the call's authority. Each writing Store operation is already one transaction through the injected `atomically`; the Runtime adapter will bind the Store inside its one `database.transaction`. */
export interface PptStores {
  readonly ui?: Pick<PluginUiClient, "invalidate">;
  read<T>(run: (store: PptStore) => T): T;
  write<T>(run: (store: PptStore) => T): Promise<T>;
}

/** One partition's decks: the library is that partition's own, so a record's `project_id` is the partition this store was opened for. */
export class PptStore {
  constructor(private readonly db: PptSql, readonly partition: string, private readonly atomically: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}, private readonly changed?: (id: string) => void) {}

  /** The version this call's write made of a deck, which `restore` takes back. A call answered again, or one that changed nothing, has none. */
  readonly wrote = new Map<string, number>();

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
    return this.once("create", requestId, { title }, () => this.create({ title }));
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
    return this.atomically(() => this.updated(id, patch));
  }

  private updated(id: string, patch: DeepReadonly<Omit<PptUpdate, "id">>): PptRecord {
    const current = this.get(id);
    this.db.run("DELETE FROM presentation_removed_slides WHERE removed_at < ?", [Date.now() - REMOVED_SLIDE_KEPT_MS]);
    const back = new Map((patch.slides ?? []).flatMap(slide => {
      const removed = slide.id && !current.slides.some(own => own.id === slide.id) ? this.removedSlide(id, slide.id) : undefined;
      return removed ? [[removed.slide.id, removed] as const] : [];
    }));
    const version = current.version + 1;
    const colorOf = (next: string | undefined, prev: string) => next !== undefined ? checkedColor(next).toLowerCase() : prev;
    const next: PptRecord = {
      ...current, title: patch.title?.trim() ?? current.title,
      description: patch.description ?? current.description,
      color_primary: colorOf(patch.color_primary, current.color_primary),
      color_background: colorOf(patch.color_background, current.color_background),
      color_text: colorOf(patch.color_text, current.color_text),
      slides: patch.slides !== undefined ? mergeSlides(current.slides, patch.slides, patch.read_version, patch.edited, version, [...back.values()].map(({ slide }) => slide)) : current.slides,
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
    for (const slide of current.slides) if ((slide.image || slide.chart) && !next.slides.some(kept => kept.id === slide.id)) this.keepRemoved(id, slide);
    for (const slide of next.slides) {
      const picture = back.get(slide.id)?.picture;
      if (picture && slide.image?.id === picture.id) this.keepPicture(id, picture.id, picture);
      if (back.has(slide.id)) this.db.run("DELETE FROM presentation_removed_slides WHERE presentation_id = ? AND slide_id = ?", [id, slide.id]);
    }
    this.write(next, false, current.version);
    return next;
  }

  /** What a removed slide showed stays for as long as the page offers to undo that, because a save never carries it (`keptVisuals`). */
  private keepRemoved(id: string, slide: PptSlide): void {
    const picture = slide.image && this.picture(id, slide.image.id);
    this.db.run("INSERT OR REPLACE INTO presentation_removed_slides (presentation_id, slide_id, slide_json, media_type, data, removed_at) VALUES (?, ?, ?, ?, ?, ?)",
      [id, slide.id, JSON.stringify(slide), picture?.media_type ?? null, picture?.data ?? null, Date.now()]);
  }

  private removedSlide(id: string, slideId: string): { readonly slide: PptSlide; readonly picture?: PptPicture & { readonly id: string } } | undefined {
    const row = this.db.get("SELECT slide_json, media_type, data FROM presentation_removed_slides WHERE presentation_id = ? AND slide_id = ?", [id, slideId]);
    if (!row) return undefined;
    const slide = JSON.parse(String(row.slide_json)) as PptSlide;
    return { slide, ...(slide.image && row.data !== null ? { picture: { id: slide.image.id, media_type: row.media_type as PptPicture["media_type"], data: String(row.data) } } : {}) };
  }

  /** Puts a new picture on one slide in place of the one it has. */
  addPicture(id: string, slideId: string, data: string, alt: string): PptRecord {
    const picture = readPicture(data);
    if (!picture) throw pptErrors.invalid("The picture is not a PNG, JPEG or GIF file", { key: "ppt.image.unsupported" });
    return this.atomically(() => {
      const image = { id: crypto.randomUUID(), alt: alt.trim(), width: picture.width, height: picture.height };
      this.keepPicture(id, image.id, picture);
      return this.place(id, new Map([[slideId, slide => ({ ...slide, image })]]));
    });
  }

  /** Puts the figures just read on the slides they were read for. With `expected`, a slide whose chart was changed meanwhile keeps that one. */
  setCharts(id: string, charts: ReadonlyMap<string, { readonly chart: PptChart; readonly expected?: PptChart }>): PptRecord {
    return this.atomically(() => this.place(id, new Map([...charts].map(([slideId, { chart, expected }]) =>
      [slideId, slide => expected && JSON.stringify(slide.chart) !== JSON.stringify(expected) ? slide : { ...slide, chart }]))));
  }

  /** Changes what is seen on some slides; the words and every other slide stay as they are. */
  private place(id: string, changes: ReadonlyMap<string, (slide: PptSlide) => PptSlide>): PptRecord {
    const current = this.get(id), version = current.version + 1;
    for (const slideId of changes.keys()) if (!current.slides.some(slide => slide.id === slideId)) throw pptErrors.not_found("Slide not found", { key: "ppt.error.slide-gone" });
    const slides = current.slides.map(slide => {
      const changed = changes.get(slide.id)?.(slide);
      if (!changed || sameSlide(changed, slide)) return slide;
      // A copy a save kept is the person's own slide once they change it.
      const { copy_of: _copy, ...own } = changed;
      return own;
    });
    if (slides.every((slide, index) => slide === current.slides[index])) return current;
    const next: PptRecord = { ...current, slides: stampItems(current.slides, slides, version, sameSlide), updated_at: new Date().toISOString(), version };
    this.write(next, false, current.version);
    return next;
  }

  picture(id: string, imageId: string): PptPicture {
    const row = this.db.get("SELECT media_type, data FROM presentation_pictures WHERE presentation_id = ? AND id = ?", [id, imageId]);
    if (!row) throw pptErrors.not_found("Picture not found", { key: "ppt.image.gone" });
    return row as unknown as PptPicture;
  }

  private pictures(id: string): (PptPicture & { readonly id: string })[] {
    return this.db.all("SELECT id, media_type, data FROM presentation_pictures WHERE presentation_id = ? ORDER BY id", [id]) as unknown as (PptPicture & { id: string })[];
  }

  /** Two copies of one slide share a picture, so it may be here already. */
  private keepPicture(deck: string, id: string, { media_type, data }: PptPicture): void {
    this.db.run("INSERT OR IGNORE INTO presentation_pictures (presentation_id, id, media_type, data) VALUES (?, ?, ?, ?)", [deck, id, media_type, data]);
  }

  /** The deck as it stands on its own, its pictures in it: what is fixed, copied, compared and exported. */
  fixed(id: string): PptFixedDeck {
    return withPictures(this.get(id), this.pictures(id));
  }

  private remove(id: string): boolean {
    this.db.run("DELETE FROM presentation_pictures WHERE presentation_id = ?", [id]);
    this.db.run("DELETE FROM presentation_removed_slides WHERE presentation_id = ?", [id]);
    this.db.run("DELETE FROM presentation_undos WHERE presentation_id = ?", [id]);
    return this.db.run("DELETE FROM presentations WHERE id = ?", [id]).changes === 1;
  }

  private keepUndo(id: string, version: number, body: KeptUndo): void {
    this.db.run("DELETE FROM presentation_undos WHERE kept_at < ?", [Date.now() - UNDO_KEPT_MS]);
    this.db.run("INSERT OR REPLACE INTO presentation_undos (presentation_id, version, kept_at, body_json) VALUES (?, ?, ?, ?)", [id, version, Date.now(), JSON.stringify(body)]);
    this.wrote.set(id, version);
  }

  /**
   * Takes back the write that made `version`, a deletion included, while nothing was written since. A deck that write made is deleted; without
   * a version only that is done.
   */
  restore(id: string, asked?: number): PptRecord | undefined {
    return this.atomically(() => {
      const stored = this.db.get("SELECT version FROM presentations WHERE id = ?", [id]), version = asked ?? Number(stored?.version ?? 0);
      const kept = this.db.get("SELECT body_json FROM presentation_undos WHERE presentation_id = ? AND version = ?", [id, version]);
      const body = kept && JSON.parse(String(kept.body_json)) as KeptUndo;
      if (!body || asked === undefined && !("made" in body) || ("deleted" in body ? stored : stored?.version !== version)) throw pptErrors.conflict("The presentation changed after that write", { key: "ppt.error.undo-changed" });
      if ("made" in body) { this.delete(id, version); return undefined; }
      const before = fromRow(body.before, this.partition), next = version + 1;
      for (const { id: picture, ...bytes } of body.pictures) this.keepPicture(id, picture, bytes);
      if (body.deleted) this.write({ ...before, version: next }, true);
      else this.write({ ...before, slides: stampItems(this.get(id).slides, before.slides, next, sameSlide), updated_at: new Date().toISOString(), version: next }, false);
      this.db.run("DELETE FROM presentation_undos WHERE presentation_id = ?", [id]);
      return this.get(id);
    });
  }

  /** Deletes a deck and answers the version its deletion is taken back by. */
  delete(id: string, discardVersion?: number): number {
    return this.atomically(() => {
      const current = this.get(id);
      if (discardVersion !== undefined && current.version !== discardVersion) {
        throw pptErrors.conflict("Cannot discard a changed presentation", { key: "ppt.error.discard-changed" });
      }
      const version = current.version + 1, before = this.rows("SELECT * FROM presentations WHERE id = ?", [id])[0]!, pictures = this.pictures(id);
      this.remove(id);
      this.keepUndo(id, version, { before, pictures, deleted: true });
      this.changed?.(id);
      return version;
    });
  }

  /** One deck as the record placement carries to another partition (`placement.export`); the platform carries fixed versions separately. */
  exportRecord(id: string): PlacementExport {
    const { title, description, color_primary, color_background, color_text, slides, created_at, updated_at, version } = this.get(id);
    return { subject: { kind: PPT_SUBJECT_KIND, id }, revision: String(version),
      record: { title, description, color_primary, color_background, color_text, slides_json: JSON.stringify(slides),
        pictures_json: JSON.stringify(this.pictures(id)), created_at, updated_at, version } };
  }

  /**
   * Writes a carried deck here (`placement.put`). With `targetId` (a move) it keeps its id and version, so links and recorded versions still
   * find it, replacing what an earlier attempt of the same move put; without (a copy) it is a new deck, and the same request makes the same one.
   */
  putRecord(record: PlacementRecord, requestId: string, targetId?: string): PptRecord {
    const carried = carriedDeck(record), pictures = carriedPictures(record, carried.slides);
    if (targetId === undefined) return this.copyDeck(withPictures(carried, pictures), requestId);
    return this.atomically(() => {
      // An earlier attempt of the same move already put it here: only that exact record is a replay; anything written since is kept (conflict).
      if (this.db.get("SELECT 1 FROM presentations WHERE id = ?", [targetId])) {
        // Compared with what this put would write (its own normalizing included), so a retry of the same move is found the same.
        const written = { ...record, title: carried.title, description: carried.description, color_primary: carried.color_primary,
          color_background: carried.color_background, color_text: carried.color_text, slides_json: JSON.stringify(carried.slides) };
        if (sameCarriedRecord(this.exportRecord(targetId).record, written,
          { json: ["slides_json", "pictures_json"] })) return this.get(targetId);
        throw pptErrors.conflict("Destination presentation has different content", { key: "ppt.error.destination-conflict" });
      }
      this.write({ ...carried, id: targetId, project_id: this.partition }, true);
      for (const { id, ...picture } of pictures) this.keepPicture(targetId, id, picture);
      return this.get(targetId);
    });
  }

  /** Lets a deck that went to another partition go from here (`placement.remove`), only while it is still the version carried. */
  removeCarried(id: string, revision: string): boolean {
    return this.atomically(() => {
      const row = this.db.get("SELECT version FROM presentations WHERE id = ?", [id]);
      if (!row) return false;
      if (String(row.version) !== revision) throw pptErrors.conflict("Presentation changed during the move", { key: "ppt.error.move-changed" });
      const removed = this.remove(id);
      if (removed) this.changed?.(id);
      return removed;
    });
  }

  /** Placement and fixed-version copies get their own slide identities and one receipt per request. */
  copyDeck(content: PptFixedDeck, requestId?: string, versionUuid: string | null = null): PptRecord {
    return this.once(versionUuid ? "continue" : "copy", requestId, versionUuid && { version_uuid: versionUuid }, () => {
      const now = new Date().toISOString();
      const pictures = new Map<string, PptPicture>();
      const slides = content.slides.map(({ image, ...slide }, i): PptSlide => {
        const id = crypto.randomUUID();
        if (!image) return { ...slide, id, order: i + 1 };
        const { media_type, data, ...seen } = image, own = { ...seen, id: crypto.randomUUID() };
        pictures.set(own.id, { media_type, data });
        return { ...slide, id, image: own, order: i + 1 };
      });
      const copy: PptRecord = { ...content, id: crypto.randomUUID(), project_id: this.partition, created_at: now, updated_at: now, version: 1,
        slides: stampItems([], slides, 1, sameSlide) };
      this.write(copy, true);
      for (const [id, picture] of pictures) this.keepPicture(copy.id, id, picture);
      return copy;
    });
  }

  /** A deck made from an outline another plugin hands over; one delivery makes one deck. */
  receive(requestId: string, title: string, slides: readonly PptSlideInput[]): PptRecord {
    return this.once("receive", requestId, { title, slides }, () => {
      const deck = this.update(this.create({ title }).id, { slides });
      this.keepUndo(deck.id, deck.version, { made: true });
      return deck;
    });
  }

  private once(operation: string, key: string | undefined, input: unknown, make: () => PptRecord): PptRecord {
    return this.atomically(() => madeOnce(this.db.requests, { operation, key, input }, make, id => this.get(id)));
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
      this.keepUndo(record.id, record.version, { made: true });
      this.changed?.(record.id);
      return;
    }
    const before = this.rows("SELECT * FROM presentations WHERE id = ?", [record.id])[0]!;
    const result = this.db.run("UPDATE presentations SET title = ?, description = ?, color_primary = ?, color_background = ?, color_text = ?, slides_json = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?",
      [...body, record.id, expectedVersion]);
    if (result.changes !== 1) throw pptErrors.conflict("Presentation changed before saving", { key: "ppt.error.conflict" });
    // A picture lives as long as a slide shows it.
    const unseen = "FROM presentation_pictures WHERE presentation_id = ? AND id NOT IN (SELECT value FROM json_each(?))";
    const shown = [record.id, JSON.stringify(record.slides.flatMap(({ image }) => image ? [image.id] : []))];
    this.keepUndo(record.id, record.version, { before, pictures: this.db.all(`SELECT id, media_type, data ${unseen}`, shown) as unknown as (PptPicture & { id: string })[] });
    this.db.run(`DELETE ${unseen}`, shown);
    this.changed?.(record.id);
  }
}

/** Whether two slides say the same thing: position, stamps and the copy marker are not content. */
function sameSlide(a: PptSlide, b: PptSlide): boolean {
  return a.title === b.title && a.notes === b.notes && JSON.stringify([a.bullets, a.image, a.chart]) === JSON.stringify([b.bullets, b.image, b.chart]);
}

/**
 * A saved slide list on the latest record (decision 70): what another writer added or changed after the read stays, a
 * slide both changed is kept twice (the person's, then the other as a marked copy), and every slide is stamped. `back` are slides
 * removed a moment ago that the list has again.
 */
function mergeSlides(current: readonly PptSlide[], input: readonly PptSlideInput[], readVersion: number | undefined, edited: readonly string[] | undefined, version: number,
  back: readonly PptSlide[]): PptSlide[] {
  const prior = new Map(current.map(slide => [slide.id, slide]));
  const shown = new Map([...back, ...current].map(slide => [slide.id, slide]));
  const images = new Map([...back, ...current].flatMap(({ image }) => image ? [[image.id, image]] : []));
  const body = normalizeSlides(input, slide => keptVisuals(slide, slide.id ? shown.get(slide.id) : undefined, images)).map(({ copy_of: _copy, ...slide }) => {
    const old = prior.get(slide.id);
    const known = shown.get(slide.id);
    return { ...(known && slideExtensions(known)), ...slide, ...(old?.copy_of && sameSlide(old, slide) ? { copy_of: old.copy_of } : {}) };
  });
  // A slide sent without an id is new: the id the store gives it counts as edited.
  const fresh = body.filter((_, index) => !input[index]?.id).map(slide => slide.id);
  const merged = mergeUnseenItems({ server: current, body, readVersion, edited: edited && new Set([...edited, ...fresh]), same: sameSlide, bothChanged: "keep_both", newId: () => crypto.randomUUID() }).items;
  // Two writers can each leave a nonempty list yet remove the other one's last slide. Never commit an empty deck.
  if (!merged.length) throw pptErrors.conflict("Concurrent removals would leave the presentation empty", { key: "ppt.error.conflict" });
  return stampItems(current, merged.map((slide, index) => ({ ...slide, order: index + 1 })), version, sameSlide);
}

type Visuals = Pick<PptSlide, "image" | "chart">;
const visuals = (image: PptImage | null | undefined, chart: PptChart | null | undefined): Visuals => ({ ...(image ? { image } : {}), ...(chart ? { chart } : {}) });

/**
 * A save keeps a slide's picture and chart unless it takes them off, and may rename them. The figures are never taken from a save: a chart
 * shows only what was read from its table. A picture another writer replaced or took off meanwhile has no bytes left: the slide shows what it has now.
 */
function keptVisuals(slide: PptSlideInput, prior: PptSlide | undefined, images: ReadonlyMap<string, PptImage>): Visuals {
  const known = slide.image && images.get(slide.image.id);
  // Kept exactly as written, a space at the end included: the page is still being typed in when it saves.
  return visuals(slide.image === null ? null : known ? { ...known, alt: slide.image?.alt ?? known.alt } : prior?.image,
    slide.chart === undefined ? prior?.chart : slide.chart && prior?.chart && { ...prior.chart, title: slide.chart.title ?? prior.chart.title });
}

/** A stored picture reference, or null when it is none. */
function imageOf(value: unknown): PptImage | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id || typeof value.alt !== "string") return null;
  const { id, alt, width, height } = value;
  return [width, height].every(side => Number.isSafeInteger(side) && (side as number) > 0) ? { id, alt, width: width as number, height: height as number } : null;
}

/** A stored chart, or null when it is none: its figures are decimals as text, its source names one table and its columns. */
function chartOf(value: unknown): PptChart | null {
  if (!isRecord(value) || !isRecord(value.source) || !Array.isArray(value.points) || typeof value.title !== "string" || !isIsoTimestamp(value.taken_at)) return null;
  const figure = (of: unknown): of is string | null => of === null || typeof of === "string" && isDecimal(of);
  const column = (of: unknown) => isRecord(of) && typeof of.key === "string" && typeof of.title === "string" ? { key: of.key, title: of.title } : null;
  const { table: kept } = value.source, group = column(value.source.group), added = value.source.value === null ? null : column(value.source.value);
  const table = isRecord(kept) && [kept.provider_id, kept.item_id, kept.title].every(part => typeof part === "string") ? { provider_id: kept.provider_id as string, item_id: kept.item_id as string, title: kept.title as string } : null;
  if (kept !== undefined && !table || !group || value.source.value !== null && !added || !figure(value.total)) return null;
  const points = value.points.flatMap((point): PptChart["points"] => isRecord(point) && typeof point.label === "string" && figure(point.value) && (point.rest === undefined || Number.isSafeInteger(point.rest) && (point.rest as number) > 0)
    ? [{ label: point.label, value: point.value, ...(point.rest === undefined ? {} : { rest: point.rest as number }) }] : []);
  return points.length !== value.points.length ? null : { title: value.title, points, total: value.total as string | null,
    source: { ...(table ? { table } : {}), group, value: added }, taken_at: value.taken_at as string };
}

/** A deck with the bytes of its pictures put where its slides name them. */
function withPictures(deck: Omit<PptRecord, "id" | "project_id">, pictures: readonly (PptPicture & { readonly id: string })[]): PptFixedDeck {
  const bytes = new Map(pictures.map(({ id, media_type, data }) => [id, { media_type, data }]));
  return fixedDeckContent({ ...deck, slides: deck.slides.map(({ image, ...slide }) => image ? { ...slide, image: { alt: image.alt, ...bytes.get(image.id) } } : slide) });
}

function colorFields(deck: Record<string, unknown>) {
  return {
    color_primary: checkedColor(deck.color_primary),
    color_background: checkedColor(deck.color_background),
    color_text: checkedColor(deck.color_text),
  };
}

/** The same projection in both directions. Only slide order and authored content cross the partition boundary, with each picture's bytes in place; which table a chart was read from does not. */
export function fixedDeckContent(deck: unknown): PptFixedDeck {
  const invalid = () => pptErrors.invalid("Invalid fixed presentation content", { key: "common.error.invalid" });
  if (!isRecord(deck) || typeof deck.title !== "string" || typeof deck.description !== "string" ||
    !Array.isArray(deck.slides) || !deck.slides.length) throw invalid();
  const slides = deck.slides.map((slide): PptFixedSlide => {
    if (!isRecord(slide) || typeof slide.title !== "string" || typeof slide.notes !== "string" ||
      !Array.isArray(slide.bullets) || !slide.bullets.every(b => typeof b === "string")) throw invalid();
    const chart = slide.chart === undefined ? undefined : chartOf(slide.chart), picture = isRecord(slide.image) ? readPicture(slide.image.data) : undefined;
    if (chart === null || slide.image !== undefined && !(picture && isRecord(slide.image) && typeof slide.image.alt === "string")) throw invalid();
    return { title: slide.title, bullets: slide.bullets, notes: slide.notes, ...(picture ? { image: { alt: (slide.image as { alt: string }).alt, ...picture } } : {}), ...(chart ? { chart: { ...chart, source: { group: chart.source.group, value: chart.source.value } } } : {}) };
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

/** Decision 105: preserve the fields an edit does not own, from the stored slide only. */
function slideExtensions({ id: _id, title: _title, bullets: _bullets, notes: _notes, image: _image, chart: _chart, order: _order,
  added_at_version: _added, changed_at_version: _changed, copy_of: _copy, ...fields }: PptSlide) {
  return fields;
}

function normalizeSlides(value: readonly PptSlideInput[], visualsOf: (slide: PptSlideInput) => Visuals): PptSlide[] {
  if (!Array.isArray(value)) throw pptErrors.invalid("Expected an array of slides", { key: "common.error.invalid" });
  if (value.length === 0) throw pptErrors.invalid("A presentation needs at least one slide", { key: "ppt.slide.keep-one" });
  const identities = value.flatMap((slide: PptSlideInput) => {
    if (slide.id === undefined) return [];
    if (!slideId(slide.id)) throw pptErrors.invalid("Invalid slide ID", { key: "common.error.invalid" });
    return [slide.id];
  });
  if (new Set(identities).size !== identities.length) throw pptErrors.invalid("Duplicate slide ID", { key: "common.error.invalid" });
  return value.map((slide: PptSlideInput, index) => ({
    id: slide.id || crypto.randomUUID(),
    title: String(slide.title ?? "").trim(),
    bullets: normalizeBullets(slide.bullets),
    notes: String(slide.notes ?? ""),
    ...visualsOf(slide),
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
  if (!Array.isArray(slides) || !slides.every(slide => isRecord(slide) && slideId(slide.id)
    && typeof slide.title === "string" && typeof slide.notes === "string" && Array.isArray(slide.bullets) && slide.bullets.every(item => typeof item === "string")))
    throw pptErrors.invalid("Invalid carried presentation slides", { key: "common.error.invalid" });
  const normalized = normalizeSlides(slides, carriedVisuals).map((slide, index) => ({ ...slideExtensions(slides[index]), ...slide }));
  return { title: title.trim(), description, ...colorFields(record), slides: normalized,
    created_at, updated_at, version: version as number };
}

function carriedVisuals(slide: PptSlideInput): Visuals {
  const image = slide.image === undefined ? undefined : imageOf(slide.image), chart = slide.chart === undefined ? undefined : chartOf(slide.chart);
  if (image === null || chart === null) throw pptErrors.invalid("Invalid carried slide picture or chart", { key: "common.error.invalid" });
  return visuals(image, chart);
}

/** The pictures a carried deck's slides show, checked like new ones; any other is left behind. */
function carriedPictures({ pictures_json }: PlacementRecord, slides: readonly PptSlide[]): (PptPicture & { readonly id: string })[] {
  let sent: unknown;
  try { sent = JSON.parse(String(pictures_json)); } catch { /* Refused below like any other wrong value. */ }
  if (!Array.isArray(sent)) throw pptErrors.invalid("Invalid carried pictures", { key: "common.error.invalid" });
  const held = new Map<string, unknown>();
  for (const picture of sent) {
    if (!isRecord(picture) || typeof picture.id !== "string" || held.has(picture.id))
      throw pptErrors.invalid("Invalid carried picture ID", { key: "common.error.invalid" });
    held.set(picture.id, picture.data);
  }
  // A slide and the copy a save kept of it show one picture between them.
  const used = new Map<string, NonNullable<ReturnType<typeof readPicture>>>();
  for (const { image } of slides) if (image) {
    const picture = used.get(image.id) ?? readPicture(held.get(image.id));
    if (!picture || picture.width !== image.width || picture.height !== image.height)
      throw pptErrors.invalid("A carried slide is missing its matching picture", { key: "common.error.invalid" });
    used.set(image.id, picture);
  }
  return [...used].map(([id, { data, media_type }]) => ({ id, data, media_type }));
}
