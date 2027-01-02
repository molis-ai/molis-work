// 115-2A 2A-3: the person changes the steps of a conversation's board, the AI's own and a confirmed plan's alike; the round running there is
// told by the Host, and opening a step shows what was done at it.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import type { AgentBoardChange, AgentConversationBoardView, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { createWorkStandings, stepWorkReader, type WorkPorts } from "@molis-ai/molis-work-service-agent-host/testing";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { compactionAnswer } from "./fixtures/compaction.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

/** The model reports on a step of the board its opening names. */
const report = (request: string, node: string, state: string, version: number) =>
  cogniaScriptedResponse({ name: "board-report", input: { board: /Conversation board: ([\w-]+)/u.exec(request)![1], node, state, note: "ok", version } });

/** The change of this kind the Host's notes in a request tell of. The SDK sends each note as one JSON line of its own. */
function noted(request: string, kind: string) {
  const texts: string[] = [], collect = (json: string) => { JSON.parse(json, (_key, value) => { if (typeof value === "string") texts.push(value); return value; }); };
  collect(request);
  for (const text of [...texts]) for (const line of text.split("\n")) if (line.startsWith('{"text":')) collect(line);
  return texts.flatMap(text => [...text.matchAll(/(HOST_[\w-]+)\n(.+)\nEND_\1/gu)].map(match => JSON.parse(match[2]!))).find(data => data.change?.kind === kind)?.change;
}

const ENDED = ["completed", "failed", "stopped", "cancelled"], plugin_id = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const plan = { source: { version_uuid: randomUUID() }, title: "Keep quotes", steps: [
  { id: "step-1", title: "Read the parser", acceptance: "Token kinds named" }, { id: "step-2", title: "Change the parser", acceptance: "Quotes kept" }, { id: "step-3", title: "Run the tests", acceptance: "All green" }] };

