import { codingPiece } from "./coding-piece.js";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createUiRequest } from "@molis-ai/molis-work-ui-host";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

const receiptsFactory = codingPiece("input-receipts");

// specs/ai-input-receipts §3.3, §4.1, §4.2, §7 (stage 1d): what the Coding page shows for a supplement it sends to a round
// under way. The receipt under it is the shared one (tests/input-receipts-client.test.ts, RC-12, RC-15). The shipped script
// runs here against a small DOM port.
class Node {
  className = ""; textContent = ""; title = ""; type = ""; onclick: (() => unknown) | null = null;
  dataset: Record<string, string> = {}; classes = new Set<string>(); classList = { add: (name: string) => this.classes.add(name) };
  children: Array<Node | string> = [];
  append(...nodes: Array<Node | string>) { this.children.push(...nodes); }
  get text(): string { return this.textContent + this.children.map(child => typeof child === "string" ? child : child.text).join(""); }
  find(className: string): Node | undefined {
    for (const child of this.children) if (typeof child !== "string") { if (child.className.includes(className)) return child; const inner = child.find(className); if (inner) return inner; }
    return undefined;
  }
}

type Reply = { receipt: { input_id: string; replayed: boolean; delivered: "run" | "queued" } };
function receipts(reply: (body: Record<string, unknown>) => Promise<Reply>, ports: { find?: (selector: string) => Node | null; landed?: (sent: { text: string }, said: string) => void } = {}) {
  const sent: Array<Record<string, unknown>> = [];
  let uuid = 0;
  const context = vm.createContext({
    document: { createElement: () => new Node(), documentElement: {} }, crypto: { randomUUID: () => `u${++uuid}` },
  });
  const setLocale = (locale: Parameters<typeof pageTextScript>[0]) => vm.runInContext(pageTextScript(locale, "coding"), context);
  setLocale("zh");
  const factory = vm.runInContext(`(${receiptsFactory})`, context) as (ports: object) => {
    start(id: string, command: Record<string, unknown>): Promise<unknown>;
    open(id: string, text: string, acknowledge: () => void, work: () => Promise<boolean>): Promise<boolean>; opening(id: string, runs: readonly object[], queued: boolean): Node | null; settled(id: string, submitting: boolean): string; reconcile(id: string, submitting: boolean): string; consumeNotSent(id: string): boolean; inDoubt(id: string, to: "new-round" | "round"): boolean; onTheWay(id: string): string | undefined;
    steer(id: string, run: string, text: string, mode: string, materials?: readonly unknown[], acknowledge?: () => void): Promise<string>; bubble(id: string, run: { turns: object[] }): Node | null;
    observe(id: string, keys: readonly (string | undefined)[]): void;
    act(id: string, run: string): { withdraw(inputId: string): Promise<string>; correct(about: string, text: string, key: string): Promise<string> };
  };
  const paths: string[] = [];
  let refreshed = 0;
  const api = (path: string, _method: string, body: Record<string, unknown>) => { paths.push(path); sent.push(body); return reply(body); };
  return { ui: factory({ api, translate: pageText("zh"), refresh: () => { refreshed++; }, show: () => {}, find: () => null, landed: () => {}, identified: () => {}, ...ports }), sent, paths, refreshed: () => refreshed };
}
/** A lost answer, as the page's request client reports it for any request that writes: it may or may not have arrived. */
const lostAnswer = () => Object.assign(new Error("ui_host"), { code: "ui_host.outcome_unknown", callId: "supplement-42", recovery: "check_result" });
/** The page cannot tell whether the words arrived, or the request itself was cut. */
const DOUBT = /未确认是否送达/u, LOST = { code: "ui_host.outcome_unknown" };
/** The read that follows an answer has come back. */
const settledTurn = () => new Promise(resolve => setImmediate(resolve));
/** The round's record before it shows the supplement. */
const nothing = { turns: [] };
const taken = (delivered: "run" | "queued" = "run", replayed = false): Promise<Reply> => Promise.resolve({ receipt: { input_id: "steer-1", replayed, delivered } });

