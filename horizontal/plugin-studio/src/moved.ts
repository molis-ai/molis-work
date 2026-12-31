import type { PartitionPluginDatabaseDeclaration, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { movedSchemaProblems, type NamedDeclarationProblem } from "@molis-ai/molis-work-plugin-sdk";
import { declaredSqliteObjects, describeSqliteBaseline, sqliteTokens, type SqliteDeclaredObject } from "@molis-ai/molis-work-storage";

// What becomes of the rows the person has when a version takes the installed one's place, as far as the two declarations tell. The platform makes the
// tables that are missing and leaves those that are there alone, so all that is wrong here would show only on the person's own data.

export type MovedProblem = ReturnType<typeof movedSchemaProblems>[number] | NamedDeclarationProblem<`plugin.declaration.${
  "moved_step_missing" | "moved_table_dropped" | "moved_reference_left" | "moved_reference_deferred" | "moved_conflict_rollback" | "trigger_changed" | "trigger_renamed" | "trigger_missing" | "index_changed"}`>;

/** SQLite folds only ASCII letters when it compares names. */
const fold = (name: string) => name.replace(/[A-Z]/gu, letter => letter.toLowerCase());
const named = <T>(entries: Iterable<readonly [string, T]>) => new Map([...entries].map(([name, value]) => [fold(name), value]));

function read(declaration: Pick<PartitionPluginDatabaseDeclaration, "version" | "schema" | "moved"> = { version: 1, schema: "" }) {
  const { tables } = describeSqliteBaseline(declaration), objects = declaredSqliteObjects(declaration.schema);
  const all = (type: string) => named(objects.filter(object => object.type === type).map(object => [object.name, object]));
  return { shapes: tables, moved: declaration.moved ?? [], tables: all("table"), triggers: all("trigger"), indexes: all("index") };
}

const stepOf = ({ from, key, to, to_key }: { from: string; key: string; to: string; to_key: string }) => [from, key, to, to_key].map(fold).join(":");
/** Whether these words stand in the statement one after another, `not` not before them. */
const says = (tokens: readonly string[], words: readonly string[], not?: string) => tokens.some((_, at) => words.every((word, on) => tokens[at + on] === word) && tokens[at - 1] !== not);
/** What a trigger or an index is besides its name (`CREATE [UNIQUE] INDEX name …`); a name in quotes is the same name without. */
const besidesName = ({ type, sql }: SqliteDeclaredObject) => {
  const tokens = sqliteTokens(sql).map(token => token.length > 1 && ['"', "`", "["].includes(token[0]!) ? token.slice(1, -1).toUpperCase() : token), at = tokens.indexOf(type.toUpperCase());
  return [...tokens.slice(0, at + 1), ...tokens.slice(at + 2)].join(" ");
};

/**
 * What is wrong with how `next` treats the tables of `installed`, by what both declare; without an installed version, what is wrong with the steps
 * `next` declares by itself. Each has a fixed code and the declared names it is about (`text_args`). Nothing of either version is run, and no row is
 * read. Throws where a schema does not run on an empty database.
 */
export function movedProblems(installed: PluginManifest | undefined, next: PluginManifest): MovedProblem[] {
  const before = read(installed?.databases?.partition), after = read(next.databases?.partition), problems: MovedProblem[] = [];
  const add = (code: MovedProblem["code"], reason: string, text_key: string, text_args: MovedProblem["text_args"]) => { problems.push({ code, reason, text_key, text_args } as MovedProblem); };

  const steps = new Set(after.moved.map(stepOf));
  for (const step of before.moved) if (!steps.has(stepOf(step))) {
    add("plugin.declaration.moved_step_missing", `databases.partition.moved no longer has the step from ${step.from} to ${step.to}: keep every earlier step, for a project that never opened the version that took it`,
      "common.plugin-declaration.moved-step-missing", { from: step.from, to: step.to });
  }
  const dropped = new Map([...before.moved, ...after.moved].filter(({ from }) => before.tables.has(fold(from)) && !after.tables.has(fold(from))).map(({ from }) => [fold(from), from]));
  for (const table of dropped.values()) {
    add("plugin.declaration.moved_table_dropped", `The schema no longer declares ${table}, whose rows are copied from there: keep it declared as it was`, "common.plugin-declaration.moved-table-dropped", { table });
  }
  problems.push(...movedSchemaProblems(after.moved, after.shapes).filter(({ code, text_args }) => code !== "plugin.declaration.moved_table_missing" || !dropped.has(fold(text_args.table!))));

  const old = new Set([...before.moved, ...after.moved].map(({ from }) => fold(from))), moving = new Set(after.moved.map(({ from }) => fold(from)));
  for (const [table, { foreign_keys }] of Object.entries(after.shapes)) if (!moving.has(fold(table))) for (const { table: from, from: column } of foreign_keys) if (old.has(fold(from))) {
    add("plugin.declaration.moved_reference_left", `${table}.${column} refers to ${from}, whose rows go to another table: what is added there cannot be referred to. Move ${table} too, to a table that refers to the new one`,
      "common.plugin-declaration.moved-reference-left", { table, column, from });
  }

  for (const [name, trigger] of before.triggers) {
    if (!after.tables.has(fold(trigger.table))) continue;
    const same = after.triggers.get(name), at = { trigger: trigger.name, table: trigger.table };
    if (same?.sql === trigger.sql) continue;
    const renamed = same ? undefined : [...after.triggers].find(([other, one]) => !before.triggers.has(other) && besidesName(one) === besidesName(trigger))?.[1].name;
    if (same) add("plugin.declaration.trigger_changed", `The trigger ${trigger.name} on ${trigger.table} is not as it was: every statement of the plugin would be refused. Leave it, and put the changed one on the new table under a new name`, "common.plugin-declaration.trigger-changed", at);
    else if (renamed) add("plugin.declaration.trigger_renamed", `The trigger ${trigger.name} on ${trigger.table} is now called ${renamed}: both would be there, and nothing could be added after going back to the earlier version. Keep its name`, "common.plugin-declaration.trigger-renamed", { ...at, to: renamed });
    else add("plugin.declaration.trigger_missing", `The trigger ${trigger.name} on ${trigger.table} is not declared any more: it is still there, and what would fire it is refused. Keep it as it was`, "common.plugin-declaration.trigger-missing", at);
  }
  for (const [name, index] of before.indexes) {
    const same = after.indexes.get(name);
    if (same && besidesName(same) !== besidesName(index)) add("plugin.declaration.index_changed", `The index ${index.name} on ${index.table} is declared differently: the one that is there stays as it is. Leave it, and give the new one a name of its own`, "common.plugin-declaration.index-changed", { index: index.name, table: index.table });
  }

  // One that the person has already stays as it was made, whatever is said of it now.
  for (const to of new Set(after.moved.map(step => fold(step.to)))) {
    const made = before.tables.has(to) ? undefined : after.tables.get(to), tokens = made ? sqliteTokens(made.sql) : [];
    if (says(tokens, ["DEFERRABLE", "INITIALLY", "DEFERRED"], "NOT")) add("plugin.declaration.moved_reference_deferred", `${made!.name} has a foreign key that is checked only at the commit (DEFERRABLE INITIALLY DEFERRED): one bad row would stop a whole batch`, "common.plugin-declaration.moved-reference-deferred", { table: made!.name });
    if (says(tokens, ["ON", "CONFLICT", "ROLLBACK"])) add("plugin.declaration.moved_conflict_rollback", `${made!.name} uses ON CONFLICT ROLLBACK: one bad row would stop a whole batch`, "common.plugin-declaration.moved-conflict-rollback", { table: made!.name });
  }
  return problems;
}
