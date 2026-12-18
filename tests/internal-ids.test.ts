import assert from "node:assert/strict";
import test from "node:test";
import { GUARDED_TOOL_NAMES, mentionsInternalIds, noteResultIds, sanitizeInternalIds } from "../horizontal/agent-host/src/adapters/internal-ids.js";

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

test("ASC-27 ASC-28: connection links stay usable and an external status value is not an internal identifier", () => {
  const id = "3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b", given = [id, "pages.create"];
  const setup = `/settings/connections?setup=${id}`;
  for (const text of [`[接入入口](${setup})`, `打开 \`${setup}\`。`, `[接入入口](https://example.com${setup})`]) assert.deepEqual(mentionsInternalIds(text, given), []);
  assert.deepEqual(mentionsInternalIds(`[pages.create](${setup})`, given), ["pages.create"]);
  const ids = new Set<string>();
  noteResultIds(ids, { type: "tool-result", name: "read-capability", outcome: "returned", text: JSON.stringify({ title: "[Molis Work 验收] 服务连接写入与读回（ASC-31）", state: "closed", state_reason: "not_planned" }) });
  assert.ok(ids.has("state_reason"));
  assert.deepEqual(mentionsInternalIds("Issue 已关闭，关闭原因是 not_planned。", ids), []);
  assert.deepEqual(mentionsInternalIds("state_reason 是 not_planned。", ids), ["state_reason"]);
});

test("the identifiers a round's tool results name to the model are noted: error codes, field names and object ids, never titles or words", () => {
  const ids = new Set<string>();
  noteResultIds(ids, { type: "text-delta", text: "{\"made_up\":1}" });
  noteResultIds(ids, { type: "tool-result", outcome: "returned",
    text: JSON.stringify({ capabilities: [{ capability_id: "todo.items.create", provider_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", title: "新建待办", input: { properties: { due_date: {}, title: {} } } }] }) });
  noteResultIds(ids, { type: "tool-result", outcome: "failed", errorCode: "actions.review_rejected", text: "rejected" });
  assert.deepEqual([...ids].sort(), ["actions.review_rejected", "capability_id", "due_date", "e09bb1cc-e709-492a-a1f8-b27ed89514c8", "provider_id", "todo.items.create"]);
});

test("the guards know every tool a round with actions can be given, the side panel's browser and the runtime's own included", () => {
  for (const name of ["surface-list", "surface-observe", "surface-act", "find-tools", "context-remaining", "stop-delegated-work", "change-reversible", "suggest-memory"]) {
    assert.ok(GUARDED_TOOL_NAMES.includes(name), name);
  }
  assert.deepEqual(mentionsInternalIds("我用 surface-act 在侧栏里点了“提交”。", []), ["surface-act"]);
  assert.deepEqual(mentionsInternalIds("先用 surface-observe 看了一眼页面，表单已经填好。", []), ["surface-observe"]);
  // Words about the browser are not identifiers.
  assert.deepEqual(mentionsInternalIds("我在侧栏浏览器里查看了这个网页，还没有点任何按钮。", []), []);
});
