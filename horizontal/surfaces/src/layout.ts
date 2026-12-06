import { ActionError, requireSynchronous, type ActionCallContext, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { PRESENTATION_FORM_KINDS, type FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import { HOME_BLOCK_FORMS, HOME_PLATFORM_BLOCKS, surfaceCompositionActions, type HomeBlock, type HomeLayout, type HomePlatformBlock, type HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { SurfaceCorrection, SurfaceCorrectionsDatabase } from "./corrections.js";

/**
 * Per-row override folded into `home_layouts` (batch 113 home cut 1b): replaces `surface_corrections` for the Home slot so every
 * personal arrangement on the project's first page lives in one row, changes at once, and steps back with the same undo/reset.
 */
export interface HomeRowOverride {
  subject: ActionSubject;
  hidden?: true;
  form?: FormKind;
  pinned_position?: number;
}

/**
 * Custom page block (batch 113 home cut 2): references an actor-owned `home_custom_pages` asset rendered inside an isolated `srcdoc`
 * iframe with the minimal data/action/refresh bridge, no version table, no approval ceremony, and no 4800px cap.
 */
export interface HomeCustomPageBlock {
  kind: "custom_page";
  block_id: string;
  asset_id: string;
  title: string;
  hidden?: true;
}

export type ExtendedHomeBlock = HomeBlock | HomeCustomPageBlock;
export interface ExtendedHomeLayout {
  blocks: ExtendedHomeBlock[];
  row_overrides?: HomeRowOverride[];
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

const invalid = (message: string) => new ActionError("actions.input_invalid", message);
const named = (value: unknown) => typeof value === "string" && value.length > 0;
const counted = (value: unknown) => value === undefined || Number.isSafeInteger(value) && Number(value) >= 1;
const pinned = (value: unknown) => value === undefined || Number.isSafeInteger(value) && Number(value) >= 0;

/** A block as this version reads it: only the fields it names, so a block another version added a field to is kept as far as it is understood. */
function blockOf(value: unknown): ExtendedHomeBlock {
  if (!isRecord(value) || (value.hidden !== undefined && value.hidden !== true)) throw invalid("首页块无效");
  const hidden = value.hidden === true ? { hidden: true as const } : {};
  if (value.kind === "platform" && (HOME_PLATFORM_BLOCKS as readonly unknown[]).includes(value.block) && counted(value.count))
    return { kind: "platform", block: value.block as HomePlatformBlock, ...hidden, ...(value.count === undefined ? {} : { count: Number(value.count) }) };
  if (value.kind === "plugin" && named(value.plugin_id) && counted(value.count) && (value.form === undefined || (HOME_BLOCK_FORMS as readonly unknown[]).includes(value.form)))
    return { kind: "plugin", plugin_id: value.plugin_id as string, ...(value.form === undefined ? {} : { form: value.form as "row" | "card" }), ...hidden,
      ...(value.count === undefined ? {} : { count: Number(value.count) }) };
  if (value.kind === "text" && named(value.block_id) && typeof value.title === "string" && typeof value.body === "string")
    return { kind: "text", block_id: value.block_id as string, title: value.title, body: value.body, ...hidden };
  if (value.kind === "custom_page" && named(value.block_id) && named(value.asset_id) && typeof value.title === "string")
    return { kind: "custom_page", block_id: value.block_id as string, asset_id: value.asset_id as string, title: value.title, ...hidden };
  throw invalid("首页块无效");
}

function rowOverrideOf(value: unknown): HomeRowOverride {
  if (!isRecord(value) || !isRecord(value.subject) || !named(value.subject.kind) || !named(value.subject.id)) throw invalid("首页单条调整无效");
  if (value.hidden !== undefined && value.hidden !== true) throw invalid("首页单条调整无效");
  if (value.form !== undefined && !(PRESENTATION_FORM_KINDS as readonly unknown[]).includes(value.form)) throw invalid("首页单条调整无效");
  if (!pinned(value.pinned_position)) throw invalid("首页单条调整无效");
  const override: HomeRowOverride = {
    subject: { kind: value.subject.kind as string, id: value.subject.id as string },
    ...(value.hidden === true ? { hidden: true as const } : {}),
    ...(value.form !== undefined ? { form: value.form as FormKind } : {}),
    ...(value.pinned_position !== undefined ? { pinned_position: Number(value.pinned_position) } : {}),
  };
  if (override.hidden === undefined && override.form === undefined && override.pinned_position === undefined) throw invalid("首页单条调整无效");
  return override;
}

const blockKey = (block: ExtendedHomeBlock) =>
  block.kind === "platform" ? ["platform", block.block]
    : block.kind === "plugin" ? ["plugin", block.plugin_id]
      : block.kind === "custom_page" ? ["custom_page", block.block_id]
        : ["text", block.block_id];

/** A layout as this version keeps it; a block or row subject named twice is not a layout. */
export function homeLayoutOf(value: unknown): HomeLayout {
  if (!isRecord(value) || !Array.isArray(value.blocks)) throw invalid("首页排法无效");
  const blocks = value.blocks.map(blockOf), keys = new Set(blocks.map(block => JSON.stringify(blockKey(block))));
  if (keys.size !== blocks.length) throw invalid("首页排法里有重复的块");
  if (value.row_overrides !== undefined) {
    if (!Array.isArray(value.row_overrides)) throw invalid("首页单条调整无效");
    const overrides = value.row_overrides.map(rowOverrideOf);
    const subjectKeys = new Set(overrides.map(item => JSON.stringify([item.subject.kind, item.subject.id])));
    if (subjectKeys.size !== overrides.length) throw invalid("首页单条调整里有重复的对象");
    return (overrides.length ? { blocks, row_overrides: overrides } : { blocks }) as unknown as HomeLayout;
  }
  return { blocks } as unknown as HomeLayout;
}

const ROW_FORM_CORRECTION = ((surfaceCompositionActions.correct.action.input_schema.properties as { correction: { enum: readonly SurfaceCorrection["correction"][] } }).correction.enum[0]);

/** Projects a home layout's `row_overrides` into `SurfaceCorrection` records for `SurfaceCompositionService` (Home Cut 1b). */
export function homeLayoutRowOverridesAsCorrections(layout: HomeLayout | ExtendedHomeLayout | null | undefined): SurfaceCorrection[] {
  const overrides = (layout as ExtendedHomeLayout | null | undefined)?.row_overrides;
  if (!overrides?.length) return [];
  const corrections: SurfaceCorrection[] = [];
  for (const entry of overrides) {
    if (entry.hidden) corrections.push({ subject: entry.subject, correction: "remove", form: null, position: null });
    if (entry.form) corrections.push({ subject: entry.subject, correction: ROW_FORM_CORRECTION, form: entry.form, position: null });
    if (entry.pinned_position !== undefined) corrections.push({ subject: entry.subject, correction: "pin", form: null, position: entry.pinned_position });
  }
  return corrections;
}

const parse = (text: string | null): HomeLayout | null | undefined => {
  if (text === null) return undefined;
  const value: unknown = JSON.parse(text);
  return value === null ? null : homeLayoutOf(value);
};
const encode = (layout: HomeLayout | null) => JSON.stringify(layout);

interface LayoutRow { layout_json: string; previous_json: string | null; updated_at: string }
interface LayoutControl { beforeEffect(): Promise<void>; current(): void }

/** The host binds the caller and the project from the same action context; the store never opens a connection. */
export function createHomeLayouts(database: SurfaceCorrectionsDatabase, { actor_id: actorId }: Pick<ActionCallContext, "actor_id">) {
  const row = () => database.prepare<[string], LayoutRow>("SELECT layout_json, previous_json, updated_at FROM home_layouts WHERE actor_id = ?").get(actorId);
  const state = (found: LayoutRow | undefined): HomeLayoutState => ({ layout: found ? parse(found.layout_json) ?? null : null, can_undo: found?.previous_json != null });
  const write = async (control: LayoutControl, now: () => string, next: (found: LayoutRow | undefined) => { layout: string; previous: string | null } | undefined) => {
    await control.beforeEffect();
    requireSynchronous(control.current());
    return database.transaction(() => {
      const found = row(), change = next(found);
      if (!change) return state(found);
      requireSynchronous(control.current());
      database.prepare(`INSERT INTO home_layouts (actor_id, layout_json, previous_json, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (actor_id) DO UPDATE SET layout_json = excluded.layout_json, previous_json = excluded.previous_json, updated_at = excluded.updated_at`)
        .run(actorId, change.layout, change.previous, now());
      return state(row());
    }).immediate();
  };
  return {
    read: (): HomeLayoutState => state(row()),
    /** Saved as it is and in effect at once; the arrangement it replaces is the one undo brings back. */
    save: (layout: HomeLayout, control: LayoutControl, now: () => string) =>
      write(control, now, found => ({ layout: encode(homeLayoutOf(layout)), previous: found?.layout_json ?? encode(null) })),
    /** Back one step; pressed again it comes forward to where it was. With nothing to go back to it changes nothing. */
    undo: (control: LayoutControl, now: () => string) =>
      write(control, now, found => found?.previous_json == null ? undefined : { layout: found.previous_json, previous: found.layout_json }),
    /** The default arrangement again; the one it replaces can still be brought back once. */
    reset: (control: LayoutControl, now: () => string) =>
      write(control, now, found => ({ layout: encode(null), previous: found?.layout_json ?? encode(null) })),
  };
}

export type HomeLayouts = ReturnType<typeof createHomeLayouts>;
