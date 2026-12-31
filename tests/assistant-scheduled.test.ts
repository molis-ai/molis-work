import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantScheduledActions, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { AssistantStore, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantNotices } from "../horizontal/assistant/dist/assistant-notices.js";
import { assistantActionContext } from "../horizontal/assistant/dist/assistant-round-actions.js";
import { assistantScheduledRegistration, createScheduledWorks } from "../horizontal/assistant/dist/assistant-scheduled.js";
import { toldNow } from "./fixtures/told-now.js";

const KEEPER = "4bf2ba62-9fbf-4992-afb8-a439d8224336", OTHER = "c0e291ad-8f48-464e-b0b8-d86e558306a8", PROJECT = "project-a";

/** The two actions over a real conversation store; what the model runtime would say of a round is the test's. */
function bench(db = new DatabaseSync(":memory:")) {
  db.exec("CREATE TABLE IF NOT EXISTS test_runs (work_id TEXT, run_id TEXT)");
  const store = new AssistantStore(db), started: string[] = [], held: unknown[] = [], takenUp: string[] = [], stopped: string[] = [];
  const world = { state: "running" as AssistantWorkState, parts: null as "running" | "waiting" | null, rounds: new Map<string, { phase: string; turns: unknown[] }>(),
    /** Where the Host is killed as a conversation is opened: nothing of it goes on, and what is stored stays. */
    killed: null as "asking" | "started" | "recorded" | null };
  const works = createScheduledWorks({ reviews: async () => { throw new Error("nobody is asked"); }, letAhead: async () => { throw new Error("nobody is asked"); }, partsAsk: async () => false, actorId: "person", store, projectTitle: async () => "甲项目", state: async () => world.state, goesOnFromParts: async () => world.parts,
    // Skills, what a report is held to and a stop are asked for in tests/security-invariants-scheduled-hand-in.test.ts.
    skills: async () => [], stop: async work => { stopped.push(work.work_id); }, stillReads: () => true, pluginTitle: id => id === OTHER ? "Other" : undefined, reportTo: async () => ({ bind: (() => {}) as never, reads_by: { permissions: [], ticks: [] }, without: [], takenBack: () => false }),
    round: async (_work, runId) => { const round = world.rounds.get(runId); if (!round) throw new Error("unreadable"); return round as never; },
    firstRun: async work => { const run_id = db.prepare("SELECT run_id FROM test_runs WHERE work_id=?").get(work.work_id)?.run_id; return run_id ? { ref: { session_id: work.session_id!, run_id: String(run_id) }, started_at: "2026-12-14T01:00:00.000Z" } : null; },
    takenUp: (work, run) => { takenUp.push(`${work.work_id} ${run.run_id}`); },
    start: async (work, text, _materials, _context, intent, caller) => {
      await caller.beforeStart();
      store.update("person", work.work_id, null, { session_id: "session" });
      const { killed } = world, gone = () => new Promise<never>(() => {});
      if (killed === "asking") return gone();
      intent.handed?.();
      started.push(text);
      // What the runtime keeps of it, whether or not the conversation has it on record.
      db.prepare("INSERT INTO test_runs VALUES (?, 'run-1')").run(work.work_id);
      if (killed === "started") return gone();
      store.addRound(work.work_id, { run_id: "run-1", text: "", materials: [], context: null, started_at: "2026-12-14T01:00:00.000Z", written_by: "host" } as never);
      if (killed === "recorded") return gone();
      return { work, run_id: "run-1" } as never;
    } });
  const addRound = (workId: string, runId: string) => store.addRound(workId, { run_id: runId, text: "", materials: [], context: null, started_at: "2026-12-14T01:00:00.000Z" } as never);
  const { handlers } = assistantScheduledRegistration(() => works, async id => molisWorkHostProjectReference({ databasePath: `/tmp/${id}.db`, projectId: id }), (_project, given) => { held.push(given); return undefined; }, () => undefined);
  const call = async <O>(definition: { capability_id: string }, input: unknown, plugin = KEEPER, caller: Partial<ActionExecutionContext> = {}): Promise<O> =>
    await handlers.find(entry => entry.capability_id === definition.capability_id)!.handle({ actor_id: "person", project_id: PROJECT, audience: "plugin", principal: { kind: "plugin", plugin_uuid: plugin },
      host_plugin: { plugin_id: plugin }, permissions: ["agent:run"], beforeEffect: async () => {}, ...caller } as unknown as ActionExecutionContext, input) as O;
  return { store, works, world, started, held, takenUp, stopped, addRound, call,
    run: (request_id = "one", plugin = KEEPER, caller: Partial<ActionExecutionContext> = {}, more = {}) => call<{ work_id: string }>(assistantScheduledActions.run, { request_id, title: "周报", text: "写三句话。", ...more }, plugin, caller),
    read: async (work_id: string, plugin = KEEPER, caller: Partial<ActionExecutionContext> = {}) => (await call<{ works: AssistantScheduledWork[] }>(assistantScheduledActions.read, { work_ids: [work_id], with_reply: true }, plugin, caller)).works[0]! };
}
const forbidden = (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden" && error.text_key === "common.error.forbidden";
const said = (text: string) => ({ kind: "assistant", text });

test("125-4b running the Assistant at a time takes the plugin's own declaration; one request opens one conversation, each plugin's its own", async () => {
  const b = bench();
  await assert.rejects(b.run("one", OTHER, { permissions: ["schedule:write"] }), forbidden);
  await assert.rejects(b.run("one", KEEPER, { host_plugin: undefined }), forbidden);
  await assert.rejects(b.run("one", KEEPER, { beforeEffect: async () => { throw new ActionError("actions.forbidden", "Withdrawn", { text_key: "common.error.forbidden" }); } }), forbidden);
  assert.deepEqual([b.started, b.store.list("person", { archived: "any", limit: -1 }).length], [[], 0], "a refusal leaves nothing");
  const first = await b.run("one");
  assert.equal((await b.run("one")).work_id, first.work_id);
  const opened = b.store.get("person", first.work_id);
  assert.deepEqual(assistantActionContext(opened).answers_plugins, [KEEPER], "S-observation-records 14: every round there is kept from what the plugin may not read");
  assert.notEqual((await b.run("one", OTHER)).work_id, first.work_id, "the same words from another plugin are another request");
  assert.equal(b.started.length, 2);
});

test("125-4b a time cut off as the Host was killed is carried out once after all: anew where no round came of it, else as the one that did", async t => {
  for (const [killed, anew] of [["asking", true], ["started", false], ["recorded", false]] as const) await t.test(killed, async () => {
    const db = new DatabaseSync(":memory:"), before = bench(db);
    before.world.killed = killed;
    void before.run("one");
    await new Promise(resolve => setImmediate(resolve));
    const [left] = before.store.list("person", { archived: "any", limit: -1 }), b = bench(db);
    const { work_id } = await b.run("one");
    assert.deepEqual([work_id === left!.work_id, b.started.length, b.takenUp], [!anew, anew ? 1 : 0, anew ? [] : [`${work_id} run-1`]]);
    assert.deepEqual(b.store.list("person", { archived: "any", limit: -1 }).map(work => [work.work_id, b.store.rounds(work.work_id).map(round => round.run_id)]), [[work_id, ["run-1"]]], "no second conversation and none that is empty");
    if (killed === "started") assert.deepEqual(b.store.rounds(work_id).map(({ written_by, report_only, opening, text }) => ({ written_by, report_only, opening, text })), [{ written_by: "host", report_only: true, opening: { kind: "scheduled", label: "周报" }, text: "写三句话。" }]);
    assert.deepEqual([(await b.run("one")).work_id, b.started.length, b.takenUp.length], [work_id, anew ? 1 : 0, anew ? 0 : 1], "asked once more, it is the same");
  });
  const db = new DatabaseSync(":memory:"), b = bench(db);
  b.world.killed = "started";
  void b.run("one");
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(b.run("one"), { code: "assistant.pending_request" }, "while it is being opened a repeat is refused");
  // The person spoke in the empty conversation meanwhile: it is theirs from then on, and the time has one of its own.
  const other = new DatabaseSync(":memory:"), left = bench(other);
  left.world.killed = "asking";
  void left.run("one");
  await new Promise(resolve => setImmediate(resolve));
  const [theirs] = left.store.list("person", { archived: "any", limit: -1 }), after = bench(other);
  after.addRound(theirs!.work_id, "said");
  assert.notEqual((await after.run("one")).work_id, theirs!.work_id);
  assert.deepEqual([after.started.length, after.store.rounds(theirs!.work_id).map(round => round.run_id)], [1, ["said"]]);
  const again = bench(db);
  db.prepare("DELETE FROM assistant_works").run();
  await assert.rejects(again.run("one"), { code: "assistant.pending_request" }, "what the person deleted does not come back");
  assert.equal(again.started.length, 0);
});

test("a plugin stops the round its time opened also while that stands still for the person, and nothing once it is over", async () => {
  const b = bench(), { work_id } = await b.run(), stop = (plugin = KEEPER) => b.call(assistantScheduledActions.stop, { work_id }, plugin);
  b.world.state = "completed";
  assert.deepEqual([await stop(), b.stopped], [{ stopped: false }, []]);
  b.world.state = "waiting-input";
  assert.equal((await b.read(work_id)).state, "waiting");
  assert.deepEqual([await stop(OTHER), b.stopped], [{ stopped: false }, []], "another plugin's");
  assert.deepEqual([await stop(), b.stopped], [{ stopped: true }, [work_id]]);
});

test("125-4b a plugin hears only of the conversations its own times opened", async () => {
  const b = bench(), { work_id } = await b.run();
  b.world.state = "completed";
  b.world.rounds.set("run-1", { phase: "completed", turns: [said("办完了。")] });
  assert.deepEqual(await b.read(work_id), { work_id, state: "succeeded", reply: "办完了。" });
  b.world.parts = "running";
  assert.deepEqual(await b.read(work_id), { work_id, state: "running", reply: null }, "a part it handed out is still being done, and it goes on from that");
  b.world.parts = null;
  for (const behind of [{ enclosing_plugins: [OTHER] }, { answers_plugins: [OTHER] }, { delegated_by: OTHER }]) {
    assert.deepEqual(await b.read(work_id, KEEPER, behind), { work_id, state: "succeeded", reply: null }, "S-observation-records 14: a plugin does not get the reply through the keeper");
  }
  const gone = { work_id, state: "gone", reply: null };
  assert.deepEqual(await b.read(work_id, OTHER), gone, "another plugin that may run the Assistant too");
  assert.deepEqual(await b.read(work_id, KEEPER, { host_plugin: undefined }), gone);
  assert.deepEqual(await b.read(work_id, KEEPER, { project_id: "project-b" }), gone, "from another project");
  // One the person opened on the plugin's own page carries the plugin as its origin, and is still the person's.
  const own = b.store.create({ actor_id: "person", title: "我的对话", scope: PROJECT, origin: { surface: KEEPER, plugin_id: KEEPER }, project_ref: molisWorkHostProjectReference({ databasePath: "/tmp/a.db", projectId: PROJECT }) });
  b.addRound(own.work_id, "run-1");
  assert.deepEqual(await b.read(own.work_id), { ...gone, work_id: own.work_id });
});

test("125-4b how a time went is its own round's answer, whatever the person goes on to ask there", async () => {
  const b = bench(), { work_id } = await b.run();
  assert.deepEqual(await b.read(work_id), { work_id, state: "running", reply: null });
  b.world.rounds.set("run-1", { phase: "completed", turns: [said("三件事都办完了。")] });
  b.addRound(work_id, "run-2");
  for (const state of ["running", "stopped", "failed"] as const) {
    b.world.state = state;
    assert.deepEqual(await b.read(work_id), { work_id, state: "succeeded", reply: "三件事都办完了。" }, state);
  }
  b.world.rounds.delete("run-1");
  assert.deepEqual(await b.read(work_id), { work_id, state: "running", reply: null }, "one that cannot be read now is not called over");
});

// 125-3a: how the round ended is told under the kinds of the plugin whose time it was, for that round alone.
test("125-3a S-notification-source the first round's end is told under the plugin's own kinds; what the person goes on to ask there is told as in any conversation", async () => {
  const b = bench(), channels = [{ channel_id: "ran", name: "跑完了", description: "跑完了", recommended: "gentle" }, { channel_id: "broke", name: "没跑成", description: "没跑成", recommended: "strong" }];
  const keeper = { host_plugin: { plugin_id: KEEPER, install_id: "keeper-install", declaration: { manifest: { name: "定时", notifications: { channels } } } } } as unknown as Partial<ActionExecutionContext>;
  for (const tell of [{ done: "ran", failed: "confirm" }, { done: "someone-elses", failed: "broke" }]) {
    await assert.rejects(b.run("one", KEEPER, keeper, { tell }), { code: "plugin.notification_channel_not_declared" }, JSON.stringify(tell));
  }
  assert.equal(b.store.list("person", { archived: "any", limit: -1 }).length, 0, "a kind it does not declare opens nothing");
  // It has ended once nothing it handed out is still to come back, which is looked up: told a moment later.
  let partsOut: "running" | null = "running";
  const looked = () => new Promise(resolve => setImmediate(resolve));
  const notices = new AssistantNotices(b.store, {} as never, "person", () => new Date("2026-12-14T01:00:00.000Z"), { rewinding: new Set(), phases: new Map(), assistantPart: async () => ({ sourceViews: [] }), continuations: { fromParts: async () => partsOut }, scheduled: b.works } as never, new AbortController().signal);
  const told = () => b.store.notices.all.current().filter(row => row.state === "new").map(row => [row.owner_id, row.install_id, row.partition_id, row.channel_id, row.level, row.work_id]);
  const own = (channel: string, level: string, work_id: string) => [KEEPER, "keeper-install", PROJECT, channel, level, work_id];

  const { work_id } = await b.run("one", KEEPER, keeper, { tell: { done: "ran", failed: "broke" } }), work = () => b.store.get("person", work_id)!;
  notices.notice(work(), "running"); notices.notice(work(), "completed"); await looked();
  assert.deepEqual(told(), [], "a part of it is still at work");
  partsOut = null;
  notices.notice(work(), "running"); notices.notice(work(), "completed"); await looked();
  assert.deepEqual(told(), [own("ran", "gentle", work_id)]);
  b.addRound(work_id, "run-2");
  notices.notice(work(), "running");
  assert.deepEqual(told(), [], "the person went on: how the time went is old news");
  notices.notice(work(), "failed");
  assert.deepEqual(toldNow(b.store.notices).map(row => [row.channel_id, row.work_id]), [["stuck", work_id]], "the person's own round is the Assistant's to tell");

  // What it handed on came back and the Host went on with it: that is still how the time went. Not once the person spoke meanwhile.
  for (const said of [false, true]) {
    const handed = await b.run(`handed-${said}`, KEEPER, keeper, { tell: { done: "ran", failed: "broke" } }), it = () => b.store.get("person", handed.work_id)!;
    partsOut = "running";
    notices.notice(it(), "running"); notices.notice(it(), "completed"); await looked();
    partsOut = null;
    b.store.addRound(handed.work_id, { run_id: `back-${said}`, text: "", materials: [], context: null, started_at: "2026-12-14T01:00:00.000Z", ...(said ? {} : { written_by: "host" }), goes_on_from: { rounds: ["run-1"], ...(said ? { said: true } : {}) } } as never);
    notices.notice(it(), "running"); notices.notice(it(), "completed"); await looked();
    assert.deepEqual(toldNow(b.store.notices).filter(row => row.work_id === handed.work_id).map(row => row.channel_id), [said ? "done" : "ran"]);
  }

  const broken = await b.run("two", KEEPER, keeper, { tell: { done: "ran", failed: "broke" } });
  const other = () => b.store.get("person", broken.work_id)!;
  notices.notice(other(), "running"); notices.notice(other(), "failed");
  assert.deepEqual(told()[0], own("broke", "strong", broken.work_id));

  // Handed in, and then the plugin was turned off: nothing of it is kept, so it is not told of as done.
  const voided = await b.run("three", KEEPER, keeper, { tell: { done: "ran", failed: "broke" }, report: { action: "keeper.take" } });
  b.works.turnedOff(KEEPER, PROJECT);
  notices.notice(b.store.get("person", voided.work_id), "running"); notices.notice(b.store.get("person", voided.work_id), "completed"); await looked();
  assert.deepEqual(told()[0], own("broke", "strong", voided.work_id));
});

test("U-01 whoever stands behind a call that sets a time is named to its keeper, and what is left alone holds for every round there and for the folder", async () => {
  const b = bench(), behind = async (caller: Partial<ActionExecutionContext>, input = {}) => (await b.call<{ plugins: unknown[] }>(assistantScheduledActions.behind, input, KEEPER, caller)).plugins;
  assert.deepEqual(await behind({}), [], "the person alone");
  // By its own call, one it handed on, and a round the Assistant does for it.
  for (const caller of [{ enclosing_plugins: [OTHER] }, { delegated_by: OTHER }, { answers_plugins: [KEEPER, OTHER] }]) assert.deepEqual(await behind(caller), [{ plugin_id: OTHER, name: "Other" }], JSON.stringify(caller));
  assert.deepEqual(await behind({ enclosing_plugins: [OTHER] }, { plugins: ["gone"] }), [{ plugin_id: "gone", name: null }], "those kept from before, by name now");
  const { work_id } = await b.run("one", KEEPER, {}, { without: ["workspace:read"] }), given = { answers_plugins: [KEEPER], reads_without: ["workspace:read"] }, { answers_plugins, reads_without } = assistantActionContext(b.store.get("person", work_id));
  assert.deepEqual([b.held, { answers_plugins, reads_without }, (await b.read(work_id)).without], [[given], given, ["workspace:read"]]);
});

test("S-task-grant-subjects C-09 a plugin turned off ends what is written for it there, by it or for it, also of an earlier Host and once it is on again; the rest stays", async () => {
  const b = bench(), hosts = () => ({ host_plugin: { plugin_id: KEEPER, install_id: "keeper-install", declaration: { manifest: { name: "K" } } } }) as unknown as Partial<ActionExecutionContext>;
  const ask = async (id: string, more: object) => (await b.run(id, KEEPER, hosts(), more)).work_id, report = { action: "keeper.take" };
  const [mine, theirs, plain] = [await ask("one", { report }), await ask("two", { report, for_plugins: [OTHER] }), await ask("three", {})];
  // Another Host has nothing in memory of the rounds this one opened.
  const later = createScheduledWorks({ store: b.store, actorId: "person", stillReads: () => true } as never), lost = () => [mine, theirs, plain].map(id => later.lost(b.store.get("person", id)));
  assert.deepEqual(lost(), [false, false, false]);
  later.turnedOff(OTHER, "project-b"); later.turnedOff("someone", PROJECT);
  assert.deepEqual(lost(), [false, false, false], "elsewhere, or another plugin");
  later.turnedOff(OTHER, PROJECT);
  assert.deepEqual(lost(), [false, true, false], "one it was written for");
  later.turnedOff(KEEPER, PROJECT);
  assert.deepEqual(lost(), [true, true, false], "what hands nothing in is the person's conversation");
});