test("QEA-45: a retry identity includes its target and exact materials; a queued owner receipt acknowledges only the latest matching submission", async () => {
  const { ui, sent } = receipts(() => Promise.reject(lostAnswer()));
  const material = { ref: { subject: { kind: "todo.item", id: "one" }, pin: { mode: "current", read_revision: "r1" } }, title: "selected" };
  let old = 0, current = 0;
  await assert.rejects(ui.steer("s", "r1", "原话", "next-boundary", [material], () => old++), {
    message: pageText("zh", "coding")("coding.sent.unconfirmed"), callId: "supplement-42", recovery: "check_result",
  });
  await assert.rejects(ui.steer("s", "r1", "原话", "next-boundary", [material], () => current++), /未确认是否送达/u);
  assert.equal(sent[1]!.key, sent[0]!.key);
  ui.observe("other-session", [String(sent[1]!.key)]); ui.observe("s", []);
  assert.equal(current, 0, "no receipt and another session never imply delivery");
  ui.observe("s", [String(sent[1]!.key)]); ui.observe("s", [String(sent[1]!.key)]);
  assert.deepEqual([old, current], [0, 1], "the latest explicit retry is the invocation that owns settlement");
  await assert.rejects(ui.steer("s", "r1", "原话", "next-boundary", [material]), /未确认是否送达/u);
  await assert.rejects(ui.steer("s", "r2", "原话", "next-boundary", [material]), /未确认是否送达/u);
  await assert.rejects(ui.steer("s", "r2", "原话", "after-run", [material]), /未确认是否送达/u);
  await assert.rejects(ui.steer("s", "r2", "原话", "after-run", [{ ...material, ref: { ...material.ref, pin: { mode: "current", read_revision: "r2" } } }]), /未确认是否送达/u);
  assert.equal(new Set(sent.slice(2).map(body => body.key)).size, 4);
});

test("QEA-45: a refused retry cannot erase the unknown outcome of its earlier attempt", async () => {
  for (const code of ["agent.material_unreadable", "RUNTIME_IDEMPOTENCY_CONFLICT"]) {
    let calls = 0, acknowledged = 0;
    const { ui, sent } = receipts(() => Promise.reject(++calls === 1 ? lostAnswer() : Object.assign(new Error("retry refused"), { code })));
    for (let attempt = 0; attempt < 3; attempt++) {
      await assert.rejects(ui.steer("s", "r", "保留同一条补充", "after-run", [], () => acknowledged++), attempt === 0 ? /未确认是否送达/u : /重试未完成，上次是否送达仍待确认/u);
      assert.equal(ui.bubble("s", nothing)?.dataset.lost, "1", "a refusal of the retry cannot prove the earlier attempt failed");
    }
    assert.equal(new Set(sent.map(body => body.key)).size, 1, "a third attempt must never create a second input identity");
    ui.observe("s", [String(sent[0]!.key)]);
    assert.equal(acknowledged, 1); assert.equal(ui.bubble("s", nothing), null);
  }
});

test("the shared request helper keeps a failed supplement's original identity until the person retries it", async () => {
  for (const failure of ["network", "malformed"] as const) {
    let attempts = 0;
    const request = createUiRequest({ origin: "http://127.0.0.1", token: () => "fixture", newKey: () => "request-key", readText: pageText("zh"),
      fetch: async () => {
        if (++attempts === 1) {
          if (failure === "network") throw new TypeError("Failed to fetch");
          return new Response("not JSON", { status: 200 });
        }
        return Response.json(await taken("run", true));
      } }, UI_HOST_CLIENT_CODES);
    const { ui, sent } = receipts(body => request<Reply>("/sessions/s/control", { method: "POST", body }));
    await assert.rejects(ui.steer("s", "r", "保留原输入", "interrupt"), /未确认是否送达/u);
    assert.equal(ui.bubble("s", nothing)!.dataset.lost, "1");
    assert.equal(attempts, 1, "an unknown write is not replayed automatically");
    assert.equal(await ui.steer("s", "r", "保留原输入", "interrupt"), "之前已送到，没有重复发送。");
    assert.deepEqual(sent[1], sent[0], "the explicit retry keeps the entire original request");
    assert.equal(ui.bubble("s", nothing), null);
  }
});

