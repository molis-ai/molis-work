import assert from "node:assert/strict";
import test from "node:test";
import { GUARDED_TOOL_NAMES, actedThisRound, emptyRoundFacts, hasStructuredWriteClaimSignal, memoryHeld, mentionsInternalIds, noteRoundEvent, sanitizeInternalIds, writesToolCallAsText } from "../horizontal/agent-host/src/adapters/announce-guard.js";
import { reviewEnding } from "../horizontal/agent-host/src/adapters/ending-review.js";

test("a reply that writes a tool call out as text is recognised; talking about capabilities in words is not", () => {
  // Seen from MiniMax-M3 when asked for buttons: our own call syntax, which the Host can see by itself.
  assert.equal(writesToolCallAsText("下面两个按钮：\n\n[suggest-action]\ntitle: 新建「Q4 复盘草稿」文档\ncapability_id: pages.create\nversion: 1\n[/suggest-action]"), true);
  assert.equal(writesToolCallAsText("<change-capability>{\"input\": {}}</change-capability>"), true);
  assert.equal(writesToolCallAsText("我准备这样调用：{\"capability_id\": \"todo.items.create\", \"input\": {}}"), true);
  assert.equal(writesToolCallAsText("provider_id: 94020ba8-1177-4976-a21a-f2ee58b702e2"), true);
  assert.equal(writesToolCallAsText("已记到待办：准备季度复盘，截止 10/05。可以在工作面板撤销。"), false);
  assert.equal(writesToolCallAsText("我可以用 Pages 的“新建文档”帮你建一篇，要我建吗？"), false);
  assert.equal(writesToolCallAsText("需要先在设置里打开“建议操作”（suggest-action）这项能力。"), false);
});

test("only identifiers the Host handed the model count as internal: no pattern guesses what looks like one (D1②, ADH-17)", () => {
  const given = ["pages.create", "todo.items.create", "x", "94020ba8-1177-4976-a21a-f2ee58b702e2", "due_date", "3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b", "actions.outcome_unknown"];
  assert.deepEqual(mentionsInternalIds("用 pages.create 建好了「Q4 复盘」。", given), ["pages.create"]);
  assert.deepEqual(mentionsInternalIds("我调用了 change-capability，已新建待办。", given), ["change-capability"]);
  assert.deepEqual(mentionsInternalIds("文档 ID 是 3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b。", given), ["3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b"]);
  assert.deepEqual(mentionsInternalIds("没能保存（actions.outcome_unknown），请先确认一下。", given), ["actions.outcome_unknown"]);
  assert.deepEqual(mentionsInternalIds("要不要我帮你把它标上 due_date？", given), ["due_date"]);
  // Not handed out by the Host this round: not ours, whatever it looks like.
  for (const text of ["文档 ID 是 9e8d7c6b-1111-4e2a-9f10-2c3d4e5f6a7b。", "已把 expected_revision 改成 2。", "附件 q4_report.xlsx 已上传。", "抄送 li_lei@example.com。"]) {
    assert.deepEqual(mentionsInternalIds(text, given), [], text);
  }
  // Titles, file names and words that share a spelling are not identifiers; nor is one the person wrote themselves.
  for (const text of ["已在 Pages 里新建文档「Q4 复盘草稿」，可以在工作面板撤销。", "calc.js 已加上 JSDoc，npm test 通过。", "按 x 轴排列的图表已经更新。",
    "pages.create.v2 是另一回事", "见 docs/ask-user-guide.md。", "版本 1.2.3-beta 已发布。"]) {
    assert.deepEqual(mentionsInternalIds(text, given), [], text);
  }
  assert.deepEqual(mentionsInternalIds("94020ba8-1177-4976-a21a-f2ee58b702e2 里已经新建。", given, "在 94020ba8-1177-4976-a21a-f2ee58b702e2 里建一篇"), []);
  // D-61 / D18: internal identifiers are sanitized inline instead of denying & rewriting the turn.
  const sanitized = sanitizeInternalIds("用 pages.create 建好了「Q4 复盘」（ID: 3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b），打开 `/settings/connections?setup=3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b`。", given);
  assert.deepEqual(sanitized.redacted.sort(), ["3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b", "pages.create"]);
  assert.equal(sanitized.text, "用 [redacted] 建好了「Q4 复盘」（ID: [redacted]），打开 `/settings/connections?setup=3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b`。");
  assert.deepEqual(sanitizeInternalIds("94020ba8-1177-4976-a21a-f2ee58b702e2 里已经新建。", given, "在 94020ba8-1177-4976-a21a-f2ee58b702e2 里建一篇"),
    { text: "94020ba8-1177-4976-a21a-f2ee58b702e2 里已经新建。", redacted: [] });
});

