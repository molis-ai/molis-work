import { isDeepStrictEqual } from "node:util";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import type { AgentScheduleCapability, AgentScheduledTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_EVERYWHERE,
  type MemoryChangeKind, type MemoryFormalKind, type MemoryPair, type MemorySource, type MemorySpaces, type MemoryUpkeepReport,
} from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isExpired, pairKey } from "./facts.js";
import type { IntroductionNote } from "./introduction.js";
import type { HandledThing } from "./habits.js";
import type { LayoutsRun } from "./layouts.js";
import type { RenamesRun } from "./renames.js";
import { viewedSpaces, type Located } from "./scope-commands.js";
import type { NightlyAsk } from "./nightly.js";
import type { PatternsRun } from "./patterns.js";
import { isAlways, isPattern } from "./policy.js";
import { placeKey, stillMeet, usedIn } from "./spaces.js";
import { isErrorCode, memoryErrors, personOnly, type MemoryCaller } from "./support.js";
import { ONLY, pendingUpkeepSteps, readTask, saveTask } from "./tasks.js";
import {
  applyUpkeepStep, clearFinishedUpkeepTasks, giveUpUpkeepStep, isMemoryForgotten, isUpkeepEnabledIn,
  mergeUpkeepEntries, recordMissedRevisions, setUpkeepMemoryState,
  type MemoryUpkeepPorts, type UpkeepStepContext,
} from "./upkeep-steps.js";


export interface MemoryUpkeepOptions {
  /** `spaces`: where all of these are used. */
  tidy?: (entries: Array<{ memory_id: string; text: string; kind: MemoryFormalKind; source: MemorySource }>, spaces: MemorySpaces) => Promise<{ duplicates: Array<[string, string]>; conflicts: Array<{ a: string; b: string; why: string }> } | null>;
  /** The person pressed for it: their limit for a night does not hold it back. */
  asked?: true;
  /** 夜里归纳: what several memories have in common, and the card each unfiled one fits (`patterns.ts`). */
  patterns?: PatternsRun["ask"];
  /** 从改名里学 (`renames.ts`). */
  renames?: Pick<RenamesRun, "workName" | "ask">;
  /** 从改排版里学 (`layouts.ts`). */
  layouts?: Pick<LayoutsRun, "ask">;
  /** Whether the person keeps this thing from AI by now: nothing an AI wrote in it is held any more. */
  keptFromAi?: (thing: HandledThing) => boolean;
  /** What the person said of themselves, as a note for each thing said on this card (`introduction.ts`). */
  introduction?: { readonly card_id: string; sort(introduction: string): Promise<readonly IntroductionNote[] | null> };
  /** Told why a deletion decided earlier still could not be finished. */
  onUnfinished?: (error: unknown) => void;
  /** Told of what could not be tidied beside the first failure, which the run itself ends with. */
  onFailed?: (error: unknown) => void;
  objectState?: (ref: { kind: string; id: string; project_id: string | null }) => Promise<"ok" | "missing" | "unknown">;
}

/** Memories are tidied together only with those used in the very same places: merging or comparing any others would tell one place what another holds. */
interface Place { spaces: string[]; character_id: string | null }

interface UpkeepRunContext {
  readonly step: UpkeepStepContext;
  readonly caller: MemoryCaller;
  readonly options: MemoryUpkeepOptions;
  readonly now: Date;
  readonly at: string;
  readonly report: MemoryUpkeepReport;
  readonly failures: unknown[];
  readonly aside: Set<string>;
  readonly forGood: Set<string>;
  attempt(work: () => Promise<void>): Promise<void>;
  waiting(one: Located): boolean;
}

/** One question to the model, among those the person allows for a night. Undefined: not tonight. */
async function askTonight<T>({ step: { ports }, caller, options }: UpkeepRunContext, what: NightlyAsk, ask: () => Promise<T>): Promise<T | undefined> {
  if (options.asked) return ask();
  if (!ports.nightly.take(caller.actor_id, what)) return undefined;
  try { return await ask(); } catch (error) { caller.signal?.throwIfAborted(); ports.nightly.failed(caller.actor_id, error as { code?: unknown }); throw error; }
}

