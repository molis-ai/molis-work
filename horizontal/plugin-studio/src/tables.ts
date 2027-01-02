import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import type { StudioTableSheet } from "./attachments.js";
import { withStudioDatabase } from "./drafts.js";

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
type Asked = StudioImportActions & { readonly import_id: string };
/**
 * One the person's draft was given, kept for as long as it may be in a plugin somewhere. `by`: all the actions it ever went by, from build to build;
 * which of them there are depends on the version that is asked. `begun`: rows of it were handed to the plugin the person installed; `moved`: all were.
 * `past`: it is put to use no more, and goes where it is in: `heir` is the sheet in its place, none where the later file has no such sheet; `left`: the
 * person was told that it stayed.
 */
export interface StudioImport extends StudioTable {
  readonly by: readonly StudioImportActions[]; readonly begun?: true; readonly moved?: true; readonly past?: true; readonly heir?: string; readonly left?: true;
}
/** `given`: the rows of the sheet that hold anything. `kept`: what the plugin says it made of them. */
export interface StudioImported { readonly sheet: string; readonly given: number; readonly kept: number }

/** What the plugin's progress action answers for one import: the first row it has not taken yet, and how many it keeps of those it took. */
export interface Progress { readonly next_row: number; readonly kept: number }
type Call = (capability_id: string, input: unknown) => Promise<unknown>;

const BATCH = 200;
/**
 * The same rows of the same sheet of a file by the same name, taken by the same action, are one import, whoever starts it, however often it is taken
 * up again, and in whichever later copy of the file they stand unchanged. Taken by another, they may be another kind of entry: that is another import.
 */
export const importIdOf = (file: string, { name, rows }: StudioTableSheet, take: string): string => sha256Json([file, name, rows, take]).slice(0, 32);