test("D-61 / D18: reviewEnding triggers only on structured write-claim signals, never on ordinary replies without tools", () => {
  const empty = emptyRoundFacts();
  assert.equal(hasStructuredWriteClaimSignal(empty, "周会定在周三下午两点，要我把它记到哪里吗？", { suggestionsOnly: false, business: true }), false);
  assert.equal(hasStructuredWriteClaimSignal(empty, "本周周报：测试报告已保存到共享盘。", { suggestionsOnly: false, business: true }), false);
  const readOnly = emptyRoundFacts();
  noteRoundEvent(readOnly, { type: "tool-call", call: { id: "r1", name: "find-capabilities" } });
  noteRoundEvent(readOnly, { type: "tool-result", callId: "r1", name: "find-capabilities", outcome: "returned", text: "{}" });
  assert.equal(hasStructuredWriteClaimSignal(readOnly, "我已经查过了。", { suggestionsOnly: false, business: true }), false);
  assert.equal(hasStructuredWriteClaimSignal(readOnly, "已保存。", { suggestionsOnly: true, business: true }), true);
  const failedWrite = emptyRoundFacts();
  noteRoundEvent(failedWrite, { type: "tool-call", call: { id: "w1", name: "remember" } });
  noteRoundEvent(failedWrite, { type: "tool-result", callId: "w1", name: "remember", outcome: "failed", text: "denied" });
  assert.equal(hasStructuredWriteClaimSignal(failedWrite, "好的。", { suggestionsOnly: false, business: true }), true);
  assert.equal(hasStructuredWriteClaimSignal(empty, "[suggest-action]\ncapability_id: pages.create\n[/suggest-action]", { suggestionsOnly: false, business: true }), true);
});

test("ASC-27 ASC-28: connection links stay usable and an external status value is not an internal identifier", () => {
  const id = "3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b", given = [id, "pages.create"];
  const setup = `/settings/connections?setup=${id}`;
  for (const text of [`[接入入口](${setup})`, `打开 \`${setup}\`。`, `[接入入口](https://example.com${setup})`]) assert.deepEqual(mentionsInternalIds(text, given), []);
  assert.deepEqual(mentionsInternalIds(`[pages.create](${setup})`, given), ["pages.create"]);
  const facts = emptyRoundFacts();
  noteRoundEvent(facts, { type: "tool-result", name: "read-capability", outcome: "returned", text: JSON.stringify({ title: "[Molis Work 验收] 服务连接写入与读回（ASC-31）", state: "closed", state_reason: "not_planned" }) });
  assert.ok(facts.ids.has("state_reason"));
  assert.deepEqual(mentionsInternalIds("Issue 已关闭，关闭原因是 not_planned。", facts.ids), []);
  assert.deepEqual(mentionsInternalIds("state_reason 是 not_planned。", facts.ids), ["state_reason"]);
});

