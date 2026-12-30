import { createHash } from "node:crypto";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import type { StudioTableSheet } from "./attachments.js";
import { PLUGIN_STUDIO_HOME_TABLES } from "./drafts.js";

// The person's own table going into the plugin (batch 114-2). The platform reads it cell by cell and hands the rows to an action of the plugin's own,
// which knows what each column means; no model copies a figure. The same rows go into the sandbox, so the person watches the plugin grow on their
// own numbers, and into the installed plugin when they start using it.

/**
 * A sheet of a file the person gave, by the name they know it by, and the plugin's three actions for it: one takes rows, one says how far it got,
 * one takes all of it out again. `import_id`: what the plugin knows it by (`importIdOf`).
 */
export interface StudioTable { readonly import_id: string; readonly file: string; readonly ref: MaterialRef; readonly sheet: string; readonly take: string; readonly progress: string; readonly remove: string }
/** What an import is asked for by, and taken out with. */
export interface StudioImportActions { readonly progress: string; readonly remove: string }
/** An import another took the place of. `by`: the actions it was known to, from build to build; which of them there are now depends on the version that is asked. */
export interface StudioEarlier { readonly import_id: string; readonly by: readonly StudioImportActions[] }
type Asked = StudioImportActions & { readonly import_id: string };
/**
 * One that is put to use. `begun`: rows of it were handed to the plugin the person installed; `moved`: all of them were. `before`: what it took the
 * place of, which a sandbox may still hold; `replaces`: those of them that went into the installed plugin and are taken out as this one goes in.
 * `by`: the actions it was known to itself before those that take it now.
 */
export interface StudioImport extends StudioTable { readonly by?: readonly StudioImportActions[]; readonly begun?: true; readonly moved?: true; readonly before?: readonly StudioEarlier[]; readonly replaces?: readonly StudioEarlier[] }
/** `given`: the rows of the sheet that hold anything. `kept`: what the plugin says it made of them. */
export interface StudioImported { readonly sheet: string; readonly given: number; readonly kept: number }

/** What the plugin's progress action answers for one import: the first row it has not taken yet, and how many it keeps of those it took. */
interface Progress { readonly next_row: number; readonly kept: number }
type Call = (capability_id: string, input: unknown) => Promise<unknown>;

const BATCH = 200;
/**
 * The same rows of the same sheet of a file by the same name, taken by the same action, are one import, whoever starts it, however often it is taken
 * up again, and in whichever later copy of the file they stand unchanged. Taken by another, they may be another kind of entry: that is another import.
 */
export const importIdOf = (file: string, { name, rows }: StudioTableSheet, take: string): string => createHash("sha256").update(JSON.stringify([file, name, rows, take])).digest("hex").slice(0, 32);

/** Why an import did not end as it should, for the team to mend: the plugin's two actions do not keep to what is asked of them. */
export class ImportProblem extends Error {
  constructor(readonly reason: "answer" | "incomplete" | "repeats" | "removes" | "fewer", message: string) { super(message); }
}

async function progressOf(call: Call, { progress }: Pick<StudioTable, "progress">, import_id: string): Promise<Progress> {
  const answer = await call(progress, { import_id }) as Partial<Progress> | null;
  if (!Number.isInteger(answer?.next_row) || !Number.isInteger(answer?.kept)) {
    throw new ImportProblem("answer", `${progress} must answer { next_row, kept }: the first row not taken yet, counted as in the sheet, and how many entries it keeps of this import`);
  }
  return answer as Progress;
}

/** An import no plugin was ever handed: what the plugin answers for it is what it answers for one that is not in it. */
const NEVER = "0".repeat(32);
/** Whether the plugin has anything of this import, a cut-off one included. */
export async function isIn(earlier: Omit<Asked, "remove">, call: Call): Promise<boolean> {
  const { next_row, kept } = await progressOf(call, earlier, earlier.import_id);
  return kept > 0 || next_row > (await progressOf(call, earlier, NEVER)).next_row;
}
/** Takes an import out of the plugin again. One that is not in it is left alone. */
export async function takeOut(earlier: Asked, call: Call): Promise<void> {
  if (!await isIn(earlier, call)) return;
  await call(earlier.remove, { import_id: earlier.import_id });
  if (await isIn(earlier, call)) throw new ImportProblem("removes", `${earlier.remove} was to take the import out, and ${earlier.progress} still answers for it: remove its entries and what is remembered of its rows`);
}