/** A Coding conversation whose model is `reply`: it is given the turn, the whole request and the board as it is now. */
async function conversation(t: TestContext, reply: (turn: number, request: string, board: AgentConversationBoardView) => Response | Promise<Response>) {
  const root = await mkdtemp(join(tmpdir(), "molis-board-changes-")), home = await mkdtemp(join(tmpdir(), "molis-board-changes-home-"));
  await writeFile(join(root, "note.txt"), "one\ntwo\n");
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  let turn = 0;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body), snapshot = compactionAnswer(body);
    return snapshot === undefined ? reply(++turn, init.body, await read()) : cogniaModelResponse(snapshot);
  });
  const permissions = testPermissionService(), reviewQueue = new AgentReviewQueue({ permissions });
  const adapter = await createPrologueNodeAdapter({ budgets: DEFAULT_ASSISTANT_BUDGETS, permissions, boardPermission: sameProjectBoards,
    app: { appId: randomUUID(), appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  t.after(() => adapter.close());
  const owner = { project_id: "board", plugin_id, install_id: "i", actor_id: "user" };
  const host = new AgentHost({ prompts: await registeredCodingPrompts(home, plugin_id), permissions });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Quotes" });
  const read = () => adapter.conversationBoard!.read(session);
  const start = async (task: string, extra: object = {}, manifest = codingAgentManifest) => (await host.start("prologue", { ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", task, ...extra },
    { manifest, prompts: codingPrompts, authorizedDirectories: [root] })).ref;
  return { adapter, session, reviewQueue, root, read, start,
    startPlan: () => start("Follow the plan.", { execution_plan: plan, text_materials: [{ material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) }] }),
    change: (change: AgentBoardChange) => adapter.collaboration!.revise(session.session_id, change, "user"),
    end: async (ref: AgentRunRef) => until(async () => { const view = await adapter.read(ref); return ENDED.includes(view.phase) ? view : undefined; }),
    /** Each line of the board as the person sees it: its words, where it stands, what it waits for (in words) and who holds it. */
    lines: async () => { const { tasks } = await read(); return tasks.map(task => [task.title, task.state, (task.after ?? []).map(id => tasks.find(one => one.id === id)?.title ?? id).join("+"), task.holder?.kind ?? "nobody"].join(" | ")); },
    idOf: async (title: string) => (await read()).tasks.find(task => task.title === title)!.id };
}

test("the person rewords, orders, takes on, takes off and adds the AI's own steps while it works, and its next model call reads of each", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  let heard = "";
  const place = await conversation(t, async (turn, request, board) => {
    const node = (title: string) => board.tasks.find(task => task.title === title)!.id;
    const done = (title: string) => report(request, node(title), "succeeded", board.version);
    switch (turn) {
      case 1: return cogniaScriptedResponse({ name: "board-plan", input: { nodes: [{ id: "look", title: "Look around" }, { id: "docs", title: "Write docs" }, { id: "ship", title: "Ship it", dependsOn: ["docs"] }, { id: "tidy", title: "Tidy up" }] } });
      case 2: return cogniaScriptedResponse({ name: "board-open", input: { node: "look" } });
      case 3: reached.resolve(); await go.promise; return done("Look around");
      case 4: heard = request; return cogniaScriptedResponse({ name: "board-open", input: { node: node("Write the README, in two parts: \"why\" & how") } });
      case 5: return done("Write the README, in two parts: \"why\" & how");
      case 6: return cogniaScriptedResponse({ name: "board-open", input: { node: node("Tell the team") } });
      case 7: return done("Tell the team");
      default: return cogniaModelResponse("Done.");
    }
  });
  const ref = await place.start("Get this out.");
  await reached.promise;
  const { tasks } = await place.read();
  assert.deepEqual(tasks.map(task => [task.id, task.changeable ?? false]), [["look", false], ["docs", true], ["ship", true], ["tidy", true]], "only what nobody has begun can be changed");

  // Other words: the new step stands exactly where the old one stood, and what waited for the old one waits for it.
  const words = "Write the README, in two parts: \"why\" & how";
  const reworded = await place.change({ kind: "rename", node: "docs", title: `  ${words}\n` });
  assert.deepEqual(await place.lines(), ["Look around | running |  | session", `${words} | queued |  | nobody`, `Ship it | queued | ${words} | nobody`, "Tidy up | queued |  | nobody"]);
  assert.equal(reworded.node, await place.idOf(words));
  assert.deepEqual((await place.read()).tasks.map(task => task.title_from), ["ai", "person", "ai", "ai"], "whose words each step is in");
  assert.equal(reworded.told, true);
  await place.change({ kind: "assign", node: "ship", to: "me" });
  await place.change({ kind: "remove", node: "tidy", reason: "not now" });
  await place.change({ kind: "add", title: "Tell the team" });
  // Last on the list, so it waits for what is last there; let it wait for nothing instead.
  assert.equal((await place.lines()).at(-1), "Tell the team | queued | Ship it | session");
  await place.change({ kind: "order", node: await place.idOf("Tell the team"), after: await place.idOf(words) });

  // A step under way stays as it is, and says so.
  for (const change of [{ kind: "rename", node: "look", title: "Look harder" }, { kind: "remove", node: "look" }, { kind: "order", node: "look", after: null }, { kind: "assign", node: "look", to: "me" }] as const)
    await assert.rejects(place.change(change), { code: "agent.board_step_started", text_key: "workbench.agent-host.error.step-running" }, change.kind);
  go.resolve();
  assert.equal((await place.end(ref)).phase, "completed");

  // The Host's own note, in its own words. A plugin's page makes the change and its own code can too, so the note says that it was changed and
  // not by whom; what was typed there is data in it, exactly as it was.
  assert.match(heard, /The task board of this conversation was changed from its page while you work/);
  assert.doesNotMatch(heard, /The person changed|\\"source\\":\\"person\\"/);
  assert.deepEqual(noted(heard, "rename"), { kind: "rename", node: "docs", title: `  ${words}\n` }, "the new words, untouched");
  for (const kind of ["assign", "remove", "add", "order"]) assert.ok(noted(heard, kind), kind);
  // It did what is now its to do, and left the rest: the step the person took on and the one taken off.
  assert.deepEqual((await place.lines()).map(line => line.split(" | ").slice(0, 2).join(" | ")).sort(), ["Look around | done", "Ship it | waiting", "Tell the team | done", "Tidy up | skipped", `${words} | done`].sort());
  // What the person holds they finish themselves; a finished step takes no more changes.
  await place.change({ kind: "resolve", node: "ship", state: "succeeded" });
  await assert.rejects(place.change({ kind: "rename", node: "ship", title: "Ship again" }), { code: "agent.board_step_started", text_key: "workbench.agent-host.error.step-ended" });
});

test("a round that works in no folder is told of a change like any other", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  t.after(() => go.resolve());
  let heard = "";
  const place = await conversation(t, async (turn, request) => {
    if (turn === 1) { reached.resolve(); await go.promise; return cogniaScriptedResponse({ name: "board-open", input: { id: "look", title: "Look around" } }); }
    if (turn === 2) heard = request;
    return cogniaModelResponse("Done.");
  });
  // One that hands nothing on: a helper works in a folder.
  const { subagents: _none, ...alone } = codingAgentManifest;
  const ref = await place.start("Get this out.", { directory: undefined }, { ...alone, roles: alone.roles.map(role => ({ ...role, host_tools: role.host_tools?.filter(tool => tool.startsWith("board-")) })) });
  await reached.promise;
  assert.equal((await place.change({ kind: "add", title: "Rename the button" })).told, true);
  go.resolve();
  await place.end(ref);
  assert.deepEqual(noted(heard, "add"), { kind: "add", title: "Rename the button" });
});

