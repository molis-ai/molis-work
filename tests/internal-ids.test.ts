import assert from "node:assert/strict";
import test from "node:test";
import { GUARDED_TOOL_NAMES, noteResultIds, sanitizeInternalIds, savedRunIds } from "../horizontal/agent-host/src/adapters/internal-ids.js";

const mentionsInternalIds = (text: string, given: Iterable<string>, theirs = "") => sanitizeInternalIds(text, given, theirs).redacted;

test("only identifiers the Host handed the model count as internal: no pattern guesses what looks like one (D1②, ADH-17)", () => {
  const given = ["pages.create", "todo.items.create", "x", "94020ba8-1177-4976-a21a-f2ee58b702e2", "3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b", "actions.outcome_unknown"];
  assert.deepEqual(mentionsInternalIds("用 pages.create 建好了「Q4 复盘」。", given), ["pages.create"]);
  assert.deepEqual(mentionsInternalIds("我调用了 change-capability，已新建待办。", given), ["change-capability"]);
  assert.deepEqual(mentionsInternalIds("文档 ID 是 3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b。", given), ["3f2a9c1e-7b4d-4e2a-9f10-2c3d4e5f6a7b"]);
  assert.deepEqual(mentionsInternalIds("没能保存（actions.outcome_unknown），请先确认一下。", given), ["actions.outcome_unknown"]);
  // Not handed out by the Host this round: not ours, whatever it looks like.
  for (const text of ["文档 ID 是 9e8d7c6b-1111-4e2a-9f10-2c3d4e5f6a7b。", "已把 expected_revision 改成 2。", "要不要我帮你把它标上 due_date？", "附件 q4_report.xlsx 已上传。", "抄送 li_lei@example.com。"]) {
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
  assert.deepEqual([...ids], [], "a service's field names are not the Host's");
  assert.deepEqual(mentionsInternalIds("Issue 已关闭，关闭原因是 not_planned。", ids), []);
  assert.deepEqual(mentionsInternalIds("state_reason 是 not_planned。", ids), []);
});

test("a tool result issues only what the Host itself names: error codes, offered capabilities and the ids its own tools answer with", () => {
  const ids = new Set<string>();
  const answered = (name: string, value: unknown) => noteResultIds(ids, { type: "tool-result", outcome: "returned", name, text: JSON.stringify(value) });
  noteResultIds(ids, { type: "text-delta", text: "{\"made_up\":1}" });
  answered("find-capabilities", { next_cursor: "page-2", capabilities: [{ capability_id: "todo.items.create", provider_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", title: "新建待办", input_schema: { properties: { due_date: {}, title: {} } } }] });
  answered("delegate-work", { delegated: { work_id: "work-7f0c", title: "写稿", reply: "order_id 是 A-1001" }, note: "started" });
  answered("check-delegated-work", { works: [{ work_id: "work-81aa", results: [] }] });
  answered("list-memories", { memories: [{ memory_id: "memory-19", used_in: "everywhere", text: "unit_price 含税" }] });
  answered("suggest-action", { offered: "offer-3", note: "shown" });
  noteResultIds(ids, { type: "tool-result", outcome: "failed", name: "change-capability", errorCode: "actions.review_rejected", text: "rejected" });
  const issued = ["actions.review_rejected", "e09bb1cc-e709-492a-a1f8-b27ed89514c8", "memory-19", "offer-3", "todo.items.create", "work-7f0c", "work-81aa"];
  assert.deepEqual([...ids].sort(), issued);
  // What a capability, a service or a file answers with is the person's data, whatever its fields are called.
  for (const name of ["read-capability", "change-capability", "read", "mcp__orders__query"]) {
    answered(name, { rows: [{ order_id: "A-1001", unit_price: 12, id: "TICKET-42", customer_id: "c-9" }], code: "orders.locked", capabilities: [{ capability_id: "crm.export" }] });
  }
  assert.deepEqual([...ids].sort(), issued);
});

test("a saved round reads its identifiers back from its own record: the capabilities its calls named and the refusals the Host recorded", () => {
  const call = (id: string, name: string, capability_id: string) => ({ type: "tool-call", call: { id, name, input: { capability_id, provider_id: `provider-${id}`, input: { order_id: "A-1001" } } } });
  const ids = savedRunIds([call("a", "read-capability", "todo.items.list"), call("b", "change-capability", "todo.items.create"), call("c", "read-capability", "todo.items.invented"),
    call("d", "mcp__crm__find", "crm.accounts")], { b: { code: "actions.outcome_unknown" }, c: { code: "actions.missing" }, d: { code: "crm.locked" } });
  assert.deepEqual([...ids].sort(), ["actions.missing", "actions.outcome_unknown", "provider-a", "provider-b", "todo.items.create", "todo.items.list"]);
});

test("code is copied as it stands: nothing inside a block or inline code is replaced, one still being written included", () => {
  const given = ["todo.items.create"], leak = "先用 todo.items.create 新建。";
  for (const code of ["```ts\ncall(\"todo.items.create\")\n```", "~~~~\n~~~\ntodo.items.create\n~~~~", "- ```\n  todo.items.create\n  ```", "> ```sh\n> todo.items.create\n> ```", "`todo.items.create`", "``a ` todo.items.create``"]) {
    assert.equal(sanitizeInternalIds(`${leak}\n\n${code}\n\n${leak}`, given).text, `先用 [redacted] 新建。\n\n${code}\n\n先用 [redacted] 新建。`, code);
  }
  assert.equal(sanitizeInternalIds("```json\n{\"action\": \"todo.items.create\"", given).redacted.length, 0, "a block still streaming");
  assert.equal(sanitizeInternalIds("一个 ` 单独的反引号，todo.items.create", given).redacted.length, 1, "a lone backtick opens no code");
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
