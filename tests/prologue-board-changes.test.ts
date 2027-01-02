// 115-2A 2A-3: what the person changes on a board that others are writing at the same time, and what is not theirs to change. The board is
// the SDK's own, on a memory host; a write of the AI's is let in right before one of the person's.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import type { AgentBoardChange } from "@molis-ai/molis-work-contracts/services/agent-host";
import { conversationBoardView, createBoardChanges, createConversationBoards, placeOf, shape } from "@molis-ai/molis-work-service-agent-host/testing";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk")), { createMemoryHost } = await import(requireSdk.resolve("@prologue/sdk/testing"));

type Deps = Parameters<typeof createBoardChanges>[0];
type Boards = Deps["runtime"]["boards"];
type Proposal = Parameters<Boards["add"]>[0]["nodes"][number];
const session = { kind: "session" as const, id: "s1", revision: 1 }, other = { kind: "session" as const, id: "other", revision: 1 }, sub = { kind: "session" as const, id: "sub", revision: 1 };
const steps = [{ id: "step-1", title: "One", acceptance: "a" }, { id: "step-2", title: "Two", acceptance: "b" }];

async function board(t: TestContext, nodes: readonly (Pick<Proposal, "id"> & Partial<Proposal>)[], planned: boolean | readonly object[] = false) {
  const runtime = await createRuntime({ app: { appId: "molis.board-changes", appVersion: "1.0.0" }, host: createMemoryHost(), preset: "local-agent" }) as Deps["runtime"];
  t.after(() => runtime.shutdown());
  const known = new Map([session, other].map(one => [one.id, one]));
  const index = { read: async (id: string) => known.has(id) ? { ref: known.get(id), title: id, owner: { project_id: "p" }, attempts: [] } : undefined };
  const conversations = createConversationBoards(runtime, index as never, { load: async () => ({}), save: async () => undefined } as never, () => false);
  const real = runtime.boards, ref = await conversations.open("s1");
  /** What happens once, right before the next write of that kind reaches the board. */
  const between: { [write in "report" | "add" | "rewire" | "handOver"]?: () => Promise<unknown> } = {};
  const write = (name: keyof typeof between) => async (input: never) => { const first = between[name]; delete between[name]; await first?.(); return real[name](input); };
  const boards = { get: (one: Parameters<Boards["get"]>[0]) => real.get(one), retry: (input: Parameters<Boards["retry"]>[0]) => real.retry(input), report: write("report"), add: write("add"), rewire: write("rewire"), handOver: write("handOver") };
  const facade = { boards, sessions: { open: async () => ({ state: "active" }) }, waits: runtime.waits, subagents: { list: () => [{ session: sub, parentSession: session, ref: { id: "sub-1" } }] } } as unknown as Deps["runtime"];
  const place = planned ? placeOf({ plan_revision: 1, frozen: { execution_plan: { source: { version_uuid: "v" }, title: "p", steps: planned === true ? steps : planned } } } as never, ref)! : undefined;
  const facts: Record<string, unknown[]> = {}, told: string[] = [], unknown = new Set<string>();
  const change = createBoardChanges({ runtime: facade, index: index as never, boards: conversations,
    planAt: async () => place && { run: { session_id: "s1", run_id: "r1" }, place, facts, unknown } as never,
    record: async (_run, entry) => { const { stepId, fact } = entry(); (facts[stepId] ??= []).push(fact); },
    tell: async (_session, text) => { told.push(text); return true; } });
  const add = (more: readonly (Pick<Proposal, "id"> & Partial<Proposal>)[], by?: object) => real.add({ ref, expectedVersion: real.get(ref).version, nodes: more.map(one => ({ title: one.id.toUpperCase(), onFailure: "block-for-human", dependsOn: [], assignee: session, ...one })), ...by });
  for (const one of nodes) await add([one], one.id === "work" ? {} : { madeIn: { run: "r1", modelCall: "m1" } });
  const at = () => ({ ref, expectedVersion: real.get(ref).version });
  return { runtime, conversations, known, change: (one: AgentBoardChange) => change("s1", one, "user"), between, told,
    /** The AI takes a step up. */
    begin: (id: string) => real.report({ ...at(), nodeId: id, by: undefined, session, note: "", atMs: Date.now(), to: "running" }),
    /** The AI puts a step that was taken off back on its list. */
    reopen: (id: string) => real.rewire({ ...at(), nodeId: id, dependsOn: real.get(ref).nodes.find(node => node.id === id)!.dependsOn }),
    put: async (id: string, ...states: string[]) => { for (const to of states) await real.report({ ...at(), nodeId: id, by: undefined, human: { kind: "human", id: "x" }, override: true, note: "", atMs: Date.now(), to: to as never }); },
    id: (title: string) => real.get(ref).nodes.find(node => node.title === title)!.id,
    /** Every step on the board: what it is called, where it stands, what it waits for. */
    all: () => real.get(ref).nodes.map(node => `${node.title} ${node.state}${node.dependsOn.length ? ` after ${node.dependsOn.map(id => real.get(ref).nodes.find(one => one.id === id)!.title).join("+")}` : ""}`),
    seen: () => conversationBoardView(facade, real.get(ref), "s1", new Map(), () => undefined).tasks.map(task => `${task.title} ${task.state}${task.changeable ? " changeable" : ""}`),
    plan: () => shape(facade, real.get(ref), place!, "s1", undefined, facts as never) };
}
const code = (code: string, key: string) => ({ code, text_key: `workbench.agent-host.error.${key}` });
const running = code("agent.board_step_started", "step-running");

