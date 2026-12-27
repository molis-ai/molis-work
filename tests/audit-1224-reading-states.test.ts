// R-01, R-27, R-29 of the 2026-12-24 audit: what has not been read yet is not said to be unreadable, a project left alone is left alone, and a
// write another conversation waits for is tried again and leaves a trace.
import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { buildSync } from "esbuild";
import { writeForWaiting } from "../horizontal/agent-host/dist/adapters/prologue-wakes.js";
import { startCodingObservation } from "../plugins/native/coding/dist/routes.js";

const SLICE = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/home-slice.ts", import.meta.url))],
  bundle: true, write: false, format: "iife", globalName: "Slice", platform: "browser", target: "es2022" }).outputFiles[0]!.text;
const keepWhileReading = (() => {
  const context = vm.createContext({});
  vm.runInContext(SLICE, context);
  const { keepWhileReading } = vm.runInContext("Slice", context) as { keepWhileReading(before: SurfaceHomeDisplay | null, next: SurfaceHomeDisplay): SurfaceHomeDisplay };
  return (before: SurfaceHomeDisplay | null, next: SurfaceHomeDisplay) => JSON.parse(JSON.stringify(keepWhileReading(before, next))) as SurfaceHomeDisplay;
})();
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

const display = (states: Record<string, "ok" | "reading" | "unreadable">, revision: string, partitions: (string | null)[] = ["p"]) => ({
  corrections_revision: revision, slice_partitions: Object.fromEntries(Object.keys(states).map(owner => [owner, partitions])), overview_partitions: Object.fromEntries(Object.keys(states).map(owner => [owner, partitions[0]])),
  groups: [{ kind: "attention", state: "ok", items: [] }, ...Object.entries(states).map(([owner, state]) => ({ kind: "plugin", owner_plugin_id: owner, state,
    items: state === "ok" ? [{ subject: { kind: "note", id: `${owner}-1` }, owner_plugin_id: owner, state: "ok", form: "row", actions: [] }] : [], plugin_card: {} }))],
  display: { owners: {}, shell_keys: {}, rows: Object.entries(states).flatMap(([owner, state]) => state === "ok" ? [{ owner, subject: { kind: "note", id: `${owner}-1` }, installation: { scope: "project" }, read: { state: "ok", revision } }] : []) },
}) as unknown as SurfaceHomeDisplay;
const stateOf = (shown: SurfaceHomeDisplay, owner: string) => shown.groups.find(group => group.owner_plugin_id === owner)!;

test("R-01 a home read again keeps what an owner said until its new answer comes; a failure and a first reading are said as they are", () => {
  const before = display({ slow: "ok", broken: "ok", quick: "ok" }, "1");
  const next = keepWhileReading(before, display({ slow: "reading", broken: "unreadable", quick: "ok" }, "2"));
  assert.deepEqual(["slow", "broken", "quick"].map(owner => [stateOf(next, owner).state, stateOf(next, owner).items.length]), [["ok", 1], ["unreadable", 0], ["ok", 1]]);
  assert.deepEqual(next.display.rows.map(row => [row.owner, (row.read as { revision: string }).revision]).sort(), [["quick", "2"], ["slow", "1"]]);
  assert.equal(next.corrections_revision, "2");
  assert.equal(stateOf(keepWhileReading(null, display({ slow: "reading" }, "1")), "slow").state, "reading");
  assert.equal(stateOf(keepWhileReading(display({ both: "ok" }, "1", ["p", null]), display({ both: "reading" }, "2", ["p", null])), "both").state, "reading", "an owner in two places comes in halves");
});

test("R-29 a write someone waits for is tried again while it may be, and reported when it never went through", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reports: unknown[] = [], report = (...told: unknown[]) => { reports.push(told); };
  const run = async (fails: number, still: () => boolean = () => true) => {
    let tries = 0;
    const done = writeForWaiting(report, "letters-ended", "s-1", async () => { if (tries++ < fails) throw new Error(`try ${tries}`); }, still);
    for (const wait of [1_000, 5_000]) { await settle(); t.mock.timers.tick(wait); }
    await done;
    return tries;
  };
  assert.deepEqual([await run(0), await run(2), reports.length], [1, 3, 0]);
  assert.equal(await run(9), 3);
  assert.deepEqual((reports as [string, string, Error][]).map(([what, id, error]) => [what, id, error.message]), [["letters-ended", "s-1", "try 3"]]);
  // Its caller withdrawn, or a newer round of the session: nothing more is written, and that is said too.
  assert.equal(await run(9, () => false), 1);
  assert.equal(reports.length, 2);
});

test("R-27 Coding looks at its sessions while something is on its way and once after each change; with all at rest it asks the Host nothing", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // The job waits on `node:timers/promises`, bound when Coding was loaded.
  syncBuiltinESMExports();
  t.after(() => { t.mock.timers.reset(); syncBuiltinESMExports(); });
  const asked: string[] = [], titles: string[][] = [], control = { signal: new AbortController().signal, beforeEffect: async () => {}, assert_authority_current: () => {} };
  type Row = { session_id: string; runtime_id: string; runtime_session_id: string | null; state: string; updated_at: string; archived: boolean; goal_id: string | null };
  const rows: Row[] = [{ session_id: "a", runtime_id: "prologue", runtime_session_id: "sdk-a", state: "done", updated_at: "1", archived: false, goal_id: "g1" }];
  let commands: unknown[] | null = null;
  const jobs = new Map<string, Promise<void>>();
  const activation = {
    projectId: "p", following: new Map(), busy: new Set(), heldTold: new Set(), waits: { openWaits: async () => new Map() },
    context: { services: { background: { keep(job: string, work: (given: typeof control) => Promise<void>) { const done = work(control); done.catch(() => {}); jobs.set(job, done); return { done }; } },
      actions: { invoke: async (definition: { capability_id: string }) => { asked.push(definition.capability_id);
        return definition.capability_id === agent.readSessionStatuses.capability_id ? [{ session_id: "sdk-a", latest_phase: "completed", checkpoint_busy: false }] : []; } } } },
    execution: { goalTitles: { read: async (ids: Iterable<string>) => { titles.push([...ids]); }, known: () => undefined },
      sessions: { list: () => rows.map(row => ({ ...row })), unstarted: () => new Map(), get: () => ({ ...rows[0]! }), backgroundOf: () => commands, setBackground: async () => { commands = null; }, stepsOf: () => null, setSteps: async () => {} } },
  };
  startCodingObservation(activation as never);
  const pass = async () => { asked.length = 0; t.mock.timers.tick(5_000); for (let turn = 0; turn < 8; turn++) await settle(); return asked.length > 0; };
  assert.deepEqual([...jobs.keys()], ["observe", "observe-goals"]);
  assert.equal(await pass(), true, "once after the start, for what went on meanwhile");
  const read = titles.length;
  assert.deepEqual([await pass(), await pass(), titles.length], [false, false, read], "then nothing is asked, so the project can go to sleep");
  rows[0]!.updated_at = "2";
  assert.deepEqual([await pass(), await pass()], [true, false], "a change of its own is looked at once");
  commands = [{ task_id: "t" }];
  assert.deepEqual([await pass(), await pass()], [true, false], "a command left running is watched until it is over");
  rows[0]!.state = "running";
  assert.deepEqual([await pass()], [true]);
  rows[0]!.state = "waiting-answer";
  assert.deepEqual([await pass(), await pass()], [true, true], "and a round for as long as it goes on");
});