/** Why an import did not end as it should, for the team to mend: the plugin's three actions do not keep to what is asked of them. */
export class ImportProblem extends Error {
  constructor(readonly reason: "answer" | "incomplete" | "repeats" | "removes", message: string) { super(message); }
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
export async function placeSheet(sheet: StudioTableSheet, item: StudioTable, call: Call, options: { readonly tried?: boolean; readonly repeat?: boolean; readonly signal?: AbortSignal } = {}): Promise<StudioImported> {
  const { import_id } = item, last = sheet.rows.at(-1)?.row ?? 0;
  const batchFrom = (row: number) => {
    const start = sheet.rows.findIndex(one => one.row >= row);
    return start < 0 ? [] : sheet.rows.slice(start, start + BATCH);
  };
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
  if (options.tried && !options.repeat && sheet.rows.length > BATCH) {
    const startAt = await progressOf(call, item, import_id);
    if (startAt.kept === 0 && startAt.next_row <= sheet.rows[0]!.row) {
      // Probe progress, idempotency and remove on the first batch before importing all rows so large tables are not imported twice.
      const firstBatch = sheet.rows.slice(0, BATCH), handed = firstBatch.at(-1)!.row;
      options.signal?.throwIfAborted();
      await call(item.take, { import_id, rows: firstBatch });
      const first = await progressOf(call, item, import_id);
      if (first.next_row <= handed) throw new ImportProblem("incomplete", `${item.take} was handed rows up to ${handed}, and ${item.progress} still answers next_row ${first.next_row}`);
      options.signal?.throwIfAborted();
      await call(item.take, { import_id, rows: firstBatch });
      const again = await progressOf(call, item, import_id);
      if (again.kept !== first.kept || again.next_row !== first.next_row) throw new ImportProblem("repeats", `Handed the same rows twice, the plugin kept ${again.kept} entries where it had ${first.kept}: tell a row it already has by import_id and row`);
      await takeOut(item, call);
      const at = await hand();
      return { sheet: item.sheet, given: sheet.rows.length, kept: at.kept };
    }
  }
  // QA must observe the original import first. Completing a failed seed here would hide the failure.
  let at = options.repeat ? await progressOf(call, item, import_id) : await hand();
  if (options.repeat && at.next_row <= last) throw new ImportProblem("incomplete", "The original import has not finished");
  if ((options.tried || options.repeat) && sheet.rows.length) {
    // QA repeats every batch with the original import identity. Keep the result for an independent read after restart.
    for (let start = 0; start < sheet.rows.length; start += BATCH) {
      options.signal?.throwIfAborted();
      await call(item.take, { import_id, rows: sheet.rows.slice(start, start + BATCH) });
      if (!options.repeat) break;
    }
    const again = await progressOf(call, item, import_id);
    if (again.kept !== at.kept || again.next_row !== at.next_row) throw new ImportProblem("repeats", `Handed the same rows twice, the plugin kept ${again.kept} entries where it had ${at.kept}: tell a row it already has by import_id and row`);
    if (options.tried) {
      await takeOut(item, call);
      at = await hand();
    }
  }
  return { sheet: item.sheet, given: sheet.rows.length, kept: at.kept };
}

/** One row more, a copy of the sheet's last: whether a plugin that changed can still write beside what it has of the sheet. */
export async function placeOneMore(sheet: StudioTableSheet, item: StudioTable, call: Call): Promise<void> {
  const last = sheet.rows.at(-1);
  if (!last) return;
  const { import_id } = item, row = last.row + 1;
  await call(item.take, { import_id, rows: [{ ...last, row }] });
  const { next_row } = await progressOf(call, item, import_id);
  if (next_row <= row) throw new ImportProblem("incomplete", `${item.take} was handed row ${row}, and ${item.progress} still answers next_row ${next_row}`);
}

const sameActions = (a: StudioTable, b: StudioTable): boolean => a.take === b.take && a.progress === b.progress && a.remove === b.remove;
const sameImport = (a: StudioTable, b: StudioTable): boolean => a.import_id === b.import_id && sameActions(a, b);
const sameFile = (a: Pick<StudioTable, "ref">, b: Pick<StudioTable, "ref">): boolean => JSON.stringify([a.ref.subject, a.ref.pin]) === JSON.stringify([b.ref.subject, b.ref.pin]);
/** The sheets put to use of an earlier file by this one's name: handed over again, the file takes the place of the file. */
export const earlierSheets = (all: readonly StudioImport[], table: Pick<StudioTable, "file" | "ref">): readonly StudioImport[] => all.filter(one => !one.past && one.file === table.file && !sameFile(one, table));

/** What a table takes the place of beside the sheet by its own name: `sheets`, all the file has now, so that those it no longer has go; `instead`, another of them, put in by mistake. */
export interface StudioPlace { readonly sheets: readonly string[]; readonly instead?: string | undefined }

const pairs = (all: readonly StudioImportActions[]): readonly StudioImportActions[] => [...new Map(all.map(({ progress, remove }) => [JSON.stringify([progress, remove]), { progress, remove }] as const)).values()];
/**
 * All a draft was given, once this table is put to use. The same import is the same one still, wherever it was in, even where another had taken its
 * place meanwhile. Of the others by its file's name, it takes the place of whatever went by its sheet, now or before; a sheet the file lost has no heir.
 */
export function inPlaceOf(all: readonly StudioImport[], table: StudioTable, place?: StudioPlace): StudioImport[] {
  const same = all.find(({ import_id }) => import_id === table.import_id);
  return [...all.filter(one => one !== same).map((one): StudioImport => {
    if (one.file !== table.file) return one;
    if (one.sheet === table.sheet || one.sheet === place?.instead) { const { left: _told, ...rest } = one; return { ...rest, past: true, heir: table.sheet }; }
    return !one.past && place && !sameFile(one, table) && !place.sheets.includes(one.sheet) ? { ...one, past: true } : one;
  }), { ...table, by: pairs([...same?.by ?? [], table]), ...(same?.begun ? { begun: true } : {}), ...(same?.moved ? { moved: true } : {}) }];
}

/** The actions any table of a draft ever went by: one that changed hands may be known to those of another. */
export const everKnown = (all: readonly StudioImport[]): readonly StudioImportActions[] => pairs(all.flatMap(({ by }) => by));
/** What is put to use in its place; none where the file has no such sheet any more, or nothing of it is put to use. */
export const heirOf = (all: readonly StudioImport[], { file, heir }: StudioImport): StudioImport | undefined => all.find(one => !one.past && one.file === file && one.sheet === heir);
/**
 * What is to be taken out of a plugin that `takes` only some tables before one of this file goes in: it was in, is put to use no more, and the person was
 * not told that it stays. Where the plugin does not take what is in its place, it is left alone until a version does: they would have neither.
 */
export const outgoing = (all: readonly StudioImport[], file: string, takes: (table: StudioTable) => boolean): readonly StudioImport[] => all.filter(one => {
  if (one.file !== file || !one.past || !one.begun || one.left) return false;
  const heir = heirOf(all, one);
  return !heir || takes(heir);
});
/**
 * Whether an earlier import is in a plugin with these actions, and what takes it out: an `import_id` is one import's alone, so whoever answers for it has
 * it. "unclear" where none does and those it went by are gone: its rows may well be there, with nothing left that tells.
 */
export async function whereIs({ import_id, by }: StudioImport, known: readonly StudioImportActions[], offered: ReadonlySet<string>, call: Call): Promise<{ readonly progress: string; readonly remove: string | undefined } | "out" | "unclear"> {
  const all = pairs([...by, ...known]);
  for (const progress of new Set(all.map(one => one.progress))) {
    if (offered.has(progress) && await isIn({ import_id, progress }, call)) return { progress, remove: all.find(one => one.progress === progress && offered.has(one.remove))?.remove };
  }
  return by.some(({ progress }) => offered.has(progress)) ? "out" : "unclear";
}
/** How far a plugin is with an import that was handed to it; "out" where it has none of it, "unclear" where nothing tells. */
export type Reached = Progress | "out" | "unclear";
/** How far a plugin with these actions is with an import, by whichever of its names answers for it. */
export async function reached(item: StudioImport, known: readonly StudioImportActions[], offered: ReadonlySet<string>, call: Call): Promise<Reached> {
  const at = await whereIs(item, known, offered, call);
  return typeof at === "string" ? at : progressOf(call, at, item.import_id);
}
/**
 * What is wrong with what a plugin that changed knows of an import that the one before it `had`, and the action to look at. "import-forgotten": it has
 * less of it. What it forgot of the rows it took it would take a second time, and could not take out again. "import-untold": it takes such a table, and
 * nothing tells how far either of them is. One that has no action for it at all any more let it go.
 */
export async function lostOf(item: StudioImport, had: Reached, known: readonly StudioImportActions[], offered: ReadonlySet<string>, call: Call): Promise<StudioImportLoss | undefined> {
  if (had === "out") return undefined;
  const now = had === "unclear" ? had : await reached(item, known, offered, call);
  if (had === "unclear" || now === "unclear") return offered.has(item.take) ? { code: "import-untold", capability_id: item.take } : undefined;
  if (now !== "out" && now.kept >= had.kept && now.next_row >= had.next_row) return undefined;
  const { progress } = item.by.filter(one => offered.has(one.progress)).at(-1) ?? item;
  return { code: "import-forgotten", capability_id: progress };
}
export interface StudioImportLoss { readonly code: "import-forgotten" | "import-untold"; readonly capability_id: string }
/**
 * How each of these is taken out of a plugin with these actions, found out for all of them before any is; null for one that is not in it. Refused where
 * one cannot be and another goes in in its place (`hasHeir`), for its rows would be there twice. `left`: those without one, which stay as they are.
 */
export async function waysOut(all: readonly StudioImport[], hasHeir: (one: StudioImport) => boolean, known: readonly StudioImportActions[], offered: ReadonlySet<string>, call: Call): Promise<{ readonly out: readonly { readonly import_id: string; readonly by: Asked | null }[]; readonly left: readonly StudioImport[] }> {
  const out: { import_id: string; by: Asked | null }[] = [], left: StudioImport[] = [];
  for (const one of all) {
    const { import_id } = one, at = await whereIs(one, known, offered, call), named = one.by.map(({ progress, remove }) => `${progress} and ${remove}`).join(", or ");
    if (at === "out") out.push({ import_id, by: null });
    else if (at !== "unclear" && at.remove !== undefined) out.push({ import_id, by: { import_id, progress: at.progress, remove: at.remove } });
    else if (!hasHeir(one)) left.push(one);
    else throw new ImportProblem("removes", at === "unclear" ? `What is to be replaced went in under ${named}, and nothing in this version answers for it: bring the two back, so that it can be taken out` : `${at.progress} answers for what is to be replaced, and nothing in this version takes it out: bring back ${named}`);
  }
  return { out, left };
}

/** Which tables go into each of the person's drafts, one row per draft, deleted with it. Written once the sandbox saw the import work. */
export class StudioImports {
  constructor(private readonly home: string, private readonly now: () => Date = () => new Date()) {}

