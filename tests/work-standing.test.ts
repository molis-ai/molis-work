import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentRunView, AgentSubagentView, TrailActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createWorkStandings, type WorkPorts } from "@molis-ai/molis-work-service-agent-host/testing";

// 115-7: how the commands of a conversation stand with what its work has changed, kept beside its rounds.

const FOLDER = "/app", T = "pnpm test";
const wrote = (path = "a.ts"): TrailActivity => ({ call_id: `w${path}`, name: "write", activity_kind: "file-change", target: path, state: "completed" });
const ran = (target: string, end: number, at?: string): TrailActivity => ({ call_id: `c${target}`, name: "run-command", activity_kind: "command", target, state: "completed", command_end: end, ...(at ? { at } : {}) });
const beside = (target: string, task: string, more: object = {}) => ({ call_id: `b${task}`, name: "start-command", activity_kind: "command" as const, target, state: "completed", output: `started ${task} in the background`, ...more });
type Round = readonly TrailActivity[] | { readonly activity: readonly TrailActivity[]; readonly folder?: string; readonly phase?: string; readonly children?: readonly Partial<AgentSubagentView>[] };

/** A conversation by its rounds, with how often each was read; `tasks`: what it left in the background. */
function conversation(...rounds: Round[]) {
  const all = rounds.map(one => "activity" in one ? one : { activity: one }), reads: string[] = [], tasks: { id: string; run_id: string; going: boolean; end?: number }[] = [];
  const attempt = (one: typeof all[number], n: number) => ({ run_id: `r${n}`, frozen: { directory: { canonical_path: one.folder ?? FOLDER } } });
  const saved: { attempts: ReturnType<typeof attempt>[]; work?: unknown } = { attempts: all.map(attempt) };
  const ports: WorkPorts = {
    rounds: async () => saved.attempts, background: () => tasks, stopped: async () => false, ends: async () => ({}),
    read: async ({ run_id }) => { const one = all[Number(run_id.slice(1))]!; reads.push(run_id); return { ref: { session_id: "s", run_id }, phase: one.phase ?? "completed", frozen: { directory: { canonical_path: one.folder ?? FOLDER } }, activity: one.activity, turns: [] } as unknown as AgentRunView; },
    children: async ({ run_id }) => (all[Number(run_id.slice(1))]!.children ?? []).map(child => ({ workspace_path: FOLDER, state: "completed", child_run: { session_id: "child", run_id: "c" }, ...child }) as AgentSubagentView),
  };
  const open = () => createWorkStandings({ read: async () => structuredClone(saved) as never, update: async (_id, change) => { await change(saved as never); } }, ports);
  let held = open();
  return { tasks, saved, /** What was read since this was last asked. */ reads: () => reads.splice(0), restart: () => { held = open(); },
    add: (one: Round) => { const next = "activity" in one ? one : { activity: one }; all.push(next); saved.attempts.push(attempt(next, all.length - 1)); return all.length - 1; },
    before: (n: number, ...commands: string[]) => held.before({ session_id: "s", run_id: `r${n}` }, commands),
    left: (n: number, command: string, more?: Parameters<typeof held.left>[2]) => held.left({ session_id: "s", run_id: `r${n}` }, command, more) };
}
/** Whose it is that the tests do not pass as the last of these rounds begins. */
const stand = async (...rounds: Round[]) => (await conversation(...rounds, []).before(rounds.length, T))?.commands?.[T];
const failed = [ran(T, 1)], again = [ran(T, 1), wrote(), ran(T, 1)], changed = [wrote()];

test("a command that does not pass is the work's own once something had changed before it was first seen to fail, since it last passed", async () => {
  assert.deepEqual([await stand(failed), await stand(again), await stand(failed, changed, failed)], ["before", "before", "before"], "it failed before anything had changed, whatever came after");
  assert.deepEqual([await stand([wrote(), ran(T, 1)]), await stand(changed, failed), await stand(changed, again), await stand(changed, [], again)], ["own", "own", "own", "own"]);
  assert.deepEqual([await stand([wrote(), ran(T, 0)]), await stand([wrote(), ran(T, 0)], failed)], ["passed", "before"], "nothing changed between its last pass and that");
  assert.deepEqual([await stand([wrote(), ran(T, 0)], changed), await stand([wrote(), ran(T, 0)], changed, failed), await stand(again, [ran(T, 0), wrote(), ran(T, 1)])], [undefined, "own", "own"]);
  assert.deepEqual(await conversation(changed, { activity: failed, folder: "/other" }, []).before(2, T), { changed: true }, "another folder's work is another's");
});

