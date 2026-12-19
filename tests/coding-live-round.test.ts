import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { liveRound } from "../plugins/native/coding/src/browser/live-round.js";
import { writtenHtml } from "../plugins/native/coding/src/browser/rich-text.js";
import type { RunView } from "../plugins/native/coding/src/browser/main/shapes.js";

// specs/conversation-execution-ui CUI-01, CUI-03: a round followed over the platform's stream reads as the session read draws it.

/** Ways of writing that reach across paragraphs: a fence shown inside a fence, a link defined later, raw HTML around prose. */
const ACROSS = [
  ["```md", "    ```", "示例", "```", "", "正文。"], ["见 [说明][1]。", "", "下一段。", "", "[1]: https://example.com/a", "", "最后一段。"],
  ["前一段。", "", "<details>", "<summary>更多</summary>", "", "里面的话。", "", "</details>", "", "后一段。"],
].map(lines => lines.join("\n"));

const REPLY = [
  "# 结论", "", "登录失败来自 `session.ts` 的过期判断。", "", "1. 读到了旧时间", "2. 没有比较时区", "", "   这一段仍属于第二条。", "", "3. 因此提前退出", "",
  "改动如下：", "", "```ts", "const now = Date.now();", "", "- 这不是列表", "```", "", "~~~", "``` 仍在围栏里", "~~~", "", "| 文件 | 行 |", "| --- | --- |", "| session.ts | 12 |", "", "> 引用一句", "> 接着说", "",
  "- 甲", "- 乙", "", "收尾一段，见 [说明](https://example.org/a)。",
].join("\n");
const blocks = (html: string) => html.replace(/\n+/g, "\n").trim();

test("CUI-01: at every point a reply being written is drawn as the same text drawn whole", () => {
  const write = writtenHtml();
  for (const reply of [...ACROSS, REPLY]) for (let length = 1; length <= reply.length; length++) {
    const text = reply.slice(0, length);
    assert.equal(blocks(write(text)), blocks(renderRichText(text)), JSON.stringify(text.slice(-40)));
  }
  assert.equal(blocks(write("换了一段")), blocks(renderRichText("换了一段")), "a reply replaced by another text starts over");
});

const view = (over: Partial<AgentRunView> = {}): AgentRunView => ({
  ref: { session_id: "sdk", run_id: "r1" }, phase: "running", frozen: {} as AgentRunView["frozen"], usage: { tokens: { input: 1, output: 1 } }, started_at: "2026-12-16T00:00:00Z", ended_at: null, awaiting_input: [],
  turns: [{ turn_id: "t1", kind: "user", text: "模型收到的整段材料", at: null }, { turn_id: "t2", kind: "assistant", text: "先看 **登录**", at: null }], activity: [], ...over,
});
type Step = AgentRunView["activity"][number];
const step = (call_id: string, state: Step["state"], more: Partial<Step> = {}) => ({ call_id, name: "run-command", activity_kind: "command" as const, target: "node check.mjs", state, summary: "", at: null, ...more }) as Step;
const held = { ...view(), ...({ round: { request: "修登录", origin_task: "修登录" }, cards: [{ card_id: "c1" }], next_steps: { steps: [] }, code_revision: "abc", retry_wait: { until: "x" },
  awaiting_input: [{ pending_id: "q1", pending_revision: 1, view: { question: "问" } }] } as object) } as Partial<RunView> as RunView;

test("CUI-01: the followed round shows the stream's facts and keeps what only a read can give", () => {
  const draw = liveRound(), question = { pending_id: "q1", pending_revision: 1 } as AgentRunView["awaiting_input"][number];
  const shown = draw(view({ awaiting_input: [question, { ...question, pending_id: "q2" }] }), held);
  assert.deepEqual(shown.turns.map(turn => turn.text), ["修登录", "先看 **登录**"], "the person's request, never the text the model was given");
  assert.deepEqual([shown.cards, shown.next_steps, shown.code_revision], [held.cards, held.next_steps, held.code_revision]);
  assert.deepEqual(shown.awaiting_input?.map(one => one.view), [{ question: "问" }], "a question without its card waits for the read that brings it");
  assert.equal("retry_wait" in shown, false, "a fact the round no longer has does not linger from the read");
  assert.deepEqual(draw(view({ awaiting_input: [] }), shown).awaiting_input, [], "an answered question leaves");
  // What only a read finds out about a step stays with it, and only while the step stands as it did then.
  const read = { ...held, activity: [step("a", "completed", { command_end: 1 }), step("b", "started"), step("c", "failed", { error_code: "EFFECT_NOT_AUTHORIZED" })] } as Partial<RunView> as RunView;
  const after = draw(view({ activity: [step("a", "completed"), step("b", "completed"), step("c", "failed")] }), read).activity as Partial<Step>[];
  assert.deepEqual(after.map(item => [item.command_end, item.error_code]), [[1, undefined], [undefined, undefined], [undefined, "EFFECT_NOT_AUTHORIZED"]]);
});