/**
 * Hands a sheet's rows to the plugin, a batch at a time, from the first row it does not have. Cut off, the next call goes on from there.
 * `tried` finds out first whether the plugin's actions can be relied on, where nothing is lost by it: one that takes a row a second time would
 * double the person's figures, and one that cannot take the sheet out again would keep a table they have corrected since.
 */
export async function placeSheet(sheet: StudioTableSheet, item: StudioTable, call: Call, options: { readonly tried?: boolean; readonly signal?: AbortSignal } = {}): Promise<StudioImported> {
  const { import_id } = item, last = sheet.rows.at(-1)?.row ?? 0;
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
    await takeOut(item, call);
    at = await hand();
  }
  return { sheet: item.sheet, given: sheet.rows.length, kept: at.kept };
}

/** One row more, a copy of the sheet's last: whether a plugin that changed still has any of the `kept` entries it had of the sheet, and can write beside them. */
export async function placeOneMore(sheet: StudioTableSheet, item: StudioTable, call: Call, kept = 0): Promise<void> {
  const last = sheet.rows.at(-1);
  if (!last) return;
  const { import_id } = item, row = last.row + 1, has = await progressOf(call, item, import_id);
  if (kept && !has.kept) throw new ImportProblem("fewer", `${item.progress} answers that nothing is kept of ${item.sheet}, where the installed version kept ${kept} entries`);
  await call(item.take, { import_id, rows: [{ ...last, row }] });
  const { next_row } = await progressOf(call, item, import_id);
  if (next_row <= row) throw new ImportProblem("incomplete", `${item.take} was handed row ${row}, and ${item.progress} still answers next_row ${next_row}`);
}

const sameActions = (a: StudioTable, b: StudioTable): boolean => a.take === b.take && a.progress === b.progress && a.remove === b.remove;
const sameImport = (a: StudioTable, b: StudioTable): boolean => a.import_id === b.import_id && sameActions(a, b);
const sameFile = (a: Pick<StudioTable, "ref">, b: Pick<StudioTable, "ref">): boolean => JSON.stringify([a.ref.subject, a.ref.pin]) === JSON.stringify([b.ref.subject, b.ref.pin]);
/** The sheets put to use of an earlier file by this one's name: handed over again, the file takes the place of the file. */
export const earlierSheets = (all: readonly StudioImport[], table: Pick<StudioTable, "file" | "ref">): readonly StudioImport[] => all.filter(one => one.file === table.file && !sameFile(one, table));

/** What a table takes the place of beside the sheet by its own name: `sheets`, all the file has now, so that those it no longer has go; `instead`, another of them, put in by mistake. */
export interface StudioPlace { readonly sheets: readonly string[]; readonly instead?: string | undefined }