/** One as it was compared with the others. */
const mark = (one: Located): string => `${one.entry.memory_id}:${one.entry.version}:${one.meta.state}`;
/** How much of what is kept goes into one question to the model, in characters, as when learning. */
const TIDY_CHARS = 32_768;
/** How far comparing has come: every one `settled` was compared with all the others, and those of `part` with those of `with`. `through`: settled just now, beside all there are. */
export interface TidyProgress { settled: ReadonlySet<string>; part?: readonly string[]; with?: readonly string[]; through?: ReadonlySet<string> }
/**
 * What one question compares next: all of them while they fit. Of more, some of those that are new or changed go beside some of the others, new ones
 * too, until each pair stood in one question. `with`: what those of `part` are compared with after it, from nothing again once one of them changed.
 * `last`: with this one they are settled. Undefined: nothing new.
 */
export function tidyPortion<One extends Located>(all: readonly One[], { settled, part: open, with: done, through }: TidyProgress): { part: One[]; beside: One[]; with: string[]; last: boolean } | undefined {
  const size = (some: readonly One[]) => some.reduce((sum, { entry }) => sum + entry.text.length, 0), fresh = all.filter(one => !settled.has(mark(one)));
  if (!fresh.length) return undefined;
  if (size(all) <= TIDY_CHARS) return { part: fresh, beside: all.filter(one => settled.has(mark(one))), with: [], last: true };
  const first = (some: readonly One[]) => { const out: One[] = []; for (const one of some) { if (out.length && size(out) + one.entry.text.length > TIDY_CHARS / 2) break; out.push(one); } return out; };
  const goesOn = open?.length && open.every(one => fresh.some(item => mark(item) === one)), part = goesOn ? fresh.filter(one => open.includes(mark(one))) : first(fresh);
  const others = all.filter(one => !part.includes(one) && !through?.has(mark(one)) && !(goesOn && done?.includes(mark(one)))), beside = first(others);
  return { part, beside, with: [...goesOn ? done ?? [] : [], ...beside.map(mark)], last: beside.length === others.length };
}