test("with nothing running the change waits on the board for the next round, which reads it there and does it", { timeout: 60_000 }, async t => {
  let opening = "";
  const place = await conversation(t, async (turn, request, board) => {
    if (turn === 1) return cogniaModelResponse("Hello.");
    if (turn === 2) { opening = request; return cogniaScriptedResponse({ name: "board-open", input: { node: board.tasks[0]!.id } }); }
    if (turn === 3) return report(request, board.tasks[0]!.id, "succeeded", board.version);
    return cogniaModelResponse("Done.");
  });
  await place.end(await place.start("Hi."));
  assert.deepEqual(await place.lines(), []);
  const added = await place.change({ kind: "add", title: "Rename the button" });
  assert.equal(added.told, false, "nobody is running to be told");
  await place.end(await place.start("Go on."));
  assert.match(opening, /Rename the button/);
  assert.deepEqual(await place.lines(), ["Rename the button | done |  | session"]);
  await assert.rejects(place.change({ kind: "add", title: "  \n" }), { code: "agent.plan_input_invalid" });
  await assert.rejects(place.change({ kind: "remove", node: "nowhere" }), { code: "agent.plan_step_unknown" });
});

test("a confirmed plan's steps are changed the same way, and the plan keeps counting what was put in and taken off", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const place = await conversation(t, async (turn, request, board) => {
    if (turn === 1) return cogniaScriptedResponse({ name: "board-open", input: { node: "plan-1.step-1" } });
    if (turn === 2) { reached.resolve(); await go.promise; }
    const open = board.tasks.find(task => task.state === "running"), next = board.tasks.find(task => task.state === "queued" && (task.after ?? []).every(id => ["done", "skipped"].includes(board.tasks.find(one => one.id === id)?.state ?? "done")));
    return open ? report(request, open.id, "succeeded", board.version)
      : next ? cogniaScriptedResponse({ name: "board-open", input: { node: next.id } }) : cogniaModelResponse("Done.");
  });
  const ref = await place.startPlan();
  await reached.promise;
  // The last step first: it leaves its place, and what comes after stays in order.
  await place.change({ kind: "order", node: "plan-1.step-2", after: "plan-1.step-3" });
  assert.deepEqual(await place.lines(), ["Read the parser | running |  | session", "Run the tests | queued | Read the parser | session", "Change the parser | queued | Run the tests | session"]);
  const reworded = await place.change({ kind: "rename", node: "plan-1.step-3", title: "Run the parser tests" });
  assert.equal(reworded.node, "plan-1.user-1", "the new step is the plan's");
  const added = await place.change({ kind: "add", title: "Write a changelog" });
  assert.equal(added.node, "plan-1.user-2");
  assert.deepEqual(await place.lines(), ["Read the parser | running |  | session", "Run the parser tests | queued | Read the parser | session", "Change the parser | queued | Run the parser tests | session", "Write a changelog | queued | Change the parser | session"]);
  const during = (await place.adapter.read(ref)).step_board!;
  assert.deepEqual(during.nodes.map(node => [node.id, node.title, node.scope_removed ?? false, node.inserted?.acceptance]), [
    ["step-1", "Read the parser", false, undefined], ["user-1", "Run the parser tests", false, "All green"], ["step-2", "Change the parser", false, undefined],
    ["user-2", "Write a changelog", false, undefined], ["step-3", "Run the tests", true, undefined]]);
  await assert.rejects(place.change({ kind: "order", node: "plan-1.step-2", after: "plan-1.step-2" }), { code: "agent.plan_step_refused", text_key: "workbench.agent-host.error.step-dependencies" });
  go.resolve();
  const done = await place.end(ref);
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.equal(done.step_board!.terminal, true, "the plan is finished with what the person put in it");
  // Its plan is over: a step added now is the conversation's, and opens no finished plan again.
  assert.match((await place.change({ kind: "add", title: "One more thing" })).node, /^user-/);
  assert.equal((await place.adapter.read(ref)).step_board!.terminal, true);
});