test("words that lose the race to the AI change nothing: the step it took up is still on the board, once, and nothing else is", async t => {
  const b = await board(t, [{ id: "a" }, { id: "b", dependsOn: ["a"] }]);
  b.between.report = () => b.begin("a");
  await assert.rejects(b.change({ kind: "rename", node: "a", title: "Other words" }), running);
  assert.deepEqual(b.seen(), ["A running", "B queued changeable"]);
  assert.deepEqual(b.all(), ["A running", "B not-started after A", "Other words cancelled after A"]);
  assert.deepEqual(b.told, [], "nothing was changed, so nothing is told");

  // Won, the new words stand where the old ones stood; were the old one taken up again, it would be seen again.
  await b.change({ kind: "rename", node: "b", title: "Other words" });
  assert.deepEqual(b.seen(), ["A running", "Other words queued changeable"]);
  await b.reopen("b");
  assert.deepEqual(b.seen(), ["A running", "B queued changeable", "Other words queued changeable"]);
});

test("a step whose new words the board cannot take stays as it was, and one that cannot be taken off keeps its own", async t => {
  const full = async () => { throw new Error("the disk is full"); };
  const b = await board(t, [{ id: "a" }, { id: "b", dependsOn: ["a"] }]);
  b.between.add = full;
  await assert.rejects(b.change({ kind: "rename", node: "a", title: "Other words" }), /disk is full/);
  assert.deepEqual(b.all(), ["A ready", "B not-started after A"]);
  b.between.report = full;
  await assert.rejects(b.change({ kind: "rename", node: "a", title: "Other words" }), /disk is full/);
  assert.deepEqual(b.seen(), ["A queued changeable", "B queued changeable"]);
});

test("the AI finishing or noting on the step before, right as the person changes the next one, leaves nothing waiting for what is gone", async t => {
  const reworded = await board(t, [{ id: "a" }, { id: "b", dependsOn: ["a"] }]);
  await reworded.begin("a");
  reworded.between.add = () => reworded.put("a", "waiting", "running");
  reworded.between.rewire = () => reworded.put("a", "succeeded");
  await reworded.change({ kind: "rename", node: "b", title: "Other words" });
  assert.deepEqual(reworded.all(), ["A succeeded", "B cancelled after A", "Other words ready after A"]);
  const off = await board(t, [{ id: "a" }, { id: "b", dependsOn: ["a"] }, { id: "c", dependsOn: ["b", "a"] }]);
  await off.begin("a");
  off.between.rewire = () => off.begin("a");
  await off.change({ kind: "remove", node: "b" });
  assert.deepEqual(off.seen(), ["A running", "B skipped", "C queued changeable"]);
  assert.deepEqual(off.all(), ["A running", "B cancelled after A", "C not-started after A"]);
});