test("a round is read once, by whatever asks after it, and never again: not as the conversation grows, and not after a restart", async () => {
  const talk = conversation(...Array.from({ length: 5 }, () => again));
  for (let n = 5; n < 60; n++) { talk.add(again); assert.equal((await talk.before(n, T))?.commands?.[T], "before"); }
  assert.equal(new Set(talk.reads()).size, 59);
  talk.restart();
  for (const n of [59, 40, 3]) assert.equal((await talk.before(n, T))?.commands?.[T], "before");
  assert.deepEqual(talk.reads(), []);
  talk.add([]);
  await Promise.all([talk.before(60, T), talk.before(60, T)]);
  assert.deepEqual(talk.reads(), ["r59"], "two that ask at once read it once");
  const old = conversation(...Array.from({ length: 40 }, () => again));
  await old.before(39, T);
  assert.deepEqual([old.reads().length, await old.before(5, T)], [8, undefined], "a conversation nothing was kept of is taken up from its newest rounds on");
});

test("what is kept stays small, and holds no command line", async () => {
  const talk = conversation(...Array.from({ length: 8 }, (_, n) => [wrote(), ...Array.from({ length: 100 }, (_, k) => ran(`grep secret-${n}-${k}`, 1))]), []);
  await talk.before(8, "grep secret-7-99");
  const kept = JSON.stringify(talk.saved);
  assert.doesNotMatch(kept, /secret/);
  assert.ok(kept.length < 60_000, String(kept.length));
});

test("a command left in the background is taken in once it has ended; a round that still goes on, or whose sub-task does, is read again", async () => {
  const talk = conversation([wrote(), beside(T, "bg-1")], []);
  talk.tasks.push({ id: "bg-1", run_id: "r0", going: true });
  assert.deepEqual(await talk.before(1, T), { changed: true });
  talk.tasks[0] = { id: "bg-1", run_id: "r0", going: false, end: 1 };
  assert.deepEqual([(await talk.before(1, T))?.commands?.[T], talk.reads()], ["own", ["r0"]]);
  const rerun = conversation([wrote(), beside(T, "bg-1")], [ran(T, 0)], []);
  rerun.tasks.push({ id: "bg-1", run_id: "r0", going: true });
  await rerun.before(2, T);
  rerun.tasks[0] = { id: "bg-1", run_id: "r0", going: false, end: 1 };
  assert.equal((await rerun.before(2, T))?.commands?.[T], "passed", "the same line has run since");
  const handed = { activity: [{ call_id: "s", name: "subagent", target: "", state: "started", child_run: { session_id: "child", run_id: "c" } }], children: [{ state: "running" as const, activity: [] }] as Partial<AgentSubagentView>[] };
  const waits = conversation(handed, []);
  assert.deepEqual(await waits.before(1, T), {});
  handed.children[0] = { state: "completed", activity: [wrote("b.ts"), ran(T, 1)] as never };
  assert.equal((await waits.before(1, T))?.commands?.[T], "own");
});

test("what did not pass at a step is left until it passes, and a later failure of the same command is not that step's", async () => {
  assert.equal(await conversation(changed, failed).left(1, T), true);
  assert.deepEqual([await conversation(failed).left(0, T), await conversation(again).left(0, T)], [false, false], "one that only looked, and one that had failed before");
  const mended = conversation([wrote(), ran(T, 1)], [wrote(), ran(T, 0)]);
  assert.equal(await mended.left(0, T), false);
  mended.add([wrote(), ran(T, 1)]);
  assert.deepEqual([await mended.left(0, T), await mended.left(2, T)], [false, true]);
  assert.equal(await conversation([wrote(), ran(T, 0), ran(T, 1)]).left(0, T), true, "it had passed after the change, so it was not so before");
  // Steps of one round are told apart by when each was over.
  const at = (second: number) => new Date(second * 1_000).toISOString(), one = conversation([wrote(), ran(T, 1, at(1)), ran(T, 0, at(3)), wrote(), ran(T, 1, at(5))]);
  assert.deepEqual([await one.left(0, T, { until: 2_000 }), await one.left(0, T, { until: 6_000 })], [false, true]);
  const live = conversation([wrote(), ran(T, 1)], { activity: [ran(T, 0)], phase: "running" });
  assert.equal(await live.left(0, T), false, "the round that goes on now has put it right");
  const handed = conversation({ activity: [wrote(), { call_id: "s", name: "subagent", target: "", state: "completed", child_run: { session_id: "child", run_id: "c" } }], children: [{ activity: failed as never }] });
  assert.deepEqual([await handed.left(0, T, { by: "child" }), await handed.left(0, "never ran")], [true, true], "what the round has no record of stands by its own receipt");
});