/** All that is put to use once this table is. One that says what it said before, to the same actions, stays as it is, now of the later file. */
export function inPlaceOf(all: readonly StudioImport[], table: StudioTable, place?: StudioPlace): StudioImport[] {
  const own = (one: StudioImport) => one.file === table.file && one.sheet === table.sheet || one.import_id === table.import_id;
  const from = all.filter(one => own(one) || place && one.file === table.file && (one.sheet === place.instead || !sameFile(one, table) && !place.sheets.includes(one.sheet)));
  const [one] = from, rest = all.filter(other => !from.includes(other));
  if (one && from.length === 1 && sameImport(one, table)) return [...rest, { ...one, ref: table.ref }];
  const known = (one: StudioImport, by: readonly StudioImportActions[] = one.by ?? []) => [...new Map([...by, one].map(({ progress, remove }) => [JSON.stringify([progress, remove]), { progress, remove }] as const)).values()];
  const itself = (one: StudioImport): StudioEarlier => ({ import_id: one.import_id, by: known(one) }), handed = (one: StudioImport, list: readonly StudioEarlier[] = []) => list.map(({ import_id, by }) => ({ import_id, by: known(one, by) }));
  const every = from.flatMap(one => [itself(one), ...handed(one, one.before), ...handed(one, one.replaces)]);
  const others = (list: readonly StudioEarlier[]) => [...new Map(list.map(item => [item.import_id, item] as const)).values()].filter(({ import_id }) => import_id !== table.import_id);
  const before = others(from.flatMap(one => [itself(one), ...handed(one, one.before)])), replaces = others(from.flatMap(one => [...one.begun ? [itself(one)] : [], ...handed(one, one.replaces)]));
  const by = every.find(({ import_id }) => import_id === table.import_id)?.by;
  const begun = from.some(earlier => earlier.import_id === table.import_id && earlier.begun || earlier.replaces?.some(({ import_id }) => import_id === table.import_id));
  // Asked for or taken out by another name now, the same rows are no less in there.
  const moved = !replaces.length && from.some(earlier => earlier.import_id === table.import_id && earlier.moved);
  return [...rest, { ...table, ...(by ? { by } : {}), ...(begun ? { begun: true as const } : {}), ...(moved ? { moved: true as const } : {}), ...(before.length ? { before } : {}), ...(replaces.length ? { replaces } : {}) }];
}

/**
 * How an earlier import is asked for where only these actions are offered: by those it was known to, or those of the table in its place. Undefined
 * where nothing there knows of it. `remove` is missing where it can be asked for and not taken out: then it is still in there.
 */
export function reached(earlier: StudioEarlier, table: StudioTable, offered: ReadonlySet<string>): { readonly import_id: string; readonly progress: string; readonly remove: string | undefined } | undefined {
  const known = [...earlier.by, table], progress = known.find(one => offered.has(one.progress))?.progress;
  return progress === undefined ? undefined : { import_id: earlier.import_id, progress, remove: known.find(one => offered.has(one.remove))?.remove };
}
/** Takes an earlier import out where it is; refused where nothing there can. */
export async function takeOutOf(offered: ReadonlySet<string>, earlier: StudioEarlier, table: StudioTable, call: Call): Promise<void> {
  const there = reached(earlier, table, offered);
  if (there?.remove !== undefined) await takeOut({ ...there, remove: there.remove }, call);
  else if (there && await isIn(there, call)) throw new ImportProblem("removes", `${earlier.by.map(({ remove }) => remove).join(", ")}: nothing takes out what ${there.progress} still answers for`);
}

/** Which tables go into each of the person's drafts, one row per draft, deleted with it. Written once the sandbox saw the import work. */
export class StudioImports {
  constructor(private readonly home: string, private readonly now: () => Date = () => new Date()) {}

  of(buildUuid: string): StudioImport[] {
    const row = withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.reader.prepare("SELECT imports FROM plugin_studio_imports WHERE build_uuid = ?").get(buildUuid)) as { imports: string } | undefined;
    return row ? JSON.parse(row.imports) as StudioImport[] : [];
  }

  /** Written before the first row is handed to the installed plugin: cut off from there on, something of it may be in. False when it is no longer what is put to use. */
  begin(buildUuid: string, item: StudioImport, assertCurrent: () => void): boolean {
    let stands = false;
    this.#write(buildUuid, assertCurrent, all => all.map(one => { if (!sameImport(one, item)) return one; stands = true; return { ...one, begun: true }; }));
    return stands;
  }

  /** Names what is in the installed plugin now, and nothing before it. One that changed meanwhile is another import, and is not. */
  moved(buildUuid: string, item: StudioImport, assertCurrent: () => void): void {
    this.#write(buildUuid, assertCurrent, all => all.map(({ replaces, ...one }) => sameImport(one, item) ? { ...one, moved: true } : { ...one, ...(replaces ? { replaces } : {}) }));
  }

  /** What takes a sheet now is the latest word, and another file by the same name takes the place of the one before (`inPlaceOf`). */
  keep(buildUuid: string, tables: readonly { readonly table: StudioTable; readonly place?: StudioPlace }[], assertCurrent: () => void): void {
    this.#write(buildUuid, assertCurrent, all => tables.reduce<StudioImport[]>((now, { table, place }) => inPlaceOf(now, table, place), all));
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