test("a command that failed and was run again only to be stopped still says what it came to, as its round does", async () => {
  const owner = { project_id: "p", plugin_id: "coding", install_id: "i", actor_id: "user" };
  type End = number | "stopped" | "running";
  const endOf = (end: End) => typeof end === "number" ? { command_end: end } : end === "stopped" ? { command_end: "cancelled" as const } : {};
  let reports: object[] = [];
  const read = (...ends: End[]) => {
    const kept = (id: string) => new TextEncoder().encode(JSON.stringify(id === "patch" ? { kind: "workspace-patch", path: "a.ts", baseExists: false, nextText: "1\n" }
      : { kind: "workspace-command-receipt", executable: "pnpm", argv: ["test"], receipt: { commandId: id, ...(typeof ends[Number(id)] === "number" ? { exitCode: ends[Number(id)] } : { cancelled: true }) } }));
    const activity = [{ call_id: "w", name: "write", activity_kind: "file-change", target: "a.ts", state: "completed" }, ...ends.map((end, id) => ({ call_id: `c${id}`, name: end === "running" ? "start-command" : "run-command", activity_kind: "command", target: "pnpm test", state: "completed", output: `started bg-${id}`, ...endOf(end) }))];
    const index = { owner, attempts: [{ run_id: "r", frozen: {} }] }, rounds: WorkPorts = { rounds: async () => index.attempts as never, read: async () => ({ ref: { session_id: "s", run_id: "r" }, phase: "completed", frozen: {}, activity, turns: [] }) as never, children: async () => [], stopped: async () => false, ends: async () => ({}), background: () => [] };
    return stepWorkReader({
      runtime: { effects: { get: () => ({ proposal: { reviewRef: { id: "patch" } } }) }, resources: { inspect: (ref: { id: string }) => ({ ref, byteLength: kept(ref.id).byteLength }), readChunk: async (ref: { id: string }) => ({ offset: 0, bytes: kept(ref.id), done: true }) },
        subagents: { list: () => [] }, background: { list: () => ends.flatMap((end, id) => end === "running" ? [{ id: `bg-${id}`, run: { id: "r" }, startedAtMs: 1 }] : []) } },
      index: { read: async () => index }, rounds, standings: createWorkStandings({ read: async () => structuredClone(index) as never, update: async () => {} }, rounds),
      boards: { read: async () => ({ nodes: [{ id: "fix", generation: 1, state: "succeeded", reports, attempts: [{ session: { id: "s" }, run: { id: "r" }, startedAtMs: 0, receipts: [{ kind: "file" }, ...ends.flatMap((end, id) => end === "running" ? [] : [{ kind: "command", commandId: String(id), receiptRef: { id: String(id) } }])] }] }] }) },
    } as unknown as Parameters<typeof stepWorkReader>[0])("s", "fix");
  }, work = async (...ends: End[]) => (await read(...ends)).commands;
  const test = { command: "pnpm test" };
  assert.deepEqual([await work(1, "stopped"), await work(1, 0), await work("stopped"), await work(1, "running")], [[{ ...test, end: 1, unpassed: true }], [{ ...test, end: 0 }], [{ ...test, end: "cancelled" }], [test]]);
  // What the Host writes to close a step for somebody is not what they said of it.
  const own = { note: "改好了。", madeIn: { run: "r" } }, hosts = { note: "This turn ended: completed", session: { id: "c" } };
  const said = async (...all: object[]) => { reports = all; return (await read()).said; };
  assert.deepEqual([await said(own, hosts), await said(hosts), await said()], ["改好了。", undefined, undefined]);
  // Taken up again in a later round, each file is read in the round that wrote it.
  const patches: Record<string, string> = { one: "first.ts", two: "second.ts", again: "first.ts" }, bytes = ({ id }: { id: string }) => new TextEncoder().encode(JSON.stringify({ kind: "workspace-patch", path: patches[id], baseExists: false, nextText: id }));
  const twice = async (...later: string[]) => (await stepWorkReader({ runtime: { effects: { get: (id: string) => ({ proposal: { reviewRef: { id } } }) }, resources: { inspect: (ref: { id: string }) => ({ ref, byteLength: bytes(ref).byteLength }), readChunk: async (ref: { id: string }) => ({ offset: 0, bytes: bytes(ref), done: true }) }, subagents: { list: () => [] }, background: { list: () => [] } },
    index: { read: async () => ({ owner, attempts: [] }) }, rounds: {}, standings: { left: async () => [] },
    boards: { read: async () => ({ nodes: [{ id: "fix", generation: 1, state: "succeeded", reports: [], attempts: [["one"], later].map((files, n) => ({ session: { id: "s" }, run: { id: `r${n}` }, startedAtMs: n, receipts: files.map(effectRef => ({ kind: "file", effectRef })) })) }] }) } } as unknown as Parameters<typeof stepWorkReader>[0])("s", "fix")).files.map(one => [one.path, one.run_id]);
  assert.deepEqual([await twice("two"), await twice("two", "again")], [[["first.ts", "r0"], ["second.ts", "r1"]], [["first.ts", "r1"], ["second.ts", "r1"]]]);
});