  /** All it was given, what is put to use no more included. */
  all(buildUuid: string): StudioImport[] {
    const row = withStudioDatabase(this.home, db => db.reader.prepare("SELECT imports FROM plugin_studio_imports WHERE build_uuid = ?").get(buildUuid)) as { imports: string } | undefined;
    return row ? JSON.parse(row.imports) as StudioImport[] : [];
  }
  /** What is put to use. */
  of(buildUuid: string): StudioImport[] { return this.all(buildUuid).filter(({ past }) => !past); }

  /** Written before the first row is handed to the installed plugin: cut off from there on, something of it may be in. False when it is no longer what is put to use. */
  begin(buildUuid: string, item: StudioImport, assertCurrent: () => void): boolean {
    let stands = false;
    this.#write(buildUuid, assertCurrent, all => all.map(one => {
      if (one.past || !sameImport(one, item)) return one;
      stands = true;
      const { moved: _moved, ...rest } = one;
      return { ...rest, begun: true };
    }));
    return stands;
  }
  /** All of it is in the installed plugin. */
  moved(buildUuid: string, { import_id }: StudioImport, assertCurrent: () => void): void { this.#mark(buildUuid, import_id, assertCurrent, one => ({ ...one, moved: true })); }
  /** Nothing of it is in the installed plugin any more, whatever it is put to since. */
  out(buildUuid: string, importId: string, assertCurrent: () => void): void { this.#mark(buildUuid, importId, assertCurrent, ({ begun: _begun, moved: _moved, ...one }) => one); }
  /** These stay in the installed plugin, and the person is told as this is written. One that has an heir by now is asked about again. */
  left(buildUuid: string, those: ReadonlyMap<string, StudioImport>, assertCurrent: () => void): void {
    this.#write(buildUuid, assertCurrent, all => all.map(one => one.past && those.has(one.import_id) && one.heir === those.get(one.import_id)!.heir ? { ...one, left: true } : one));
  }

  /** What takes a sheet now is the latest word, and another file by the same name takes the place of the one before (`inPlaceOf`). */
  keep(buildUuid: string, tables: readonly { readonly table: StudioTable; readonly place?: StudioPlace }[], assertCurrent: () => void): void {
    this.#write(buildUuid, assertCurrent, all => tables.reduce<StudioImport[]>((now, { table, place }) => inPlaceOf(now, table, place), all));
  }

  #mark(buildUuid: string, importId: string, assertCurrent: () => void, change: (one: StudioImport) => StudioImport): void {
    this.#write(buildUuid, assertCurrent, all => all.map(one => one.import_id === importId ? change(one) : one));
  }

  #write(buildUuid: string, assertCurrent: () => void, change: (all: StudioImport[]) => StudioImport[]): void {
    withStudioDatabase(this.home, ({ writer }) => {
      assertCurrent();
      const row = writer.prepare("SELECT imports FROM plugin_studio_imports WHERE build_uuid = ?").get(buildUuid) as { imports: string } | undefined;
      writer.prepare(`INSERT INTO plugin_studio_imports (build_uuid, imports, updated_at) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?1)
        ON CONFLICT (build_uuid) DO UPDATE SET imports = excluded.imports, updated_at = excluded.updated_at`).run(buildUuid, JSON.stringify(change(row ? JSON.parse(row.imports) as StudioImport[] : [])), this.now().toISOString());
    });
  }
}
