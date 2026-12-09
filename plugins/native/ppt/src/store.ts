import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { finishPage, pageWindow } from "./pagination.js";
import { sameCarriedRecord, type ActionExecutionContext, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import { mergeUnseenItems, stampItems } from "@molis-ai/molis-work-plugin-sdk";
import { PPT_SUBJECT_KIND, type PptRecord, type PptSlide, type PptSlideInput } from "./contract.js";
import { pptErrors } from "./error.js";
import { PPT_DATABASE } from "./database.js";
export { PPT_DATABASE };

type PptRow = {
  id: string;
  title: string;
  untitled: number;
  description: string;
  color_primary: string;
  color_background: string;
  color_text: string;
  slides_json: string;
  created_at: string;
  updated_at: string;
  version: number;
  artifact_id?: string;
  artifact_version?: number;
  publication_pending_json?: string | null;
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
  return { read: withStore, async write(caller, run) { await caller.beforeEffect(); return withStore(run); } };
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
    const { size, after } = pageWindow(request, pptErrors.invalid);
    const where = after ? "WHERE (updated_at, id) < (?, ?)" : "";
    const rows = this.rows(`SELECT * FROM presentations ${where} ORDER BY updated_at DESC, id DESC LIMIT ?`, [...(after ?? []), size + 1]);
    return finishPage(rows.map(row => fromRow(row, this.partition)), size, row => [row.updated_at, row.id]);
  }

  get(id: string): PptRecord {
    const row = this.rows("SELECT * FROM presentations WHERE id = ?", [id])[0];
    if (!row) throw pptErrors.not_found("找不到这份演示稿");
    return fromRow(row, this.partition);
  }

  create(input: { title?: string }): PptRecord {
    const now = new Date().toISOString();
    const record: PptRecord = {
      id: crypto.randomUUID(),
      project_id: this.partition,
      ...titleOf(input.title ?? ""),
      description: "",
      color_primary: DEFAULT_PRIMARY,
      color_background: DEFAULT_BACKGROUND,
      color_text: DEFAULT_TEXT,
      slides: stampItems([], [blankSlide(1)], 1, sameSlide),
      created_at: now,
      updated_at: now,
      version: 1,
      artifact_id: "",
      artifact_version: 0,
    };
    this.write(record, true);
    return record;
  }

  update(id: string, patch: {
    title?: string;
    description?: string;
    color_primary?: string;
    color_background?: string;
    color_text?: string;
    slides?: readonly PptSlideInput[];
    /** The deck version the page or tool read; slides saved with it keep what was added or changed after it. */
    read_version?: number;
    /** The slides the person added or changed since that read; without it, every sent slide that differs counts. */
    edited?: readonly string[];
  }): PptRecord {
    const current = this.get(id);
    const version = current.version + 1;
    // A save that sends the title it read back unchanged leaves the deck as named (or unnamed) as it was.
    const { untitled: _untitled, ...kept } = current;
    const named = patch.title === undefined || patch.title.trim() === current.title ? { title: current.title, ...(current.untitled ? { untitled: true as const } : {}) } : titleOf(patch.title);
    const next: PptRecord = {
      ...kept,
      ...named,
      description: patch.description !== undefined ? normalizeDescription(patch.description) : current.description,
      color_primary: patch.color_primary !== undefined ? normalizeColor(patch.color_primary) : current.color_primary,
      color_background: patch.color_background !== undefined ? normalizeColor(patch.color_background) : current.color_background,
      color_text: patch.color_text !== undefined ? normalizeColor(patch.color_text) : current.color_text,
      slides: patch.slides !== undefined ? mergeSlides(current.slides, patch.slides, patch.read_version, patch.edited, version) : current.slides,
      updated_at: new Date().toISOString(),
      version,
    };
    if (next.title === current.title && next.untitled === current.untitled && next.description === current.description && next.color_primary === current.color_primary &&
      next.color_background === current.color_background && next.color_text === current.color_text &&
      next.slides.length === current.slides.length && next.slides.every((slide, i) => {
        const old = current.slides[i]!;
        return slide.id === old.id && slide.copy_of === old.copy_of && slide.order === old.order && sameSlide(slide, old);
      })) return current;
    this.write(next, false, current.version);
    return next;
  }

  delete(id: string): void {
    this.atomically(() => {
      const current = this.get(id);
      if (current.publication_pending) throw pptErrors.publication_pending("请先恢复上次成果发布，再删除演示稿");
      this.db.run("DELETE FROM presentations WHERE id = ?", [id]);
      this.changed?.(id);
    });
  }

  /** One deck as the record placement carries to another partition (`placement.export`); its pinned versions stay with this place's results. */
  exportRecord(id: string): PlacementExport {
    const current = this.get(id);
    const { title, untitled, description, color_primary, color_background, color_text, slides, created_at, updated_at, version } = current;
    return { subject: { kind: PPT_SUBJECT_KIND, id }, revision: String(version),
      record: { title, untitled: untitled === true, description, color_primary, color_background, color_text, slides_json: JSON.stringify(slides), created_at, updated_at, version } };
  }

  /**
   * Writes a carried deck here (`placement.put`). With `targetId` (a move) it keeps its id and version, so links and recorded versions still
   * find it, replacing what an earlier attempt of the same move put; without (a copy) it is a new deck, and the same request makes the same one.
   * Pinned versions belonged to where it came from, so the numbering starts again here.
   */
  putRecord(record: PlacementRecord, requestId: string, targetId?: string): PptRecord {
    const carried = carriedDeck(record);
    return this.atomically(() => {
      if (targetId === undefined) {
        const prior = this.db.get("SELECT target_id FROM presentation_copies WHERE request_id = ?", ["copy:" + requestId]);
        if (prior) return this.get(String(prior.target_id));
        const now = new Date().toISOString();
        const copy: PptRecord = { ...carried, id: crypto.randomUUID(), project_id: this.partition, created_at: now, updated_at: now, version: 1,
          artifact_id: "", artifact_version: 0,
          slides: stampItems([], carried.slides.map(slide => ({ ...slide, id: crypto.randomUUID() })), 1, sameSlide) };
        this.write(copy, true);
        this.db.run("INSERT INTO presentation_copies (request_id, source_id, target_id, created_at) VALUES (?, ?, ?, ?)", ["copy:" + requestId, "", copy.id, now]);
        return copy;
      }
      // An earlier attempt of the same move already put it here: only that exact record is a replay; anything written since is kept (conflict).
      if (this.db.get("SELECT 1 FROM presentations WHERE id = ?", [targetId])) {
        // Compared with what this put would write (its own normalizing included), so a retry of the same move is found the same.
        const written = { ...record, title: carried.title, untitled: carried.untitled === true, description: carried.description, color_primary: carried.color_primary,
          color_background: carried.color_background, color_text: carried.color_text, slides_json: JSON.stringify(carried.slides) };
        if (sameCarriedRecord(this.exportRecord(targetId).record, written)) return this.get(targetId);
        throw pptErrors.conflict("目标位置已经有这份演示稿，而且内容不同；没有覆盖它");
      }
      this.write({ ...carried, id: targetId, project_id: this.partition, artifact_id: "", artifact_version: 0 }, true);
      return this.get(targetId);
    });
  }

  /** Lets a deck that went to another partition go from here (`placement.remove`), only while it is still the version carried. */
  removeCarried(id: string, revision: string): boolean {
    return this.atomically(() => {
      const row = this.db.get("SELECT version, publication_pending_json FROM presentations WHERE id = ?", [id]);
      if (!row) return false;
      if (row.publication_pending_json) throw pptErrors.publication_pending("上次固定版本还没存完，请先在原位置恢复，再移动");
      if (String(row.version) !== revision) throw pptErrors.conflict("演示稿刚被修改，请重新读取后再移动");
      const removed = this.db.run("DELETE FROM presentations WHERE id = ? AND version = ?", [id, row.version as number]).changes === 1;
      if (removed) this.changed?.(id);
      return removed;
    });
  }

  /** A deck made from an outline another plugin hands over; one delivery makes one deck. */
  receive(requestId: string, title: string, slides: readonly PptSlideInput[]): PptRecord {
    return this.atomically(() => {
      const prior = this.db.get("SELECT target_id FROM presentation_copies WHERE request_id = ?", ["receive:" + requestId]);
      if (prior) return this.get(String(prior.target_id));
      const created = this.create({ title });
      const filled = this.update(created.id, { slides });
      this.db.run("INSERT INTO presentation_copies (request_id, source_id, target_id, created_at) VALUES (?, ?, ?, ?)", ["receive:" + requestId, "", filled.id, filled.updated_at]);
      return filled;
    });
  }

  /** The one cast from the SQL rows to this store's row shape: the columns are the schema's. */
  private rows(sql: string, parameters?: readonly PptSqlValue[]): PptRow[] {
    return this.db.all(sql, parameters) as unknown as PptRow[];
  }

  private write(record: PptRecord, insert: boolean, expectedVersion = record.version - 1): void {
    if (insert) {
      this.db.run("INSERT INTO presentations (id, title, untitled, description, color_primary, color_background, color_text, slides_json, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [record.id, record.title, record.untitled ? 1 : 0, record.description, record.color_primary,
          record.color_background, record.color_text, JSON.stringify(record.slides), record.created_at, record.updated_at, record.version]);
      this.changed?.(record.id);
      return;
    }
    const result = this.db.run("UPDATE presentations SET title = ?, untitled = ?, description = ?, color_primary = ?, color_background = ?, color_text = ?, slides_json = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?",
      [record.title, record.untitled ? 1 : 0, record.description, record.color_primary, record.color_background,
        record.color_text, JSON.stringify(record.slides), record.updated_at, record.version, record.id, expectedVersion]);
    if (result.changes !== 1) throw pptErrors.conflict("演示稿已改变，请重新读取后保存");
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
  const body = normalizeSlides(input);
  // A slide sent without an id is new: the id the store gives it counts as edited.
  const fresh = body.filter((_, index) => !input[index]?.id).map(slide => slide.id);
  const merged = mergeUnseenItems({ server: current, body, readVersion, edited: edited && new Set([...edited, ...fresh]), same: sameSlide, bothChanged: "keep_both", newId: () => crypto.randomUUID() }).items;
  return stampItems(current, merged.map((slide, index) => ({ ...slide, order: index + 1 })), version, sameSlide);
}

