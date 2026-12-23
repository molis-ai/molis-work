import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, reviewText } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { readyWithin } from "./fixtures/continuation-ready.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

// Only agent-host depends on the SDK; the test reads the Host's records through it to see what no board shows.
const { createNodeHost } = await import(createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url)).resolve("@prologue/sdk/node"));

const response = (text: string, tool?: { name: string; input: unknown }) => {
  const events: string[] = [], emit = (type: string, value: any) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + Math.random(), name: tool.name, input: tool.input } });
  else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } }); }
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};
const bodyOf = (init: RequestInit) => JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
const opening = (message: any) => typeof message.content === "string" ? message.content : (message.content ?? []).map((block: any) => block.text ?? block.content ?? "").join("");

test("conversations in one project see each other on the project board: overlaps before a round starts and on its write, and a round can wait for another", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-project-work-")); await mkdir(join(root, "src")); await writeFile(join(root, "src/label.ts"), "export const label = 1;\n");
  let releaseA!: () => void; const holdA = new Promise<void>(resolve => { releaseA = resolve; });
  let bOpening = "", bRead = "", turnsB = 0;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = bodyOf(init), first = opening(body.messages.find((message: any) => message.role === "user")), messages = JSON.stringify(body.messages);
    if (first.startsWith("A_TASK")) { await holdA; return response("A 做完了。"); }
    if (first.startsWith("B_TASK")) {
      turnsB++;
      if (turnsB === 1) { bOpening = messages; return response("", { name: "board-read", input: { board: messages.match(/Project board: (\S+) \(read only\)/)![1] } }); }
      if (turnsB === 2) { bRead = messages; return response("", { name: "read", input: { path: "src/label.ts" } }); }
      if (turnsB === 3) return response("", { name: "write", input: { path: "src/label.ts", text: "export const label = 2;\n" } });
      return response("B 做完了。");
    }
    return response("其他。");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "06b0e933-6612-422f-8634-67800f8e9abb", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
    const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
    const sessionA = await adapter.createSession({ ...owner, title: "" });
    const sessionB = await adapter.createSession({ ...owner, title: "标签加前缀" });
    const title = "「格式」改标签结构";
    // A was created under a placeholder name; the person sees it by the name given with its round.
    const a = await host.start("prologue", { ...owner, session: sessionA, directory, role_id: "reader", task: "A_TASK 看看 " + Array.from({ length: 64 }, (_, i) => "src/part" + i + ".ts").join(" ") + " src/label.ts 该怎么改格式", session_title: title } as never, authority);
    const board = adapter.projectBoard!;
    for (const deadline = Date.now() + 10_000; !(await board.read("b")).items.some(item => item.state === "running");) {
      if (Date.now() > deadline) throw new Error("A never listed " + JSON.stringify((await board.read("b")).items)); await new Promise(resolve => setTimeout(resolve, 20));
    }
    // Before B starts: A is under way in the same directory and names the same file.
    const probe = await board.read("b", { session_id: sessionB.session_id, directory: root, text: "B_TASK 给 src/label.ts 加前缀" });
    assert.deepEqual(probe.overlaps.map(overlap => [overlap.conversation.session_id, overlap.conversation.title, overlap.conversation.state, overlap.paths]),
      [[sessionA.session_id, title, "running", ["src/label.ts"]]]);
    assert.equal((await board.read("b", { session_id: sessionB.session_id, directory: join(root, "elsewhere"), text: "src/label.ts" })).overlaps.length, 0, "another directory is not the same work");
    // The person has B wait for A, which is running a plain round: B's conversation waits on A's.
    const waiting = await board.queue("b", { session: sessionB, directory: root, task: "B_TASK 等一等", after: sessionA.session_id }, "user");
    assert.deepEqual([waiting.session_id, waiting.state, waiting.waits_for], [sessionB.session_id, "waiting-conversation", [sessionA.session_id]]);
    assert.ok(waiting.wait_id);
    // B is parked on A's cell of the project board in the SDK, by the App.
    const parked = (await adapter.collaboration!.read("b", sessionB.session_id))[0]!.wait!;
    assert.deepEqual([parked.by, parked.state, parked.wait_id, parked.conditions.map(one => [one.kind, one.label])],
      ["app", "waiting", waiting.wait_id, [["node", `Step "${title}"`]]]);
    // The person starts B anyway: it takes over its waiting cell and the wait is dropped.
    const b = await host.start("prologue", { ...owner, session: sessionB, directory, role_id: "builder", task: "B_TASK 给 src/label.ts 加前缀", queued_wait_id: waiting.wait_id } as never, authority);
    let reviewed = false;
    for (const deadline = Date.now() + 20_000; ;) {
      const view = await adapter.read(b.ref);
      if (["completed", "failed", "cancelled"].includes(view.phase)) break;
      if (Date.now() > deadline) throw new Error("B timed out " + view.phase);
      for (const review of queue.list("b", "pending")) {
        if (review.document.kind === "text-edit") {
          // The card names the other conversation working on the same file.
          assert.deepEqual(review.document.concurrent_text, [[reviewText("workbench.assistant-review.overlap-running", { title })]]);
          reviewed = true;
        }
        await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(reviewed, "B's write was reviewed");
    // B's round is told where its project's board is and reads A there; the board is not in its prompt.
    assert.ok(!bOpening.includes(title), "the project board is read, not put into the prompt");
    assert.doesNotMatch(bRead, /TOOL_(DENIED|HOOK)|只能读取或回报本轮确认计划/);
    assert.ok(bRead.includes(title));
    const itemB = (await board.read("b")).items.find(item => item.session_id === sessionB.session_id)!;
    assert.equal(itemB.state, "idle"); assert.equal(itemB.waits_for, undefined, "started anyway: the wait was dropped");
    assert.deepEqual(itemB.paths, ["src/label.ts"]);
    // Started anyway: the wait that would have started it is gone, so A ending starts nothing more.
    const dropped = (await adapter.collaboration!.read("b", sessionB.session_id))[0]!;
    assert.deepEqual([dropped.wait, dropped.continuation], [undefined, undefined], JSON.stringify(dropped));
    assert.deepEqual(await readyWithin(adapter.collaboration!, "b", 0), []);
    releaseA();
    for (const deadline = Date.now() + 10_000; (await board.read("b")).items.some(item => item.state !== "idle");) {
      if (Date.now() > deadline) throw new Error("A never ended " + JSON.stringify((await board.read("b")).items)); await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual((await board.read("b")).items.map(item => [item.title, item.state]).sort(), [[title, "idle"], ["标签加前缀", "idle"]].sort());
    assert.deepEqual(await readyWithin(adapter.collaboration!, "b", 0), [], "A ending starts nothing more");
    void (a.ref as AgentRunRef);
  } finally { releaseA(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("case A and case B: a round queued behind another conversation sees how that one ended (A: done, it may go on; B: deleted, it is held for the person at once)", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-project-queue-")); await mkdir(join(root, "src"));
  let releaseA!: () => void, releaseC!: () => void;
  const holdA = new Promise<void>(resolve => { releaseA = resolve; }), holdC = new Promise<void>(resolve => { releaseC = resolve; });
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const first = opening(bodyOf(init).messages.find((message: { role: string }) => message.role === "user"));
    if (first.startsWith("A_TASK")) { await holdA; return response("A 做完了。"); }
    if (first.startsWith("C_TASK")) { await holdC; return response("C 做完了。"); }
    return response("其他。");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "06b0e933-6612-422f-8634-67800f8e9abb", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
    const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
    const [sessionA, sessionB, sessionC, sessionD] = await Promise.all(["甲", "乙", "丙", "丁"].map(title => adapter.createSession({ ...owner, title })));
    await host.start("prologue", { ...owner, session: sessionA, directory, role_id: "reader", task: "A_TASK 看看 src/a.ts" } as never, authority);
    await host.start("prologue", { ...owner, session: sessionC, directory, role_id: "reader", task: "C_TASK 看看 src/c.ts" } as never, authority);
    const board = adapter.projectBoard!, collaboration = adapter.collaboration!;
    for (const deadline = Date.now() + 10_000; (await board.read("b")).items.filter(item => item.state === "running").length < 2;) {
      if (Date.now() > deadline) throw new Error("A and C never ran " + JSON.stringify((await board.read("b")).items)); await new Promise(resolve => setTimeout(resolve, 20));
    }
    const behindA = await board.queue("b", { session: sessionB, directory: root, task: "B_TASK 等甲办完", after: sessionA.session_id }, "user");
    const behindC = await board.queue("b", { session: sessionD, directory: root, task: "D_TASK 等丙办完", after: sessionC.session_id }, "user");
    assert.deepEqual([behindA.state, behindC.state], ["waiting-conversation", "waiting-conversation"]);
    const viewOf = async (session: string) => (await collaboration.read("b", session))[0]!;

    // The wait settles before the board advances the armed continuation. Observe both transitions.
    // Deleting C cancels its cell and holds D for the person instead of waiting out its week.
    await adapter.sessionLifecycle!.remove({ runtime_id: "prologue", session_id: sessionC.session_id });
    let held = await viewOf(sessionD.session_id);
    for (const deadline = Date.now() + 10_000; held.wait?.state === "waiting" || held.continuation?.state === "armed"; held = await viewOf(sessionD.session_id)) {
      if (Date.now() > deadline) throw new Error("D still waits on the deleted conversation " + JSON.stringify(held)); await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual([held.wait?.wait_id, held.wait?.state, held.wait?.conditions.map(one => [one.last.status, one.last.note])],
      [behindC.wait_id, "failed", [["failed", "cancelled"]]], JSON.stringify(held));
    assert.equal(held.continuation?.state, "blocked", "held for the person, not started");

    // A finishes while B waits on it: the project board keeps the cell B watches until B has seen it succeed.
    releaseA();
    let ready = await viewOf(sessionB.session_id);
    for (const deadline = Date.now() + 10_000; ready.wait?.state === "waiting" || ready.continuation?.state === "armed"; ready = await viewOf(sessionB.session_id)) {
      if (Date.now() > deadline) throw new Error("B never saw A finish " + JSON.stringify(ready)); await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual([ready.wait?.wait_id, ready.wait?.state, ready.wait?.conditions.map(one => one.last.status)], [behindA.wait_id, "satisfied", ["satisfied"]], JSON.stringify(ready));
    assert.ok(["eligible", "claimed", "started"].includes(ready.continuation?.state ?? ""), JSON.stringify(ready.continuation));
  } finally { releaseA(); releaseC(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

// Where the grant is withdrawn during B's start: as the round is handed to the runtime, after the Host's own checks; or at
// the check that settles its queue cell: the first one once every text the start stages is stored (read back from the Host,
// so a change in how many writes staging takes cannot move it). Or that same check after the person ended the conversation,
// its queue cell cancelled with its board, where settling only drops the queue from the conversation's scope. Or the check
// of that scope write itself, the settling's own check passed: the write is fenced like every other, so it is refused there.
const STAGED = ["agent-material", "agent-boards"];
for (const [when, revokeAt] of [["as it is handed to the runtime", "handing"], ["as its queue cell is settled, after its text materials are staged", "queue-cell"],
  ["as its queue cell is settled, after its conversation was ended", "ended-cell"],
  ["as the queue is dropped from its scope, after its conversation was ended and the settling's own check passed", "scope-write"]] as const)
test(`C-09: a queued round whose start is revoked ${when} leaves its queue as it was: the cell still waits and its wait is kept`, { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-project-queue-revoked-")); await mkdir(join(root, "src"));
  let releaseA!: () => void; const holdA = new Promise<void>(resolve => { releaseA = resolve; });
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const first = opening(bodyOf(init).messages.find((message: { role: string }) => message.role === "user"));
    if (first.startsWith("A_TASK")) { await holdA; return response("A 做完了。"); }
    return response("其他。");
  });
  let armed = false, revoked = false, handed = false, settling = false;
  // The Host's records, read beside the runtime: what the start has staged, and the conversation's scope.
  let records: ReturnType<typeof createNodeHost> | undefined;
  const storage = () => (records ??= createNodeHost({ storageRoot: join(root, "runtime") })).storage;
  const stagedLabels = async () => (await storage().list({ kind: "06b0e933-6612-422f-8634-67800f8e9abb~published-resource" })).records.filter((record: { tombstoned?: boolean }) => !record.tombstoned).map((record: { metadata: { label?: string } }) => record.metadata.label);
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "06b0e933-6612-422f-8634-67800f8e9abb", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
    const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root],
      async beforeStart() {
        if (handed && !revoked && revokeAt !== "handing") {
          const labels = await stagedLabels();
          // Host 5 commits the resource and its record together. The first check after staging is the
          // settlement check. For an ended cell the next one guards the scope write itself.
          if (STAGED.every(label => labels.includes(label))) {
            revoked = revokeAt !== "scope-write" || settling;
            settling = true;
          }
        }
        if (revoked) throw Object.assign(new Error("授权已撤回"), { code: "actions.revoked" });
      },
      assertBeforeStart() { if (revoked) throw Object.assign(new Error("授权已撤回"), { code: "actions.revoked" }); },
      handing() {
        handed = armed;
        if (armed && revokeAt === "handing") revoked = true;
      } };
    const [sessionA, sessionB] = await Promise.all(["甲", "乙"].map(title => adapter.createSession({ ...owner, title })));
    await host.start("prologue", { ...owner, session: sessionA, directory, role_id: "reader", task: "A_TASK 看看 src/a.ts" } as never, authority);
    const board = adapter.projectBoard!;
    for (const deadline = Date.now() + 10_000; !(await board.read("b")).items.some(item => item.state === "running");) {
      if (Date.now() > deadline) throw new Error("A never ran " + JSON.stringify((await board.read("b")).items)); await new Promise(resolve => setTimeout(resolve, 20));
    }
    const waiting = await board.queue("b", { session: sessionB, directory: root, task: "B_TASK 等甲办完", after: sessionA.session_id }, "user");
    const ended = revokeAt === "ended-cell" || revokeAt === "scope-write";
    if (ended) await adapter.sessionLifecycle!.end(sessionB);
    armed = true;
    await assert.rejects(host.start("prologue", { ...owner, session: sessionB, directory, role_id: "builder", task: "B_TASK 不等了", queued_wait_id: waiting.wait_id,
      text_materials: [{ material_id: "m1", title: "说明", text: "B 要读的材料" }] } as never, authority), /授权已撤回/);
    assert.ok(revoked, "the grant was withdrawn while B was starting, not before");
    if (ended) {
      // The cell is cancelled already, so nothing on the board shows the queue: the conversation's scope still holds it.
      const kind = `molis-conversation-scopes-${createHash("sha256").update("06b0e933-6612-422f-8634-67800f8e9abb").digest("hex").slice(0, 24)}`;
      const held = JSON.parse(new TextDecoder().decode(await storage().readSecure({ kind, id: "b" })));
      assert.equal(held[sessionB.session_id]?.queue?.wait_id, waiting.wait_id, JSON.stringify(held));
      return;
    }
    const itemB = (await board.read("b")).items.find(item => item.session_id === sessionB.session_id)!;
    assert.deepEqual([itemB.state, itemB.waits_for, itemB.wait_id], ["waiting-conversation", [sessionA.session_id], waiting.wait_id], "the queue cell was not given up");
    const kept = (await adapter.collaboration!.read("b", sessionB.session_id))[0]!;
    assert.deepEqual([kept.wait?.wait_id, kept.wait?.state], [waiting.wait_id, "waiting"], JSON.stringify(kept));
  } finally { releaseA(); await adapter.close(); await records?.closeStorage(); await rm(root, { recursive: true, force: true }); }
});

// A round that ends without its caller current (stopped by the person, or ended normally after its grant was withdrawn)
// writes nothing more to the project board. The closing point is C, a round that ends normally after A and takes the same
// path to the board: once C's cell is released, a write A's end had sent out would have landed before it.
for (const [ending, how] of [["stopped while another conversation waits on it", "stop"], ["ended normally after its caller's grant was withdrawn", "withdrawn"]] as const)
test(`C-09 S-18: a round ${ending} writes nothing more to the project board: its cell stays in hand and the wait on it is kept`, { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-project-queue-stopped-")); await mkdir(join(root, "src"));
  let releaseA!: () => void; const holdA = new Promise<void>(resolve => { releaseA = resolve; });
  let releaseC!: () => void; const holdC = new Promise<void>(resolve => { releaseC = resolve; });
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const first = opening(bodyOf(init).messages.find((message: { role: string }) => message.role === "user"));
    if (first.startsWith("A_TASK")) { await holdA; return response("A 做完了。"); }
    if (first.startsWith("C_TASK")) { await holdC; return response("C 做完了。"); }
    return response("其他。");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "06b0e933-6612-422f-8634-67800f8e9abb", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
    const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
    let withdrawn = false;
    const authorityA = { ...authority, assertBeforeDispatch() { if (withdrawn) throw Object.assign(new Error("授权已撤回"), { code: "actions.revoked" }); } };
    const [sessionA, sessionB, sessionC] = await Promise.all(["甲", "乙", "丙"].map(title => adapter.createSession({ ...owner, title })));
    const runA = await host.start("prologue", { ...owner, session: sessionA, directory, role_id: "reader", task: "A_TASK 看看 src/a.ts" } as never, authorityA);
    await host.start("prologue", { ...owner, session: sessionC, directory, role_id: "reader", task: "C_TASK 看看 src/c.ts" } as never, authority);
    const board = adapter.projectBoard!;
    const stateOf = async (session: string) => (await board.read("b")).items.find(item => item.session_id === session)?.state;
    const until = async (what: string, done: () => Promise<boolean>) => {
      for (const deadline = Date.now() + 10_000; !(await done());) {
        if (Date.now() > deadline) throw new Error(what + " " + JSON.stringify((await board.read("b")).items)); await new Promise(resolve => setTimeout(resolve, 20));
      }
    };
    await until("A and C never ran", async () => await stateOf(sessionA.session_id) === "running" && await stateOf(sessionC.session_id) === "running");
    const waiting = await board.queue("b", { session: sessionB, directory: root, task: "B_TASK 等甲办完", after: sessionA.session_id }, "user");
    if (how === "stop") await adapter.control(runA.ref, { kind: "stop" });
    else { withdrawn = true; releaseA(); }
    await until("A never ended", async () => await stateOf(sessionA.session_id) !== "running");
    if (how === "withdrawn") assert.ok(["completed", "failed"].includes((await adapter.read(runA.ref)).phase), "A ended on its own, not stopped");
    releaseC();
    await until("C's cell was never released", async () => await stateOf(sessionC.session_id) === "idle");
    assert.deepEqual([await stateOf(sessionA.session_id), await stateOf(sessionB.session_id)], ["waiting-person", "waiting-conversation"]);
    const kept = (await adapter.collaboration!.read("b", sessionB.session_id))[0]!;
    assert.deepEqual([kept.wait?.wait_id, kept.wait?.state], [waiting.wait_id, "waiting"], JSON.stringify(kept));
  } finally { releaseA(); releaseC(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

// The person gives a queued round up while the wait's end is already starting it (or the page asks to start it): the queue entry on
// the Host decides. Whoever takes it first wins, and the other is told so; a round whose entry is gone never reaches a model or a tool.
test("C-09: a start whose queue entry was given up is refused before anything runs, also across a restart; one that took it first is not given up", { timeout: 90_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-project-queue-given-up-")); await mkdir(join(root, "src"));
  let releaseA!: () => void; const holdA = new Promise<void>(resolve => { releaseA = resolve; });
  const asked: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const messages = JSON.stringify(bodyOf(init).messages);
    asked.push(messages);
    if (messages.includes("A_TASK")) { await holdA; return response("A 做完了。"); }
    return response("做完了。");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const open = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "06b0e933-6612-422f-8634-67800f8e9abb", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  let adapter = await open(), host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
  try {
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
    const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
    const sessions: Record<string, Awaited<ReturnType<typeof adapter.createSession>>> = {};
    for (const name of ["A", "B", "C", "D", "E", "F", "G"]) sessions[name] = await adapter.createSession({ ...owner, title: name });
    const start = (name: string, queued_wait_id: string | undefined, more: object = {}) => host.start("prologue", { ...owner, session: sessions[name], directory, role_id: "reader", task: `${name}_TASK 看看 src/a.ts`,
      ...(queued_wait_id ? { queued_wait_id } : {}) } as never, { ...authority, ...more } as never);
    const wait = async (name: string) => (await adapter.projectBoard!.queue("b", { session: sessions[name]!, directory: root, task: `${name}_TASK 等甲办完`, after: sessions.A!.session_id }, "user")).wait_id!;
    const giveUp = (waitId: string) => adapter.projectBoard!.release("b", waitId, "user", "用户取消了等待");
    const ran = (name: string) => asked.some(messages => messages.includes(`${name}_TASK`));
    const nothingRan = async (name: string) => { assert.equal(ran(name), false, `${name} never reached the model`); assert.deepEqual((await adapter.readSession(sessions[name]!)).runs, [], `${name} has no round`); };
    const finished = async (ref: AgentRunRef) => {
      for (const deadline = Date.now() + 20_000; ;) {
        const { phase } = await adapter.read(ref);
        if (["completed", "failed", "cancelled", "stopped"].includes(phase)) return phase;
        if (Date.now() > deadline) throw new Error("the round never ended: " + phase); await new Promise(resolve => setTimeout(resolve, 20));
      }
    };
    await start("A", undefined);
    for (const deadline = Date.now() + 10_000; !(await adapter.projectBoard!.read("b")).items.some(item => item.state === "running");) {
      if (Date.now() > deadline) throw new Error("A never ran"); await new Promise(resolve => setTimeout(resolve, 20));
    }
    const waits: Record<string, string> = {};
    for (const name of ["B", "C", "D", "E", "F", "G"]) waits[name] = await wait(name);

    // Given up first: the start that was already on its way is refused, and says so.
    await giveUp(waits.B!);
    await assert.rejects(start("B", waits.B), { code: "agent.queue_given_up", text_key: "workbench.agent-host.error.wait-given-up" });
    await nothingRan("B");
    // Given up while the start is being prepared, after the Host accepted the call: the same.
    let given: Promise<void> | undefined;
    await assert.rejects(start("C", waits.C, { beforeStart: () => given ??= giveUp(waits.C!) }), { code: "agent.queue_given_up" });
    await nothingRan("C");
    // Another conversation's wait starts nothing here, and stays that conversation's.
    await assert.rejects(start("B", waits.D), { code: "agent.queue_given_up" });
    await nothingRan("B");

    // At the same moment: exactly one of the two has it.
    const [started, released] = await Promise.allSettled([start("D", waits.D), giveUp(waits.D!)]);
    assert.notEqual(started.status, released.status, JSON.stringify([started, released]));
    if (started.status === "fulfilled") assert.equal(await finished((started.value as { ref: AgentRunRef }).ref), "completed");
    else await nothingRan("D");

    // Started first ("start now", the wait not over): it runs, and giving the wait up is refused rather than reported as done.
    const e = await start("E", waits.E);
    await assert.rejects(giveUp(waits.E!), { code: "agent.session_unknown" });
    assert.equal(await finished(e.ref), "completed");
    assert.ok(ran("E"));

    // A restart in between forgets neither: the one given up stays refused, the one still waiting can be started.
    await giveUp(waits.F!);
    releaseA();
    await adapter.close();
    adapter = await open(); host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
    await assert.rejects(start("F", waits.F), { code: "agent.queue_given_up" });
    await nothingRan("F");
    assert.equal(await finished((await start("G", waits.G)).ref), "completed");
    assert.ok(ran("G"));
  } finally { releaseA(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("a queued round the runtime refuses before it runs may be started again for the same wait: its entry was taken, not given up", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-project-queue-again-")); await mkdir(join(root, "src"));
  let releaseA!: () => void; const holdA = new Promise<void>(resolve => { releaseA = resolve; });
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    if (JSON.stringify(bodyOf(init).messages).includes("A_TASK")) await holdA;
    return response("做完了。");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  let window: number | undefined;
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "06b0e933-6612-422f-8634-67800f8e9abb", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", ...(window ? { context_tokens: window } : {}) }), resolveCredential: () => "test-only" });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
    const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
    const [sessionA, sessionB] = await Promise.all(["甲", "乙"].map(title => adapter.createSession({ ...owner, title })));
    await host.start("prologue", { ...owner, session: sessionA, directory, role_id: "reader", task: "A_TASK 看看 src/a.ts" } as never, authority);
    const board = adapter.projectBoard!;
    for (const deadline = Date.now() + 10_000; !(await board.read("b")).items.some(item => item.state === "running");) {
      if (Date.now() > deadline) throw new Error("A never ran"); await new Promise(resolve => setTimeout(resolve, 20));
    }
    const { wait_id } = await board.queue("b", { session: sessionB, directory: root, task: "B_TASK 等甲办完", after: sessionA.session_id }, "user");
    const start = () => host.start("prologue", { ...owner, session: sessionB, directory, role_id: "reader", task: "B_TASK 看看 src/a.ts", queued_wait_id: wait_id } as never, authority);
    // The round is measured against its model's window after the entry is taken: too small a one is refused there, before a run exists.
    window = 64;
    await assert.rejects(start(), { code: "CONTEXT_BUDGET_EXCEEDED" });
    window = undefined;
    const again = await start();
    for (const deadline = Date.now() + 20_000; (await adapter.read(again.ref)).phase !== "completed";) {
      if (Date.now() > deadline) throw new Error("B never finished"); await new Promise(resolve => setTimeout(resolve, 20));
    }
    // Once a round ran for the wait, the wait starts no second one.
    await assert.rejects(start(), { code: "agent.queue_given_up" });
  } finally { releaseA(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});