test("RC-10: a supplement goes with its send mode and a key, and the page says what each mode does, in the runtime's words", async () => {
  const { ui, sent } = receipts(() => taken());
  assert.equal(await ui.steer("s", "r", "别改 fixture", "next-boundary"), "已送达。当前回复或这批工具调用结束后，会交给 AI。");
  assert.match(await ui.steer("s", "r", "改用新接口", "interrupt"), /正在生成的回复已放弃.*已完成的操作不会被撤销/u, "interrupting says what it costs");
  assert.deepEqual(sent.map(body => [body.kind, body.run_id, body.mode, body.key]), [["steer", "r", "next-boundary", "send.u1"], ["steer", "r", "interrupt", "send.u2"]]);
  assert.deepEqual(JSON.parse(JSON.stringify(sent.map(body => body.original_input))), [
    { input_id: "u1", text: "别改 fixture", use: "supplement" }, { input_id: "u2", text: "改用新接口", use: "supplement" },
  ], "each protected request carries the complete words under the same input identity as its retry key");
  const queued = receipts(() => taken("queued"));
  assert.equal(await queued.ui.steer("s", "r", "顺便改文档", "after-run"), "已保存，将在下一轮开始时一并发送。");
  assert.equal(await queued.ui.steer("s", "r", "还要这个", "next-boundary"), "本轮刚结束，内容已保存，将在下一轮开始时一并发送。", "a supplement that missed its round never reads as taken by it");
  assert.equal(await receipts(() => taken("run", true)).ui.steer("s", "r", "同一条", "next-boundary"), "之前已送到，没有重复发送。");
});

test("RC-11: while a supplement is on its way it shows as sending; after a lost answer, the same words in the same mode go again under the same key", async () => {
  let attempt = 0, release!: () => void;
  const { ui, sent } = receipts(() => {
    attempt++;
    if (attempt === 1) return Promise.reject(lostAnswer());
    return new Promise<Reply>(resolve => { release = () => resolve({ receipt: { input_id: "steer-1", replayed: true, delivered: "run" } }); });
  });
  await assert.rejects(ui.steer("s", "r", "补上测试", "next-boundary"), /未确认是否送达。连接中断或无法读取发送结果。/u);
  const lost = ui.bubble("s", nothing)!;
  assert.equal(lost.dataset.kind, "user");
  assert.match(lost.text, /补上测试.*还没确认是否送到/su);
  assert.equal(ui.bubble("s", nothing), lost, "a redraw keeps the same bubble");
  assert.equal(ui.bubble("other-session", nothing), null, "the bubble belongs to its session");
  assert.equal(lost.dataset.lost, "1", "the lost bubble keeps its delivery state");
  const again = ui.steer("s", "r", "补上测试", "next-boundary");
  const sending = ui.bubble("s", nothing)!;
  assert.notEqual(sending, lost);
  assert.match(sending.text, /发送中…/u);
  assert.equal(sent[1]!.key, sent[0]!.key, "the same words in the same mode are the same supplement");
  assert.deepEqual(sent[1]!.original_input, sent[0]!.original_input, "a lost answer cannot mint a second original");
  release();
  assert.equal(await again, "之前已送到，没有重复发送。");
  await settledTurn();
  assert.equal(ui.bubble("s", nothing), null, "once the Host has it and the round was read again, its own record shows it");
  // Changed words, or another mode, are a new supplement; so is anything sent after a refusal.
  let calls = 0;
  const changed = receipts(() => ++calls === 1 ? Promise.reject(lostAnswer()) : taken());
  await assert.rejects(changed.ui.steer("s", "r", "看日志", "next-boundary"), /未确认是否送达/u);
  await changed.ui.steer("s", "r", "看日志", "interrupt");
  assert.notEqual(changed.sent[1]!.key, changed.sent[0]!.key);
  const refused = receipts(body => body.key === "send.u1" ? Promise.reject(new Error("这一轮已经结束")) : taken());
  await assert.rejects(refused.ui.steer("s", "r", "看日志", "next-boundary"), /已经结束/u);
  assert.equal(refused.ui.bubble("s", nothing), null, "a refusal clears the bubble; the words stay in the composer");
  await refused.ui.steer("s", "r", "看日志", "next-boundary");
  assert.equal(refused.sent[1]!.key, "send.u2");
});

