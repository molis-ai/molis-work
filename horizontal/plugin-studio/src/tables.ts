import { createHash } from "node:crypto";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import type { StudioTableSheet } from "./attachments.js";
import { PLUGIN_STUDIO_HOME_TABLES } from "./drafts.js";

// The person's own table going into the plugin (batch 114-2). The platform reads it cell by cell and hands the rows to an action of the plugin's own,
// which knows what each column means; no model copies a figure. The same rows go into the sandbox, so the person watches the plugin grow on their
// own numbers, and into the installed plugin when they start using it.

/** A sheet of a file the person gave, by the name they know it by, and the plugin's three actions for it: one takes rows, one says how far it got, one takes all of it out again. */
export interface StudioTable { readonly file: string; readonly ref: MaterialRef; readonly sheet: string; readonly take: string; readonly progress: string; readonly remove: string }
/**
 * One that is put to use. `begun`: rows of it were handed to the plugin the person installed; `moved`: all of them were. `replaces`: the imports of
 * the same sheet of an earlier file by this name that are in there, to be taken out before this one goes in.
 */
export interface StudioImport extends StudioTable { readonly begun?: true; readonly moved?: true; readonly replaces?: readonly string[] }
/** `given`: the rows of the sheet that hold anything. `kept`: what the plugin says it made of them. */
export interface StudioImported { readonly sheet: string; readonly given: number; readonly kept: number }

/** What the plugin's progress action answers for one import: the first row it has not taken yet, and how many it keeps of those it took. */
interface Progress { readonly next_row: number; readonly kept: number }
type Call = (capability_id: string, input: unknown) => Promise<unknown>;

const BATCH = 200;
/** The same sheet of the same file is one import, whoever starts it and however often it is taken up again. */
export const importIdOf = ({ ref, sheet }: Pick<StudioImport, "ref" | "sheet">): string => createHash("sha256").update(JSON.stringify([ref.subject, ref.pin, sheet])).digest("hex").slice(0, 32);

/** Why an import did not end as it should, for the team to mend: the plugin's two actions do not keep to what is asked of them. */
export class ImportProblem extends Error {
  constructor(readonly reason: "answer" | "incomplete" | "repeats" | "removes" | "fewer", message: string) { super(message); }
}

async function progressOf(call: Call, { progress }: StudioTable, import_id: string): Promise<Progress> {
  const answer = await call(progress, { import_id }) as Partial<Progress> | null;
  if (!Number.isInteger(answer?.next_row) || !Number.isInteger(answer?.kept)) {
    throw new ImportProblem("answer", `${progress} must answer { next_row, kept }: the first row not taken yet, counted as in the sheet, and how many entries it keeps of this import`);
  }
  return answer as Progress;
}

/** An import no plugin was ever handed: what the plugin answers for it is what it answers for one that is not in it. */
const NEVER = "0".repeat(32);
/** Whether the plugin has anything of this import, a cut-off one included. */
export async function isIn(item: StudioTable, import_id: string, call: Call): Promise<boolean> {
  const { next_row, kept } = await progressOf(call, item, import_id);
  return kept > 0 || next_row > (await progressOf(call, item, NEVER)).next_row;
}
/** Takes an import out of the plugin again. One that is not in it is left alone. */
export async function takeOut(item: StudioTable, import_id: string, call: Call): Promise<void> {
  if (!await isIn(item, import_id, call)) return;
  await call(item.remove, { import_id });
  if (await isIn(item, import_id, call)) throw new ImportProblem("removes", `${item.remove} was to take the import out, and ${item.progress} still answers for it: remove its entries and what is remembered of its rows`);
}

/**
 * Hands a sheet's rows to the plugin, a batch at a time, from the first row it does not have. Cut off, the next call goes on from there.
 * `tried` finds out first whether the plugin's actions can be relied on, where nothing is lost by it: one that takes a row a second time would
 * double the person's figures, and one that cannot take the sheet out again would keep a table they have corrected since.
 */
export async function placeSheet(sheet: StudioTableSheet, item: StudioTable, call: Call, options: { readonly tried?: boolean; readonly signal?: AbortSignal } = {}): Promise<StudioImported> {
  const import_id = importIdOf(item), last = sheet.rows.at(-1)?.row ?? 0;
  const batchFrom = (row: number) => sheet.rows.filter(one => one.row >= row).slice(0, BATCH);
  const hand = async (): Promise<Progress> => {
    let at = await progressOf(call, item, import_id);
    while (at.next_row <= last) {
      options.signal?.throwIfAborted();
      const rows = batchFrom(at.next_row);
      await call(item.take, { import_id, rows });
      const after = await progressOf(call, item, import_id), handed = rows.at(-1)!.row;
      if (after.next_row <= handed) throw new ImportProblem("incomplete", `${item.take} was handed rows up to ${handed}, and ${item.progress} still answers next_row ${after.next_row}`);
      at = after;
    }
    return at;
  };
  let at = await hand();
  if (options.tried && sheet.rows.length) {
    await call(item.take, { import_id, rows: batchFrom(sheet.rows[0]!.row) });
    const again = await progressOf(call, item, import_id);
    if (again.kept !== at.kept || again.next_row !== at.next_row) throw new ImportProblem("repeats", `Handed the same rows twice, the plugin kept ${again.kept} entries where it had ${at.kept}: tell a row it already has by import_id and row`);
    await takeOut(item, import_id, call);
    at = await hand();
  }
  return { sheet: item.sheet, given: sheet.rows.length, kept: at.kept };
}