test("a step left waiting for words that were changed gets its place back with the person's next change, and a first try that lost stays out of sight", async t => {
  const b = await board(t, [{ id: "a" }, { id: "b", dependsOn: ["a"] }, { id: "c", dependsOn: ["b"] }]);
  b.between.rewire = async () => { throw new Error("the disk is full"); };
  await assert.rejects(b.change({ kind: "rename", node: "b", title: "Second words" }), /disk is full/);
  assert.deepEqual(b.all().slice(2), ["C not-started after B", "Second words not-started after A+B"], "off, with nothing passed on");
  await b.change({ kind: "rename", node: "c", title: "C again" });
  await b.change({ kind: "rename", node: b.id("Second words"), title: "Third words" });
  assert.deepEqual(b.all().filter(line => !line.includes("cancelled")), ["A ready", "C again not-started after Third words", "Third words not-started after A"]);

  b.between.report = () => b.begin("a");
  await assert.rejects(b.change({ kind: "rename", node: "a", title: "First try" }), running);
  await b.put("a", "blocked", "ready");
  await b.change({ kind: "rename", node: "a", title: "Second try" });
  assert.deepEqual(b.seen().filter(line => /try/u.test(line)), ["Second try queued changeable"]);
});

test("a step the person took on is their turn once what comes before it is done, and not before", async t => {
  const b = await board(t, [{ id: "a" }, { id: "b", dependsOn: ["a"] }]);
  await b.change({ kind: "assign", node: "b", to: "me" });
  assert.deepEqual(b.seen(), ["A queued changeable", "B queued changeable"], "nothing for them to do yet");
  await b.put("a", "running", "succeeded");
  assert.equal(b.seen().at(-1), "B waiting changeable");
});

test("rewording the only step left does not let on a round queued behind the conversation", async t => {
  const b = await board(t, [{ id: "a" }]);
  const failed: unknown[] = [];
  t.after(b.conversations.follow((_board, error) => failed.push(error)));
  const { ref: next } = await b.runtime.sessions.create();
  b.known.set(next.id, next as typeof session);
  const { board: theirs, cell, target } = await b.conversations.project.queueCell(next.id, { after: "s1", task: "Next", directory: "/w", paths: [], person: "user" });
  await b.runtime.boards.transition({ ref: theirs, nodeId: cell, to: "running" });
  const { wait } = await b.runtime.waits.arm({ session: next, reason: "queued", by: "app", arrangement: { scope: { kind: "board-step", board: theirs.id, node: cell, generation: 1 }, on: [{ kind: "node", board: target.board, node: target.node }],
    mode: "all", until: "success", onFailure: "block", onEarlyContinue: "keep", autoContinue: true } } as never);
  const over = new Promise<string>(resolve => { t.after(b.runtime.waits.subscribe(event => { if (event.wait.ref.id === wait.ref.id && event.wait.state !== "waiting") resolve(event.wait.state); })); });
  await b.change({ kind: "rename", node: "a", title: "Other words" });
  await b.conversations.project.sync("p", "s1");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([b.seen(), failed, b.runtime.waits.get(wait.ref.id)?.state], [["Other words queued changeable"], [], "waiting"]);
  // The last step off the list does.
  await b.change({ kind: "remove", node: (await b.conversations.read("s1")).nodes.at(-1)!.id });
  assert.notEqual(await over, "waiting");
});

test("on a list so long that it lets go of what ended first, a step keeps its place through other words and what waited for one taken off goes on", async t => {
  const done = Array.from({ length: 65 }, (_, at) => ({ id: `done-${at}` }));
  for (const change of ["rename", "remove"] as const) {
    const b = await board(t, [...done, { id: "a", dependsOn: ["done-0"] }, { id: "b", dependsOn: ["a"] }]);
    for (const { id } of done) await b.put(id, "running", "succeeded");
    await b.change(change === "rename" ? { kind: "rename", node: "a", title: "Other words" } : { kind: "remove", node: "a" });
    assert.deepEqual(b.seen().filter(line => !line.endsWith("done") && !line.endsWith("skipped")), change === "rename" ? ["Other words queued changeable", "B queued changeable"] : ["B queued changeable"]);
    assert.match(b.all().find(line => line.startsWith("B "))!, change === "rename" ? /^B not-started after Other words$/ : /^B ready/);
  }
});