test("RC-17: after a lost answer, once the run's record shows that key, the bubble goes and the page says once that it arrived", async () => {
  const landed: string[] = [];
  const { ui, sent } = receipts(() => Promise.reject(lostAnswer()), { landed: (one, said) => landed.push(one.text + "｜" + said) });
  await assert.rejects(ui.steer("s", "r", "补上测试", "next-boundary"), /未确认是否送达/u);
  const key = sent[0]!.key;
  assert.ok(ui.bubble("s", { turns: [{ kind: "user", steer: { id: "steer-2", state: "received", key: "send.other" } }] }), "another supplement is not this one");
  assert.deepEqual(landed, []);
  const record = { turns: [{ kind: "user", text: "补上测试", steer: { id: "steer-1", state: "received", key } }] };
  assert.equal(ui.bubble("s", record), null, "the record's turn is the one shown; the lost bubble goes");
  assert.deepEqual(landed, ["补上测试｜之前已送到，没有重复发送。"], "said once, in the words a recognised resend gets");
  assert.equal(ui.bubble("s", record), null);
  assert.equal(landed.length, 1, "a later repaint says nothing more");
  await assert.rejects(ui.steer("s", "r", "补上测试", "next-boundary"), /未确认是否送达/u);
  assert.notEqual(sent[1]!.key, key, "sent again after it arrived, the same words are a new supplement");
});

// RC-18's strip became the shared tray (D38): what waits, and the words behind its count, are tested in
// input-receipts-client.test.ts (RCPT-331 to RCPT-333); Coding draws no list of its own.
test("RC-18, D38: what waits for the next round is in the shared tray; Coding has no strip of its own", () => {
  const { ui } = receipts(() => taken());
  assert.equal("waiting" in ui, false, "D38 one list, in the shared tray");
  assert.equal(receiptsFactory.includes("coding-queued-inputs"), false);
  assert.equal(receiptsFactory.includes("排着"), false);
});

test("RC-16: interrupting dims the reply being written and says it was dropped; nothing else is marked", async () => {
  const marked = async (mode: string, delivered: "run" | "queued" = "run", replayed = false) => {
    const node = new Node();
    await receipts(() => taken(delivered, replayed), { find: selector => selector === ".coding-turn.is-writing" ? node : null }).ui.steer("s", "r", "改用新接口", mode);
    return node.classes.has("is-dropped") && /此回复已放弃（由你打断）/u.test(node.text);
  };
  assert.equal(await marked("interrupt"), true);
  assert.equal(await marked("next-boundary"), false, "a supplement read at the next boundary drops nothing");
  assert.equal(await marked("interrupt", "queued"), false, "words that missed the round dropped nothing in it");
  assert.equal(await marked("interrupt", "run", true), false, "a repeat that the runtime already had marks nothing again");
  assert.equal(await receipts(() => taken()).ui.steer("s", "r", "改用新接口", "interrupt"), "已送达：正在生成的回复已放弃，将按你的新指令继续；已完成的操作不会被撤销。", "with no reply being written, nothing is marked");
});

