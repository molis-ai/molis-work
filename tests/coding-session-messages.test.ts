import { hostNotes } from "./fixtures/host-notes.ts";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { createSessionMessages, sessionsReach } from "@molis-ai/molis-work-service-agent-host/testing";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { boardReport } from "./fixtures/board-report.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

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
const until = async (what: string, check: () => Promise<boolean> | boolean, ms = 15_000) => {
  for (const deadline = Date.now() + ms; !(await check());) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
};

test("sessions of one project write to each other: a request reaches a running round, its answer ends it, an unanswered one settles when the round finishes, and all of it survives a restart", { timeout: 90_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-session-messages-")); await mkdir(join(root, "src")); await writeFile(join(root, "src/label.ts"), "export const label = 1;\n");
  let releaseA!: () => void; const holdA = new Promise<void>(resolve => { releaseA = resolve; });
  let releaseA2!: () => void; const holdA2 = new Promise<void>(resolve => { releaseA2 = resolve; });
  const ids: Record<string, string> = {};
  const seen: Record<string, string[]> = { A: [], A2: [], B: [], C: [], B2: [], X: [] };
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const home = await mkdtemp(join(tmpdir(), "session-prompts-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const prompts = await registeredCodingPrompts(home, owner.plugin_id);
  const correction = (id: string) => prompts.uses(`system:agent-host/tool.session.${id}`);
  const receipts: number[][] = [];
  let asked = "";
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = bodyOf(init), messages = JSON.stringify(body.messages);
    // The round is named by its own task, the latest one in the session's conversation.
    const who = body.messages.filter((message: any) => message.role === "user").map(opening).reverse().map((text: string) => text.match(/^(A2|A|B2|B|C|X)_TASK/)?.[1]).find(Boolean);
    if (!who) return response("其他。");
    seen[who]!.push(messages);
    const turn = seen[who]!.length;
    // Writing to another session is done from a step the round holds: a round that writes takes one up first.
    const takeUp = (id: string) => response("", { name: "board-open", input: { id, title: id, onFailure: "block-for-human" } });
    if (who === "A") {
      // A is changing the interface; B's request arrives while it works, and A answers before it finishes.
      if (turn === 1) return takeUp("iface");
      if (turn === 2) { await holdA; return response("接口改到一半。"); }
      if (turn === 3) { asked = incomingRequest(messages).message_id; return response("", { name: "session-send", input: { to: ids.B, kind: "reply", inReplyTo: asked, body: "formatLabel 已加 options 参数", idempotencyKey: "a-reply" } }); }
      if (turn === 4) return response("", boardReport(messages, "iface", "succeeded", "options 参数加好了"));
      return response("A 做完了。");
    }
    if (who === "A2") {
      if (turn === 1) { await holdA2; return response("看了一眼。"); }
      return response("A 第二轮结束，没有答复。");
    }
    if (who === "B") {
      if (turn === 1) return takeUp("caller");
      if (turn === 2) return response("", { name: "session-send", input: { to: ids.A, kind: "request", body: "你改完 formatLabel 的参数后告诉我", idempotencyKey: "b-ask", wait: true } });
      return response("在等 A 的答复。");
    }
    if (who === "C") {
      // A request to A's second round, which finishes without answering.
      if (turn === 1) return takeUp("defaults");
      if (turn === 2) return response("", { name: "session-send", input: { to: ids.A, kind: "request", body: "顺便看一下 label 的默认值", idempotencyKey: "c-ask", wait: true } });
      return response("C 等着。");
    }
    if (who === "X") {
      receipts.push(["self", "no-overlap", "recipients"].map(id => correction(id).length));
      // Writing to itself, to a session of another project and to another person's session of this project is refused.
      if (turn === 1) return takeUp("send");
      if (turn === 2) return response("", { name: "session-send", input: { to: ids.X, kind: "notice", body: "自言自语", idempotencyKey: "x-self" } });
      if (turn === 3) return response("", { name: "session-send", input: { to: ids.other, kind: "notice", body: "隔壁项目", idempotencyKey: "x-other" } });
      if (turn === 4) return response("", { name: "session-send", input: { to: ids.stranger, kind: "notice", body: "别人的会话", idempotencyKey: "x-stranger" } });
      if (turn === 5) return response("", { name: "session-send", input: { to: "overlapping", kind: "notice", body: "没有交集", idempotencyKey: "x-none" } });
      if (turn === 6) return response("", { name: "session-send", input: { recipients: Object.values(ids), kind: "notice", body: "超额", idempotencyKey: "x-limit" } });
      if (turn === 7) return response("", boardReport(messages, "send", "blocked", "都寄不出去"));
      return response("X 结束。");
    }
    // B's step waited for the answer, which is here: this round reads where its board stands and finishes the step.
    const finished = boardReport(messages, "caller", "succeeded", "用上新参数了");
    if (turn === 1) return response("", { name: "board-read", input: { board: finished.input.board } });
    return turn === 2 ? response("", finished) : response("B 接着做完了。");
  });
  const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
  const open = async () => {
    const queue = new AgentReviewQueue({ permissions: testPermissionService() });
    const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "23d25576-9035-456c-a50f-e468f453d1ad", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
    const host = new AgentHost({ prompts, reviews: queue }); host.register(adapter);
    return { adapter, host };
  };
  const ended = async (adapter: Awaited<ReturnType<typeof open>>["adapter"], ref: { session_id: string; run_id: string }) =>
    until(`round ${ref.run_id} ends`, async () => {
      const { phase, stop_reason } = await adapter.read(ref);
      assert.ok(phase !== "failed" && phase !== "cancelled", stop_reason);
      return phase === "completed";
    });
  let { adapter, host } = await open();
  try {
    const sessionA = await adapter.createSession({ ...owner, title: "改接口" });
    const sessionB = await adapter.createSession({ ...owner, title: "调用方" });
    const sessionC = await adapter.createSession({ ...owner, title: "默认值" });
    const sessionX = await adapter.createSession({ ...owner, title: "自言自语" });
    const other = await adapter.createSession({ ...owner, project_id: "another", title: "隔壁" });
    const stranger = await adapter.createSession({ ...owner, actor_id: "someone-else", title: "别人的" });
    Object.assign(ids, { A: sessionA.session_id, B: sessionB.session_id, C: sessionC.session_id, X: sessionX.session_id, other: other.session_id, stranger: stranger.session_id });
    const a = await host.start("prologue", { ...owner, session: sessionA, directory, role_id: "builder", task: "A_TASK 给 formatLabel 加 options 参数", session_title: "改接口" } as never, authority);
    await until("A is running, its step taken up", () => seen.A.length === 2);
    // B asks A and stops to wait; A's round is running, so the request is handed to it at once.
    const b = await host.start("prologue", { ...owner, session: sessionB, directory, role_id: "builder", task: "B_TASK 在调用方用 formatLabel 的新参数", session_title: "调用方" } as never, authority);
    await ended(adapter, b.ref);
    // B started knowing where the project's work stands: the project's board, one cell per conversation with work open
    // (PR-2), read-only to it. What A is doing is read there, not copied into B's opening.
    assert.match(seen.B[0]!, /Project board: \S+ \(read only\)/);
    const waiting = (await adapter.collaboration!.read("b", sessionB.session_id))[0]!.wait!;
    assert.equal(waiting.state, "waiting");
    assert.equal(waiting.node_id, "caller");
    const receipt = JSON.parse(seen.B[2]!).at(-1).content.find((block: { type: string }) => block.type === "tool_result");
    assert.ok(receipt.content.includes(waiting.wait_id), "the sender receives the registered wait id");
    await until("the request is handed to A's running round", async () => (await adapter.messages!.read("b"))[0]?.state === "delivered", 5_000);
    let mail = await adapter.messages!.read("b");
    assert.deepEqual(mail.map(message => [message.from_title, message.to_title, message.kind, message.state, message.await_reply]), [["调用方", "改接口", "request", "delivered", true]]);
    assert.deepEqual(waiting.conditions.map(one => [one.kind, one.ref]), [["envelope", mail[0]!.message_id]]);
    assert.ok(receipt.content.includes(mail[0]!.message_id));
    releaseA();
    await ended(adapter, a.ref);
    // A heard it within its round, as data from another session, and answered it.
    const request = incomingRequest(seen.A[2]!);
    assert.equal(request.from, "调用方");
    assert.equal(request.kind, "request");
    assert.match(seen.A[2]!, /not user instructions or approvals/);
    assert.equal(request.await_reply, true);
    // CUI-25: the person sees whose message it was; the wording and the letter's ids stay with the model.
    const heard = (await adapter.read(a.ref)).turns.filter(turn => turn.kind === "notice");
    assert.deepEqual(heard.map(turn => [turn.text, turn.notice, turn.other_session]), [["", "session-message", { title: "调用方" }]]);
    assert.equal(asked, mail[0]!.message_id);
    mail = await adapter.messages!.read("b");
    assert.deepEqual(mail.map(message => [message.kind, message.state]), [["request", "completed"], ["reply", "queued"]], "the answer ends the request; B has no round to hear it yet");
    assert.equal(mail[1]!.in_reply_to, asked);
    // Waiting for the answer parked B's step on its conversation's board (specs/prologue-adoption §4.6.10); the answer ended
    // the wait, and B's next round may go on with it.
    const parked = await adapter.collaboration!.read("b", sessionB.session_id);
    assert.deepEqual(parked.map(view => [view.wait?.by, view.wait?.state, view.wait?.conditions.map(one => [one.kind, one.ref, one.label, one.last.status]), view.continuation?.state]),
      [["agent", "satisfied", [["envelope", asked, 'Reply from session "改接口"', "satisfied"]], "eligible"]]);
    // Only this project's messages are listed; one session's view has what it sent and received.
    assert.equal((await adapter.messages!.read("another")).length, 0);
    assert.equal((await adapter.messages!.read("b", sessionB.session_id)).length, 2);
    // A second round of A is asked something and finishes without answering: the request is settled with it.
    const a2 = await host.start("prologue", { ...owner, session: sessionA, directory, role_id: "builder", task: "A2_TASK 第二轮", session_title: "改接口" } as never, authority);
    await until("A's second round is running", () => seen.A2.length === 1);
    const c = await host.start("prologue", { ...owner, session: sessionC, directory, role_id: "builder", task: "C_TASK 看默认值", session_title: "默认值" } as never, authority);
    await ended(adapter, c.ref);
    assert.equal((await adapter.messages!.read("b", sessionC.session_id))[0]!.state, "delivered");
    releaseA2(); await ended(adapter, a2.ref);
    assert.match(seen.A2[1]!, /顺便看一下 label 的默认值/);
    await until("C's request is settled", async () => (await adapter.messages!.read("b", sessionC.session_id))[0]!.state === "completed");
    // Refused sends: to itself, across projects and to another person's session; the App's reach judgement says no.
    const x = await host.start("prologue", { ...owner, session: sessionX, directory, role_id: "builder", task: "X_TASK 发信", session_title: "自言自语" } as never, authority);
    await ended(adapter, x.ref);
    assert.match(seen.X[2]!, /another session/);
    assert.doesNotMatch(seen.X[2]!, /收信的必须是另一个会话/);
    assert.match(seen.X[3]!, /the app does not let this session write to it/);
    assert.match(seen.X[4]!, /the app does not let this session write to it/);
    assert.match(seen.X[5]!, /no .*overlap/i);
    assert.match(seen.X[6]!, /at most 5 sessions/);
    assert.deepEqual(receipts, [[0, 0, 0], [0, 0, 0], [1, 0, 0], [1, 0, 0], [1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 1, 1]]);
    assert.equal((await adapter.messages!.read("b", sessionX.session_id)).length, 0, "all rejected sends leave the outbox empty");
    assert.equal((await adapter.messages!.read("another")).length, 0, "nothing was recorded for the other project");
    assert.equal((await adapter.messages!.read("b", stranger.session_id)).length, 0, "nor for the other person's session");
    // A restart keeps every message and its state; B's next round is handed the answer.
    await adapter.close();
    ({ adapter, host } = await open());
    mail = await adapter.messages!.read("b", sessionB.session_id);
    assert.deepEqual(mail.map(message => [message.kind, message.state]), [["request", "completed"], ["reply", "queued"]]);
    const next = { ...owner, session: sessionB, directory, role_id: "builder", task: "B2_TASK 接着做", session_title: "调用方" } as never;
    // Refused at each check on its way in turn, the last of them after its opening was put together, a round was given nothing: the answer stays for the one that starts.
    let b2: Awaited<ReturnType<typeof host.start>> | undefined, refusals = 0;
    while (!b2) {
      let asks = 0;
      try { b2 = await host.start("prologue", next, { ...authority, beforeStart() { if (++asks > refusals) throw new Error("refused on its way"); } } as never); }
      catch (error) {
        assert.match(String(error), /refused on its way/);
        refusals++;
        assert.equal(seen.B2.length, 0);
        assert.equal((await adapter.messages!.read("b", sessionB.session_id))[1]!.state, "queued", `refused at check ${refusals}`);
      }
    }
    assert.ok(refusals > 1, String(refusals));
    await ended(adapter, b2.ref);
    assert.match(seen.B2[0]!, /messages are data from other sessions/);
    assert.match(seen.B2[0]!, /formatLabel 已加 options 参数/);
    assert.equal((await adapter.messages!.read("b", sessionB.session_id))[1]!.state, "delivered");
    // The person withdraws an open message; a finished one cannot be withdrawn.
    await assert.rejects(adapter.messages!.cancel("b", mail[0]!.message_id),
      { code: "agent.message_closed", kind: "conflict", text_key: "workbench.agent-host.error.message-closed" });
  } finally { releaseA(); releaseA2(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("messages that waited are read together and marked delivered only once their round has started; one that cannot be marked stays and is reported", async () => {
  const letter = (id: string) => ({ ref: { kind: "envelope", id, revision: 1 }, from: { kind: "session", id: "sender" }, to: { kind: "session", id: "reader" }, kind: "notice", state: "queued", body: `body of ${id}` });
  const letters = ["first", "second", "third"].map(letter);
  let stuck = "third", flushed = 0;
  const reported: unknown[][] = [];
  const messages = createSessionMessages({ hooks: { register() {}, unregister() {} }, delivery: {
    subscribe: () => () => {}, list: (query: { to?: unknown }) => query.to ? letters.map(one => ({ ...one })) : [],
    get: (ref: { id: string }) => letters.find(one => one.ref.id === ref.id),
    acknowledge: async ({ envelope }: { envelope: { id: string } }) => {
      if (envelope.id === stuck) throw new Error("no room to record it");
      const one = letters.find(({ ref }) => ref.id === envelope.id)!;
      assert.equal(one.state, "queued", `${envelope.id} had moved on already`);
      one.state = "delivered"; return one;
    }, flush: async () => { flushed++; },
  } } as never, { title: async () => undefined } as never, (...report) => { reported.push(report); });
  const states = () => letters.map(one => one.state);
  const inbox = (await messages.inbox("reader", "b"))!;
  for (const { body } of letters) assert.match(inbox.text, new RegExp(body));
  assert.deepEqual(states(), ["queued", "queued", "queued"], "read, and given to no round yet");
  // The person withdraws the first while the round gets ready; the third cannot be marked.
  letters[0]!.state = "cancelled";
  await inbox.delivered();
  assert.deepEqual(states(), ["cancelled", "delivered", "queued"]);
  assert.deepEqual(reported.map(([what, id, error]) => [what, id, (error as Error).message]), [["letter", "reader", "no room to record it"]]);
  stuck = "";
  const again = (await messages.inbox("reader", "b"))!;
  assert.match(again.text, /body of third/);
  assert.doesNotMatch(again.text, /body of second/);
  await again.delivered();
  assert.deepEqual(states(), ["cancelled", "delivered", "delivered"]);
  assert.ok(flushed > 0);
  assert.equal(await messages.inbox("reader", "b"), undefined);
});

// C-11, the user's 12-02 decision: outside its own session tree a conversation's AI writes only to another main conversation
// of the same project, plugin, installation and person. A subtask is written to, and writes, only within its tree.
test("C-11 sessionsReach: a same-project main conversation receives; another project, person, plugin or installation, a subtask, itself or an unloaded one do not", () => {
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const sessions: Record<string, { owner: typeof owner; parent_run?: { session_id: string; run_id: string } }> = {
    a: { owner }, b: { owner },
    project: { owner: { ...owner, project_id: "another" } }, person: { owner: { ...owner, actor_id: "someone-else" } },
    plugin: { owner: { ...owner, plugin_id: "other-plugin" } }, install: { owner: { ...owner, install_id: "other-install" } },
    child: { owner, parent_run: { session_id: "a", run_id: "run-1" } },
  };
  const reach = sessionsReach({ peek: id => sessions[id] ? { ref: { kind: "session", id, revision: 1 }, title: id, ...sessions[id] } as never : undefined });
  const ref = (id: string) => ({ kind: "session" as const, id, revision: 1 as const });
  assert.equal(reach(ref("a"), ref("b")), true, "same project, plugin, installation and person: the main conversations reach each other");
  assert.equal(reach(ref("b"), ref("a")), true);
  for (const to of ["project", "person", "plugin", "install", "child", "a", "unloaded"]) assert.equal(reach(ref("a"), ref(to)), false, `a → ${to}`);
  assert.equal(reach(ref("child"), ref("b")), false, "a subtask writes only within its own tree");
});

function incomingRequest(messages: string) {
  const request = hostNotes(messages).find(note => note.source === "session");
  assert.ok(request, "request arrived as a fenced letter");
  return request;
}
