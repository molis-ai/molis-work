import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { PRESENTATION_BLOCK_LOOKS, PRESENTATION_FORM_KINDS, type FormKind, type PresentationBlockLook } from "@molis-ai/molis-work-contracts/platform/presentation";
import { HOME_BLOCK_FORMS, HOME_BLOCK_WIDTHS, HOME_PICTURE_HEIGHTS, HOME_PLATFORM_BLOCKS, surfaceCompositionActions, type HomeBlock, type HomeBlockContent, type HomeLayout, type HomeLayoutSave, type HomeLayoutState,
  type HomePiece, type HomePieceContent, type HomePlatformBlock, type HomeRowOverride, type SurfaceCorrectionInput } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { replaceHomePage } from "@molis-ai/molis-work-contracts/services/home-blocks";
import { isRecord, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { nonEmpty, ownerScope, projectJournal, runWriteTransaction, syncInvalid, type SurfaceCorrectionsDatabase, type WriteControl } from "./person-store.js";
import { invalidInput, isValidTimestamp, surfaceErrors } from "./ports.js";
import type { SurfaceCorrection } from "./stores.js";

/**
 * The person's home (batch 113 home cut 1, decision 132): one row per person in the project database. `layout_json` is the arrangement in
 * effect (`null` is the default one); `previous_json` the one it replaced, so undo swaps the two and a second undo comes back. A NULL
 * `previous_json` is nothing to go back to. A save is the person's own act on one machine and compares no revision (D-16); two devices
 * meet through the sync's conflict exit (C-12). `home_pieces` holds the contents the blocks point at. A piece is never rewritten: an edit is a
 * new piece, so either arrangement finds the content it had, and a piece neither of them points at is removed with the save.
 */
export const HOME_LAYOUTS_SCHEMA_SQL = `
  CREATE TABLE home_layouts (
    actor_id TEXT PRIMARY KEY,
    layout_json TEXT NOT NULL,
    previous_json TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE home_pieces (
    actor_id TEXT NOT NULL,
    piece_id TEXT NOT NULL,
    content_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (actor_id, piece_id)
  );
`;

const counted = (value: unknown) => value === undefined || Number.isSafeInteger(value) && Number(value) >= 1;
const pinned = (value: unknown) => value === undefined || Number.isSafeInteger(value) && Number(value) >= 0;
const one = <const T>(allowed: readonly T[], value: unknown): value is T => (allowed as readonly unknown[]).includes(value);
const flag = (value: unknown) => value === undefined || value === true;
const LOOKS: readonly PresentationBlockLook[] = Object.values(PRESENTATION_BLOCK_LOOKS).flat();
const KINDS: readonly HomeBlockContent["kind"][] = ["platform", "plugin", "figure", "view", "text", "piece", "kept"];

/** What a block of a kind this version knows holds; `null` when a field of it is wrong, `undefined` when the block is not one this version knows. */
function contentOf(value: Record<string, unknown>): HomeBlockContent | null | undefined {
  const { kind, count } = value, rows = count === undefined ? {} : { count: Number(count) };
  if (!one(KINDS, kind)) return undefined;
  if (kind === "platform") return !nonEmpty(value.block) || !counted(count) ? null : one(HOME_PLATFORM_BLOCKS, value.block) ? { kind, block: value.block as HomePlatformBlock, ...rows } : undefined;
  if (kind === "plugin") return nonEmpty(value.plugin_id) && counted(count) && (value.form === undefined || one(HOME_BLOCK_FORMS, value.form))
    ? { kind, plugin_id: value.plugin_id, ...(value.form ? { form: value.form } : {}), ...rows } : null;
  if (kind === "figure") {
    const { subject, choice, look } = value;
    if (!nonEmpty(value.plugin_id) || !nonEmpty(value.block_id) || subject !== undefined && !(isRecord(subject) && nonEmpty(subject.kind) && nonEmpty(subject.id)) || choice !== undefined && !nonEmpty(choice)) return null;
    // A look a newer version drew is the block's own first look here.
    return { kind, plugin_id: value.plugin_id, block_id: value.block_id, ...(subject ? { subject: { kind: String(subject.kind), id: String(subject.id) } } : {}), ...(choice ? { choice } : {}), ...(one(LOOKS, look) ? { look } : {}) };
  }
  if (kind === "view") return nonEmpty(value.plugin_id) && nonEmpty(value.view_id) ? { kind, plugin_id: value.plugin_id, view_id: value.view_id } : null;
  if (kind === "text") return typeof value.body === "string" ? { kind, body: value.body } : null;
  if (kind === "piece") return nonEmpty(value.piece_id) && flag(value.whole) ? { kind, piece_id: value.piece_id, ...(one(HOME_PICTURE_HEIGHTS, value.height) ? { height: value.height } : {}), ...(value.whole ? { whole: true as const } : {}) } : null;
  return isRecord(value.value) ? { kind, value: value.value } : null;
}

/** A block as this version reads it: only the fields it names, and one it does not know kept whole, to be handed on as it came. */
function blockOf(value: unknown): HomeBlock {
  if (!isRecord(value) || !nonEmpty(value.id) || !flag(value.hidden) || !flag(value.untitled) || !flag(value.tinted)
    || value.name !== undefined && typeof value.name !== "string" || value.width !== undefined && !one(HOME_BLOCK_WIDTHS, value.width)) throw invalidInput("Invalid home block");
  const content = contentOf(value);
  if (content === null) throw invalidInput("Invalid home block");
  const { id, width, name } = value;
  return { id, ...(width ? { width } : {}), ...(name?.trim() ? { name: name.trim() } : {}), ...(value.untitled ? { untitled: true as const } : {}), ...(value.tinted ? { tinted: true as const } : {}),
    ...(value.hidden ? { hidden: true as const } : {}), ...(content ?? { kind: "kept" as const, value }) };
}

/** The other half of `blockOf`: a kept block is stored and sent as it came, where the person has moved it and shown or hidden as they left it. */
const storedLayout = (layout: HomeLayout | null) => layout && { ...layout, blocks: layout.blocks.map(block => {
  if (block.kind !== "kept") return block;
  const { hidden: _hidden, ...value } = block.value;
  return { ...value, id: block.id, ...(block.hidden ? { hidden: true } : {}) };
}) };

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

/** A layout as this version keeps it. The same content may stand twice; a block id or a row subject named twice is not a layout. */
export function homeLayoutOf(value: unknown): HomeLayout {
  if (!isRecord(value) || !Array.isArray(value.blocks)) throw invalidInput("Invalid home layout");
  const blocks = value.blocks.map(blockOf);
  if (new Set(blocks.map(block => block.id)).size !== blocks.length) throw new ActionError("actions.input_invalid", "Duplicate home block", { text_key: "workbench.surfaces.error.duplicate-block" });
  if (value.row_overrides === undefined) return { blocks };
  if (!Array.isArray(value.row_overrides)) throw invalidInput("Invalid home row override");
  const overrides = value.row_overrides.map(rowOverrideOf);
  if (new Set(overrides.map(item => JSON.stringify([item.subject.kind, item.subject.id]))).size !== overrides.length) throw invalidInput("Duplicate subject in home row overrides");
  return overrides.length ? { blocks, row_overrides: overrides } : { blocks };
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

const parseLayout = (text: string | null): HomeLayout | null => {
  const value: unknown = text === null ? null : JSON.parse(text);
  return value === null ? null : homeLayoutOf(value);
};
const encodeLayout = (layout: HomeLayout | null) => JSON.stringify(storedLayout(layout));
/** The pieces an arrangement points at, a hidden block's included: it can be brought back. */
export const homePieceIds = (layout: HomeLayout | null): string[] => layout?.blocks.flatMap(block => block.kind === "piece" ? [block.piece_id] : []) ?? [];

interface LayoutRow { layout_json: string; previous_json: string | null; updated_at: string }
interface PieceRow { piece_id: string; content_json: string; created_at: string }
const pieceOf = (row: PieceRow): HomePiece => ({ piece_id: row.piece_id, content: JSON.parse(row.content_json) as HomePiece["content"], created_at: row.created_at });

/** The host binds the caller and the project from the same action context; the store never opens a connection. */
export function createHomeLayouts(database: SurfaceCorrectionsDatabase, { actor_id: actorId }: Pick<ActionCallContext, "actor_id">) {
  const row = () => database.prepare<[string], LayoutRow>("SELECT layout_json, previous_json, updated_at FROM home_layouts WHERE actor_id = ?").get(actorId);
  const state = (found: LayoutRow | undefined): HomeLayoutState => ({ layout: parseLayout(found?.layout_json ?? null), can_undo: found?.previous_json != null });
  const changeOf = (found: LayoutRow) => sha256Json([found.layout_json, found.previous_json, found.updated_at]);
  const kept = () => new Map(database.prepare<[string], PieceRow>("SELECT piece_id, content_json, created_at FROM home_pieces WHERE actor_id = ?").all(actorId).map(piece => [piece.piece_id, piece.content_json]));
  const write = (control: WriteControl, now: () => string, next: (found: LayoutRow | undefined) => { layout: string; previous: string | null } | undefined, pieces: HomeLayoutSave["pieces"] = []) =>
    runWriteTransaction(database, control, assertCurrent => {
      const found = row(), before = kept();
      if (pieces.some(piece => (before.get(piece.piece_id) ?? JSON.stringify(piece.content)) !== JSON.stringify(piece.content))) throw invalidInput("A home piece never changes: new content is a new piece");
      const change = next(found);
      if (!change) return state(found);
      const at = now(), asked = new Set(homePieceIds(parseLayout(change.layout))), given = new Set(pieces.map(piece => piece.piece_id));
      if (given.size !== pieces.length || pieces.some(piece => !asked.has(piece.piece_id))) throw invalidInput("A new home piece needs its own id and a block that shows it");
      // One the arrangement already shows may still be on its way here from another device: it stays where it stands meanwhile.
      const expected = new Set([found?.layout_json, found?.previous_json].flatMap(text => homePieceIds(parseLayout(text ?? null))));
      if ([...asked].some(id => !before.has(id) && !given.has(id) && !expected.has(id))) throw invalidInput("A home block points at a piece that does not exist");
      assertCurrent();
      // A piece an earlier change brought may come again with a later one, when the answer to the first never arrived.
      for (const piece of pieces) if (!before.has(piece.piece_id)) database.prepare("INSERT INTO home_pieces (actor_id, piece_id, content_json, created_at) VALUES (?, ?, ?, ?)").run(actorId, piece.piece_id, JSON.stringify(piece.content), at);
      // A retry can still supply missing content. Validate and keep it before preserving the last distinct undo step.
      if (change.layout === (found?.layout_json ?? encodeLayout(null))) return state(found);
      database.prepare(`INSERT INTO home_layouts (actor_id, layout_json, previous_json, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (actor_id) DO UPDATE SET layout_json = excluded.layout_json, previous_json = excluded.previous_json, updated_at = excluded.updated_at`)
        .run(actorId, change.layout, change.previous, at);
      const reachable = new Set([...asked, ...homePieceIds(parseLayout(change.previous))]);
      for (const id of before.keys()) if (!reachable.has(id)) database.prepare("DELETE FROM home_pieces WHERE actor_id = ? AND piece_id = ?").run(actorId, id);
      const written = row()!;
      return { ...state(written), change_id: changeOf(written) };
    });
  return {
    read: (): HomeLayoutState => state(row()),
    piece(pieceId: string): HomePiece | null {
      const found = database.prepare<[string, string], PieceRow>("SELECT piece_id, content_json, created_at FROM home_pieces WHERE actor_id = ? AND piece_id = ?").get(actorId, pieceId);
      return found ? pieceOf(found) : null;
    },
    pieces: (): HomePiece[] => database.prepare<[string], PieceRow>("SELECT piece_id, content_json, created_at FROM home_pieces WHERE actor_id = ? ORDER BY created_at, piece_id").all(actorId).map(pieceOf),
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
    /** Capture the layout and all of its new pieces together, before waiting for permission to write. */
    save: async ({ layout, pieces, replacing, reviewed_layout }: HomeLayoutSave, control: WriteControl, now: () => string) => {
      const submitted = homeLayoutOf(layout);
      if (!replacing) {
        const captured = encodeLayout(submitted);
        const reviewed = reviewed_layout === undefined ? undefined : encodeLayout(reviewed_layout && homeLayoutOf(reviewed_layout));
        return write(control, now, found => {
          if (reviewed !== undefined && encodeLayout(state(found).layout) !== reviewed) {
            throw new ActionError("actions.conflict", "The layout changed before the update could be applied", { text_key: "common.error.conflict" });
          }
          return { layout: captured, previous: found?.layout_json ?? encodeLayout(null) };
        }, structuredClone(pieces));
      }
      const original = { ...replacing }, next = submitted.blocks.find(block => block.id === original.block_id);
      if (next?.kind !== "piece" || pieces?.length !== 1 || pieces[0]?.piece_id !== next.piece_id || pieces[0].content.kind !== "page") {
        throw invalidInput("A drawing must supply the page of the block it replaces");
      }
      // Another window may have saved after generation started, even while this write was waiting.
      return write(control, now, found => {
        const latest = replaceHomePage(state(found).layout, original, next);
        if (!found || !latest) {
          throw new ActionError("actions.subject_changed", "The original home page block changed", { text_key: "workbench.home.draw.changed" });
        }
        return { layout: encodeLayout(latest), previous: found.layout_json };
      }, structuredClone(pieces));
    },
    /** Back one step; pressed again it comes forward to where it was. With nothing to go back to it changes nothing. */
    undo: (control: WriteControl, now: () => string, { change_id }: { change_id?: string } = {}) =>
      write(control, now, found => {
        if (change_id !== undefined && (!found || changeOf(found) !== change_id)) throw surfaceErrors.layout_changed("The home layout changed since", { key: "common.error.conflict" });
        return found?.previous_json == null ? undefined : { layout: found.previous_json, previous: found.layout_json };
      }),
    /** The default arrangement again; the one it replaces can still be brought back once. */
    reset: (control: WriteControl, now: () => string) =>
      write(control, now, found => found && found.layout_json !== encodeLayout(null) ? { layout: encodeLayout(null), previous: found.layout_json } : undefined),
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

/** What another device is sent: a block this version does not know goes on as it came. */
const wireOf = (row: HomeLayoutWire) => ({ ...row, layout: storedLayout(row.layout), ...(row.previous ? { previous: { layout: storedLayout(row.previous.layout) } } : {}) });

/** The pieces the arrangement here points at, and the one undo brings back. */
function shownPieces(db: ReplicaDatabase, actor: string): string[] {
  const row = db.prepare("SELECT layout_json, previous_json FROM home_layouts WHERE actor_id=?").get(actor) as unknown as Pick<LayoutRow, "layout_json" | "previous_json"> | undefined;
  return row ? [row.layout_json, row.previous_json].flatMap(text => homePieceIds(parseLayout(text))) : [];
}

export function homeLayoutOwner(db: ReplicaDatabase, projectId: string, actor: string) {
  return {
    ...ownerScope(projectId, HOME_LAYOUT_JOURNAL, 1024 * 1024),
    // The person's own words stand in it (a text block, a block's name), where a slash is not a path.
    kind: "authored" as const,
    read() {
      const row = db.prepare("SELECT layout_json, previous_json, updated_at FROM home_layouts WHERE actor_id=?").get(actor) as unknown as LayoutRow | undefined;
      return row ? wireOf(homeLayoutRow({ layout: JSON.parse(row.layout_json), ...(row.previous_json === null ? {} : { previous: { layout: JSON.parse(row.previous_json) } }),
        updated_at: row.updated_at })) : null;
    },
    readReceived: (_key: string, data: unknown) => wireOf(homeLayoutRow(data)),
    apply(_key: string, data: unknown) {
      const row = data === null ? null : homeLayoutRow(data), before = shownPieces(db, actor);
      // What only the arrangement it replaces showed goes with it, as in a save here (`home_pieces` tells the other devices by itself).
      const release = () => { const shown = new Set(shownPieces(db, actor)); for (const id of before) if (!shown.has(id)) db.prepare("DELETE FROM home_pieces WHERE actor_id=? AND piece_id=?").run(actor, id); };
      if (!row) { db.prepare("DELETE FROM home_layouts WHERE actor_id=?").run(actor); release(); return; }
      db.prepare(`INSERT INTO home_layouts (actor_id, layout_json, previous_json, updated_at) VALUES (?,?,?,?)
        ON CONFLICT (actor_id) DO UPDATE SET layout_json=excluded.layout_json, previous_json=excluded.previous_json, updated_at=excluded.updated_at`)
        .run(actor, encodeLayout(row.layout), row.previous ? encodeLayout(row.previous.layout) : null, row.updated_at);
      release();
    },
  };
}

/**
 * What the person put on their home goes with its arrangement, one key per piece: a page or a drawing can be large, and an edit is a new
 * piece, so nothing already sent is sent again. A piece is only ever made or removed. One that the arrangement here still shows when its
 * removal arrives stays and goes out again: another device let it go without knowing this one shows it.
 */
export const HOME_PIECES_JOURNAL = "home_pieces";
export const HOME_PIECE_MAX_BYTES = 1024 * 1024;
export const homePiecesJournal = (project: { id: string; exists: string }) =>
  ({ table: HOME_PIECES_JOURNAL, key: (row: string) => `json_array(${project.id},'${HOME_PIECES_JOURNAL}',${row}.piece_id)`, eligible: () => project.exists });

interface HomePieceWire { content: HomePieceContent; created_at: string }

export function homePiecesOwner(db: ReplicaDatabase, projectId: string, actor: string, ports: {
  /** Whether what another device sent is content this version knows how to show. */
  accepts(content: unknown): boolean;
  /** Sends the piece out again, after what arrived is settled. */
  again(key: string): void;
}) {
  const pieceId = (key: string): string => {
    const found: unknown = JSON.parse(key);
    if (!Array.isArray(found) || found.length !== 3 || found[0] !== projectId || found[1] !== HOME_PIECES_JOURNAL || !nonEmpty(found[2]) || JSON.stringify(found) !== key) throw syncInvalid();
    return found[2];
  };
  const wireOfPiece = (data: unknown): HomePieceWire => {
    if (!isRecord(data) || !isValidTimestamp(data.created_at) || !ports.accepts(data.content)) throw syncInvalid();
    return { content: data.content as HomePieceContent, created_at: data.created_at };
  };
  return {
    maximumBytes: HOME_PIECE_MAX_BYTES,
    kind: "authored" as const,
    key(key: string) { pieceId(key); },
    belongsToProject: (key: string, project: string) => project === projectId && Boolean(pieceId(key)),
    read(key: string): HomePieceWire | null {
      const row = db.prepare("SELECT content_json, created_at FROM home_pieces WHERE actor_id=? AND piece_id=?").get(actor, pieceId(key)) as unknown as PieceRow | undefined;
      return row ? { content: JSON.parse(row.content_json) as HomePieceContent, created_at: row.created_at } : null;
    },
    readReceived: (_key: string, data: unknown) => wireOfPiece(data),
    apply(key: string, data: unknown) {
      const piece = pieceId(key);
      if (data === null) {
        if (shownPieces(db, actor).includes(piece)) ports.again(key); else db.prepare("DELETE FROM home_pieces WHERE actor_id=? AND piece_id=?").run(actor, piece);
        return;
      }
      const { content, created_at } = wireOfPiece(data);
      db.prepare("INSERT INTO home_pieces (actor_id, piece_id, content_json, created_at) VALUES (?,?,?,?) ON CONFLICT (actor_id, piece_id) DO NOTHING").run(actor, piece, JSON.stringify(content), created_at);
    },
  };
}