test("RCPT-326: from a receipt, the page takes a supplement back and sends a correction naming it, both through the round's control", async () => {
  const replies: Array<() => Promise<unknown>> = [
    async () => ({ accepted: true, withdrawn: { input_id: "steer-1", from: "run" } }),
    async () => ({ accepted: true, withdrawn: { input_id: "steer-1", from: "queued" } }),
    async () => ({ accepted: true, receipt: { input_id: "steer-2", replayed: false, delivered: "run" } }),
    async () => ({ accepted: true, receipt: { input_id: "steer-2", replayed: false, delivered: "queued" } }),
    async () => { throw lostAnswer(); },
    async () => ({ accepted: true, receipt: { input_id: "steer-2", replayed: true, delivered: "run" } }),
  ];
  const { ui, sent, paths, refreshed } = receipts(() => replies.shift()!() as Promise<Reply>);
  const act = ui.act("s 1", "run-1");
  assert.equal(await act.withdraw("steer-1"), "", "the receipt itself says 已撤回 once the round's record does");
  assert.equal(await act.withdraw("steer-1"), "已撤回，下一轮不会附带此消息。", "one the round had already left for the session says where it was taken from");
  assert.equal(await act.correct("steer-1", "只测失败路径", "k1"), "更正已送达。");
  assert.equal(await act.correct("steer-1", "只测失败路径", "k1"), "已保存，将在下一轮开始时一并发送。", "a correction to an ended round waits for the next one");
  await assert.rejects(act.correct("steer-1", "只测失败路径", "k1"), /未确认是否送达。重新提交会复用原请求编号，不会重复发送同一条消息。/u);
  assert.equal(await act.correct("steer-1", "只测失败路径", "k1"), "之前已送到，没有重复发送。");
  assert.deepEqual(JSON.parse(JSON.stringify(sent.slice(0, 3))), [{ kind: "withdraw", run_id: "run-1", input_id: "steer-1" }, { kind: "withdraw", run_id: "run-1", input_id: "steer-1" },
    { kind: "steer", run_id: "run-1", text: "只测失败路径", about: "steer-1", key: "send.k1", original_input: { input_id: "k1", text: "只测失败路径", use: "supplement" } }], "RCPT-326 the person's words, the input they correct, and the receipt's key");
  assert.ok(sent.slice(2).every(body => body.key === "send.k1"), "RCPT-326 sent again, the same key");
  for (const body of sent.slice(3)) assert.deepEqual(body.original_input, sent[2]!.original_input, "correction retries preserve the original, too");
  assert.ok(paths.every(path => path === "/sessions/s%201/control"));
  assert.equal(refreshed(), 6, "the page reads the round again after each");
});

test("Only a fresh entered request creates the personal original, never a skill redo or a host attachment", async () => {
  const { ui, sent } = receipts(() => taken());
  await ui.start("s", { task: "Read @mine.ts" });
  await ui.start("s", { task: "Read @mine.ts", repeat_run_id: "r1" });
  await ui.start("s", { task: "Read @other.ts", material_notice_offsets: [0] });
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0]!.original_input)), { input_id: "u1", text: "Read @mine.ts" });
  assert.equal(sent[1]!.original_input, undefined);
  assert.equal(sent[2]!.original_input, undefined);
});

// specs/conversation-execution-ui CUI-03, CUI-18: the words of a new round are in the conversation from the moment they are sent.
type Started = { run?: { ref: { run_id: string } } };
function asking(reply: () => Promise<Started>, landed: string[] = []) {
  let acknowledged = 0;
  const { ui, sent } = receipts(reply as never, { landed: (one, said) => landed.push(one.text + "｜" + said) });
  const ask = (id: string, task: string, work = async () => { await ui.start(id, { task }); return true; }) => ui.open(id, task, () => acknowledged++, work);
  const input = (at: number) => (sent[at]!.original_input as { input_id: string }).input_id;
  return { ui, sent, ask, input, acknowledged: () => acknowledged };
}

test("the words of a new round show before anything is asked of the Host, and stay until the session has that round", async () => {
  let answer!: (started: Started) => void, save!: () => void;
  const { ui, sent, ask } = asking(() => new Promise(resolve => { answer = resolve; }));
  const saved = new Promise<void>(resolve => { save = resolve; });
  const went = ask("s", "改登录", async () => { await saved; await ui.start("s", { task: "改登录" }); return true; });
  assert.match(ui.opening("s", [], false)!.text, /改登录.*发送中…/su);
  assert.equal(sent.length, 0);
  assert.equal(ui.opening("other-session", [], false), null);
  save(); await settledTurn();
  answer({ run: { ref: { run_id: "r2" } } });
  assert.equal(await went, true);
  assert.ok(ui.opening("s", [{ ref: { run_id: "r1" } }], false), "a read that set out before the round began does not take the words away");
  assert.equal(ui.opening("s", [{ ref: { run_id: "r1" } }, { ref: { run_id: "r2" } }], false), null);
});