export function fromRow(row: PptRow, partition: string): PptRecord {
  const pending = row.publication_pending_json ? JSON.parse(row.publication_pending_json) as NonNullable<PptRecord["publication_pending"]> : null;
  return {
    id: row.id,
    project_id: partition,
    title: row.title,
    ...(row.untitled ? { untitled: true as const } : {}),
    description: row.description,
    color_primary: row.color_primary,
    color_background: row.color_background,
    color_text: row.color_text,
    slides: JSON.parse(row.slides_json) as PptSlide[],
    created_at: row.created_at,
    updated_at: row.updated_at,
    version: row.version,
    artifact_id: row.artifact_id ?? "",
    artifact_version: Number(row.artifact_version) || 0,
    ...(pending ? { publication_pending: { version: pending.version, source_version: pending.source_version } } : {}),
  };
}

function blankSlide(order: number): PptSlide {
  return { id: crypto.randomUUID(), title: "", bullets: [], notes: "", order };
}

/** A deck's title as written; a blank one gets the default title and is marked untitled, so nothing reads the default's words back. */
function titleOf(value: string): { title: string; untitled?: true } {
  const title = value.trim();
  return title ? { title } : { title: "未命名演示稿", untitled: true };
}

function normalizeDescription(value: string): string {
  return value;
}