async function tidyPlaceEntries(run: UpkeepRunContext, tidyId: string, spaces: string[], located: Located[], on: () => boolean, given: () => (one: Located) => boolean): Promise<void> {
  const { ports } = run.step, { caller, options, at, report, failures, aside } = run;
  const mergedAway = new Map<string, Located>();
  const raised = (a: Located, b: Located, kind: MemoryPair["kind"]) => {
    const key = pairKey(a.entry.memory_id, b.entry.memory_id, kind);
    return ports.ledger.pairs(caller.actor_id).some(pair => pairKey(pair.a.memory_id, pair.b.memory_id, pair.kind) === key);
  };
  /** Forgotten while the model was being asked. */
  const left = (a: Located, b: Located) => !isMemoryForgotten(ports.ledger, a.entry.memory_id) && !isMemoryForgotten(ports.ledger, b.entry.memory_id);
  const raise = (a: Located, b: Located, kind: MemoryPair["kind"], why: string) => {
    if (!on() || !left(a, b) || raised(a, b, kind)) return;
    ports.ledger.savePair(caller.actor_id, {
      pair_id: `pair-${ports.newId()}`, kind, spaces,
      a: { memory_id: a.entry.memory_id, text: a.entry.text, source: a.meta.source },
      b: { memory_id: b.entry.memory_id, text: b.entry.text, source: b.meta.source },
      why, created_at: at, state: "pending",
    });
    report.pairs += 1;
  };
  /** The memory that now says what this one said: itself, or the one it was just merged into. */
  const standing = (one: Located | undefined): Located | undefined => { while (one && mergedAway.has(one.entry.memory_id)) one = mergedAway.get(one.entry.memory_id); return one; };
  let mergedBefore: Set<string> | undefined;
  /** Merged once and here again: the person took it back, so it is not merged into anything else without asking. */
  const takenBack = (one: Located) => (mergedBefore ??= new Set(ports.ledger.changes(caller.actor_id, -1).flatMap(change => change.merged?.memory_id ?? []))).has(one.entry.memory_id);
  /** Merged before, and both in view again: the person undid it, or is undoing it. The pair is neither merged nor asked about again. */
  const keptApart = (a: Located, b: Located) => [[a, b], [b, a]].some(([keep, twin]) =>
    ports.ledger.changesOf(keep!.entry.memory_id).some(change => change.merged?.memory_id === twin!.entry.memory_id));
  const handleDuplicate = async (a: Located, b: Located, why: string) => {
    if (mergedAway.has(a.entry.memory_id) || mergedAway.has(b.entry.memory_id) || !left(a, b) || run.waiting(a) || run.waiting(b) || raised(a, b, "duplicate") || keptApart(a, b)) return;
    const boundaries = (one: Located) => [one.meta.kind, one.entry.meta.namespace, one.entry.meta.session_ref, one.entry.meta.classification, one.meta.applies, one.meta.expires_at];
    if (a.meta.source === "auto" && b.meta.source === "auto" && !takenBack(a) && !takenBack(b) && isDeepStrictEqual(boundaries(a), boundaries(b)) && a.meta.created_at !== null && b.meta.created_at !== null) {
      const [keep, drop] = a.meta.created_at <= b.meta.created_at ? [a, b] : [b, a];
      if (await mergeUpkeepEntries(run.step, caller, aside, keep, drop, why, on)) { report.merged += 1; mergedAway.set(drop.entry.memory_id, keep); }
    } else raise(a, b, "duplicate", why);
  };
  const lesson = (one: Located) => one.meta.kind === "experience" && one.meta.source === "auto" && one.meta.created_at !== null && !isAlways(one.entry.meta);
  /** When it got the words it has: it may have been written anew since it was first noted. */
  const wordedAt = (one: Located) => ports.ledger.changesOf(one.entry.memory_id).reduce((last, { kind, at: then }) => WORDED.has(kind) && then > last ? then : last, one.meta.created_at ?? "");
  const active = located.filter(one => one.meta.state === "active");
  const before = readTask(ports.ledger, "tidy", caller.actor_id, tidyId), tidy = options.tidy;
  if (!tidy || !on() || active.length < 2 || before?.fingerprint === located.map(mark).sort().join("|")) return;
  const byId = new Map(active.map(one => [one.entry.memory_id, one]));
  const take = async (found: NonNullable<Awaited<ReturnType<typeof tidy>>>): Promise<void> => {
    if (!found.duplicates.length && !found.conflicts.length) return;
    // What the person changed while the model was asked is no longer what it compared: it is compared anew the next time, by its new version.
    const now = new Map((await ports.scopes.located(caller)).map(({ entry }) => [entry.memory_id, entry.version])), changed = new Set(active.flatMap(({ entry }) => now.get(entry.memory_id) === entry.version ? [] : [entry.memory_id]));
    for (const [x, y] of found.duplicates) {
      if (changed.has(x) || changed.has(y)) continue;
      await run.attempt(async () => { const a = byId.get(x), b = byId.get(y); if (a && b && a !== b) await handleDuplicate(a, b, tryUiText("workbench.memory.upkeep.duplicate-why") ?? "Same meaning"); });
    }
    for (const conflict of found.conflicts) {
      if (changed.has(conflict.a) && !mergedAway.has(conflict.a) || changed.has(conflict.b) && !mergedAway.has(conflict.b)) continue;
      const a = standing(byId.get(conflict.a)), b = standing(byId.get(conflict.b));
      if (!a || !b || a === b) continue;
      const why = conflict.why || (tryUiText("workbench.memory.upkeep.conflict-why") ?? "These two statements contradict each other"), [earlier, later] = wordedAt(a) <= wordedAt(b) ? [a, b] : [b, a];
      // What was found out later stands, where both were noted by the AI: the earlier is only switched off, and once the person put it back they are asked.
      if ([a, b].every(lesson) && !putBack(run, earlier) && on() && left(a, b) && !run.waiting(earlier) && !raised(a, b, "conflict")) await run.attempt(async () => {
        if (await setUpkeepMemoryState(run.step, caller, aside, earlier, "overturned", "disable", tryUiText("workbench.memory.upkeep.overturned") ?? "A later lesson says otherwise", "auto_disabled", { action: "enable" }, later.entry.memory_id)) report.overturned += 1;
      }); else raise(a, b, "conflict", why);
    }
  };
  const progress: { settled: Set<string>; part?: string[]; with?: string[] } = { settled: new Set(before?.fingerprint.split("|")), ...(before?.part ? { part: before.part, with: before.with ?? [] } : {}) };
  // Compared in this run already with all there are: the ones after them need not be beside them again.
  const through = new Set<string>();
  const save = () => saveTask(ports.ledger, "tidy", caller.actor_id, tidyId, {
    fingerprint: located.filter(one => !mergedAway.has(one.entry.memory_id) && (!active.includes(one) || progress.settled.has(mark(one)))).map(mark).sort().join("|"),
    ...(progress.part ? { part: progress.part, with: progress.with ?? [] } : {}) }, at);
  for (;;) {
    const shown = given(), next = tidyPortion(active.filter(one => !mergedAway.has(one.entry.memory_id) && shown(one)), { ...progress, through });
    if (!next) break;
    const compared = new Set([...next.part, ...next.beside]), told = compared.size < 2 ? { duplicates: [], conflicts: [] } : await askTonight(run, "tidy", () => tidy(active.filter(one => compared.has(one)).map(one => ({ memory_id: one.entry.memory_id, text: one.entry.text, kind: one.meta.kind, source: one.meta.source })), spaces))
      .catch(error => { if (caller.signal?.aborted) throw error; return null; });
    caller.signal?.throwIfAborted();
    // What was compared before this stays so: the next night goes on from there.
    if (!told || !on()) return;
    report.tidied = true;
    const failed = failures.length;
    await take(told);
    caller.signal?.throwIfAborted();
    // What could not be settled is asked about again next time.
    if (!on() || failures.length !== failed) return;
    const part = next.part.map(mark);
    if (next.last) { for (const one of part) { progress.settled.add(one); through.add(one); } delete progress.part; delete progress.with; }
    else { progress.part = part; progress.with = next.with; }
    save();
  }
  save();
}

