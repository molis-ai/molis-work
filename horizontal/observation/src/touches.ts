import type { DatabaseSync } from "node:sqlite";
import { type ActionCallContext, type ActionSubject, answersModel } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ObservationHandiwork } from "@molis-ai/molis-work-contracts/services/observation";
import type { ObjectTouch, ObjectTouches, ObjectView } from "@molis-ai/molis-work-contracts/services/relations";
import { assertPersonCaller, authorizeObservationScope, authorizeObservationUse, coverageScopeFilter, readingPlugins, recordsScopeFilter } from "./access.js";
import { readStoredSettings } from "./management-state.js";
import { observationErrors } from "./queries.js";
import { SIMULATED_SOURCE_CLASSES } from "./read-actions.js";
import type { ObservationEnvironment } from "./records.js";
import type { ObservationWriter } from "./writer.js";
import { sqlPlaceholders, errorCode } from "@molis-ai/molis-work-plugin-sdk";

/** What a record names beside the objects: the action called and the plugin that read. */
const ABOUT_THE_RECORD: ReadonlySet<string> = new Set(["action", "plugin"]);
const SESSION = "agent_session";
/** Whether the person lets the records be used for this now. */
function letsUse(db: DatabaseSync, caller: ActionCallContext): boolean {
  try { return authorizeObservationUse(caller, "assistant", readStoredSettings(db)) === "assistant"; }
  catch (error) { if (errorCode(error) === "observation.use_disabled") return false; throw error; }
}

/**
 * What was done to which objects in the caller's project since a moment, for finding how matters bear on each other (122-3). Three kinds of
 * record say it, read here as one: a command that ended well (its objects, S-observation-records), the files an AI round wrote and the
 * materials it was given; a round that began says that its conversation went on. Only what came back with a new version was changed: a command
 * that names none may have put the object somewhere or marked it. A read, a failure, a refusal and a simulated run are none; neither is a call
 * nobody can be named for (a plugin's own, a workflow's). It is read under the same rules as any other read of the records, always for the `assistant` use, which the person can turn
 * off: then `missing` says so and nothing is read. A call with a plugin behind it is refused. `about`: only what was done to this object, for whoever
 * asks before each change. `changed`: only what came back with a new version, which is little enough to look far back.
 */
export async function readObjectTouches({ env, writer }: { readonly env: ObservationEnvironment; readonly writer: ObservationWriter }, caller: ActionCallContext, since: string, { about, changed }: { readonly about?: ActionSubject; readonly changed?: true } = {}): Promise<ObjectTouches> {
  if (readingPlugins(caller).length) throw observationErrors.forbidden("What happened to the project's objects is not given to plugins", { key: "common.error.forbidden" });
  const off: ObjectTouches = { touches: [], missing: [{ code: "off" }] };
  const allowed = (db: DatabaseSync): boolean => letsUse(db, caller);
  if (!writer.withDatabaseForAction(allowed)) return off;
  const scope = await authorizeObservationScope(env, caller, { use: "assistant" });
  return writer.withDatabaseForAction((db): ObjectTouches => {
    if (!allowed(db)) return off;
    const records = recordsScopeFilter(scope), gaps = coverageScopeFilter(scope), simulated = sqlPlaceholders(SIMULATED_SOURCE_CLASSES.length);
    // Its id is looked for in the text first: most records do not name it, and need not be taken apart.
    const named = about ? ["AND instr(subjects, ?) > 0", JSON.stringify(about.id).slice(1, -1)] as const : changed ? ["AND instr(subjects, ?) > 0", '"version"'] as const : undefined;
    const rows = (fact: string, more: string) => db.prepare(`SELECT seq, fact, subjects, occurred_at, audience, runtime_session_id FROM records
      WHERE ${records.sql} AND fact = ? AND occurred_at >= ? AND outcome = 'succeeded' AND source_class NOT IN (${simulated}) ${named?.[0] ?? ""} ${more}`)
      .all(...records.params, fact, since, ...SIMULATED_SOURCE_CLASSES, ...(named ? [named[1]] : [])) as { seq: number; fact: string; subjects: string; occurred_at: string; audience: string; runtime_session_id: string | null }[];
    const found = [...rows("action.call", "AND json_extract(detail, '$.operation') = 'command' AND json_array_length(subjects) > 1"), ...rows("agent.changes", ""), ...(changed ? [] : [...rows("agent.materials", ""), ...rows("agent.run", "AND stage = 'started'")])];
    const touches = found.sort((a, b) => a.occurred_at < b.occurred_at ? -1 : a.occurred_at > b.occurred_at ? 1 : a.seq - b.seq).flatMap((row): ObjectTouch[] => {
      const subjects = JSON.parse(row.subjects) as (ActionSubject & { version?: string | number })[];
      const session = row.runtime_session_id ?? (row.fact === "action.call" ? undefined : subjects.find(({ kind }) => kind === SESSION)?.id);
      if (session === undefined && row.audience !== "user") return [];
      const its = subjects.filter(({ kind, id }) => !ABOUT_THE_RECORD.has(kind) && (kind !== SESSION || row.fact === "agent.run") && (!about || kind === about.kind && id === about.id));
      return its.map(({ kind, id, version }) => ({ at: row.occurred_at, ...(session === undefined ? {} : { session }), did: row.fact === "agent.materials" ? "used" : version === undefined ? "other" : "changed",
        subject: { kind, id }, ...(version === undefined ? {} : { version: String(version) }) }));
    });
    const stored = readStoredSettings(db);
    // Whoever tells the person of them needs one stretch for each reason; whoever leaves out what falls into one needs them one by one.
    const [from, to, each] = changed ? ["started_at", "ended_at", ""] : ["MIN(started_at) AS started_at", "MAX(ended_at) AS ended_at", "GROUP BY state, reason"];
    const lost = db.prepare(`SELECT state, ${from}, ${to} FROM coverage_gaps WHERE ${gaps.sql} AND ended_at >= ?
      AND owner IN ('service:gateway', 'service:agent', 'observation') AND (state IN ('lost', 'expired') OR reason = 'recording_paused') ${each}`).all(...gaps.params, since) as { state: string; started_at: string; ended_at: string }[];
    return { touches, missing: [...(stored.paused ? [{ code: "paused" as const, ...(stored.paused_at ? { from: stored.paused_at } : {}) }] : []),
      ...lost.map(gap => ({ code: gap.state === "expired" ? "expired" as const : gap.state === "lost" ? "lost" as const : "paused" as const, from: gap.started_at, to: gap.ended_at }))] };
  });
}