test("a step the AI took up meanwhile is not taken from it, taken off or moved, and an order half changed goes back", async t => {
  for (const [change, method] of [[{ kind: "assign", node: "a", to: "me" }, "handOver"], [{ kind: "remove", node: "a" }, "report"]] as const) {
    const b = await board(t, [{ id: "a" }, { id: "b", dependsOn: ["a"] }]);
    b.between[method] = () => b.begin("a");
    await assert.rejects(b.change(change), running, change.kind);
    assert.deepEqual(b.all(), ["A running", "B not-started after A"], change.kind);
  }
  // A step before the other today first leaves its place. It is taken up right then.
  const b = await board(t, [{ id: "a" }, { id: "b", dependsOn: ["a"] }, { id: "c", dependsOn: ["b"] }]);
  b.between.rewire = async () => { b.between.rewire = () => b.begin("a"); };
  await assert.rejects(b.change({ kind: "order", node: "a", after: "b" }), running);
  assert.deepEqual(b.all(), ["A running", "B not-started after A", "C not-started after B"]);
  // Nobody in the way, the two change places.
  const free = await board(t, [{ id: "a" }, { id: "b", dependsOn: ["a"] }, { id: "c", dependsOn: ["b"] }]);
  await free.change({ kind: "order", node: "a", after: "b" });
  assert.deepEqual(free.all(), ["A not-started after B", "B ready", "C not-started after A"]);
});

test("the work's root, a background job's line and another conversation's step are not the person's to change, whatever happened to them", async t => {
  const b = await board(t, [{ id: "work" }, { id: "job.k", parent: "work", assignee: undefined }, { id: "failed", assignee: other }, { id: "blocked", assignee: other }, { id: "unsure", assignee: other }]);
  await b.put("job.k", "running", "failed");
  await b.put("failed", "running", "failed");
  await b.put("blocked", "running", "blocked");
  await b.put("unsure", "running", "needs-reconciliation");
  const before = b.all(), elsewhere = code("agent.plan_step_refused", "step-elsewhere");
  for (const node of ["job.k", "failed", "blocked", "unsure"]) for (const change of [{ kind: "remove", node }, { kind: "skip", node }, { kind: "unblock", node }, { kind: "reconcile", node, action: "confirm-done" }, { kind: "rename", node, title: "x" }, { kind: "assign", node, to: "me" }] as const)
    await assert.rejects(b.change(change), elsewhere, `${change.kind} ${node}`);
  await assert.rejects(b.change({ kind: "remove", node: "work" }), code("agent.plan_step_unknown", "step-missing"));
  assert.deepEqual(b.all(), before);
});

test("a plan's step its own sub-task failed at is still the person's to take off, go past or have checked", async t => {
  const b = await board(t, [{ id: "plan-1.step-1", title: "One", assignee: sub }, { id: "plan-1.step-2", title: "Two", dependsOn: ["plan-1.step-1"] }], true);
  await b.put("plan-1.step-1", "running", "failed");
  await b.change({ kind: "remove", node: "plan-1.step-1" });
  assert.deepEqual(b.all(), ["One cancelled", "Two ready"]);
});

test("each refusal says its own reason", async t => {
  const b = await board(t, [{ id: "stage" }, { id: "inner", parent: "stage" }, { id: "lost" }, { id: "a" }, { id: "unsure" }]);
  await b.put("lost", "running", "failed");
  await b.put("unsure", "running", "needs-reconciliation");
  await assert.rejects(b.change({ kind: "remove", node: "stage" }), code("agent.plan_step_refused", "step-holds-others"));
  const failed = await board(t, [{ id: "stage" }, { id: "inner", parent: "stage" }]);
  await failed.put("stage", "running", "failed");
  await assert.rejects(failed.change({ kind: "remove", node: "stage" }), code("agent.plan_step_refused", "step-holds-others"));
  assert.equal(failed.all()[0], "STAGE failed", "refused before anything of it is touched");
  await assert.rejects(b.change({ kind: "order", node: "a", after: "lost" }), code("agent.plan_step_refused", "step-never-comes"));
  await assert.rejects(b.change({ kind: "order", node: "inner", after: "stage" }), code("agent.plan_step_refused", "step-dependencies"));
  await assert.rejects(b.change({ kind: "rename", node: "unsure", title: "x" }), code("agent.plan_step_refused", "step-unsettled"));
  // Once what it held is off the list, a heading is a step like any other.
  await b.change({ kind: "remove", node: "inner" });
  await b.change({ kind: "remove", node: "stage" });
  assert.deepEqual(b.all().slice(0, 2), ["STAGE cancelled", "INNER cancelled"]);
});