const WORDED: ReadonlySet<MemoryChangeKind> = new Set(["kept", "auto_kept", "replaced", "auto_replaced", "edited", "restored", "accepted", "imported"]);
/** Switched off at night before, and the person has it back in use: it is not switched off again without asking. */
const putBack = ({ step: { ports } }: UpkeepRunContext, one: Located): boolean => {
  const changes = ports.ledger.changesOf(one.entry.memory_id);
  return changes.some(change => change.kind === "auto_disabled" && (change.state === "undone" || changes.some(later => later.kind === "enabled" && later.by === "person" && later.at >= change.at)));
};

async function upkeepPlace(run: UpkeepRunContext, tidyId: string, spaces: string[], located: Located[]): Promise<void> {
  const { ports } = run.step, { caller, options, now, report, aside } = run;
  /** The person may switch memory off here while the run waits for a reader or the model: nothing more is asked or written then (C-09). */
  const on = () => isUpkeepEnabledIn(ports.preferences, caller, spaces);
  if (!on()) return;
  for (const one of located) {
    if (run.waiting(one)) continue;
    await run.attempt(async () => {
      if (one.meta.state === "active" && one.meta.expires_at && Date.parse(one.meta.expires_at) <= now.getTime()) {
        const expiredDate = formatLocalDate(new Date(one.meta.expires_at), ports.timeZone);
        if (await setUpkeepMemoryState(run.step, caller, aside, one, "expired", "disable", tryUiText("workbench.memory.upkeep.expired-on", { date: expiredDate }) ?? `Expired on ${expiredDate}`,
          "auto_disabled", { action: "enable", clear_expiry: true })) report.expired += 1;
        return;
      }
      const object = one.meta.evidence.find(item => item.kind === "object" && item.ref)?.ref;
      if (object && typeof object !== "string" && options.objectState) {
        const state = await options.objectState({ kind: object.kind, id: object.id, project_id: object.project_id ?? null })
          .catch(error => { if (caller.signal?.aborted) throw error; return "unknown" as const; });
        if (state === "missing" && one.meta.state === "active") {
          if (await setUpkeepMemoryState(run.step, caller, aside, one, "basis_gone", "disable",
            tryUiText("workbench.memory.upkeep.basis-gone", { kind: object.kind, id: object.id }) ?? `Source item no longer exists or cannot be read (${object.kind} ${object.id})`,
            "auto_disabled", { action: "enable" })) report.basis_gone += 1;
        } else if (state === "ok" && one.meta.state === "disabled" && one.meta.state_reason === "basis-gone" && !isExpired(one.meta, now)) {
          if (await setUpkeepMemoryState(run.step, caller, aside, one, "resumed", "resume", tryUiText("workbench.memory.upkeep.basis-restored") ?? "Source item can be read again",
            "resumed", { action: "disable", reason: "basis-gone" })) report.resumed += 1;
        }
      }
    });
  }
  const { patterns: ask } = options, allowed = () => ports.preferences.tidiesIn(caller.actor_id, spaces), given = () => ports.givenAtNight(caller.actor_id), first = given();
  // What sums up others says the same as they do, and is looked after below.
  await tidyPlaceEntries(run, tidyId, spaces, located.filter(one => !isPattern(one.entry.meta) && first(one)), allowed, given);
  if (!ask || !allowed()) return;
  // As it stands once the duplicates are merged. An earlier pattern's words go into no question, so it is there for what it rests on, also while that holds it back.
  const place = { spaces, character_id: located[0]!.meta.character_id }, now_there = (await ports.scopes.located(caller)).filter(one => placeKey(one.meta) === placeKey(place)), open = given(), shown = (one: Located) => isPattern(one.entry.meta) || open(one);
  const id = (group: string) => JSON.stringify({ ...JSON.parse(tidyId) as object, patterns: group });
  const { patterns, filed, cards } = await ports.patterns.summarize({ caller, place, located: now_there.filter(shown), closed: now_there.filter(one => !shown(one)), given, ask: (asked, where) => askTonight(run, "sum-up", () => ask(asked, where)), on: allowed,
    keeps: () => spaces.every(space => ports.preferences.formAllowed(caller.actor_id, space) && ports.preferences.prefsIn(caller.actor_id, space).auto) },
    { get: group => readTask(ports.ledger, "tidy", caller.actor_id, id(group))?.fingerprint, set: (group, fingerprint) => saveTask(ports.ledger, "tidy", caller.actor_id, id(group), { fingerprint }, run.at) });
  report.patterns += patterns; report.filed += filed; report.new_cards += cards;
}