test("words refused, called off or kept behind other work are in the composer alone again", async () => {
  const { ui, ask, acknowledged } = asking(() => Promise.reject(Object.assign(new Error("材料读不出"), { code: "coding.material_unreadable" })));
  await assert.rejects(ask("s", "看材料"), /材料读不出/u);
  assert.equal(ui.opening("s", [], false), null);
  assert.equal(await ask("s", "换个做法", async () => false), false);
  assert.equal(ui.opening("s", [], false), null);
  const waits = asking(() => Promise.resolve({}));
  assert.equal(await waits.ask("s", "等它做完"), true);
  assert.equal(waits.ui.opening("s", [], true), null);
  assert.equal(acknowledged(), 0);
  // An answer lost before the round was asked for is a failure, not a round in doubt.
  await assert.rejects(ask("s", "先存稿", () => Promise.reject(lostAnswer())), LOST);
  assert.equal(ui.opening("s", [], false), null); assert.equal(ui.inDoubt("s", "new-round"), false, "nothing was sent, so there is nothing to look for");
});

test("a lost answer is checked against the session: the same request is found, or asked again under the same identity", async () => {
  const landed: string[] = [];
  const { ui, ask, input, acknowledged } = asking(() => Promise.reject(lostAnswer()), landed);
  const round = (id: string) => [{ ref: { run_id: "r9" }, original_input: { ref: { input_id: id } } }];
  await assert.rejects(ask("s", "改登录"), DOUBT);
  assert.match(ui.opening("s", round("someone-else"), false)!.text, /还没确认是否送到/u, "another round is no proof");
  await assert.rejects(ask("other", "别的事"), DOUBT);
  assert.equal(ui.settled("s", true), "unknown", "the Host is still taking a request in");
  assert.equal(ui.settled("s", false), "not-sent");
  assert.equal(ui.opening("s", [], false), null, "known not to be there, the words are the composer's alone");
  await assert.rejects(ask("s", "改登录"), DOUBT);
  assert.equal(input(2), input(0), "a send in another session in between does not change who this request is");
  assert.equal(ui.opening("s", round(input(2)), false), null);
  assert.equal(acknowledged(), 1);
  assert.deepEqual(landed, ["改登录｜之前已送到，没有重复发送。"]);
  assert.equal(ui.settled("s", false), "sent");
});

test("what another round does while words are in doubt says nothing about them", async () => {
  const { ui, ask } = asking(() => Promise.reject(lostAnswer()));
  await assert.rejects(ask("s", "改登录"), DOUBT);
  // The person goes on with an earlier round meanwhile: its request is its own.
  await assert.rejects(ui.start("s", { task: "接着做", continued_from: { run_id: "r1" } }), LOST);
  assert.match(ui.opening("s", [{ ref: { run_id: "r2" } }], false)!.text, /改登录/, "still there to be found");
  assert.equal(ui.settled("s", false), "not-sent");
});

test("words the conversation already shows have arrived, even when the answer to them is lost", async () => {
  let fail!: () => void;
  const asked = asking(() => new Promise((_, reject) => { fail = () => reject(lostAnswer()); }));
  const went = asked.ask("s", "改登录"); await settledTurn();
  assert.equal(asked.ui.onTheWay("s"), "改登录");
  assert.equal(asked.ui.opening("s", [{ ref: { run_id: "r1" }, original_input: { ref: { input_id: asked.input(0) } } }], false), null, "the round shows them; they are not shown twice");
  fail();
  assert.equal(await went, true); assert.equal(asked.ui.inDoubt("s", "new-round"), false);
  // The same for a supplement, which the stream brings before its own answer.
  let cut!: () => void;
  const { ui, sent } = receipts(() => new Promise((_, reject) => { cut = () => reject(lostAnswer()); }));
  const steered = ui.steer("s", "r", "补上测试", "next-boundary"); await settledTurn();
  assert.equal(ui.bubble("s", { turns: [{ kind: "user", steer: { id: "1", state: "received", key: sent[0]!.key } }] } as never), null);
  cut();
  await steered; assert.equal(ui.inDoubt("s", "round"), false);
});