test("a step that only ran the tests answers for what the steps before it changed, and is clear once a later one has put it right", { timeout: 60_000 }, async t => {
  const tests = ["test ! -f broken", "true"].map(line => ({ name: "run-command", input: { executable: "bash", argv: ["-c", line] } })), started = { name: "start-command", input: { executable: "bash", argv: ["-c", "exit 4"] } };
  const steps = [{ name: "board-plan", input: { nodes: ["change", "check", "mend"].map(id => ({ id, title: id })) } },
    { name: "board-open", input: { node: "change" } }, { name: "write", input: { path: "broken", text: "1\n" } }, "change",
    { name: "board-open", input: { node: "check" } }, tests[0]!, started, "wait", "check",
    { name: "board-open", input: { node: "mend" } }, { name: "run-command", input: { executable: "rm", argv: ["broken"] } }, tests[0]!, "mend"] as const;
  const halfway = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const place = await conversation(t, async (turn, request, board) => {
    const step = steps[turn - 1];
    if (turn === 10) { halfway.resolve(); await go.promise; }
    return step === undefined ? cogniaModelResponse("Done.") : step === "wait" ? cogniaScriptedResponse({ name: "await-commands", input: { handles: [/started (\S+) in the background/u.exec(request)![1]!] } })
      : typeof step === "string" ? report(request, step, "succeeded", board.version) : cogniaScriptedResponse(step);
  });
  const ref = await place.start("Change it, check it and mend it."), stepOf = async (id: string) => (await place.adapter.conversationBoard!.step(place.session, id)).commands.map(({ command, end, unpassed }) => [command, end, unpassed ?? false]);
  const allow = async () => { for (const review of place.reviewQueue.list("board").filter(one => place.reviewQueue.receipt(one.review_id)?.status === "pending"))
    await place.reviewQueue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }); };
  let half = false; void halfway.promise.then(() => { half = true; });
  await until(async () => { await allow(); return half || undefined; });
  assert.deepEqual(await stepOf("check"), [["bash -c 'test ! -f broken'", 1, true], ["bash -c 'exit 4'", 4, true]], "what it left in the background is among what it ran");
  go.resolve();
  await until(async () => { await allow(); return ENDED.includes((await place.adapter.read(ref)).phase) || undefined; });
  assert.deepEqual(await stepOf("check"), [["bash -c 'test ! -f broken'", 1, false], ["bash -c 'exit 4'", 4, true]], "the last run of that one passed");
  assert.deepEqual(await stepOf("mend"), [["rm broken", 0, false], ["bash -c 'test ! -f broken'", 0, false]]);
});