async function runMemoryUpkeep(stepCtx: UpkeepStepContext, rawCaller: MemoryCaller, options: MemoryUpkeepOptions): Promise<MemoryUpkeepReport> {
  const { ports } = stepCtx;
  // The person's own, on whichever page it was started: it looks after every memory, and carries on what another run left open.
  const caller: MemoryCaller = { ...ports.operations.caller(rawCaller), project_id: null, person: true, purpose: "management" };
  caller.signal?.throwIfAborted();
  const now = ports.now(), at = now.toISOString();
  const report: MemoryUpkeepReport = { at, expired: 0, merged: 0, basis_gone: 0, resumed: 0, pairs: 0, tidied: false, patterns: 0, filed: 0, new_cards: 0, overturned: 0, sorted: 0 };
  const failures: unknown[] = [], aside = new Set<string>(), forGood = new Set<string>(), there = new Map<string, boolean>();
  /** One memory or space that cannot be tidied never keeps the others waiting; the run still says that something failed. */
  const attempt = async (work: () => Promise<void>): Promise<void> => {
    caller.signal?.throwIfAborted();
    await work().catch(error => { caller.signal?.throwIfAborted(); failures.push(error); });
  };
  /** Whether anything can be changed where it is used: not when every project it names is deleted or in the trash. */
  const alive = async (spaces: readonly string[]) => {
    for (const space of spaces) {
      if (!there.has(space)) there.set(space, space === MEMORY_EVERYWHERE || space === PERSONAL_SPACE_PROJECT_ID || await ports.projectExists?.(space) !== false);
      if (there.get(space)) return true;
    }
    return false;
  };
  const pending = () => pendingUpkeepSteps(ports.ledger, caller.actor_id);
  // Put in the trash, or deleted, since it was cut short.
  for (const step of pending()) if (!await alive(step.spaces)) aside.add(step.operation_id);
  /** Its own step is still open: another one about it would only wait beside that. A merge open for good is only there for the duplicate. */
  const waiting = (one: Located) => pending().some(step => step.memory_id === one.entry.memory_id && !forGood.has(step.operation_id) || step.drop?.memory_id === one.entry.memory_id);
  for (const step of pending()) {
    if (!aside.has(step.operation_id) && isUpkeepEnabledIn(ports.preferences, caller, step.spaces)) {
      await attempt(async () => {
        try { await applyUpkeepStep(stepCtx, caller, step); report[step.count] += 1; }
        catch (error) {
          aside.add(step.operation_id);
          const denied = isErrorCode(error, "MEMORY_SCOPE_DENIED");
          // Switched off, or put in the trash, just now: it goes on once that is over.
          there.clear();
          if (denied && (!isUpkeepEnabledIn(ports.preferences, caller, step.spaces) || !await alive(step.spaces))) return;
          const closed = denied || isErrorCode(error, "STORAGE_CONFLICT") || isErrorCode(error, "memory.conflict") ? await giveUpUpkeepStep(stepCtx, caller, step) : undefined;
          if (closed === false) forGood.add(step.operation_id);
          // Ended or out of reach since: there is nothing left to do about it.
          if (!denied && closed !== false) throw error;
        }
      });
    }
  }
  await attempt(() => ports.candidates.expire(caller));
  await attempt(() => recordMissedRevisions(stepCtx, caller));
  const run: UpkeepRunContext = { step: stepCtx, caller, options, now, at, report, failures, aside, forGood, attempt, waiting };
  const { renames, layouts, introduction } = options;
  await attempt(() => ports.introductions.settle({ caller, attempt }));
  await attempt(async () => ports.layouts.clean(caller.actor_id, options.keptFromAi ?? (() => false)));
  // Before the rest is tidied, so that what it becomes is among it.
  if (introduction) await attempt(() => ports.introductions.sort({ caller, attempt, card_id: introduction.card_id,
    // Without an answer it is asked again the next night.
    ask: said => askTonight(run, "tidy", () => introduction.sort(said)).catch(error => { if (caller.signal?.aborted) throw error; return null; }),
    putAway: async (whole, reason) => {
      const away = await setUpkeepMemoryState(stepCtx, caller, aside, whole, "sorted", "disable", reason, "auto_disabled", { action: "enable" });
      if (away) report.sorted += 1;
      return away;
    } }));
  const places = new Map<string, Place & { located: Located[] }>();
  await attempt(async () => {
    for (const one of await ports.scopes.located(caller)) {
      const place = { spaces: one.meta.spaces, character_id: one.meta.character_id }, key = placeKey(place);
      places.set(key, { ...place, located: [...places.get(key)?.located ?? [], one] });
    }
  });
  // The one looked at longest ago comes first, for when the person allows only so many questions a night.
  const lookedAt = (tidyId: string) => ports.ledger.task("tidy", caller.actor_id, tidyId)?.at ?? "";
  for (const [tidyId, { spaces, located }] of [...places].sort(([a], [b]) => compareCodeUnits(lookedAt(a), lookedAt(b)))) if (await alive(spaces)) await attempt(() => upkeepPlace(run, tidyId, spaces, located));
  if (renames) await attempt(() => ports.renames.learn({ caller, at, alive, attempt, workName: renames.workName, ask: (asked, projectId) => askTonight(run, "sum-up", () => renames.ask(asked, projectId)) }));
  if (layouts) await attempt(() => ports.layouts.learn({ caller, at, alive, attempt, ask: (asked, projectId) => askTonight(run, "sum-up", () => layouts.ask(asked, projectId)) }));
  caller.signal?.throwIfAborted();
  clearFinishedUpkeepTasks(ports.ledger, caller, now);
  for (const error of failures.slice(1)) options.onFailed?.(error);
  if (failures.length) throw failures[0];
  if (options.asked && options.tidy) ports.nightly.reached(caller.actor_id);
  saveTask(ports.ledger, "upkeep", caller.actor_id, ONLY, report, at);
  return report;
}