function normalizeColor(value: string): string {
  if (!/^#[0-9A-Fa-f]{6}$/u.test(value)) throw pptErrors.invalid("颜色须为 #RRGGBB");
  return value.toLowerCase();
}

const stamp = (key: "added_at_version" | "changed_at_version", value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? { [key]: value as number } : {};

function normalizeSlides(value: readonly PptSlideInput[]): PptSlide[] {
  if (!Array.isArray(value)) throw pptErrors.invalid("幻灯片须是列表");
  if (value.length === 0) throw pptErrors.invalid("至少保留一页");
  const identities = value.map(slide => slide.id).filter(Boolean);
  if (new Set(identities).size !== identities.length) throw pptErrors.invalid("幻灯片标识不能重复");
  return value.map((slide, index) => ({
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
  if (!Array.isArray(value)) throw pptErrors.invalid("要点须是列表");
  return value.map((item) => String(item ?? "").trim()).filter((item) => item.length > 0);
}

/** A carried deck's record, as `exportRecord` wrote it; checked by the same rules an edit is, before a row is written. */
function carriedDeck(record: PlacementRecord): Omit<PptRecord, "id" | "project_id" | "artifact_id" | "artifact_version"> {
  const { title, untitled, description, color_primary, color_background, color_text, slides_json, created_at, updated_at, version } = record;
  if (typeof title !== "string" || typeof description !== "string" || typeof color_primary !== "string" || typeof color_background !== "string"
    || typeof color_text !== "string" || typeof slides_json !== "string" || typeof created_at !== "string" || typeof updated_at !== "string"
    || !Number.isSafeInteger(version) || (version as number) < 1) throw pptErrors.invalid("带来的演示稿内容不完整");
  let slides: unknown;
  try { slides = JSON.parse(slides_json); } catch { throw pptErrors.invalid("带来的演示稿内容不完整"); }
  // A carried colour is checked by the edit rule but kept as written: a deck moves as it is (the defaults are upper case, an edit lower case).
  const color = (value: string) => {
    normalizeColor(value);
    return value;
  };
  // A carried deck keeps its mark; a blank carried title is unnamed like any other.
  return { ...titleOf(title), ...(untitled === true ? { untitled: true as const } : {}), description: normalizeDescription(description), color_primary: color(color_primary),
    color_background: color(color_background), color_text: color(color_text), slides: normalizeSlides(slides as PptSlideInput[]),
    created_at, updated_at, version: version as number };
}
