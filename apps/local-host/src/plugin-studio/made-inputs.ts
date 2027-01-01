import { existsSync } from "node:fs";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { localDate } from "@molis-ai/molis-work-plugin-sdk";
import { describeSqliteSchema, readSqliteStore } from "@molis-ai/molis-work-storage";
import { fold, onlyKey, quoted } from "../plugin-rows.js";

// What an action is asked on a copy when nobody is there to ask it (`stillNeeded`): made from what its schema takes and from a few rows of the plugin's own
// tables, so that it finds what it is asked about.

/** A row to ask about: its id, what else is in it by its column, and the day, the month and the moment it is of. */
export interface Sample { readonly id: string | number; readonly cells: ReadonlyMap<string, string | number>; readonly times: readonly string[] }

type Schema = Record<string, unknown>;
/** How one input is made: which of the kinds or values a schema names, and what it is given where it takes any. */
interface Choices { pick(at: string, of: readonly unknown[], optional: boolean): unknown; value(at: string, schema: Schema, name: string): unknown }

const TIMES = ["2026-01-15", "2026-01", "2026-01-15T09:00:00.000Z"];
/** So many combinations of what its schema names itself, and so many inputs of one action in all. */
const COMBINED = 200, TRIED = 1_000;
/** `entry_id` and `entryId` are one name. */
const plain = (name: string) => fold(name).replace(/[^a-z0-9]/gu, "");

/** The day, the month and the moment of the first of these that is a date. */
function timesIn(cells: Iterable<string | number>): readonly string[] {
  for (const cell of cells) {
    // A number of this size counts the milliseconds since 1970; its day is this computer's.
    const said = typeof cell === "number" ? cell > 1e11 && cell < 1e13 ? localDate(new Date(cell)) : "" : cell, [month] = /^\d{4}-\d{2}/u.exec(said) ?? [];
    if (!month) continue;
    const day = /^\d{4}-\d{2}-\d{2}/u.exec(said)?.[0] ?? `${month}-01`, at = typeof cell === "number" ? cell : Date.parse(cell);
    return [day, month, Number.isNaN(at) ? `${day}T00:00:00.000Z` : new Date(at).toISOString()];
  }
  return TIMES;
}

/** The first, the middle and the last row of each of these tables that has any. */
export function samplesOf(file: string, tables: readonly string[]): readonly (readonly Sample[])[] {
  if (!existsSync(file)) return [];
  return readSqliteStore(file, db => {
    const wanted = new Set(tables.map(fold));
    return Object.entries(describeSqliteSchema(db).tables).flatMap(([table, { columns }]) => {
      const { count } = db.prepare(`SELECT count(*) AS count FROM ${quoted(table)}`).get() as { count: number };
      if (!wanted.has(fold(table)) || !count) return [];
      const key = onlyKey(columns) ?? columns[0]!.name;
      return [[...new Set([0, Math.floor(count / 2), count - 1])].map((place): Sample => {
        const row = db.prepare(`SELECT * FROM ${quoted(table)} ORDER BY ${quoted(key)} LIMIT 1 OFFSET ${place}`).get() as Record<string, unknown>;
        const cells = new Map(Object.entries(row).flatMap(([name, cell]) => typeof cell === "string" || typeof cell === "number" ? [[plain(name), cell] as const] : []));
        return { id: cells.get(plain(key)) ?? "", cells, times: timesIn(cells.values()) };
      })];
    });
  });
}

/** Something the schema takes, by these choices. */
function made(schema: unknown, at: string, name: string, choices: Choices): unknown {
  const shape: Schema = isRecord(schema) ? schema : {}, { properties, required, items, type } = shape;
  if ("const" in shape) return shape.const;
  if (Array.isArray(shape.enum)) return choices.pick(at, shape.enum, false);
  const kinds = [shape.oneOf, shape.anyOf].find(Array.isArray) as readonly unknown[] | undefined;
  if (kinds?.length) {
    const kind = choices.pick(`${at}|`, kinds, false), own = isRecord(kind) ? kind : {};
    return made({ ...shape, oneOf: undefined, anyOf: undefined, ...own, ...(isRecord(properties) && isRecord(own.properties) ? { properties: { ...properties, ...own.properties } } : {}),
      ...(Array.isArray(required) && Array.isArray(own.required) ? { required: [...required, ...own.required] } : {}) }, at, name, choices);
  }
  if (Array.isArray(type)) return made({ ...shape, type: choices.pick(`${at}:`, type, false) }, at, name, choices);
  if (type === "null") return null;
  if (type === "object" || isRecord(properties)) {
    const needed = new Set(Array.isArray(required) ? required : []);
    return Object.fromEntries(Object.entries(isRecord(properties) ? properties : {}).flatMap(([field, one]) =>
      needed.has(field) || choices.pick(`${at}/${field}?`, [true, false], true) ? [[field, made(one, `${at}/${field}`, field, choices)]] : []));
  }
  if (type === "array") return Array.from({ length: Math.max(1, Number(shape.minItems ?? 1)) }, () => made(items, `${at}[]`, name, choices));
  if (type === "boolean") return choices.pick(at, [true, false], false);
  return choices.value(at, shape, name);
}