/** What came through these was done by the person's own hands; the other entries acted for them. */
const BY_HAND = ["workbench", "desktop"] as const;
/** So few actions, each with so few of its records: enough to name, never the records themselves. */
const HANDIWORK_SHOWN = 12, HANDIWORK_RECORDS = 10;

/**
 * What the person themselves did at least `times` times in the caller's project since a moment, the most often done first (117-5): the changes they made by
 * hand in the workbench, by the action it was. Read under the same rules and the same switch as `readObjectTouches`; off, there is nothing.
 */
export async function readHandiwork({ env, writer }: { readonly env: ObservationEnvironment; readonly writer: ObservationWriter }, caller: ActionCallContext, since: string, times: number, dayOf: (at: string) => string): Promise<ObservationHandiwork[]> {
  if (readingPlugins(caller).length) throw observationErrors.forbidden("What the person does by hand is not given to plugins", { key: "common.error.forbidden" });
  if (!writer.withDatabaseForAction(db => letsUse(db, caller))) return [];
  const records = recordsScopeFilter(await authorizeObservationScope(env, caller, { use: "assistant" }));
  return writer.withDatabaseForAction((db): ObservationHandiwork[] => {
    if (!letsUse(db, caller)) return [];
    const rows = db.prepare(`SELECT record_id, provider_id, occurred_at, json_extract(detail, '$.action') AS action FROM records
      WHERE ${records.sql} AND fact = 'action.call' AND occurred_at >= ? AND outcome = 'succeeded' AND principal_kind = 'human' AND entry IN (${sqlPlaceholders(BY_HAND.length)})
        AND source_class NOT IN (${sqlPlaceholders(SIMULATED_SOURCE_CLASSES.length)}) AND json_extract(detail, '$.operation') = 'command' ORDER BY occurred_at DESC, seq DESC`)
      .all(...records.params, since, ...BY_HAND, ...SIMULATED_SOURCE_CLASSES) as { record_id: string; provider_id: string | null; occurred_at: string; action: string | null }[];
    const kinds = new Map<string, typeof rows>();
    for (const row of rows) if (row.action !== null) { const key = JSON.stringify([row.provider_id, row.action]), all = kinds.get(key); if (all) all.push(row); else kinds.set(key, [row]); }
    return [...kinds.values()].filter(all => all.length >= times).sort((a, b) => b.length - a.length).slice(0, HANDIWORK_SHOWN)
      .map(all => ({ action: all[0]!.action!, provider_id: all[0]!.provider_id, times: all.length, days: [...new Set(all.map(row => dayOf(row.occurred_at)))].sort(), record_ids: all.slice(0, HANDIWORK_RECORDS).map(row => row.record_id) }));
  });
}

/**
 * What the person had before them in this project since a moment, minute by minute (122-3 ⑦): the shell's own record of it (`ui.dwell`), read to find
 * the things they use together. It says how the person works, so it is given to them alone (user, 2026-12-29): an AI, a workflow, an outside tool and
 * a plugin are refused, whatever else of the records they may read, and so is a call of the person's whose answer goes to a model. The same switch
 * turns it off as what was done to the objects.
 */
export async function readObjectViews({ env, writer }: { readonly env: ObservationEnvironment; readonly writer: ObservationWriter }, caller: ActionCallContext, since: string): Promise<ObjectView[]> {
  assertPersonCaller(caller);
  if (readingPlugins(caller).length || answersModel(caller)) throw observationErrors.forbidden("What the person had open is told to them alone", { key: "common.error.forbidden" });
  if (!writer.withDatabaseForAction(db => letsUse(db, caller))) return [];
  const records = recordsScopeFilter(await authorizeObservationScope(env, caller, { use: "assistant" }));
  return writer.withDatabaseForAction((db): ObjectView[] => {
    if (!letsUse(db, caller)) return [];
    const rows = db.prepare(`SELECT subjects, occurred_at, json_extract(detail, '$.seconds') AS seconds FROM records
      WHERE ${records.sql} AND fact = 'ui.dwell' AND owner_kind = 'shell' AND stage = 'minute' AND occurred_at >= ? AND outcome = 'succeeded' AND source_class NOT IN (${sqlPlaceholders(SIMULATED_SOURCE_CLASSES.length)})
      ORDER BY occurred_at, seq`).all(...records.params, since, ...SIMULATED_SOURCE_CLASSES) as { subjects: string; occurred_at: string; seconds: number | null }[];
    // The shell names the plugin's page and the object's id there, not the object's kind.
    return rows.flatMap(({ subjects, occurred_at, seconds }) => { const [shown] = JSON.parse(subjects) as ActionSubject[]; return shown && seconds ? [{ at: occurred_at, surface: shown.kind, id: shown.id, seconds }] : []; });
  });
}
