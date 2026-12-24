import { hostNotes } from "./fixtures/host-notes.ts";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { readyWithin } from "./fixtures/continuation-ready.js";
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
type Block = { type?: string; text?: string; content?: string | Block[] };
const lastResult = (body: { messages: Array<{ content?: string | Block[] }> }) => {
  const last = body.messages.at(-1)?.content, block = Array.isArray(last) ? last.find(one => one.type === "tool_result") : undefined;
  return typeof block?.content === "string" ? block.content : (block?.content ?? []).map(one => one.text ?? "").join("");
};
const opening = (message: any) => typeof message.content === "string" ? message.content : (message.content ?? []).map((block: any) => block.text ?? block.content ?? "").join("");
// The user's B (specs/prologue-adoption §4.6.10): a round's plan is on the project's board, in its session's block,
// its steps named with the plan's prefix.
const placeIn = (system: string) => ({ board: system.match(/Confirmed plan on conversation board (\S+):/)![1]!, prefix: system.match(/cells (plan-\d+)\./)![1]! });
const versionIn = (messages: string) => Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1);
const until = async (what: string, check: () => Promise<boolean> | boolean, ms = 20_000) => {
  for (const deadline = Date.now() + ms; !(await check());) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
};

const plan = { source: { version_uuid: "80a5d96e-9e54-5628-b352-96209ebc51eb" }, title: "两步", steps: [
  { id: "step-1", title: "改 a.ts", acceptance: "a 的测试通过" },
  { id: "step-2", title: "改 b.ts（属于 B 的范围）", acceptance: "b 的测试通过", depends_on: [] },
] };
const material = { material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) };

