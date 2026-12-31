import { createHash } from "node:crypto";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import type { StudioTableSheet } from "./attachments.js";
import { PLUGIN_STUDIO_HOME_TABLES } from "./drafts.js";

// The person's own table going into the plugin (batch 114-2). The platform reads it cell by cell and hands the rows to an action of the plugin's own,
// which knows what each column means; no model copies a figure. The same rows go into the sandbox, so the person watches the plugin grow on their
// own numbers, and into the installed plugin when they start using it.

/** A sheet of a file the person gave, and the plugin's two actions for it: one takes rows, one says how far it got. */
/** `moved`: the person has put it into the plugin they installed. */
export interface StudioImport { readonly ref: MaterialRef; readonly sheet: string; readonly take: string; readonly progress: string; readonly moved?: true }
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
  constructor(readonly reason: "answer" | "incomplete" | "repeats", message: string) { super(message); }
}

async function progressOf(call: Call, { progress }: StudioImport, import_id: string): Promise<Progress> {
  const answer = await call(progress, { import_id }) as Partial<Progress> | null;
  if (!Number.isInteger(answer?.next_row) || !Number.isInteger(answer?.kept)) {
    throw new ImportProblem("answer", `${progress} must answer { next_row, kept }: the first row not taken yet, counted as in the sheet, and how many entries it keeps of this import`);
  }
  return answer as Progress;
}

/**
 * Hands a sheet's rows to the plugin, a batch at a time, from the first row it does not have. Cut off, the next call goes on from there.
 * `twice` hands the first batch over once more at the end: a plugin that takes a row a second time would double the person's figures.
 */
export async function placeSheet(sheet: StudioTableSheet, item: StudioImport, call: Call, options: { readonly twice?: boolean; readonly signal?: AbortSignal } = {}): Promise<StudioImported> {
  const import_id = importIdOf(item), last = sheet.rows.at(-1)?.row ?? 0;
  const batchFrom = (row: number) => sheet.rows.filter(one => one.row >= row).slice(0, BATCH);
  let at = await progressOf(call, item, import_id);
  while (at.next_row <= last) {
    options.signal?.throwIfAborted();
    const rows = batchFrom(at.next_row);
    await call(item.take, { import_id, rows });
    const after = await progressOf(call, item, import_id), handed = rows.at(-1)!.row;
    if (after.next_row <= handed) throw new ImportProblem("incomplete", `${item.take} was handed rows up to ${handed}, and ${item.progress} still answers next_row ${after.next_row}`);
    at = after;
  }
  if (options.twice && sheet.rows.length) {
    await call(item.take, { import_id, rows: batchFrom(sheet.rows[0]!.row) });
    const again = await progressOf(call, item, import_id);
    if (again.kept !== at.kept || again.next_row !== at.next_row) throw new ImportProblem("repeats", `Handed the same rows twice, the plugin kept ${again.kept} entries where it had ${at.kept}: tell a row it already has by import_id and row`);
  }
  return { sheet: item.sheet, given: sheet.rows.length, kept: at.kept };
}

/** One row more, a copy of the sheet's last: whether a plugin that changed can still write into what it had. */
export async function placeOneMore(sheet: StudioTableSheet, item: StudioImport, call: Call): Promise<void> {
  const last = sheet.rows.at(-1);
  if (!last) return;
  const import_id = importIdOf(item), row = last.row + 1;
  await call(item.take, { import_id, rows: [{ ...last, row }] });
  const { next_row } = await progressOf(call, item, import_id);
  if (next_row <= row) throw new ImportProblem("incomplete", `${item.take} was handed row ${row}, and ${item.progress} still answers next_row ${next_row}`);
}

const sameImport = (a: StudioImport, b: StudioImport): boolean => importIdOf(a) === importIdOf(b) && a.take === b.take && a.progress === b.progress;

/** Which tables go into each of the person's drafts, one row per draft, deleted with it. Written once the sandbox saw the import work. */
export class StudioImports {
  constructor(private readonly home: string, private readonly now: () => Date = () => new Date()) {}

  of(buildUuid: string): StudioImport[] {
    const row = withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.reader.prepare("SELECT imports FROM plugin_studio_imports WHERE build_uuid = ?").get(buildUuid)) as { imports: string } | undefined;
    return row ? JSON.parse(row.imports) as StudioImport[] : [];
  }

  /** Names what is in the installed plugin now. One that changed meanwhile is another import, and is not. */
  moved(buildUuid: string, item: StudioImport, assertCurrent: () => void): void {
    this.#write(buildUuid, assertCurrent, all => all.map(one => sameImport(one, item) ? { ...one, moved: true } : one));
  }

  /** The same sheet named again is the same import: what takes it now is the latest word. */
  keep(buildUuid: string, item: StudioImport, assertCurrent: () => void): void {
    this.#write(buildUuid, assertCurrent, all => all.some(one => sameImport(one, item)) ? all : [...all.filter(one => importIdOf(one) !== importIdOf(item)), item]);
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
