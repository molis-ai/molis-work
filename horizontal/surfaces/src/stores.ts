import type { SQLInputValue } from "node:sqlite";
import { ActionError, requireSynchronous, type ActionCallContext, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson, type DirectPersonCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { PRESENTATION_FORM_KINDS, SURFACE_SLOT_KINDS, type FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import { HOME_BLOCK_FORMS, HOME_PLATFORM_BLOCKS, surfaceCompositionActions, type HomeBlock, type HomeCustomPageBlock, type HomeLayout, type HomeLayoutState, type HomePlatformBlock, type HomeRowOverride, type SurfaceCorrectionInput, type SurfaceCorrectionResult, type SurfaceSlot } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { invalidInput, isValidTimestamp } from "./ports.js";

export type { HomeCustomPageBlock, HomeRowOverride };

/** The synchronous operations the per-person stores need from an already open project connection. */
export interface SurfaceCorrectionsDatabase {
  prepare<Params extends unknown[], Row>(sql: string): {
    get(...params: Params): Row | undefined;
    all(...params: Params): Row[];
    run(...params: Params): unknown;
  };
  transaction<Result>(run: () => Result): { immediate(): Result };
}

interface WriteControl {
  beforeEffect(): Promise<void>;
  current(): void;
}

async function runWriteTransaction<Result>(database: SurfaceCorrectionsDatabase, control: WriteControl, body: (assertCurrent: () => void) => Result): Promise<Result> {
  await control.beforeEffect();
  const assertCurrent = () => requireSynchronous(control.current());
  assertCurrent();
  return database.transaction(() => body(assertCurrent)).immediate();
}

function projectJournal(table: string, project: { id: string; exists: string }) {
  return { table, key: () => `json_array(${project.id},'${table}',${project.id})`, eligible: () => project.exists };
}

function ownerScope(projectId: string, journal: string, maximumBytes: number) {
  const expected = JSON.stringify([projectId, journal, projectId]);
  return {
    maximumBytes,
    key(key: string) { if (key !== expected) throw syncInvalid(); },
    belongsToProject: (key: string, project: string) => key === expected && project === projectId,
  };
}

const syncInvalid = () => invalidInput("Invalid synced surface composition");
const nonEmpty = (value: unknown) => typeof value === "string" && value.length > 0;
const hasNonBlank = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const identifier = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 200;

export const SURFACE_CORRECTIONS_SCHEMA_SQL = `
  CREATE TABLE surface_corrections (
    actor_id TEXT NOT NULL,
    slot_key TEXT NOT NULL,
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    correction TEXT NOT NULL,
    form TEXT,
    position INTEGER,
    revision INTEGER NOT NULL,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (actor_id, slot_key, subject_kind, subject_id, correction)
  );
`;

interface CorrectionRow {
  subject_kind: string;
  subject_id: string;
  correction: SurfaceCorrectionInput["correction"];
  form: FormKind | null;
  position: number | null;
  revision: number;
}

export interface SurfaceCorrection {
  subject?: ActionSubject;
  correction: Exclude<SurfaceCorrectionInput["correction"], "reset">;
  form: FormKind | null;
  position: number | null;
}

export interface SurfaceCorrectionsSnapshot {
  revision: string;
  corrections: SurfaceCorrection[];
}

const slotKey = (slot: SurfaceSlot) => JSON.stringify([slot.kind, slot.plugin_id, slot.slot_id]);
const rowSubject = (row: CorrectionRow) => JSON.stringify([row.subject_kind, row.subject_id]);

function effectiveCorrections(rows: readonly CorrectionRow[]): SurfaceCorrection[] {
  const resets = rows.filter(row => row.correction === "reset");
  const slotReset = resets.find(row => !row.subject_kind)?.revision ?? 0;
  const objects = new Map(resets.filter(row => row.subject_kind).map(row => [rowSubject(row), row.revision]));
  return rows.flatMap(row => {
    if (row.correction === "reset" || row.revision <= Math.max(slotReset, objects.get(rowSubject(row)) ?? 0)) return [];
    const subject = row.subject_kind ? { kind: row.subject_kind, id: row.subject_id } : undefined;
    return [{ ...(subject ? { subject } : {}), correction: row.correction, form: row.form, position: row.position }];
  });
}

type SurfaceCorrectionCaller = Pick<ActionCallContext, "actor_id"> & DirectPersonCaller & Partial<Pick<ActionCallContext, "project_id">>;

/** The host binds the caller and project from the same action context. The store never opens a connection. */
export function createSurfaceCorrections(database: SurfaceCorrectionsDatabase, caller: SurfaceCorrectionCaller) {
  const actorId = caller.actor_id;
  const directHuman = isDirectPerson(caller);
  return {
    read(slot: SurfaceSlot): SurfaceCorrectionsSnapshot {
      if (!directHuman) return { revision: "0", corrections: [] };
      const rows = database.prepare<[string, string], CorrectionRow>(`
        SELECT subject_kind, subject_id, correction, form, position, revision
        FROM surface_corrections WHERE actor_id = ? AND slot_key = ? ORDER BY revision DESC
      `).all(actorId, slotKey(slot));
      return {
        revision: String(rows[0]?.revision ?? 0),
        corrections: effectiveCorrections(rows),
      };
    },
    async correct(input: SurfaceCorrectionInput, control: WriteControl, now: () => string): Promise<SurfaceCorrectionResult> {
      if (!directHuman) throw new ActionError("actions.forbidden", "Only the person may change their surface corrections", { text_key: "common.error.forbidden" });
      const key = slotKey(input.slot);
      const { correction, form, position } = input;
      const kind = input.subject?.kind ?? "", id = input.subject?.id ?? "";
      return runWriteTransaction(database, control, assertCurrent => {
        const found = database.prepare<[string, string], { revision: number | null }>(`
          SELECT MAX(revision) AS revision FROM surface_corrections WHERE actor_id = ? AND slot_key = ?
        `).get(actorId, key)?.revision ?? 0;
        const revision = found + 1;
        if (!Number.isSafeInteger(revision)) throw invalidInput("Surface correction revision is out of range");
        const recordedAt = now();
        assertCurrent();
        database.prepare(`
          INSERT INTO surface_corrections (actor_id, slot_key, subject_kind, subject_id, correction, form, position, revision, recorded_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (actor_id, slot_key, subject_kind, subject_id, correction) DO UPDATE SET
            form = excluded.form, position = excluded.position, revision = excluded.revision, recorded_at = excluded.recorded_at
        `).run(actorId, key, kind, id, correction, form ?? null, position ?? null, revision, recordedAt);
        return { corrections_revision: String(revision) };
      });
    },
  };
}

export type SurfaceCorrections = ReturnType<typeof createSurfaceCorrections>;

export const SURFACE_CONFIG_JOURNAL = "surface_corrections";
export const surfaceConfigJournal = (project: { id: string; exists: string }) => projectJournal(SURFACE_CONFIG_JOURNAL, project);

const correctionFields = ["slot_key", "subject_kind", "subject_id", "correction", "form", "position", "revision", "recorded_at"] as const;
const correctionColumns = correctionFields.join(",");

function syncedCorrection(input: unknown) {
  if (!isRecord(input) || Object.keys(input).length !== correctionFields.length || correctionFields.some(field => !Object.hasOwn(input, field))) throw syncInvalid();
  const slot: unknown = typeof input.slot_key === "string" ? JSON.parse(input.slot_key) : null;
  if (!Array.isArray(slot) || slot.length !== 3 || !(SURFACE_SLOT_KINDS as readonly unknown[]).includes(slot[0])
    || (slot[0] === "plugin-slot" ? !identifier(slot[1]) || !identifier(slot[2]) : slot[1] !== null || slot[2] !== null)
    || JSON.stringify(slot) !== input.slot_key || !Number.isSafeInteger(input.revision) || Number(input.revision) < 1
    || !isValidTimestamp(input.recorded_at)) throw syncInvalid();
  const hasSubject = nonEmpty(input.subject_kind) && nonEmpty(input.subject_id);
  if (!hasSubject && (input.subject_kind !== "" || input.subject_id !== "")) throw syncInvalid();
  if (input.correction === "form" && (PRESENTATION_FORM_KINDS as readonly unknown[]).includes(input.form) && input.position === null) return input;
  if (input.correction === "pin" && hasSubject && input.form === null && Number.isInteger(input.position)
    && Number(input.position) >= 0) return input;
  if ((input.correction === "reset" || input.correction === "remove" && hasSubject) && input.form === null && input.position === null) return input;
  throw syncInvalid();
}

function readCorrectionList(data: unknown) {
  if (!Array.isArray(data) || data.length > 2000) throw syncInvalid();
  return data.map(syncedCorrection);
}

export function surfaceConfigOwner(db: ReplicaDatabase, projectId: string, actor: string) {
  return {
    ...ownerScope(projectId, SURFACE_CONFIG_JOURNAL, 256 * 1024),
    read() {
      const rows = db.prepare(`SELECT ${correctionColumns} FROM surface_corrections WHERE actor_id=? ORDER BY slot_key,revision`).all(actor);
      return rows.length ? rows.map(syncedCorrection) : null;
    },
    readReceived: (_key: string, data: unknown) => readCorrectionList(data),
    apply(_key: string, data: unknown) {
      const rows = data === null ? [] : readCorrectionList(data);
      const revisions = new Set<string>();
      const identities = new Set<string>();
      for (const row of rows) {
        const revision = JSON.stringify([row.slot_key, row.revision]);
        const id = JSON.stringify([row.slot_key, row.subject_kind, row.subject_id, row.correction]);
        if (revisions.has(revision) || identities.has(id)) throw syncInvalid();
        revisions.add(revision);
        identities.add(id);
      }
      const current = new Map(db.prepare("SELECT slot_key, MAX(revision) AS revision FROM surface_corrections WHERE actor_id=? GROUP BY slot_key")
        .all(actor).map(row => [row.slot_key, Number(row.revision)]));
      const accepted = rows.map(row => {
        const revision = Number(row.revision) + (current.get(row.slot_key as string) ?? 0);
        if (!Number.isSafeInteger(revision)) throw syncInvalid();
        return correctionFields.map(field => field === "revision" ? revision : row[field] as SQLInputValue);
      });
      db.prepare("DELETE FROM surface_corrections WHERE actor_id=?").run(actor);
      const insert = db.prepare(`INSERT INTO surface_corrections (actor_id,${correctionColumns}) VALUES (?,?,?,?,?,?,?,?,?)`);
      for (const row of accepted) insert.run(actor, ...row);
    },
  };
}

/**
 * The person's home layout (batch 113 home cut 1): one row per person in the project database. `layout_json` is the arrangement in
 * effect (`null` is the default one); `previous_json` the one it replaced, so undo swaps the two and a second undo comes back. A NULL
 * `previous_json` is nothing to go back to. A save is the person's own act on one machine and compares no revision (D-16); two devices
 * meet through the sync's conflict exit (C-12).
 */
export const HOME_LAYOUTS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS home_layouts (
    actor_id TEXT PRIMARY KEY,
    layout_json TEXT NOT NULL,
    previous_json TEXT,
    updated_at TEXT NOT NULL
  );
`;

const counted = (value: unknown) => value === undefined || Number.isSafeInteger(value) && Number(value) >= 1;
const pinned = (value: unknown) => value === undefined || Number.isSafeInteger(value) && Number(value) >= 0;

/** A block as this version reads it: only the fields it names, so a block another version added a field to is kept as far as it is understood. */
function blockOf(value: unknown): HomeBlock {
  if (!isRecord(value) || (value.hidden !== undefined && value.hidden !== true)) throw invalidInput("Invalid home block");
  const hidden = value.hidden === true ? { hidden: true as const } : {};
  if (value.kind === "platform" && (HOME_PLATFORM_BLOCKS as readonly unknown[]).includes(value.block) && counted(value.count))
    return { kind: "platform", block: value.block as HomePlatformBlock, ...hidden, ...(value.count === undefined ? {} : { count: Number(value.count) }) };
  if (value.kind === "plugin" && nonEmpty(value.plugin_id) && counted(value.count) && (value.form === undefined || (HOME_BLOCK_FORMS as readonly unknown[]).includes(value.form)))
    return { kind: "plugin", plugin_id: value.plugin_id as string, ...(value.form === undefined ? {} : { form: value.form as "row" | "card" }), ...hidden,
      ...(value.count === undefined ? {} : { count: Number(value.count) }) };
  if (value.kind === "text" && nonEmpty(value.block_id) && typeof value.title === "string" && typeof value.body === "string")
    return { kind: "text", block_id: value.block_id as string, title: value.title, body: value.body, ...hidden };
  if (value.kind === "custom_page" && nonEmpty(value.block_id) && nonEmpty(value.asset_id) && typeof value.title === "string")
    return { kind: "custom_page", block_id: value.block_id as string, asset_id: value.asset_id as string, title: value.title, ...hidden };
  throw invalidInput("Invalid home block");
}

function rowOverrideOf(value: unknown): HomeRowOverride {
  if (!isRecord(value) || !isRecord(value.subject) || !nonEmpty(value.subject.kind) || !nonEmpty(value.subject.id)) throw invalidInput("Invalid home row override");
  if (value.hidden !== undefined && value.hidden !== true) throw invalidInput("Invalid home row override");
  if (value.form !== undefined && !(PRESENTATION_FORM_KINDS as readonly unknown[]).includes(value.form)) throw invalidInput("Invalid home row override");
  if (!pinned(value.pinned_position)) throw invalidInput("Invalid home row override");
  const override: HomeRowOverride = {
    subject: { kind: value.subject.kind as string, id: value.subject.id as string },
    ...(value.hidden === true ? { hidden: true as const } : {}),
    ...(value.form !== undefined ? { form: value.form as FormKind } : {}),
    ...(value.pinned_position !== undefined ? { pinned_position: Number(value.pinned_position) } : {}),
  };
  if (override.hidden === undefined && override.form === undefined && override.pinned_position === undefined) throw invalidInput("Invalid home row override");
  return override;
}

const blockKey = (block: HomeBlock) =>
  block.kind === "platform" ? ["platform", block.block]
    : block.kind === "plugin" ? ["plugin", block.plugin_id]
      : block.kind === "custom_page" ? ["custom_page", block.block_id]
        : ["text", block.block_id];

/** A layout as this version keeps it; a block or row subject named twice is not a layout. */
export function homeLayoutOf(value: unknown): HomeLayout {
  if (!isRecord(value) || !Array.isArray(value.blocks)) throw invalidInput("Invalid home layout");
  const blocks = value.blocks.map(blockOf), keys = new Set(blocks.map(block => JSON.stringify(blockKey(block))));
  if (keys.size !== blocks.length) throw new ActionError("actions.input_invalid", "Duplicate home block", { text_key: "workbench.surfaces.error.duplicate-block" });
  if (value.row_overrides !== undefined) {
    if (!Array.isArray(value.row_overrides)) throw invalidInput("Invalid home row override");
    const overrides = value.row_overrides.map(rowOverrideOf);
    const subjectKeys = new Set(overrides.map(item => JSON.stringify([item.subject.kind, item.subject.id])));
    if (subjectKeys.size !== overrides.length) throw invalidInput("Duplicate subject in home row overrides");
    return overrides.length ? { blocks, row_overrides: overrides } : { blocks };
  }
  return { blocks };
}

const ROW_FORM_CORRECTION = ((surfaceCompositionActions.correct.action.input_schema.properties as { correction: { enum: readonly SurfaceCorrection["correction"][] } }).correction.enum[0]);

/** Projects a home layout's `row_overrides` into `SurfaceCorrection` records for `SurfaceCompositionService` (Home Cut 1b). */
export function homeLayoutRowOverridesAsCorrections(layout: HomeLayout | null | undefined): SurfaceCorrection[] {
  const overrides = layout?.row_overrides;
  if (!overrides?.length) return [];
  const corrections: SurfaceCorrection[] = [];
  for (const entry of overrides) {
    if (entry.hidden) corrections.push({ subject: entry.subject, correction: "remove", form: null, position: null });
    if (entry.form) corrections.push({ subject: entry.subject, correction: ROW_FORM_CORRECTION, form: entry.form, position: null });
    if (entry.pinned_position !== undefined) corrections.push({ subject: entry.subject, correction: "pin", form: null, position: entry.pinned_position });
  }
  return corrections;
}

const parseLayout = (text: string | null): HomeLayout | null | undefined => {
  if (text === null) return undefined;
  const value: unknown = JSON.parse(text);
  return value === null ? null : homeLayoutOf(value);
};
const encodeLayout = (layout: HomeLayout | null) => JSON.stringify(layout);

interface LayoutRow { layout_json: string; previous_json: string | null; updated_at: string }

/** The host binds the caller and the project from the same action context; the store never opens a connection. */
export function createHomeLayouts(database: SurfaceCorrectionsDatabase, { actor_id: actorId }: Pick<ActionCallContext, "actor_id">) {
  const row = () => database.prepare<[string], LayoutRow>("SELECT layout_json, previous_json, updated_at FROM home_layouts WHERE actor_id = ?").get(actorId);
  const state = (found: LayoutRow | undefined): HomeLayoutState => ({ layout: found ? parseLayout(found.layout_json) ?? null : null, can_undo: found?.previous_json != null });
  const write = (control: WriteControl, now: () => string, next: (found: LayoutRow | undefined) => { layout: string; previous: string | null } | undefined) =>
    runWriteTransaction(database, control, assertCurrent => {
      const found = row(), change = next(found);
      // A retry of the current layout must leave the last distinct layout available for undo.
      if (!change || change.layout === (found?.layout_json ?? encodeLayout(null))) return state(found);
      const updatedAt = now();
      assertCurrent();
      database.prepare(`INSERT INTO home_layouts (actor_id, layout_json, previous_json, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (actor_id) DO UPDATE SET layout_json = excluded.layout_json, previous_json = excluded.previous_json, updated_at = excluded.updated_at`)
        .run(actorId, change.layout, change.previous, updatedAt);
      return state(row());
    });
  return {
    read: (): HomeLayoutState => state(row()),
    correct: (input: SurfaceCorrectionInput, control: WriteControl, now: () => string) => {
      const { correction, form, position } = input;
      const subject = input.subject && { ...input.subject };
      return write(control, now, found => {
        const layout = state(found).layout ?? { blocks: [] };
        const rows = [...(layout.row_overrides ?? [])];
        if (!subject && correction !== "reset") throw new ActionError("actions.input_invalid", "Home correction requires a subject", { text_key: "workbench.surfaces.error.one-at-a-time" });
        const at = rows.findIndex(row => subject && row.subject.kind === subject.kind && row.subject.id === subject.id);
        if (!subject) {
          if (!rows.length) return;
          rows.length = 0;
        } else if (correction === "reset") {
          if (at < 0) return;
          rows.splice(at, 1);
        } else {
          const next: HomeRowOverride = { ...rows[at], subject };
          if (correction === "remove") next.hidden = true;
          if (correction === "form") next.form = form;
          if (correction === "pin") next.pinned_position = position;
          if (at < 0) rows.push(next);
          else rows[at] = next;
        }
        return { layout: encodeLayout(homeLayoutOf({ blocks: layout.blocks, row_overrides: rows })), previous: found?.layout_json ?? encodeLayout(null) };
      });
    },
    /** Saved as it is and in effect at once; the arrangement it replaces is the one undo brings back. */
    save: async (layout: HomeLayout, control: WriteControl, now: () => string) => {
      const submitted = encodeLayout(homeLayoutOf(layout));
      return write(control, now, found => ({ layout: submitted, previous: found?.layout_json ?? encodeLayout(null) }));
    },
    /** Back one step; pressed again it comes forward to where it was. With nothing to go back to it changes nothing. */
    undo: (control: WriteControl, now: () => string) =>
      write(control, now, found => found?.previous_json == null ? undefined : { layout: found.previous_json, previous: found.layout_json }),
    /** The default arrangement again; the one it replaces can still be brought back once. */
    reset: (control: WriteControl, now: () => string) =>
      write(control, now, found => ({ layout: encodeLayout(null), previous: found?.layout_json ?? encodeLayout(null) })),
  };
}

export type HomeLayouts = ReturnType<typeof createHomeLayouts>;

/**
 * The person's home layout goes only between the person's own devices (batch 113 home cut 1): one key per project, and a device reads and
 * writes only its own person's row. What arrives replaces that row whole; two devices that both changed it meet at the replica's conflict
 * exit (C-12).
 */
export const HOME_LAYOUT_JOURNAL = "home_layouts";
export const homeLayoutJournal = (project: { id: string; exists: string }) => projectJournal(HOME_LAYOUT_JOURNAL, project);

/** What goes between devices: the arrangement in effect, and the one undo brings back when there is one (`previous` absent: none). */
interface HomeLayoutWire { layout: HomeLayout | null; previous?: { layout: HomeLayout | null }; updated_at: string }

function homeLayoutRow(input: unknown): HomeLayoutWire {
  if (!isRecord(input) || !isValidTimestamp(input.updated_at)) throw syncInvalid();
  const layoutOf = (value: unknown) => value === null ? null : homeLayoutOf(value);
  if (input.previous !== undefined && !isRecord(input.previous)) throw syncInvalid();
  return { layout: layoutOf(input.layout), ...(input.previous ? { previous: { layout: layoutOf(input.previous.layout) } } : {}), updated_at: input.updated_at };
}

export function homeLayoutOwner(db: ReplicaDatabase, projectId: string, actor: string) {
  return {
    ...ownerScope(projectId, HOME_LAYOUT_JOURNAL, 1024 * 1024),
    read(): HomeLayoutWire | null {
      const row = db.prepare("SELECT layout_json, previous_json, updated_at FROM home_layouts WHERE actor_id=?").get(actor) as
        { layout_json: string; previous_json: string | null; updated_at: string } | undefined;
      return row ? homeLayoutRow({ layout: JSON.parse(row.layout_json), ...(row.previous_json === null ? {} : { previous: { layout: JSON.parse(row.previous_json) } }),
        updated_at: row.updated_at }) : null;
    },
    readReceived: (_key: string, data: unknown) => homeLayoutRow(data),
    apply(_key: string, data: unknown) {
      if (data === null) { db.prepare("DELETE FROM home_layouts WHERE actor_id=?").run(actor); return; }
      const row = homeLayoutRow(data);
      db.prepare(`INSERT INTO home_layouts (actor_id, layout_json, previous_json, updated_at) VALUES (?,?,?,?)
        ON CONFLICT (actor_id) DO UPDATE SET layout_json=excluded.layout_json, previous_json=excluded.previous_json, updated_at=excluded.updated_at`)
        .run(actor, JSON.stringify(row.layout), row.previous ? JSON.stringify(row.previous.layout) : null, row.updated_at);
    },
  };
}

/**
 * Custom page block assets (batch 113 home cut 2, `a-ai-home-shape-proposal-1206.md` §2–3):
 * stored per person in the project database, keyed by `(actor_id, asset_id)`, referenced by `{ kind: "custom_page", block_id, asset_id, title }`
 * in `home_layouts`. No version table, no CAS, no per-item approval ceremony, no count or height caps; isolation is enforced by the
 * opaque `srcdoc` iframe sandbox + unified permission service (C-05, C-10, C-11).
 */
export const HOME_CUSTOM_PAGES_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS home_custom_pages (
    actor_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    title TEXT NOT NULL,
    html TEXT NOT NULL,
    css TEXT NOT NULL,
    js TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (actor_id, asset_id)
  );
`;

export interface HomeCustomPageAsset {
  asset_id: string;
  title: string;
  html: string;
  css: string;
  js: string;
  updated_at: string;
}

export interface HomeCustomPageInput {
  asset_id: string;
  title: string;
  html: string;
  css?: string;
  js?: string;
}

const CUSTOM_PAGE_COLUMNS = "asset_id, title, html, css, js, updated_at";

/** Validates shape only (no aesthetic / regex / size-cap rejection per Decision 70). */
export function homeCustomPageAssetOf(value: unknown): HomeCustomPageAsset {
  if (!isRecord(value) || !hasNonBlank(value.asset_id) || typeof value.title !== "string"
    || typeof value.html !== "string" || typeof value.css !== "string" || typeof value.js !== "string"
    || !isValidTimestamp(value.updated_at)) {
    throw invalidInput("Invalid custom home block content");
  }
  return {
    asset_id: value.asset_id,
    title: value.title,
    html: value.html,
    css: value.css,
    js: value.js,
    updated_at: value.updated_at,
  };
}

function checkedCustomPageInput(input: HomeCustomPageInput): { asset_id: string; title: string; html: string; css: string; js: string } {
  if (!isRecord(input) || !hasNonBlank(input.asset_id) || typeof input.title !== "string" || typeof input.html !== "string"
    || (input.css !== undefined && typeof input.css !== "string") || (input.js !== undefined && typeof input.js !== "string")) {
    throw invalidInput("Invalid custom home block content");
  }
  return { asset_id: input.asset_id, title: input.title, html: input.html, css: input.css ?? "", js: input.js ?? "" };
}

/** The host binds actor & project from the action context (C-11); this store never opens a connection. */
export function createHomeCustomPages(database: SurfaceCorrectionsDatabase, { actor_id: actorId }: Pick<ActionCallContext, "actor_id">) {
  return {
    read(assetId: string): HomeCustomPageAsset | null {
      if (!hasNonBlank(assetId)) throw invalidInput("Invalid custom home block ID");
      const found = database.prepare<[string, string], HomeCustomPageAsset>(
        `SELECT ${CUSTOM_PAGE_COLUMNS} FROM home_custom_pages WHERE actor_id = ? AND asset_id = ?`,
      ).get(actorId, assetId);
      return found ? { ...found } : null;
    },
    list(): HomeCustomPageAsset[] {
      return database.prepare<[string], HomeCustomPageAsset>(
        `SELECT ${CUSTOM_PAGE_COLUMNS} FROM home_custom_pages WHERE actor_id = ? ORDER BY updated_at DESC, asset_id ASC`,
      ).all(actorId).map(found => ({ ...found }));
    },
    async save(input: HomeCustomPageInput, control: WriteControl, now: () => string): Promise<HomeCustomPageAsset> {
      const checked = checkedCustomPageInput(input);
      return runWriteTransaction(database, control, assertCurrent => {
        const updatedAt = now();
        assertCurrent();
        database.prepare(`INSERT INTO home_custom_pages (actor_id, asset_id, title, html, css, js, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (actor_id, asset_id) DO UPDATE SET title = excluded.title, html = excluded.html, css = excluded.css, js = excluded.js, updated_at = excluded.updated_at`)
          .run(actorId, checked.asset_id, checked.title, checked.html, checked.css, checked.js, updatedAt);
        return { ...checked, updated_at: updatedAt };
      });
    },
    async remove(assetId: string, control: WriteControl): Promise<{ deleted: true }> {
      if (!hasNonBlank(assetId)) throw invalidInput("Invalid custom home block ID");
      return runWriteTransaction(database, control, assertCurrent => {
        assertCurrent();
        database.prepare("DELETE FROM home_custom_pages WHERE actor_id = ? AND asset_id = ?").run(actorId, assetId);
        return { deleted: true as const };
      });
    },
  };
}

export type HomeCustomPages = ReturnType<typeof createHomeCustomPages>;

/**
 * Custom page block assets belong only to the person who owns them (batch 113 home cut 2, C-11): replicated per actor between
 * the person's own devices through the same personal-config conflict exit (C-12).
 */
export const HOME_CUSTOM_PAGES_JOURNAL = "home_custom_pages";
export const homeCustomPageJournal = (project: { id: string; exists: string }) => projectJournal(HOME_CUSTOM_PAGES_JOURNAL, project);

function homeCustomPageList(input: unknown): HomeCustomPageAsset[] {
  if (!Array.isArray(input)) throw syncInvalid();
  const rows = input.map(homeCustomPageAssetOf);
  const ids = new Set(rows.map(row => row.asset_id));
  if (ids.size !== rows.length) throw syncInvalid();
  return rows;
}

export function homeCustomPageOwner(db: ReplicaDatabase, projectId: string, actor: string) {
  return {
    ...ownerScope(projectId, HOME_CUSTOM_PAGES_JOURNAL, 4 * 1024 * 1024),
    read(): HomeCustomPageAsset[] | null {
      const rows = db.prepare(`SELECT ${CUSTOM_PAGE_COLUMNS} FROM home_custom_pages WHERE actor_id=? ORDER BY asset_id`).all(actor);
      return rows.length ? homeCustomPageList(rows) : null;
    },
    readReceived: (_key: string, data: unknown) => homeCustomPageList(data),
    apply(_key: string, data: unknown) {
      const rows = data === null ? [] : homeCustomPageList(data);
      db.prepare("DELETE FROM home_custom_pages WHERE actor_id=?").run(actor);
      if (!rows.length) return;
      const insert = db.prepare("INSERT INTO home_custom_pages (actor_id, asset_id, title, html, css, js, updated_at) VALUES (?,?,?,?,?,?,?)");
      for (const row of rows) insert.run(actor, row.asset_id, row.title, row.html, row.css, row.js, row.updated_at);
    },
  };
}
