// What a turn tells plugins (62-4B-2c): the Agent host's part from what the round was started with, and the Assistant's from its page and the person.
import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRuntimeAdapter, AgentRunView, AgentSessionView, AgentStartRequest, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantContextSnapshot, AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { turnContext } from "../horizontal/agent-host/dist/turn-context.js";
import { assistantTurnContext } from "../apps/local-host/dist/assistant/assistant-turn-context.js";
import type { StoredWork } from "../apps/local-host/dist/assistant/assistant-store.js";

const ref = (run_id: string) => ({ session_id: "s", run_id });
/** A session with `said` rounds before the one being started; the runtime would already list the running one when a plugin asks. */
function started(said: readonly (readonly [string, string])[], request: Partial<AgentStartRequest> = {}, materials: readonly AgentTextMaterial[] = [], rest: Partial<Parameters<typeof turnContext>[0]> = {}) {
  const runs = new Map(said.map(([person, agent], at) => [`r${at}`, { turns: [{ turn_id: "a", kind: "user", text: person, at: null, sequence: 1 }, { turn_id: "b", kind: "assistant", text: agent, at: null, sequence: 3 }],
    activity: [{ call_id: "c", name: "read-file", target: "a.md", state: "completed", summary: "", at: null, sequence: 2 }] }]));
  const session = { session: { session_id: "s", runtime_id: "probe" }, title: "整理周报", runs: [...runs.keys()].map(ref) } as unknown as AgentSessionView;
  const running = { ref: ref("now"), frozen: { model_id: "minimax-m4" } } as AgentRunView;
  const adapter = { read: async ({ run_id }: { run_id: string }) => runs.get(run_id), readSession: async () => ({ ...session, runs: [...session.runs, ref("now")], latest_run: running }) } as unknown as AgentRuntimeAdapter;
  return turnContext({ adapter, session, character: undefined, materials, skillRound: { named: [] }, replyLanguage: "zh", request: { task: "组装好的任务", ...request } as AgentStartRequest, ...rest });
}

test("PCX-T01 the earlier conversation is what was said before this round, newest first and in pages", async () => {
  const context = started([["第一句", "回答一"], ["第二句", "回答二"]]);
  const first = await context.conversation!({ page_size: 3 }, "plugin");
  assert.deepEqual(first!.items, [{ from: "assistant", text: "回答二" }, { from: "person", text: "第二句" }, { from: "assistant", text: "回答一" }], "no tool call, and not the running round");
  const rest = await context.conversation!({ page_size: 3, cursor: first!.next_cursor }, "plugin");
  assert.deepEqual(rest, { items: [{ from: "person", text: "第一句" }], next_cursor: null });
});

test("PCX-T02 the message is only what the person typed, never a task a plugin put together", async () => {
  assert.equal(await started([]).message!({}, "p"), null);
  const original = { input_id: "i", text: "帮我改成周报", written_by: "person" as const, occurred_at: "2026-12-20T08:00:00.000Z" };
  assert.deepEqual(await started([], { original_input: original }).message!({}, "p"), { text: "帮我改成周报", occurred_at: original.occurred_at });
  assert.equal(await started([], { original_input: { ...original, written_by: "host" } }).message!({}, "p"), null);
});