test("a new step waits for the last things still to be done, which a heading itself never ends", async t => {
  const b = await board(t, [{ id: "first" }, { id: "stage" }, { id: "x", parent: "stage" }, { id: "y", parent: "stage", dependsOn: ["x"] }, { id: "z", parent: "stage" }]);
  await b.change({ kind: "add", title: "Last" });
  assert.equal(b.all().at(-1), "Last not-started after Y+Z");
  for (const id of ["x", "y", "z", "first"]) await b.put(id, "running", "succeeded");
  assert.equal(b.all().at(-1), "Last ready after Y+Z", "it starts once they are done, though the heading never ends");
  await b.change({ kind: "add", title: "After that" });
  assert.equal(b.all().at(-1), "After that not-started after Last");
});

test("other words for a plan's step keep what counts as done", async t => {
  const b = await board(t, [{ id: "plan-1.step-1", title: "One" }, { id: "plan-1.step-2", title: "Two", dependsOn: ["plan-1.step-1"] }], true);
  await b.change({ kind: "rename", node: "plan-1.step-1", title: "One, reworded" });
  const reworded = b.plan().nodes.find(node => node.title === "One, reworded")!;
  assert.equal(reworded.inserted?.acceptance, "a");
  // New words the board did not keep are no step of the plan: they are not shown in it, and their number is not used again.
  b.between.report = async () => { throw new Error("the disk is full"); };
  const before = b.plan();
  await assert.rejects(b.change({ kind: "rename", node: "plan-1.step-2", title: "Two, reworded" }), /disk is full/);
  assert.deepEqual(b.plan().nodes.map(node => node.title), before.nodes.map(node => node.title));
});

test("a step left out takes the question asked for it alone along, and what came after it goes on", async t => {
  const person = { kind: "human" as const, id: "user" }, cells = [{ id: "plan-1.step-1", title: "One" }, { id: "plan-1.ask-1", title: "Which?", assignee: person }, { id: "plan-1.step-2", title: "Two", dependsOn: ["plan-1.step-1", "plan-1.ask-1"] }, { id: "plan-1.step-3", title: "Three", dependsOn: ["plan-1.step-2"] }];
  const asked = [{ id: "step-1", title: "One" }, { id: "ask-1", title: "Which?", held_by: "person" }, { id: "step-2", title: "Two" }, { id: "step-3", title: "Three" }];
  for (const kind of ["skip", "remove"] as const) {
    const b = await board(t, cells as never, asked);
    await b.change({ kind, node: "plan-1.step-2" });
    assert.deepEqual(b.all(), ["One ready", "Which? cancelled", "Two cancelled after One+Which?", "Three not-started after One"], kind);
    for (const id of ["plan-1.step-1", "plan-1.step-3"]) await b.put(id, "running", "succeeded");
    assert.equal(b.plan().terminal, true, "the plan comes to its end");
  }
  // An answer given already stays one, and a question that another step still waits for is still asked.
  const answered = await board(t, cells as never, asked);
  await answered.change({ kind: "resolve", node: "plan-1.ask-1", state: "succeeded", note: "The first" });
  assert.equal(answered.plan().nodes.find(node => node.id === "ask-1")!.reports.at(-1)!.words, "The first");
  await answered.change({ kind: "skip", node: "plan-1.step-2" });
  assert.equal(answered.all()[1], "Which? succeeded");
  const shared = await board(t, [...cells, { id: "plan-1.step-4", title: "Four", dependsOn: ["plan-1.ask-1"] }] as never, [...asked, { id: "step-4", title: "Four" }]);
  await shared.change({ kind: "skip", node: "plan-1.step-2" });
  assert.equal(shared.all()[1], "Which? ready");
});

test("a step in other words says which step it stands in for, and keeps its place", async t => {
  const b = await board(t, [{ id: "plan-1.step-1", title: "One" }, { id: "plan-1.step-2", title: "Two" }], true);
  await b.change({ kind: "rename", node: "plan-1.step-1", title: "First" });
  await b.change({ kind: "rename", node: b.id("First"), title: "The first" });
  assert.deepEqual(b.plan().nodes.filter(node => !node.scope_removed).map(node => [node.title, node.id, node.replaces]), [["The first", "user-2", "user-1"], ["Two", "step-2", undefined]]);
  assert.deepEqual(b.plan().nodes.filter(node => node.scope_removed).map(node => [node.id, node.replaces]).sort(), [["step-1", undefined], ["user-1", "step-1"]]);
});