async function listPendingPairs(ports: MemoryUpkeepPorts, caller: MemoryCaller, filter: { spaces?: MemorySpaces } = {}): Promise<MemoryPair[]> {
  const wanted = viewedSpaces(caller, filter.spaces), out: MemoryPair[] = [], now = ports.now();
  const open = ports.ledger.pairs(caller.actor_id).filter(pair => pair.state === "pending" && usedIn(pair.spaces, wanted));
  if (!open.length) return out;
  const live = new Map((await ports.scopes.located(caller)).map(one => [one.entry.memory_id, one]));
  for (const pair of open) {
    const a = live.get(pair.a.memory_id), b = live.get(pair.b.memory_id);
    if (!a || !b || a.meta.state !== "active" || b.meta.state !== "active" || isExpired(a.meta, now) || isExpired(b.meta, now)) continue;
    // One of them has since been given other places: they no longer meet anywhere, or not only here.
    if (!stillMeet(a.meta, b.meta)) continue;
    const { state: _state, ...view } = pair;
    out.push({ ...view, spaces: a.meta.spaces, a: { ...pair.a, text: a.entry.text }, b: { ...pair.b, text: b.entry.text } });
  }
  return out;
}

async function resolveMemoryPair(ports: MemoryUpkeepPorts, caller: MemoryCaller, pairId: string, keep: "a" | "b" | "both"): Promise<{ resolved: boolean }> {
  personOnly(caller, "Only the person can resolve a memory pair");
  const pair = ports.ledger.pairs(caller.actor_id).find(item => item.pair_id === pairId);
  if (!pair || !usedIn(pair.spaces, viewedSpaces(caller, undefined))) throw memoryErrors.not_found("Memory pair not found", { key: "workbench.memory.error.pair-missing" });
  if (pair.state !== "pending") return { resolved: true };
  ports.preferences.assertEnabled(caller.actor_id, pair.spaces);
  if (keep !== "both") {
    await ports.disableMemory(caller, (keep === "a" ? pair.b : pair.a).memory_id)
      .catch(error => { if (!(error instanceof ActionError && error.code === "memory.not_found")) throw error; });
  }
  ports.ledger.savePair(caller.actor_id, { ...pair, state: "resolved" });
  return { resolved: true };
}