test("PCX-T03 files, materials, role, folder, plan and the turn's settings come from what the round was started with", async () => {
  const material = (id: string, kind: string, extra: object = {}) => ({ material_id: id, title: id, text: `${id} 正文`, material_ref: { subject: { kind, id }, pin: { mode: "current", read_revision: "1" } }, ...extra }) as AgentTextMaterial;
  const context = started([], { directory: { canonical_path: "/work/molis", realpath_verified: true }, image_materials: [{ material_id: "shot", title: "截图", attachment: {} as never, media_type: "image/png" }],
    execution_plan: { source: {} as never, title: "周报计划", steps: [{ id: "1", title: "收集", acceptance: "三条进展", depends_on: [] }] } },
  [material("a.pdf", "conversation_attachment", { total_chars: 100, delivered_chars: 40 }), material("note", "note"), { material_id: "host", title: "Host", text: "宿主自己的材料" } as AgentTextMaterial],
  { character: { title: "产品经理", instructions: "先说结论" } as never, skillRound: { named: [{ source: { kind: "plugin", plugin_id: "p" }, skill_id: "weekly", install_id: "i" }] } });
  assert.deepEqual((await context.files!({}, "p"))!.items, [{ id: "a.pdf", title: "a.pdf", media_type: null, text: "a.pdf 正文", truncated: true }, { id: "shot", title: "截图", media_type: "image/png", text: null, truncated: false }]);
  assert.deepEqual((await context.materials!({}, "p"))!.items, [{ id: "note", title: "note", subject: { kind: "note", id: "note" }, text: "note 正文", truncated: false }], "the Host's own material is not the person's");
  assert.deepEqual(await context.role!({}, "p"), { title: "产品经理", instructions: "先说结论" });
  assert.deepEqual(await context.workspace!({}, "p"), { name: "molis", path: "/work/molis" });
  assert.deepEqual(await context.skills!({}, "p"), { skills: [{ plugin_uuid: "p", skill_id: "weekly" }] });
  assert.deepEqual(await context.plan!({}, "p"), { title: "周报计划", acceptance: null, steps: [{ id: "1", title: "收集", acceptance: "三条进展" }] });
  assert.deepEqual({ ...await context.turn!(), time_zone: "" }, { model_id: "minimax-m4", reply_language: "zh", time_zone: "" });
  assert.equal(context.page, undefined, "only the turn's starter knows the page");
});

const work = { work_id: "w1", title: "整理周报", scope: { kind: "project", project_id: "p1" } } as StoredWork;
const snapshot: AssistantContextSnapshot = { source: { surface: "pages", title: "周报 · Pages" }, object: { kind: "page", id: "d1", title: "周报" }, selection: { text: "这一段" }, unsaved: true, captured_at: "",
  landing: { plugin_id: "pages", object: { kind: "page", id: "d1" }, position: "cursor", heading_path: ["进展"], before: "前" } };
const brought = (material_id: string, kind: AssistantMaterial["kind"], extra: Partial<AssistantMaterial> = {}): AssistantMaterial => ({ material_id, kind, title: material_id, explicit: true, ...extra });

test("PCX-T04 the Assistant adds its page, the selection, the open object with the cursor, the work and what was brought in", async () => {
  const context = assistantTurnContext(work, { context: snapshot, materials: [brought("报告.pdf", "file", { text: "报告正文" }), brought("笔记", "object", { text: "笔记正文", object: { kind: "note", id: "n1" } }), brought("写周报", "method")] });
  assert.deepEqual(await context.page!({}, "p"), { url: null, title: "周报 · Pages", provenance: "client_reported" });
  assert.deepEqual(await context.selection!({}, "p"), { text: "这一段", truncated: false, unsaved: true });
  assert.deepEqual(await context.object!({}, "p"), { kind: "page", id: "d1", title: "周报", unsaved: true, cursor: { position: "cursor", heading_path: ["进展"], before: "前", after: "" } });
  assert.deepEqual((await context.files!({}, "p"))!.items.map(item => [item.title, item.text]), [["报告.pdf", "报告正文"]]);
  assert.deepEqual((await context.materials!({}, "p"))!.items.map(item => [item.title, item.subject]), [["笔记", { kind: "note", id: "n1" }]], "a named method is not a material");
  assert.equal((await context.work!({}, "p"))!.title, "整理周报");
  assert.equal(context.plan, undefined, "a work nobody handed on has no acceptance of its own, so the round's plan stays");
  const handed = assistantTurnContext({ ...work, delegated_by: { taskboard_id: "t", node_id: "n", title: "收集进展", acceptance: "三条" } }, { context: null, materials: [] });
  assert.deepEqual(await handed.plan!({}, "p"), { title: "收集进展", acceptance: "三条", steps: [] });
  assert.equal(await handed.page!({}, "p"), null);
});

test("PCX-T05 an imported session's own text is not handed to plugins", async () => {
  const context = assistantTurnContext(work, { context: { ...snapshot, source: { surface: "sessions", title: "外部会话" }, object: { kind: "external_session", id: "x" } },
    materials: [brought("会话", "object", { text: "会话原文", object: { kind: "external_session", id: "x" } })] });
  for (const item of ["page", "selection", "object"] as const) assert.equal(await context[item]!({}, "p"), null, item);
  assert.deepEqual((await context.materials!({}, "p"))!.items, []);
});
