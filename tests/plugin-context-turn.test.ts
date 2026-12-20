// What a turn tells plugins (62-4B-2c): the Agent host's part from what the round was started with, and the Assistant's from its page and the person.
import assert from "node:assert/strict";
import test from "node:test";
import type { ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/materials";
import type { PluginContextReader } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { AGENT_PICK_TEXT_CHARS, type AgentRuntimeAdapter, type AgentRunView, type AgentSessionView, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantContextSnapshot, AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { pickedTextMaterial, subagentExecution, type AgentPickText } from "@molis-ai/molis-work-service-agent-host";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host";
import { readPluginContext } from "@molis-ai/molis-work-plugin-sdk";
import { createIsolatedPluginHarness, type IsolatedPluginRuntime } from "@molis-ai/molis-work-test-kit";
import { turnContext } from "../horizontal/agent-host/dist/turn-context.js";
import { acceptanceSubjectOf } from "../apps/local-host/dist/assistant/assistant-line-actions.js";
import { assistantTurnContext } from "../apps/local-host/dist/assistant/assistant-turn-context.js";
import type { StoredWork } from "../apps/local-host/dist/assistant/assistant-store.js";

const ref = (run_id: string) => ({ session_id: "s", run_id });
/** A session with `said` rounds before the one being started; the runtime would already list the running one when a plugin asks. */
function started(said: readonly (readonly [string, string])[], request: Partial<AgentStartRequest> = {}, picks: readonly AgentPickText[] = [], rest: Partial<Parameters<typeof turnContext>[0]> = {}, added: readonly object[] = []) {
  const runs = new Map(said.map(([person, agent], at) => [`r${at}`, { original_input: { text: person, written_by: person.startsWith("宿主") ? "host" : "person" }, ...(person.startsWith("没记") ? { original_input: undefined } : {}), turns: [{ turn_id: "a", kind: "user", text: person, at: null, sequence: 1 }, { turn_id: "b", kind: "assistant", text: agent, at: null, sequence: 3 }, ...added],
    activity: [{ call_id: "c", name: "read-file", target: "a.md", state: "completed", summary: "", at: null, sequence: 2 }] }]));
  const session = { session: { session_id: "s", runtime_id: "probe" }, title: "整理周报", runs: [...runs.keys()].map(ref) } as unknown as AgentSessionView;
  const running = { ref: ref("now"), frozen: { model_id: "minimax-m4" } } as AgentRunView;
  const adapter = { read: async ({ run_id }: { run_id: string }) => runs.get(run_id), readSession: async () => ({ ...session, runs: [...session.runs, ref("now")], latest_run: running }) } as unknown as AgentRuntimeAdapter;
  return turnContext({ adapter, session, character: undefined, picks, skillRound: { named: [] }, replyLanguage: "zh", request: { task: "组装好的任务", ...request } as AgentStartRequest, ...rest });
}

test("PCX-T01 the earlier conversation is what was said before this round, newest first and in pages", async () => {
  const context = started([["第一句", "回答一"], ["第二句", "回答二"]]);
  const first = await context.conversation!({ page_size: 3 }, "plugin");
  assert.deepEqual(first!.items, [{ from: "assistant", text: "回答二" }, { from: "person", text: "第二句" }, { from: "assistant", text: "回答一" }], "no tool call, and not the running round");
  const rest = await context.conversation!({ page_size: 3, cursor: first!.next_cursor }, "plugin");
  assert.deepEqual(rest, { items: [{ from: "person", text: "第一句" }], next_cursor: null });
  const opened = await started([["宿主按时开的一轮", "已整理"], ["没记下是谁写的", "好"]]).conversation!({}, "plugin");
  assert.deepEqual(opened!.items, [{ from: "assistant", text: "好" }, { from: "assistant", text: "已整理" }], "a task with no recorded writer may hold a selection or a file, which have switches of their own");
  const added = await started([["第一句", "回答"]], {}, [], {}, [{ turn_id: "s", kind: "notice", text: "装好的补充，带着选中的文字", at: null, sequence: 4, steer: { id: "s", state: "read", source: "host", original: { text: "再加一条", source: "person" } } }]).conversation!({}, "plugin");
  assert.deepEqual(added!.items[0], { from: "person", text: "再加一条" }, "what the person added with a selection is their words alone");
});

test("PCX-T02 the message is only what the person typed, never a task a plugin put together", async () => {
  assert.equal(await started([]).message!({}, "p"), null);
  const original = { input_id: "i", text: "帮我改成周报", written_by: "person" as const, occurred_at: "2026-12-20T08:00:00.000Z" };
  assert.deepEqual(await started([], { original_input: original }).message!({}, "p"), { text: "帮我改成周报", occurred_at: original.occurred_at });
  assert.equal(await started([], { original_input: { ...original, written_by: "host" } }).message!({}, "p"), null);
});

test("PCX-T03 files, materials, role, folder, plan and the turn's settings come from what the round was started with", async () => {
  const pick = (id: string, kind: string, extra: Partial<AgentPickText> = {}) => { const ref: MaterialRef = { subject: { kind, id }, pin: { mode: "current", read_revision: "1" } };
    return { via: "materials.read", pick: { ref, title: id }, ref, revision: "1", title: id, partial: false, text: `${id} 正文`, ...extra } as AgentPickText; };
  const picks = [pick("a.pdf", "conversation_attachment", { partial: true }), pick("note", "note"), pick("long", "note", { text: "长".repeat(AGENT_PICK_TEXT_CHARS + 1) }), pick("listed", "note", { text: undefined })];
  const context = started([], { directory: { canonical_path: "/work/molis", realpath_verified: true }, image_materials: [{ material_id: "shot", title: "截图", attachment: {} as never, media_type: "image/png" }],
    execution_plan: { source: {} as never, title: "周报计划", steps: [{ id: "1", title: "收集", acceptance: "三条进展", depends_on: [] }] } }, picks,
  { character: { title: "产品经理", instructions: "先说结论" } as never, skillRound: { named: [{ source: { kind: "plugin", plugin_id: "p" }, skill_id: "weekly", install_id: "i" }] } });
  assert.deepEqual((await context.files!({}, "p"))!.items, [{ id: "conversation_attachment:a.pdf@1", title: "a.pdf", media_type: null, text: "a.pdf 正文", truncated: true }, { id: "shot", title: "截图", media_type: "image/png", text: null, truncated: false }]);
  const [note, long, listed] = (await context.materials!({}, "p"))!.items;
  assert.deepEqual(note, { id: "note:note@1", title: "note", subject: { kind: "note", id: "note" }, text: "note 正文", truncated: false }, "its own words, not the envelope the model gets them in");
  assert.notEqual(pickedTextMaterial(picks[1]!).text, note!.text, "which the same pick does go in for the model");
  assert.deepEqual([long!.text!.length, long!.truncated], [AGENT_PICK_TEXT_CHARS, true], "as far as the round took it, and said so");
  assert.deepEqual([listed!.text, listed!.truncated], [null, true], "only listed for the model, so not read");
  assert.deepEqual(await context.role!({}, "p"), { title: "产品经理", instructions: "先说结论" });
  assert.deepEqual(await context.workspace!({}, "p"), { name: "molis", path: "/work/molis" });
  assert.deepEqual(await context.skills!({}, "p"), { skills: [{ plugin_uuid: "p", skill_id: "weekly" }] });
  assert.deepEqual(await context.plan!({}, "p"), { title: "周报计划", acceptance: null, steps: [{ id: "1", title: "收集", acceptance: "三条进展" }] });
  assert.deepEqual({ ...await context.turn!(), time_zone: "" }, { model_id: "minimax-m4", reply_language: "zh", time_zone: "" });
  assert.equal(context.page, undefined, "only the turn's starter knows the page");
});

const work = { work_id: "w1", title: "整理周报", scope: { kind: "project", project_id: "p1" }, project_ref: { kind: "project", project_id: "p1" } } as unknown as StoredWork;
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
  const kept = assistantTurnContext(work, { context: null, materials: [brought("报告.pdf", "file"), brought("截图", "image", { image: { attachment: {} as never, media_type: "image/png", byte_length: 1 } })] });
  assert.deepEqual((await kept.files!({}, "p"))!.items.map(item => [item.text, item.truncated]), [[null, true], [null, false]], "a turn read back later keeps a file's name, not its text");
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

test("PCX-T06 an Assistant round joins what the Agent host and the Assistant each know; a call for no turn carries nothing", async () => {
  const seen: (PluginContextReader | undefined)[] = [];
  const view = { capability_id: "notes.read", operation: "query", provider: { provider_id: "notes", title: "Notes", kind: "plugin" }, availability: { available: true },
    action: { title: "Read", description: "Read", kind: "query", effect: "read", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } } as unknown as ActionView;
  const host = { permissions: { service: { check: () => ({ verdict: "allow" }) } }, inspectActions: async () => [view], inspectActionMetadata: () => [view],
    actionClient: () => ({ discover: async () => [view], discoverOne: async () => view, invoke: async (caller: ActionCallContext) => { seen.push(caller.context_reader); return {}; } }) } as unknown as Parameters<typeof assistantRoundActions>[0];
  const weekly = { source: { kind: "plugin" as const, plugin_id: "p" }, skill_id: "weekly", install_id: "i" }, none = undefined;
  const actionsOf = (turn: PluginContextReader | undefined) => assistantRoundActions(host, work, () => new Set(), none, none, none, none, none, none, none, turn, none, [weekly]).actions!;
  const read = { capability_id: "notes.read", provider_id: "notes" };

  const round = started([["上一句", "回答"]], { original_input: { input_id: "i", text: "帮我改成周报", written_by: "person", occurred_at: "2026-12-20T08:00:00.000Z" } });
  await (await actionsOf(assistantTurnContext(work, { context: snapshot, materials: [] }))("prologue", { context: round })).invoke(read, {});
  const joined = seen.pop()!;
  assert.equal((await joined.message!({}, "p"))!.text, "帮我改成周报");
  assert.equal((await joined.page!({}, "p"))!.title, "周报 · Pages");
  assert.deepEqual(await joined.skills!({}, "p"), { skills: [{ plugin_uuid: "p", skill_id: "weekly" }] }, "the Skills the Assistant itself was told of");
  assert.equal((await joined.work!({}, "p"))!.subject?.kind, acceptanceSubjectOf(work).subject.kind);

  await (await actionsOf(undefined)("prologue")).invoke(read, {});
  assert.equal(seen.pop(), undefined, "a job looked up, a report read");
});

test("PCX-T07 a subtask started in a turn works on that turn's context", async () => {
  const context = started([]), given: unknown[] = [];
  const authority = { manifest: { roles: [{ role_id: "lead", execution: "operate" }], subagents: { parent_role_ids: ["lead"], roles: [{ role_id: "helper", execution: "read-only" }] } },
    actions: async (_runtime: string, round: { context?: unknown }) => { given.push(round.context); return { discover: async () => [], invoke: async () => ({}) }; } } as unknown as Parameters<typeof subagentExecution>[0];
  const parent = { role_id: "lead", execution: "operate" as const, host_tools: [] }, helper = { role_id: "helper", execution: "read-only" as const, host_tools: [] };
  const session = { session_id: "child", runtime_id: "prologue" };
  for (const turn of [context, undefined]) await subagentExecution(authority, "prologue", parent, { actor_id: "person", project_id: "p1" }, turn).subagentGateway!(helper as never, session);
  assert.deepEqual(given.map(one => one === context), [true, false], "one taken up again later belongs to no turn of the person's");
});

test("PCX-T08 the author's test harness answers for the items it is given: there, not there, or turned off", async () => {
  const look = { capability_id: "reader.look", operation: "query", availability: { available: true }, action: { title: "Look", description: "Look", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "array" } } } as unknown as ActionView;
  const plugins = [{ id: "reader", actions: [look], invoke: async (_ref: unknown, _input: unknown, _caller: unknown, { actions }: IsolatedPluginRuntime) =>
    [(await readPluginContext(actions, "selection"))?.text, await readPluginContext(actions, "page"), String(await readPluginContext(actions, "message"))] }];
  const given = createIsolatedPluginHarness({ plugins, context: { selection: { text: "这一段", truncated: false, unsaved: false }, message: "off" } });
  assert.deepEqual(await given.boundActions.invoke({ capability_id: "reader.look" }, {}), ["这一段", null, "undefined"]);
  await assert.rejects(createIsolatedPluginHarness({ plugins }).boundActions.invoke({ capability_id: "reader.look" }, {}), { code: "ISOLATED_HOST_CROSS_PLUGIN_DENIED" });
});