/** Fixed maintenance steps, pairs and periodic upkeep across all of a person's memories. */
export function createMemoryUpkeep(ports: MemoryUpkeepPorts) {
  const stepCtx: UpkeepStepContext = { ports, startedAt: ports.startedAt ?? ports.now().toISOString() };
  return {
    recordMissed: (caller: MemoryCaller): Promise<void> => recordMissedRevisions(stepCtx, caller),
    upkeep: (caller: MemoryCaller, options: MemoryUpkeepOptions): Promise<MemoryUpkeepReport> => runMemoryUpkeep(stepCtx, caller, options),
    lastUpkeep: (actorId: string): MemoryUpkeepReport | null => readTask(ports.ledger, "upkeep", actorId, ONLY) ?? null,
    pairs: (caller: MemoryCaller, filter: { spaces?: MemorySpaces } = {}): Promise<MemoryPair[]> => listPendingPairs(ports, caller, filter),
    resolvePair: (caller: MemoryCaller, pairId: string, keep: "a" | "b" | "both"): Promise<{ resolved: boolean }> => resolveMemoryPair(ports, caller, pairId, keep),
  };
}

/* ---- Pure upkeep scheduling, eligibility & pair-parsing rules ---- */

const isTidyPair = (value: unknown): value is [string, string] =>
  Array.isArray(value) && value.length === 2 && value.every(id => typeof id === "string");

const tidyConflictOf = (value: unknown): { a: string; b: string; why: string } | undefined => {
  const { a, b, why } = (value ?? {}) as { a?: unknown; b?: unknown; why?: unknown };
  return typeof a === "string" && typeof b === "string" ? { a, b, why: typeof why === "string" ? why : "" } : undefined;
};

/** Parses structured model output for memory tidying, dropping malformed individual pairs without discarding the batch. */
export function parseMemoryTidyPairs(structured: unknown): {
  duplicates: Array<[string, string]>;
  conflicts: Array<{ a: string; b: string; why: string }>;
} | null {
  if (!structured || typeof structured !== "object") return null;
  const { duplicates, conflicts } = structured as { duplicates?: unknown; conflicts?: unknown };
  return {
    duplicates: Array.isArray(duplicates) ? duplicates.filter(isTidyPair) : [],
    conflicts: Array.isArray(conflicts) ? conflicts.flatMap(one => tidyConflictOf(one) ?? []) : [],
  };
}