test("sessions hand work over, tell everyone whose work overlaps, and are stopped from waiting on each other in a circle", { timeout: 90_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-collab-handoff-")); await mkdir(join(root, "src"));
  await writeFile(join(root, "src/a.ts"), "export const a = 1;\n"); await writeFile(join(root, "src/b.ts"), "export const b = 1;\n");
  const ids: Record<string, string> = {}, seen: Record<string, string[]> = {}, toolsOf: Record<string, string[]> = {};
  let board = "", prefix = "", project = "", bBoard = "", aVersion = 0, releaseHolders!: () => void; const holders = new Promise<void>(resolve => { releaseHolders = resolve; });
  let releaseK!: () => void; const holdK = new Promise<void>(resolve => { releaseK = resolve; });
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = bodyOf(init), messages = JSON.stringify(body.messages), system = JSON.stringify(body.system);
    const who = body.messages.filter((message: any) => message.role === "user").map(opening).reverse().map((text: string) => text.match(/^(A|B|C|D|E|F|G|H|I|J|K)_TASK/)?.[1]).find(Boolean);
    if (!who) return response("其他。");
    const turns = (seen[who] ??= []); turns.push(messages); const turn = turns.length;
    toolsOf[who] ??= (body.tools ?? []).map((tool: { name: string }) => tool.name);
    // A letter between sessions travels between steps (SDK): a round that sends takes up a step first.
    const takeUp = (id: string) => response("", { name: "board-open", input: { id, title: id, onFailure: "block-for-human" } });
    if (who === "A") {
      // A works a two-step plan; the second step is B's area, so A adds it as a cell on B's conversation board for B
      // (rc.4: a handoff letter moves steps only on the board a run is bound to; work for another conversation goes onto
      // that conversation's board with board-plan, and the step A holds is recorded as where it came from).
      if (turn === 1) {
        ({ board, prefix } = placeIn(system));
        project = (messages + system).match(/Project board: (\S+) \(read only\)/)![1]!;
        return response("", { name: "board-read", input: { board } });
      }
      // A takes step-1 up; it holds it while it adds B's cell, and only talks from then on, so its round stops with it unfinished.
      if (turn === 2) return response("", { name: "board-open", input: { node: `${prefix}.step-1` } });
      // B's conversation has unfinished work, so it has a cell on the project's board; that cell's id is B's board.
      if (turn === 3) { aVersion = versionIn(messages); return response("", { name: "board-read", input: { board: project } }); }
      if (turn === 4) {
        bBoard = lastResult(body).match(/^(\S+) \[[a-z-]+\] — B — /m)![1]!;
        return response("", { name: "board-plan", input: { board: bBoard, nodes: [{ id: "from-a", title: "改 b.ts（A 交来）", dependsOn: [], onFailure: "block-for-human", session: ids.B }] } });
      }
      if (turn === 5) return response("", { name: "board-report", input: { board, node: `${prefix}.step-1`, note: "开始改 a.ts", version: aVersion } });
      if (turn === 6) return response("", { name: "session-send", input: { to: ids.B, kind: "notice", body: "改 b.ts 放到你的任务板上了：把 b 改成 2 并跑测试。a.ts 的导出没变。", idempotencyKey: "a-notice" } });
      return response("改 b.ts 交给了 B，我这边只做 step-1。");
    }
    if (who === "B") {
      // B's first round leaves work of its own waiting, so B's conversation shows on the project's board.
      if (turn === 1) return takeUp("b-own");
      if (turn === 2) return response("", boardReport(messages, "b-own", "blocked", "等本人说接着做"));
      if (turn === 3) return response("先停在这里。");
      // B's next round finds A's cell on its own board, takes it up and finishes it.
      const mine = (messages + system).match(/Conversation board: (\S+)\. Project board:/)![1]!;
      if (turn === 4) return response("", { name: "board-read", input: { board: mine } });
      // A held step is the run's: this round holds nothing yet, so it takes A's cell up and finishes it.
      if (turn === 5) return response("", { name: "board-open", input: { node: "from-a" } });
      if (turn === 6) return response("", { name: "board-report", input: { board: mine, node: "from-a", state: "succeeded", note: "b 的测试通过", version: versionIn(messages) } });
      return response("A 交来的那一格做完了。");
    }
    // C and D hold work naming src/a.ts until E has sent its notice; F works elsewhere.
    if (who === "C" || who === "D" || who === "F") { if (turn === 1) { await holders; return response("做完了。"); } return response("收到。"); }
    if (who === "E") {
      if (turn === 1) return takeUp("rename");
      if (turn === 2) return response("", { name: "session-send", input: { to: "overlapping", kind: "notice", body: "src/a.ts 的导出改名了：a → alpha", idempotencyKey: "e-broadcast" } });
      if (turn === 3) return response("", boardReport(messages, "rename", "succeeded", "导出改名了"));
      return response("通知发了。");
    }
    if (who === "G") {
      // G waits on H's answer.
      if (turn === 1) return takeUp("ask-h");
      if (turn === 2) return response("", { name: "session-send", input: { to: ids.H, kind: "request", body: "你先告诉我 X", idempotencyKey: "g-ask", wait: true } });
      return response("等 H。");
    }
    if (who === "J") {
      // J asks K, which is still working, and waits for the answer.
      if (turn === 1) return takeUp("ask-k");
      if (turn === 2) return response("", { name: "session-send", input: { to: ids.K, kind: "request", body: "你那边的常量叫什么？", idempotencyKey: "j-ask", wait: true } });
      return response("等 K。");
    }
    // K is held in its round until J has asked, then its model call fails outright.
    if (who === "K") { await holdK; return new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "fixture failure" } }), { status: 500, headers: { "content-type": "application/json" } }); }
    if (who === "I") {
      // I has no plan of its own: a handover names steps of the graph it holds (SDK P2g), so naming another board, or no
      // step at all, sends nothing; it asks B to do it instead.
      if (turn === 1) return takeUp("pb2");
      if (turn === 2) return response("", { name: "session-send", input: { to: ids.B, kind: "handoff", body: "把 b.ts 加 pb2 交给你", idempotencyKey: "i-handoff-1", board: "第 1 号项目任务图", steps: ["在 b.ts 加 pb2"] } });
      if (turn === 3) return response("", { name: "session-send", input: { to: ids.B, kind: "handoff", body: "把 b.ts 加 pb2 交给你；我这边没有动 b.ts。", idempotencyKey: "i-handoff-2" } });
      if (turn === 4) return response("", { name: "session-send", input: { to: ids.B, kind: "request", body: "请在 b.ts 加 pb2；我这边没有动 b.ts。", idempotencyKey: "i-ask" } });
      if (turn === 5) return response("", boardReport(messages, "pb2", "blocked", "等 B 做"));
      return response("请 B 做了。");
    }
    // H, asked by G, would wait on G's answer in turn: a circle.
    if (turn === 1) return takeUp("ask-g");
    if (turn === 2) return response("", { name: "session-send", input: { to: ids.G, kind: "request", body: "你先告诉我 Y", idempotencyKey: "h-ask", wait: true } });
    if (turn === 3) return response("", boardReport(messages, "ask-g", "blocked", "等 G"));
    return response("H 结束。");
  });
  const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "f80e3a80-38e5-4aaf-b300-bd46969a91e5", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const home = await mkdtemp(join(tmpdir(), "session-prompts-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const prompts = await registeredCodingPrompts(home, owner.plugin_id);
  const priority = () => prompts.uses("system:agent-host/session-priority");
  const host = new AgentHost({ prompts, reviews: queue }); host.register(adapter);
  const run = async (title: string, input: Record<string, unknown>) => {
    const session = await adapter.createSession({ ...owner, title });
    ids[title] = session.session_id;
    return { session, start: () => host.start("prologue", { ...owner, session, directory, role_id: "builder", session_title: title, ...input } as never, authority) };
  };
  const ended = async (ref: { session_id: string; run_id: string }) => {
    for (const deadline = Date.now() + 30_000; ;) {
      const view = await adapter.read(ref);
      if (["completed", "failed", "cancelled"].includes(view.phase)) return view;
      if (view.phase === "stopped" || Date.now() > deadline) throw new Error(`unexpected round state ${view.phase} ${view.stop_reason ?? ""}`);
      for (const review of queue.list("b", "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  try {
    // Handover: B's conversation has unfinished work; A adds a cell for B on B's board and tells B.
    const a = await run("A", { task: "A_TASK 按计划执行", execution_plan: plan, text_materials: [material] });
    const b = await run("B", { task: "B_TASK 做你名下的事" });
    const bFirst = (await b.start()).ref;
    await ended(bFirst);
    const aRound = await a.start();
    assert.equal((await ended(aRound.ref)).stop_category, "no-progress", "it said it was done with step-1 still under way");
    assert.match(seen.A![4]!, /board \S+ at version \d+\\nnodes ready to start: from-a/, "A's cell is on B's board, ready");
    // Handing B a cell starts nothing in B (the user's 12-01 decision: B takes it up in its next round): a wait's
    // continuation goes only to the session that armed it, so B's board waits, untouched, for a round the person starts
    // (checked once that round has ended: B's runs are its first and that one, nothing between).
    assert.notEqual(bBoard, board, "B's board is not A's");
    assert.match(seen.A![6]!, /envelope \S+ is queued/, "A's letter finds B");
    const mail = await adapter.messages!.read("b", b.session.session_id);
    assert.deepEqual(mail.map(message => [message.kind, message.from_title, message.state]), [["notice", "A", "queued"]]);
    // B's next round reads its own board: the cell A added is B's, ready; B takes it up and finishes it.
    const bNext = (await b.start()).ref;
    await ended(bNext);
    assert.deepEqual((await adapter.readSession(b.session)).runs.map(one => one.run_id), [bFirst.run_id, bNext.run_id],
      "no round of B ran between A's hand-off and the person's next start in B");
    assert.match(seen.B![4]!, /from-a \[ready\] — 改 b\.ts（A 交来） — owner you \(this session\)/);
    const deliveredLetter = hostNotes(seen.B![3]!).flatMap(note => note.incoming ?? []).find(item => item.from === "A");
    assert.equal(deliveredLetter?.kind, "notice", "A's letter reaches B at the start of its round");
    assert.equal(deliveredLetter.session, ids.A);
    assert.match(seen.B![5]!, /you hold from-a/);
    assert.match(seen.B![6]!, /board at version \d+; from-a is succeeded/);
    assert.deepEqual((await adapter.messages!.read("b", b.session.session_id)).map(message => [message.kind, message.state]), [["notice", "delivered"]], "B's round was handed the notice");
    // Broadcast: E's notice goes to the sessions whose work names the same file (C, D), not to F.
    const c = await run("C", { task: "C_TASK 改 src/a.ts 的调用" }), d = await run("D", { task: "D_TASK 给 src/a.ts 补测试" }), f = await run("F", { task: "F_TASK 改 src/z.ts" });
    const e = await run("E", { task: "E_TASK 改 src/a.ts 的导出名" });
    const held = [await c.start(), await d.start(), await f.start()];
    await until("C, D and F are under way", () => ["C", "D", "F"].every(one => (seen[one]?.length ?? 0) >= 1));
    await ended((await e.start()).ref);
    assert.equal((seen.E![2]!.match(/envelope \S+ to \S+ is \w+/g) ?? []).length, 2, "one envelope to each overlapping session");
    const told = (await adapter.messages!.read("b", e.session.session_id)).map(message => message.to_title).sort();
    assert.deepEqual(told, ["C", "D"]);
    // Priority: the person marks C; D (still working on the same file) is asked to make way — F is not, E has ended.
    const prioritized = await adapter.messages!.prioritize!("b", c.session.session_id, "user");
    assert.deepEqual([prioritized.notified, prioritized.paths], [[d.session.session_id], ["src/a.ts"]]);
    assert.equal(priority().length, 0, "a queued notification does not count before the next send");
    releaseHolders();
    for (const round of held) assert.equal((await ended(round.ref)).phase, "completed");
    assert.equal(priority().length, 1, "only the affected session received the priority change");
    // D's round under way heard it from the Host in the person's name (not a letter between sessions); F did not.
    const notice = hostNotes(seen.D!.at(-1)!).find(note => note.source === "session-priority");
    assert.equal(notice?.title, "C");
    assert.deepEqual(notice?.paths, ["src/a.ts"]);
    assert.doesNotMatch(seen.F!.at(-1)!, /session-priority/);
    // A round without a plan keeps the board tools: steps handed to it while it runs can still be reported on.
    assert.ok(["board-read", "board-report"].every(tool => toolsOf.F!.includes(tool)), "F has no plan and holds no steps, and still has the board tools");
    // A circle: G waits on H; H asking G and waiting would never end — it is sent, but H is not parked.
    const g = await run("G", { task: "G_TASK 问 H" }), h = await run("H", { task: "H_TASK 问 G" });
    await ended((await g.start()).ref);
    assert.equal((await adapter.collaboration!.read("b", g.session.session_id))[0]!.wait?.state, "waiting");
    await ended((await h.start()).ref);
    assert.match(seen.H![2]!, /it was sent, but you cannot wait for its answer: .*would wait in a circle/);
    assert.deepEqual(await adapter.collaboration!.read("b", h.session.session_id), [{ session_id: h.session.session_id }]);
    // A delegation between the people of two sessions goes by the same letters, for people: each step on its history
    // with who and why; a path in the person's own task is theirs to write; a session of another project is out of reach.
    const asked = await adapter.messages!.sendForPeople!("b", { from_session: g.session.session_id, to_session: h.session.session_id, kind: "request",
      body: JSON.stringify({ title: "补测试", task: `给 ${root}/src/a.ts 补测试` }), attachments: [{ kind: "artifact", id: "4b4d4d22-6f60-5c2e-80da-dcac96bb19c6" }], hops: 0 }, "user");
    assert.deepEqual([asked.audience, asked.state, asked.hops, asked.attachments], ["people", "queued", 1, [{ kind: "artifact", id: "4b4d4d22-6f60-5c2e-80da-dcac96bb19c6" }]]);
    await adapter.messages!.act!("b", asked.message_id, "deliver", {}, "user");
    await adapter.messages!.act!("b", asked.message_id, "accept", { note: "发送第一轮即视为接受" }, "user");
    const taken = await adapter.messages!.act!("b", asked.message_id, "record", { event: "started" }, "user");
    assert.deepEqual(taken.history!.map(entry => [entry.event, entry.state, entry.by, entry.note ?? null]),
      [["sent", "queued", "user", null], ["delivered", "delivered", "user", null], ["accepted", "accepted", "user", "发送第一轮即视为接受"], ["started", "accepted", "user", null]]);
    await assert.rejects(adapter.messages!.sendForPeople!("another", { from_session: g.session.session_id, to_session: h.session.session_id, kind: "request", body: "x" }, "user"), { code: "agent.message_refused", text_key: "workbench.prologue.error.message-project" });
    // No handover without steps: another board, or no step, sends nothing and says how; a request asks for the work.
    const i = await run("I", { task: "I_TASK 把 b.ts 的一部分交给 B" });
    await ended((await i.start()).ref);
    assert.match(seen.I![2]!, /Steps are handed over on the board this run is bound to \(\S+\)\. Nothing was sent/);
    assert.match(seen.I![3]!, /A handoff names, in steps, the unfinished steps of yours it hands over; work that is not a step on the task graph is not handed over\. Nothing was sent/);
    assert.match(seen.I![4]!, /envelope \S+ is queued/);
    assert.deepEqual((await adapter.messages!.read("b", i.session.session_id)).map(message => [message.kind, message.to_title]), [["request", "B"]]);
    // The session asked fails its round without answering: the one waiting on it wakes, told so, and the letter says why.
    const k = await run("K", { task: "K_TASK 做自己的事" }), j = await run("J", { task: "J_TASK 问 K" });
    const kRound = await k.start();
    await until("K is under way", () => (seen.K?.length ?? 0) >= 1);
    await ended((await j.start()).ref);
    assert.equal((await adapter.collaboration!.read("b", j.session.session_id))[0]!.wait?.state, "waiting");
    releaseK();
    assert.equal((await ended(kRound.ref)).phase, "failed");
    // A wait on an answer goes on when it fails too (the SDK's park): J's next round may go on, and is told it failed.
    const woke = (await readyWithin(adapter.collaboration!, "b", 10_000)).filter(view => view.session_id === j.session.session_id);
    assert.deepEqual(woke.map(view => [view.wait?.conditions.map(one => [one.kind, one.last.status, one.last.note]), view.wait?.state, view.continuation?.state]),
      [[[["envelope", "failed", "cancelled"]], "failed", "eligible"]]);
    const letter = (await adapter.messages!.read("b", j.session.session_id))[0]!;
    assert.deepEqual([letter.state, letter.history!.at(-1)!.event, letter.history!.at(-1)!.note], ["cancelled", "failed", "mail.recipient_failed"]);
    // A claim left quiet: A's round is over and step-1 has not moved for three hours — it reads as expired, nothing is
    // taken back.
    const realNow = Date.now(), later = realNow + 3 * 60 * 60 * 1000;
    t.mock.method(Date, "now", () => later);
    const stale = (await adapter.read(aRound.ref)).step_board!.nodes.find(step => step.id === "step-1")!;
    assert.deepEqual([stale.state, stale.owner?.kind, stale.owner?.expired], ["running", "session", true]);
    assert.match(stale.owner!.label, /claim expired, no activity for 3 hours/);
  } finally { releaseHolders(); releaseK(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});