test("opening a step shows the files it changed with their lines and the commands it ran with how each ended", { timeout: 60_000 }, async t => {
  const place = await conversation(t, async (turn, request, board) => {
    switch (turn) {
      case 1: return cogniaScriptedResponse({ name: "board-plan", input: { nodes: [{ id: "fix", title: "Fix the note" }, { id: "later", title: "Later" }] } });
      case 2: return cogniaScriptedResponse({ name: "board-open", input: { node: "fix" } });
      case 3: return cogniaScriptedResponse({ name: "read", input: { path: "note.txt" } });
      case 4: return cogniaScriptedResponse({ name: "write", input: { path: "note.txt", text: "one\n2\nthree\n" } });
      case 5: return cogniaScriptedResponse({ name: "write", input: { path: "note.txt", text: "one\n2\n3\n" } });
      case 6: return cogniaScriptedResponse({ name: "run-command", input: { executable: "node", argv: ["-e", "process.exit(3)"] } });
      case 7: return cogniaScriptedResponse({ name: "run-command", input: { executable: "node", argv: ["-e", "0"] } });
      case 8: return report(request, "fix", "succeeded", board.version);
      case 9: return cogniaScriptedResponse({ name: "board-open", input: { node: "later" } });
      case 10: return report(request, "later", "blocked", board.version);
      default: return cogniaModelResponse("Done.");
    }
  });
  const ref = await place.start("Fix the note.");
  await until(async () => {
    for (const review of place.reviewQueue.list("board").filter(one => place.reviewQueue.receipt(one.review_id)?.status === "pending"))
      await place.reviewQueue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
    return ENDED.includes((await place.adapter.read(ref)).phase) || undefined;
  });
  const { said, generation, ...fixed } = await place.adapter.conversationBoard!.step(place.session, "fix");
  assert.deepEqual(fixed, { ended: "succeeded", run_id: ref.run_id, files: [{ path: "note.txt", added_lines: 2, removed_lines: 1, run_id: ref.run_id }],
    commands: [{ command: "node -e 'process.exit(3)'", end: 3, unpassed: true }, { command: "node -e 0", end: 0 }] }, "two writes of one file are one change; a command says how it ended, and which one is left");
  assert.ok(said, "what it reported stands beside that");
  assert.ok(Number.isSafeInteger(generation) && generation > 0, "which handling of the step this is, which a verdict is kept by");
  const later = await place.adapter.conversationBoard!.step(place.session, "later");
  assert.deepEqual([later.ended, later.files, later.commands], [undefined, [], []]);
  await assert.rejects(place.adapter.conversationBoard!.step(place.session, "nowhere"), { code: "agent.plan_step_unknown" });
});