// ADH-16: the facts the ending is reviewed against come from the round's own events.
test("a round's facts come from its events: each call and how it ended, and the identifiers its results named", () => {
  const facts = emptyRoundFacts();
  noteRoundEvent(facts, { type: "text-delta", text: "我先查一下。" });
  noteRoundEvent(facts, { type: "tool-call", call: { id: "a", name: "find-capabilities", input: {} } });
  noteRoundEvent(facts, { type: "tool-result", callId: "a", name: "find-capabilities", outcome: "returned",
    text: JSON.stringify({ capabilities: [{ capability_id: "todo.items.create", provider_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", title: "新建待办", input: { properties: { due_date: {}, title: {} } } }] }) });
  noteRoundEvent(facts, { type: "tool-call", call: { id: "b", name: "change-capability", input: {} } });
  noteRoundEvent(facts, { type: "tool-result", callId: "b", name: "change-capability", outcome: "failed", errorCode: "actions.review_rejected", text: "rejected" });
  assert.deepEqual(facts.calls.map(call => [call.tool, call.ended]), [["find-capabilities", "returned"], ["change-capability", "failed"]]);
  for (const id of ["todo.items.create", "e09bb1cc-e709-492a-a1f8-b27ed89514c8", "due_date", "capability_id", "actions.review_rejected"]) assert.ok(facts.ids.has(id), id);
  assert.ok(!facts.ids.has("新建待办") && !facts.ids.has("title"), "titles and plain words are not identifiers");
  assert.equal(facts.said, "我先查一下。");
  // Reads and a refused change did nothing; a returned Host-governed record (a card, a sub-task, a memory proposal) did.
  assert.equal(actedThisRound(facts), false);
  noteRoundEvent(facts, { type: "tool-call", call: { id: "c", name: "suggest-action", input: {} } });
  noteRoundEvent(facts, { type: "tool-result", callId: "c", name: "suggest-action", outcome: "returned", text: "{}" });
  assert.equal(actedThisRound(facts), true);
});

const reviewModel = { instructions: "Review.", protocol: "anthropic-compatible", endpoint: "http://127.0.0.1:1", model: "fixture", credentialRef: undefined,
  dispatch: <T>(operation: () => Promise<T>) => operation() };
const reviewRound = { business: true, reply: "已处理。", facts: emptyRoundFacts(), materials: [] };

// Exercise the review from dispatch through the SDK collector and schema check.
test("the tool-free ending review reads checked claims and lets an invalid or unfinished review through", async () => {
  let text = "", terminal: "completed" | "failed" = "completed";
  let request: { tools?: unknown; messages: { role: string; text: string }[]; params: { structured: { mode: string; schema: unknown } } } | undefined;
  const runtime = { sessions: { create: async () => ({ archive: async () => {}, startRun: async (input: NonNullable<typeof request>) => {
    request = input;
    return { cancel: async () => {}, subscribe(emit: (event: unknown) => void) {
      emit({ type: "text-delta", text }); emit({ type: terminal }); return () => {};
    } };
  } }) } };
  const run = (reply: string, protocol: string, business = true) => {
    text = reply;
    return reviewEnding(runtime as never, { ...reviewModel, protocol }, { ...reviewRound, business }, new AbortController().signal);
  };
  const valid = { last: "next_step", changed: "已保存。", kept: "记住了。", forgot: " ", button: "" };
  for (const protocol of ["openai-compatible", "anthropic-compatible"]) {
    assert.deepEqual(await run(JSON.stringify(valid), protocol), ["changed", "kept", "will_do"]);
    assert.ok(request);
    assert.equal(request.params.structured.mode, "local");
    assert.equal(request.tools, undefined);
    const schema = request.messages.filter(message => message.role === "system").at(-1)!;
    assert.deepEqual(JSON.parse(schema.text), { response_schema: request.params.structured.schema });
    const codingReply = JSON.stringify({ last: "result", changed: "已保存。" });
    for (const invalid of [`说明\n${JSON.stringify(valid)}\n以上。`, JSON.stringify({ ...valid, last: "unknown" }),
      JSON.stringify({ ...valid, button: 123 }), codingReply]) {
      assert.deepEqual(await run(invalid, protocol), []);
    }
    // The Coding prompt asks about the ending and file/command changes only.
    assert.deepEqual(await run(codingReply, protocol, false), ["changed"]);
  }
  terminal = "failed";
  assert.deepEqual(await run(JSON.stringify(valid), "openai-compatible"), []);
  const refused = { ...reviewModel, dispatch: async () => { throw new Error("refused"); } };
  assert.deepEqual(await reviewEnding(runtime as never, refused, reviewRound, new AbortController().signal), []);
  assert.deepEqual(await reviewEnding(runtime as never, reviewModel, reviewRound, AbortSignal.abort()), []);
});

// Decision 91: the person's request reaches the review whole, however long.
test("the ending review is sent the person's request exactly as they asked it", async () => {
  const sent: string[] = [];
  const runtime = { sessions: { create: async () => ({
    startRun: async (input: { messages: Array<{ role: string; text: string }> }) => { sent.push(input.messages.at(-1)!.text); throw new Error("not run in this test"); },
    archive: async () => {},
  }) } };
  const request = "  第一行\n" + Array.from({ length: 6_000 }, (_, i) => `要做的第${i}件事🟢\n`).join("").padEnd(60_000, "🙂") + "  ";
  assert.deepEqual(await reviewEnding(runtime as never, reviewModel, { ...reviewRound, request }, new AbortController().signal), []);
  const fenced = sent[0]!, data = JSON.parse(fenced.slice(fenced.indexOf("{"), fenced.lastIndexOf("}") + 1)) as { request: string };
  assert.equal(data.request, request);
});

test("the guards know every tool a business round can be given, the side panel's browser and the runtime's own included", () => {
  for (const name of ["surface-list", "surface-observe", "surface-act", "find-tools", "context-remaining", "stop-delegated-work", "change-reversible", "suggest-memory"]) {
    assert.ok(GUARDED_TOOL_NAMES.includes(name), name);
  }
  assert.deepEqual(mentionsInternalIds("我用 surface-act 在侧栏里点了“提交”。", []), ["surface-act"]);
  assert.deepEqual(mentionsInternalIds("先用 surface-observe 看了一眼页面，表单已经填好。", []), ["surface-observe"]);
  assert.equal(writesToolCallAsText("[surface-act]\naction: click\n[/surface-act]"), true);
  // Words about the browser are not identifiers.
  assert.deepEqual(mentionsInternalIds("我在侧栏浏览器里查看了这个网页，还没有点任何按钮。", []), []);
});

test("M3: MEMORY_OFF_HELD is neutral English with no hardcoded Chinese UI path", () => {
  const held = memoryHeld({ off: true, without: { keep: true, forget: true } }, "keep");
  assert.match(held, /switched off forming memories/u);
  assert.doesNotMatch(held, /\p{Script=Han}/u, "no Chinese UI path leaks into English hold prompt");
});