type Picks = ReadonlyMap<string, number>;
/** For every optional field that is not picked by itself. */
const OPTIONAL = "?";

/** The ways to answer what a schema lets one choose: all of its fields and only those it needs, every one it names with every other, and each field left out. */
function waysOf(schema: unknown): { readonly all: readonly Picks[]; readonly more: readonly Picks[] } {
  const run = (picks: Picks, met: (at: string, index: number, of: number, optional: boolean) => void) => made(schema, "", "", {
    pick: (at, of, optional) => { const index = picks.get(at) ?? (optional ? picks.get(OPTIONAL) ?? 0 : 0); met(at, index, of.length, optional); return of[index]; }, value: () => "" });
  const more: Picks[] = [];
  for (let next: Picks | undefined = new Map(); next && more.length < COMBINED;) {
    const path = new Map<string, { readonly index: number; readonly of: number }>();
    run(next, (at, index, of, optional) => { if (!optional) path.set(at, { index, of }); });
    more.push(next);
    // The last one that has another left goes on to it, and those after it begin again.
    const steps = [...path], last = steps.reduce((found, [, { index, of }], place) => index + 1 < of ? place : found, -1);
    next = last < 0 ? undefined : new Map(steps.slice(0, last + 1).map(([at, { index }], place) => [at, index + (place === last ? 1 : 0)]));
  }
  // Each by itself too: there may be too many for all of them together.
  const queue: Picks[] = [new Map()], seen = new Set<string>();
  for (const picks of queue) run(picks, (at, _index, of) => {
    if (seen.has(at)) return;
    seen.add(at);
    for (let other = 1; other < of; other += 1) queue.push(new Map([...picks, [at, other]]));
  });
  return { all: [new Map(), new Map([[OPTIONAL, 1]])], more: [...more, ...queue] };
}

const FORMATS: Readonly<Record<string, RegExp>> = { date: /^\d{4}-\d{2}-\d{2}$/u, "date-time": /^\d{4}-\d{2}-\d{2}T/u };
/** Whether a schema says so much of its text that one value does and another does not. */
const strict = ({ pattern, format }: Schema) => typeof pattern === "string" || typeof format === "string" && format in FORMATS;
function takes({ pattern, format, minLength, maxLength }: Schema, word: string): boolean {
  if (word.length < Number(minLength ?? 0) || word.length > Number(maxLength ?? Infinity) || typeof format === "string" && FORMATS[format]?.test(word) === false) return false;
  try { return typeof pattern !== "string" || new RegExp(pattern, "u").test(word); } catch { return true; }
}

/** What a field that takes any text or number is given for this row: what the row has by that name, its id, or else whatever of it the field takes. */
function ofRow({ id, cells, times }: Sample, schema: Schema, name: string): unknown {
  const named = cells.get(plain(name));
  if (schema.type === "integer" || schema.type === "number") {
    const figure = [named, id].find(one => typeof one === "number") ?? 1, { minimum, maximum } = schema;
    return Math.min(Math.max(schema.type === "integer" ? Math.trunc(Number(figure)) : Number(figure), Number(minimum ?? -Infinity)), Number(maximum ?? Infinity));
  }
  return [named, id, ...times, ...cells.values()].filter(one => one !== undefined).map(String).find(word => takes(schema, word)) ?? String(id);
}

/** What to ask an action, by its input schema. `takes`: it has to be told something, or may be. `cut`: there would be more than are made. */
export function inputsFor(schema: unknown, tables: readonly (readonly Sample[])[]): { readonly inputs: readonly unknown[]; readonly takes: boolean; readonly cut: boolean } {
  const inputs = new Map<string, unknown>(), groups = tables.length ? tables : [[{ id: "", cells: new Map<string, string | number>(), times: TIMES }]], open = new Set<string>();
  let cut = false;
  const add = (picks: Picks, value: Choices["value"]) => {
    const input = made(schema, "", "", { pick: (at, of, optional) => of[picks.get(at) ?? (optional ? picks.get(OPTIONAL) ?? 0 : 0)], value });
    if (inputs.size < TRIED) inputs.set(JSON.stringify(input), input); else cut = true;
  };
  const { all, more } = waysOf(schema);
  for (const picks of all) for (const row of groups.flat()) add(picks, (at, own, name) => { if (own.type !== "integer" && own.type !== "number" && !strict(own)) open.add(at); return ofRow(row, own, name); });
  for (const picks of more) for (const [row] of groups) add(picks, (_at, own, name) => ofRow(row!, own, name));
  // A field may be about something else than the others are: a time, or a row of another table.
  for (const picks of all) for (const [row] of groups) for (const field of open) {
    for (const other of [...row!.times, ...groups.flatMap(([one]) => one === row ? [] : [one!])]) add(picks, (at, own, name) => at !== field ? ofRow(row!, own, name) : typeof other === "string" ? other : ofRow(other, own, name));
  }
  return { inputs: [...inputs.values()], takes: inputs.size > 1 || [...inputs.keys()].some(key => key !== "{}"), cut };
}

/** Whether there is nothing in an answer. */
export const saysNothing = (answer: unknown): boolean => Array.isArray(answer) ? answer.every(saysNothing) : isRecord(answer) ? Object.values(answer).every(saysNothing) : !answer;