test("refused while an earlier sending of the same request may be under way, the words stay in doubt; looked for and not found, a refusal says why", async () => {
  const replies = [lostAnswer(), new Error("这个会话正在提交任务"), Object.assign(new Error("材料读不出"), { code: "coding.material_unreadable" })];
  const { ui, ask, input } = asking(() => Promise.reject(replies.shift()));
  await assert.rejects(ask("s", "改登录"), DOUBT);
  await assert.rejects(ask("s", "改登录"), DOUBT); assert.equal(ui.inDoubt("s", "new-round"), true);
  assert.equal(ui.settled("s", false), "not-sent");
  await assert.rejects(ask("s", "改登录"), /材料读不出/u); assert.equal(ui.inDoubt("s", "new-round"), false);
  assert.equal(input(2), input(0));
});

test("the same words asked for after a lost answer was found are a request of their own: refused, they are not taken for the first", async () => {
  const replies = [lostAnswer(), Object.assign(new Error("材料读不出"), { code: "coding.material_unreadable" })], landed: string[] = [];
  const { ui, ask, input, acknowledged } = asking(() => Promise.reject(replies.shift()), landed);
  await assert.rejects(ask("s", "继续"), DOUBT);
  const first = [{ ref: { run_id: "r1" }, original_input: { ref: { input_id: input(0) } } }];
  assert.equal(ui.opening("s", first, false), null); assert.equal(acknowledged(), 1);
  await assert.rejects(ask("s", "继续"), /材料读不出/u);
  assert.notEqual(input(1), input(0));
  assert.equal(ui.opening("s", first, false), null);
  assert.deepEqual([acknowledged(), landed.length, ui.inDoubt("s", "new-round")], [1, 1, false], "the second was never sent, and nothing says it was");
});

test("a supplement looked for and not there leaves the conversation, keeps its key, and clouds no other send", async () => {
  const replies: (() => Promise<never>)[] = [() => Promise.reject(lostAnswer()), () => Promise.reject(new Error("材料读不出")), () => Promise.reject(new Error("这一轮已经结束"))];
  const { ui, sent } = receipts(() => replies.shift()!());
  await assert.rejects(ui.steer("s", "r", "补上测试", "next-boundary"), DOUBT);
  assert.equal(ui.settled("s", false), "not-sent");
  assert.equal(ui.bubble("s", nothing), null, "known not to be there, it is the composer's alone");
  await assert.rejects(ui.open("s", "另起一轮", () => {}, async () => { await ui.start("s", { task: "另起一轮" }); return true; }), /材料读不出/u);
  assert.equal(ui.inDoubt("s", "new-round"), false, "a plain refusal says why");
  await assert.rejects(ui.steer("s", "r", "补上测试", "next-boundary"), /已经结束/u);
  assert.equal(sent[2]!.key, sent[0]!.key);
});

test("reconcile on returning to a session preserves not-sent for composer check instead of stranding in unknown", async () => {
  const { ui, ask, input } = asking(() => Promise.reject(lostAnswer()));
  await assert.rejects(ask("s", "改登录"), DOUBT);
  assert.equal(ui.reconcile("s", true), "unknown", "a session still submitting stays in doubt");
  assert.equal(ui.consumeNotSent("s"), false);
  assert.equal(ui.reconcile("s", false), "not-sent", "reconciling an idle session resolves not-sent");
  assert.equal(ui.opening("s", [], false), null, "the lost optimistic bubble is cleared once known not-sent");
  assert.equal(ui.consumeNotSent("s"), true, "composer check consumes the recorded not-sent once");
  assert.equal(ui.consumeNotSent("s"), false, "consumed not-sent does not replay");
  assert.equal(ui.settled("s", false), "unknown");
  // A follow-up settled() also returns not-sent rather than stranding unknown, and a retry keeps its identity.
  await assert.rejects(ask("s", "改登录"), DOUBT);
  assert.equal(input(1), input(0));
  assert.equal(ui.reconcile("s", false), "not-sent");
  assert.equal(ui.settled("s", false), "not-sent", "settled() observes the recorded not-sent instead of stranding unknown");
  assert.equal(ui.consumeNotSent("s"), false, "settled() consumed the recorded not-sent");
  // A fresh attempt clears any unconsumed not-sent flag.
  await assert.rejects(ask("s", "改登录"), DOUBT);
  assert.equal(ui.reconcile("s", false), "not-sent");
  await assert.rejects(ask("s", "改登录"), DOUBT);
  assert.equal(ui.consumeNotSent("s"), false, "a new attempt clears prior not-sent");
});