/** The key of a memory's associated object in object-title answers: its plugin, kind and id. */
export const memoryObjectKey = (object: { plugin_id: string; kind: string; id: string }): string =>
  `${object.plugin_id}/${object.kind}:${object.id}`;

/**
 * What a reader's refusal says about the object: gone, archived or no longer ours to read (the platform's
 * `actions.subject_unavailable` among them) pauses what rests on it — reversibly, it resumes once readable again;
 * anything else (a busy or failing service) tells nothing, and nothing changes.
 */
const MISSING_EXACT_CODES = new Set([
  "actions.subject_unavailable",
  "actions.forbidden",
  "actions.not_found",
  "actions.permission_denied",
]);
const MISSING_CODE_SUFFIXES = new Set(["not_found", "missing", "deleted", "forbidden", "permission", "permission_denied"]);

export function readerOutcome(code: string): "missing" | "unknown" {
  if (MISSING_EXACT_CODES.has(code)) return "missing";
  const suffix = code.slice(code.lastIndexOf(".") + 1);
  return MISSING_CODE_SUFFIXES.has(suffix) ? "missing" : "unknown";
}

const UPKEEP_STALE_MS = 26 * 3_600_000;

export interface MemoryUpkeepSlot {
  key: string;
  due_at: string;
}

/**
 * Where the next daily upkeep goes, in order of preference: one key per local calendar day, so the key always names the
 * day the upkeep is for. The regular slot is four in the morning local time. When the last upkeep is more than a day old
 * (Molis Work was not running), a catch-up comes first, soon after `now`, under its own key for that local day.
 */
export function memoryUpkeepSlots(after: Date, lastAt: string | undefined, now: Date): MemoryUpkeepSlot[] {
  const due = new Date(after);
  due.setHours(4, 0, 0, 0);
  if (due.getTime() <= after.getTime()) due.setDate(due.getDate() + 1);
  const regular: MemoryUpkeepSlot = { key: `memory-upkeep:${formatLocalDate(due)}`, due_at: due.toISOString() };
  if (lastAt !== undefined && !(now.getTime() - Date.parse(lastAt) > UPKEEP_STALE_MS)) return [regular];
  return [{ key: `memory-upkeep:catch-up:${formatLocalDate(now)}`, due_at: new Date(now.getTime() + 60_000).toISOString() }, regular];
}

const PENDING_UPKEEP_STATES: ReadonlySet<AgentScheduledTask["state"]> = new Set(["queued", "running", "reconcile-required"]);

export interface QueueMemoryUpkeepInput {
  schedule: Pick<AgentScheduleCapability, "find" | "enqueue">;
  kind: string;
  after: Date;
  lastAt: string | undefined;
  now?: Date;
  current?: string;
  session(): Promise<string>;
  assertCurrent(): void;
}

/**
 * Queues the next upkeep unless one is already waiting. A slot whose task has finished (done, failed or cancelled), or is
 * the task now running and asking for its successor (`current`), is passed over for the next one: a failed catch-up falls
 * back to four o'clock rather than leaving nothing queued.
 */
export async function queueMemoryUpkeep(input: QueueMemoryUpkeepInput): Promise<void> {
  for (const slot of memoryUpkeepSlots(input.after, input.lastAt, input.now ?? new Date())) {
    const found = input.schedule.find(slot.key);
    if (found && found.key !== input.current && PENDING_UPKEEP_STATES.has(found.state)) return;
    if (found) continue;
    const session_id = await input.session();
    input.assertCurrent();
    await input.schedule.enqueue({ key: slot.key, session_id, kind: input.kind, payload: {}, due_at: slot.due_at, max_attempts: 2 });
    return;
  }
}

/** One upkeep task: whether it succeeds or fails, the next one is queued before the task returns or rethrows. */
export async function runMemoryUpkeepTask(run: () => Promise<unknown>, queueNext: () => Promise<void>, warn: (error: unknown) => void): Promise<void> {
  try { await run(); }
  finally { await queueNext().catch(warn); }
}