/** One row more, a copy of the sheet's last: whether a plugin that changed still has the `kept` entries it had of the sheet, and can write beside them. */
export async function placeOneMore(sheet: StudioTableSheet, item: StudioTable, call: Call, kept = 0): Promise<void> {
  const last = sheet.rows.at(-1);
  if (!last) return;
  const import_id = importIdOf(item), row = last.row + 1, has = await progressOf(call, item, import_id);
  if (has.kept < kept) throw new ImportProblem("fewer", `${item.progress} answers that ${has.kept} entries are kept of ${item.sheet}, where the installed version kept ${kept}`);
  await call(item.take, { import_id, rows: [{ ...last, row }] });
  const { next_row } = await progressOf(call, item, import_id);
  if (next_row <= row) throw new ImportProblem("incomplete", `${item.take} was handed row ${row}, and ${item.progress} still answers next_row ${next_row}`);
}

const sameImport = (a: StudioTable, b: StudioTable): boolean => importIdOf(a) === importIdOf(b) && a.take === b.take && a.progress === b.progress && a.remove === b.remove;
/** The same table to the person: they hand it over again under its name once they have changed it. */
const sameTable = (a: StudioTable, b: StudioTable): boolean => a.file === b.file && a.sheet === b.sheet;

/** What `item` takes the place of, among all that are put to use: an earlier file by its name, or itself as other actions took it. */
export const earlierOf = (all: readonly StudioImport[], item: StudioTable): readonly StudioImport[] => all.filter(one => sameTable(one, item) || importIdOf(one) === importIdOf(item));
function inPlaceOf(all: readonly StudioImport[], item: StudioTable): StudioImport[] {
  const id = importIdOf(item), earlier = earlierOf(all, item), inside = new Set(earlier.flatMap(one => [...one.replaces ?? [], ...one.begun ? [importIdOf(one)] : []])), begun = inside.delete(id);
  return [...all.filter(one => !earlier.includes(one)), { ...item, ...(begun ? { begun: true as const } : {}), ...(inside.size ? { replaces: [...inside] } : {}) }];
}

/** Which tables go into each of the person's drafts, one row per draft, deleted with it. Written once the sandbox saw the import work. */
export class StudioImports {
  constructor(private readonly home: string, private readonly now: () => Date = () => new Date()) {}

  of(buildUuid: string): StudioImport[] {
    const row = withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.reader.prepare("SELECT imports FROM plugin_studio_imports WHERE build_uuid = ?").get(buildUuid)) as { imports: string } | undefined;
    return row ? JSON.parse(row.imports) as StudioImport[] : [];
  }

  /** Written before the first row is handed to the installed plugin: cut off from there on, something of it may be in. */
  begin(buildUuid: string, item: StudioImport, assertCurrent: () => void): void {
    this.#write(buildUuid, assertCurrent, all => all.map(one => sameImport(one, item) ? { ...one, begun: true } : one));
  }

  /** Names what is in the installed plugin now, and nothing before it. One that changed meanwhile is another import, and is not. */
  moved(buildUuid: string, item: StudioImport, assertCurrent: () => void): void {
    this.#write(buildUuid, assertCurrent, all => all.map(({ replaces, ...one }) => sameImport(one, item) ? { ...one, moved: true } : { ...one, ...(replaces ? { replaces } : {}) }));
  }

  /** The same sheet named again is the same import: what takes it now is the latest word. Another file by the same name takes the place of the one before. */
  keep(buildUuid: string, item: StudioTable, assertCurrent: () => void): void {
    this.#write(buildUuid, assertCurrent, all => all.some(one => sameImport(one, item)) ? all : inPlaceOf(all, item));
  }

  #write(buildUuid: string, assertCurrent: () => void, change: (all: StudioImport[]) => StudioImport[]): void {
    withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, ({ writer }) => {
      assertCurrent();
      const row = writer.prepare("SELECT imports FROM plugin_studio_imports WHERE build_uuid = ?").get(buildUuid) as { imports: string } | undefined;
      writer.prepare(`INSERT INTO plugin_studio_imports (build_uuid, imports, updated_at) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?1)
        ON CONFLICT (build_uuid) DO UPDATE SET imports = excluded.imports, updated_at = excluded.updated_at`).run(buildUuid, JSON.stringify(change(row ? JSON.parse(row.imports) as StudioImport[] : [])), this.now().toISOString());
    });
  }
}
