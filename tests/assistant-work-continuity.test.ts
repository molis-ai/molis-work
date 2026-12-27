import { toldNow } from "./fixtures/told-now.js";
import { knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, defineSubjectContextAction, subjectContext, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantService } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { afterItsPage, checkLanding, landingMaterials } from "../apps/local-host/dist/assistant/assistant-external-sessions.js";
import { MATERIAL_PART_UNITS } from "../apps/local-host/dist/assistant/assistant-external-sessions.js";
import { roundMaterial, roundParts } from "./fixtures/round-parts.js";
import { titleReply } from "./fixtures/background-calls.js";
import { pagePack } from "./fixtures/page-text.js";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

// A card's outcome is a key with its raw values, read in the language the person reads.
const chinese = createTextReader({ locale: "zh", packs: [pagePack("workbench", "zh")] }).text;

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

function reply(tool?: { name: string; input: unknown }, text = "Done."): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: `call-${Math.random().toString(36).slice(2)}`, name: tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

const NOTES_PLUGIN_ID = "51356ef3-5972-4da7-acd6-9636384c01ff";
/** A small notes plugin with what the continuity protocol asks of an owner: a subject reader and version-checked writes. */
const note = { type: "object", properties: { id: { type: "string" }, version: { type: "integer" }, text: { type: "string" } } };
const create: ActionDefinition = { capability_id: "fixture.notes.create", operation: "command", action: {
  title: "New note", description: "Create a note", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent", "user"], permissions: ["notes:write"], subject_kinds: ["note"],
  input_schema: { type: "object", properties: { text: { type: "string", title: "内容" } }, required: ["text"] },
  output_schema: { type: "object", properties: { note } } } };
const update: ActionDefinition = { capability_id: "fixture.notes.update", operation: "command", action: {
  title: "Edit note", description: "Change a note", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent", "user"], permissions: ["notes:write"], subject_kinds: ["note"],
  result_subject: { id: "note.id", revision: "note.version" },
  input_schema: { type: "object", properties: { id: { type: "string" }, text: { type: "string", title: "内容" }, expected_version: { type: "integer", minimum: 1 } }, required: ["id", "text"] },
  output_schema: { type: "object", properties: { note } } } };
const subject = defineSubjectContextAction("fixture.notes.subject.read", "note", "笔记", ["notes:read"]);

async function fixture(t: import("node:test").TestContext, script: Array<(body: any) => Response | Promise<Response>>) {
  const home = await mkdtemp(join(tmpdir(), "molis-continuity-"));
  const notes = new Map<string, { text: string; version: number }>();
  let next = 0;
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project", storage_key: "memory:project" };
  const bump = (id: string, text: string, expected?: number) => {
    const current = notes.get(id);
    if (!current) throw new ActionError("notes.not_found", "没有这条笔记", { text_key: "" });
    if (expected !== undefined && expected !== current.version) throw new ActionError("notes.conflict", "笔记已改变", { text_key: "" });
    const value = { text, version: current.version + 1 };
    notes.set(id, value);
    return { note: { id, ...value } };
  };
  local.actionRegistry(project).registerProvider({ provider: { provider_id: NOTES_PLUGIN_ID, kind: "plugin", title: "Notes" }, definitions: [create, update, subject],
    handlers: [
      { ...create, handle(_c, input) { const id = `n${++next}`; notes.set(id, { text: (input as { text: string }).text, version: 1 }); return { note: { id, version: 1, text: (input as { text: string }).text } }; } },
      { ...update, handle(_c, input) { const value = input as { id: string; text: string; expected_version?: number }; return bump(value.id, value.text, value.expected_version); } },
      { ...subject, handle(_c, input) {
        const id = (input as { subject_id: string }).subject_id, value = notes.get(id);
        if (!value) throw new ActionError("notes.not_found", "没有这条笔记", { text_key: "" });
        return subjectContext({ subject: { kind: "note", id }, revision: String(value.version), title: value.text.slice(0, 20), content: value.text, open: { surface: NOTES_PLUGIN_ID, id } });
      } },
    ] });
  const requests: any[] = [];
  let turn = 0;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const title = titleReply(raw);
    if (title !== undefined) return reply(undefined, title);
    const body = JSON.parse(raw);
    requests.push(body);
    return (script[turn++] ?? (() => reply()))(body);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "ce847566-dd2c-40f8-b189-d6db8490b4cd", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const person: ActionCallContext = { actor_id: "web-user", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:read", "notes:write"] };
  const ports: ConstructorParameters<typeof AssistantService>[1] = { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => store.disabledActions("web-user"), (offer, views) => service.offers.recordOffer(work, offer, views), (view, input, output, step) => service.outcomes.recordResult(work, view, input, output, true, step)),
    scopeActions: async () => ({ discover: async () => local.actionClient(project).discover(person), invoke: (action, input) => local.actionClient(project).invoke(person, action, input) }),
    projectTitle: async () => "Fixture project",
    // H3's owner read, as the notes plugin would answer it: the note's label while it exists.
    readReferences: async (_projectId, picked) => picked.map(item => item.kind === "note" && notes.has(item.id) ? { label: notes.get(item.id)!.text } : null) };
  const service: AssistantService = new AssistantService(store, ports, "web-user");
  return { service, ports, store, notes, requests, project, local, async close() { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); } };
}

const ref = (capability_id: string) => ({ capability_id, provider_id: NOTES_PLUGIN_ID });

test("a work keeps what it used and produced; an edit by hand shows as changed and the next round is told; the related query finds it", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { ...ref("fixture.notes.create"), input: { text: "Q4 draft" } } }),
    () => reply(undefined, "已新建笔记。"),
    // Second round: asked to continue, told the object was changed by hand, it writes from the version it now reads (D-29: the version is
    // the owner's optional field, no longer required by the platform).
    () => reply({ name: "change-capability", input: { ...ref("fixture.notes.update"), input: { id: "n1", text: "Q4 draft + hand edit, shorter", expected_version: 2 } } }),
    () => reply(undefined, "已在你的修改上继续。"),
  ]);
  try {
    // The person starts from a note they are looking at, and puts another one into the round.
    f.notes.set("bg", { text: "background", version: 4 });
    const sent = await f.service.send({ text: "按背景写一份 Q4 草稿", request_id: "req-00000101",
      context: { source: { surface: NOTES_PLUGIN_ID, title: "Notes" }, object: { kind: "note", id: "bg", version: 4, title: "background" }, captured_at: new Date().toISOString() },
      materials: [{ material_id: "m1", kind: "object", title: "background", explicit: true, object: { kind: "note", id: "bg", version: 4 }, text: "background" }] }, { project_ref: f.project });
    const held = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    await f.service.outcomes.decide(sent.work.work_id, { review_id: held.reviews[0]!.review_id, version: held.reviews[0]!.version, decision: "approve" });
    let view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "first round");
    const produced = view.objects.find(object => object.relation === "result")!;
    assert.deepEqual({ relation: produced.relation, kind: produced.subject.kind, recorded: produced.recorded_revision, state: produced.state, open: produced.open },
      { relation: "result", kind: "note", recorded: "1", state: "current", open: { surface: NOTES_PLUGIN_ID, id: produced.subject.id } });
    assert.deepEqual(view.objects.filter(object => object.relation !== "result").map(object => [object.relation, object.subject.id, object.recorded_revision, object.state]),
      [["origin", "bg", "4", "current"], ["material", "bg", "4", "current"]]);

    // The person edits the result by hand, in the plugin: nothing is recorded anywhere but the owner's new version.
    const id = produced.subject.id;
    f.notes.set(id, { text: "Q4 draft + hand edit", version: 2 });
    view = await f.service.read(sent.work.work_id);
    assert.deepEqual(view.objects.filter(object => object.relation === "result").map(object => [object.state, object.recorded_revision, object.current_revision]), [["changed", "1", "2"]]);

    assert.equal(view.rounds[0]!.materials[0]!.use, "given", "an object brought with its text was given whole");

    // Other entries can ask which works relate to the note.
    assert.deepEqual((await f.service.reads.related("project", { kind: "note", id })).map(row => [row.work_id, row.relation]), [[sent.work.work_id, "result"]]);
    assert.deepEqual(await f.service.reads.related(PERSONAL_SPACE_PROJECT_ID, { kind: "note", id }), [], "a project's objects are not another scope's");
    // The conversation still goes by the words it was opened with: the person's own pages show them, a plugin is only told it has no name.
    assert.deepEqual((await f.service.reads.related("project", { kind: "note", id })).map(row => [row.title, row.unnamed]), [["按背景写一份 Q4 草稿", true]]);
    // 120-3: the object's page opens the conversation at the latest round that acted on it. What a round only started from was acted on by none.
    const actedIn = async (noteId: string) => (await f.service.reads.related("project", { kind: "note", id: noteId })).map(row => row.acted_in);
    assert.deepEqual(await actedIn(id), [view.rounds[0]!.run_id]);
    assert.deepEqual([...new Set(await actedIn("bg"))], [undefined]);

    // Continue the same work.
    assert.equal(id, "n1");
    const again = await f.service.send({ work_id: sent.work.work_id, text: "再短一点", request_id: "req-00000102" }, { project_ref: f.project });
    assert.equal(again.outcome, "started");
    const second = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "second review");
    assert.equal(second.reviews.length, 1);
    assert.equal(f.requests.length, 3);
    const objects = roundMaterial(JSON.stringify(f.requests[2]), "objects");
    const change = objects.find((item: { relation: string }) => item.relation === "result");
    assert.deepEqual([change.kind, change.id, change.state, change.recorded_revision, change.current_revision],
      ["note", "n1", "changed", "1", "2"]);
    assert.ok(second.reviews[0]!.fields.some(field => field.value === "2"), "the approved change carries the version it was read at");
    await f.service.outcomes.decide(sent.work.work_id, { review_id: second.reviews[0]!.review_id, version: second.reviews[0]!.version, decision: "approve" });
    view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "second round");
    assert.deepEqual(f.notes.get("n1"), { text: "Q4 draft + hand edit, shorter", version: 3 });
    const results = view.objects.filter(object => object.relation === "result").map(object => [object.subject.id, object.recorded_revision, object.state]);
    assert.deepEqual(results, [["n1", "3", "current"]]);
    assert.deepEqual(await actedIn("n1"), [view.rounds[1]!.run_id], "a later round acted on it again");

    // The person removes what the work produced, by hand: the work says so, and nothing recreates it.
    f.notes.delete("n1");
    view = await f.service.read(sent.work.work_id);
    assert.deepEqual(view.objects.filter(object => object.relation === "result").map(object => [object.subject.id, object.state, object.current_revision]), [["n1", "missing", null]]);
  } finally { await f.close(); }
});

// PWA-136: a hand edit is not overwritten by an older pending change.
test("an object edited by hand while a change to it waits for approval is not overwritten; the round shows the conflict", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { ...ref("fixture.notes.update"), input: { id: "n9", text: "assistant rewrite", expected_version: 1 } } }),
    () => reply(undefined, "笔记在等待确认期间被你改过，没有覆盖。"),
  ]);
  try {
    f.notes.set("n9", { text: "original", version: 1 });
    const sent = await f.service.send({ text: "改写 n9", request_id: "req-00000121" }, { project_ref: f.project });
    const held = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    f.notes.set("n9", { text: "the person's own edit", version: 2 });
    await f.service.outcomes.decide(sent.work.work_id, { review_id: held.reviews[0]!.review_id, version: held.reviews[0]!.version, decision: "approve" });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return ["completed", "failed"].includes(v.work.state) ? v : undefined; }, "end");
    assert.deepEqual(f.notes.get("n9"), { text: "the person's own edit", version: 2 }, "the newer version stays");
    const change = done.rounds[0]!.activity.find(item => item.verb === "change")!;
    assert.equal(change.state, "failed");
    assert.match(change.detail ?? "", /笔记已改变/);
    assert.match(JSON.stringify(f.requests[1].messages), /笔记已改变/);
    assert.equal(done.objects.filter(object => object.relation === "result").length, 0, "a refused change produced nothing");
  } finally { await f.close(); }
});

test("what the person does in the plugin settles what it made redundant: a suggestion about a note they changed is not run, a “做完了” about a result they edited goes quiet", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "suggest-action", input: { title: "改短这条笔记", summary: "把笔记改短", ...ref("fixture.notes.update"), input: { id: "n7", text: "short", expected_version: 1 } } }),
    () => reply(undefined, "给了一个建议。"),
    () => reply({ name: "change-capability", input: { ...ref("fixture.notes.create"), input: { text: "made by the assistant" } } }),
    () => reply(undefined, "已新建。"),
  ]);
  try {
    f.notes.set("n7", { text: "a long note", version: 1 });
    const sent = await f.service.send({ text: "看看 n7 能不能改短", request_id: "req-00000131" }, { project_ref: f.project });
    let view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" && v.cards.length ? v : undefined; }, "card");
    assert.equal(view.cards[0]!.status, "ready");
    assert.equal(view.cards[0]!.fields.find(field => field.key === "id")?.value, "a long note", "the object it acts on reads by its title");
    // The person shortens the note themselves, in the plugin.
    f.notes.set("n7", { text: "short by hand", version: 2 });
    view = await f.service.read(sent.work.work_id);
    assert.equal(view.cards[0]!.status, "stale");
    assert.match(view.cards[0]!.outcome ? chinese(view.cards[0]!.outcome) : "", /你在原处改过「a long note」/);
    const clicked = await f.service.offers.runCard(sent.work.work_id, view.cards[0]!.card_id, { revision: view.cards[0]!.revision });
    assert.equal(clicked.status, "stale");
    assert.deepEqual(f.notes.get("n7"), { text: "short by hand", version: 2 }, "the suggestion never ran over their edit");

    // A result made while the person was elsewhere raises “做完了”; once they edit that result in the plugin, it goes quiet.
    await f.service.list();
    await f.service.send({ work_id: sent.work.work_id, text: "再新建一条", request_id: "req-00000132" }, {});
    const held = await until(async () => { await f.service.list(); const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    await f.service.outcomes.decide(sent.work.work_id, { review_id: held.reviews[0]!.review_id, version: held.reviews[0]!.version, decision: "approve" });
    await until(async () => (await f.service.list()).find(work => work.work_id === sent.work.work_id)?.state === "completed", "completed");
    const news = () => toldNow(f.store.notices).filter(notice => notice.work_id === sent.work.work_id && notice.channel_id === "done").map(notice => "key" in notice.text && notice.text.key);
    assert.deepEqual(news(), ["workbench.assistant-notice.completed"]);
    assert.equal(await f.service.notices.settleHandledNotices(), 0, "not yet acted on");
    const made = [...f.notes.entries()].find(([, value]) => value.text === "made by the assistant")![0];
    // SAI-07: a new child result remains unread even when the parent's older artifact was handled.
    f.service.notices.subtaskResult(f.store.get("web-user", sent.work.work_id), "child update", "sai-child-result");
    f.notes.set(made, { text: "made, then edited by hand", version: 2 });
    assert.equal(await f.service.notices.settleHandledNotices(), 1);
    assert.deepEqual(news(), ["workbench.assistant-notice.subtask-result"]);
  } finally { await f.close(); }
});

test("an object the person moved to another project is named where it went, not read across; a deleted one stays missing", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply(undefined, "看过了。"),
    () => reply(undefined, "它已移到 Other project。"),
  ]);
  // The placement service follows moves: the old identity finds the object in its new place.
  const where = new Map<string, { project_id: string; title: string }>();
  const describe: ActionDefinition = { capability_id: "placement.describe", operation: "query", action: {
    title: "对象放在哪里", description: "按对象身份说明它现在存放在哪里", kind: "query", effect: "read", scope: "project", audiences: ["user", "agent"], permissions: ["notes:read"], subject_kinds: [],
    input_schema: { type: "object", properties: { object: { type: "object" } }, required: ["object"] } } };
  f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: "system.placement", kind: "system", title: "放置" }, definitions: [describe],
    handlers: [{ ...describe, handle(_c, input) {
      const object = (input as { object: { kind: string; id: string; project_id: string | null } }).object, now = where.get(object.id);
      const here = { kind: "project", project_id: "project", title: "Fixture project", access: "project", access_label: "项目成员" };
      if (!now) return { state: "missing", reason: "已删除", object, title: object.id, plugin: null, location: null, moved_from: null, associations: [], can: { move: false, copy: false, use_in_project: false }, open: null };
      return { state: "ok", reason: null, object: { ...object, project_id: now.project_id }, title: object.id === "t1" ? "Ship it" : "background", plugin: null,
        location: { kind: "project", project_id: now.project_id, title: now.title, access: "project", access_label: "项目成员" }, moved_from: here,
        associations: [], can: { move: true, copy: true, use_in_project: true }, open: { project_id: now.project_id, surface: NOTES_PLUGIN_ID, id: object.id } };
    } }] });
  // A Home-kept to-do says which project it belongs to; the reader alone would still hand it over.
  let todoProject = "project";
  const todoReader = defineSubjectContextAction("fixture.todo.subject.read", "todo", "待办", ["notes:read"], "home");
  f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: "efba883a-7685-4698-b35b-47ca86569935", kind: "plugin", title: "Todo" }, definitions: [todoReader],
    handlers: [{ ...todoReader, handle: () => subjectContext({ subject: { kind: "todo", id: "t1" }, revision: "1", title: "Ship it", content: todoProject === "project" ? "ship" : "secret plan of the other project", project_id: todoProject }) }] });
  try {
    f.notes.set("bg", { text: "background", version: 4 });
    f.notes.set("old", { text: "old note", version: 1 });
    const page = { source: { surface: NOTES_PLUGIN_ID, title: "Notes" }, object: { kind: "note", id: "bg", version: 4, title: "background" }, captured_at: new Date().toISOString() };
    const sent = await f.service.send({ text: "看看这两条", request_id: "req-00000131", context: page,
      materials: [{ material_id: "m1", kind: "object", title: "old note", explicit: true, object: { kind: "note", id: "old", version: 1 }, text: "old note" },
        { material_id: "m2", kind: "object", title: "Ship it", explicit: true, object: { kind: "todo", id: "t1", version: 1 }, text: "ship" }] }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "first round");

    // The person moves one note to another project and deletes the other, in their plugins.
    f.notes.delete("bg"); where.set("bg", { project_id: "other", title: "Other project" });
    f.notes.delete("old");
    todoProject = "other"; where.set("t1", { project_id: "other", title: "Other project" });
    const view = await f.service.read(sent.work.work_id);
    const states = view.objects.map(object => [object.relation, object.subject.id, object.state, object.title, object.moved_to ?? null, object.open ?? null]);
    assert.deepEqual(states, [
      ["origin", "bg", "moved", "background", { title: "Other project", kind: "project" }, null],
      // Deleted since: named as it was last read, never by its identifier.
      ["material", "old", "missing", "old note", null, null],
      ["material", "t1", "moved", "Ship it", { title: "Other project", kind: "project" }, null],
    ]);

    // Continued from the page that still shows the moved note: the round hears where it went, and nothing of its body.
    await f.service.send({ work_id: sent.work.work_id, text: "继续", request_id: "req-00000132", context: page }, { project_ref: f.project });
    await until(async () => { const v = await f.service.read(sent.work.work_id); return v.rounds.length === 2 && v.work.state === "completed"; }, "second round");
    assert.equal(f.requests.length, 2);
    const body = f.requests[1], raw = JSON.stringify(body);
    const { data, role } = roundParts(body);
    const objects = roundMaterial(raw, "objects");
    assert.deepEqual(objects.map(({ relation, id, state, title, moved_to }: Record<string, unknown>) =>
      [relation, id, state, title, moved_to ?? null]), states.map(state => state.slice(0, 5)));
    assert.deepEqual(roundMaterial(raw, "object-bg"), { title: "background", moved_to: { kind: "project", title: "Other project" } });
    assert.doesNotMatch(data, /不要在这里重新创建|do not recreate/);
    assert.match(role, /If the work's object was deleted or moved, report its state first; do not recreate it or write back old content unless explicitly asked\./);
    assert.doesNotMatch(raw, /secret plan of the other project/, "a Home object of another project is not read from here");
  } finally { await f.close(); }
});

test("a plugin list or an object that could not be read for a round has not ended: what was told of it stands", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [() => reply(undefined, "看过了。"), () => reply(undefined, "还在。")]);
  let failing = false;
  const { scopeActions } = f.ports;
  f.ports.spacePlugins = () => { if (failing) throw new Error("The list cannot be read"); return { in_use: [{ plugin_id: NOTES_PLUGIN_ID, name: "Notes", summary: "Short notes" }], can_be_added: [] }; };
  // The note stands: the knowledge service, asked as the round starts, says so. Only its owner cannot be read.
  f.ports.scopeActions = async (...asked) => { const actions = await scopeActions!(...asked); return { ...actions, invoke: async (reference, input) => {
    if (reference.capability_id === knowledgeActions.outline.capability_id) return {};
    if (failing && (input as { subject_id?: string }).subject_id === "bg") throw new Error("The note cannot be read");
    return actions.invoke(reference, input); } }; };
  try {
    f.notes.set("bg", { text: "background", version: 4 });
    const object = { kind: "note", id: "bg", version: 4, title: "background" }, context = { source: { surface: NOTES_PLUGIN_ID, title: "Notes" }, object, captured_at: new Date().toISOString() };
    const sent = await f.service.send({ text: "看看", request_id: "req-00000141", context }, { project_ref: f.project });
    const done = (rounds: number) => until(async () => { const v = await f.service.read(sent.work.work_id); return v.rounds.length === rounds && v.work.state === "completed"; }, `round ${rounds}`);
    await done(1);
    const first = JSON.stringify(f.requests.at(-1)), told = ["space", "object-bg"].map(id => roundMaterial(first, id));
    assert.deepEqual([told[0].in_use[0].name, told[1].content], ["Notes", "background"]);
    failing = true;
    await f.service.send({ work_id: sent.work.work_id, text: "还在吗", request_id: "req-00000142", context }, { project_ref: f.project });
    await done(2);
    const second = JSON.stringify(f.requests.at(-1));
    for (const [at, id] of ["space", "object-bg"].entries()) assert.deepEqual([roundMaterial(second, id), roundMaterial(second, `${id}:unread`)], [told[at], { unavailable: true, told_before: "stands" }], id);
  } finally { await f.close(); }
});

test("a subject reader may live in the Home and accept schema extensions without breaking the protocol", async () => {
  const { SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_OUTPUT_SCHEMA } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const { inspectActionDeclarations } = await import("@molis-ai/molis-work-plugin-sdk");
  const home = defineSubjectContextAction("fixture.calendar.subject.read", "calendar_item", "日历事项", ["calendar:read"], "home");
  assert.equal(home.action.scope, "home");
  assert.deepEqual(inspectActionDeclarations([home], undefined), []);
  // SLIM-20-L1-ci: fields may extend the protocol, but a caller can use the shared input alone and rely on the nested result.
  const input = { ...SUBJECT_CONTEXT_INPUT_SCHEMA, properties: { ...SUBJECT_CONTEXT_INPUT_SCHEMA.properties, style: { type: "string", maxLength: 15 } } };
  const result = { ...SUBJECT_CONTEXT_OUTPUT_SCHEMA, properties: { ...SUBJECT_CONTEXT_OUTPUT_SCHEMA.properties, rating: { type: "number" } } };
  const check = (input_schema: object, output_schema: object) => inspectActionDeclarations([{ ...subject, action: { ...subject.action, input_schema, output_schema } }], undefined);
  assert.deepEqual(check(input, result), []);
  assert.match(check({ ...input, required: ["subject_id", "style"] }, result).join(), /subject context v1 input\/output contract/);
  // The page position is the shared cursor (`{ cursor, page_size }`): redeclaring it with another type leaves the protocol.
  assert.match(check({ ...input, properties: { ...input.properties, cursor: { type: "number" } } }, result).join(), /subject context v1 input\/output contract/);
  const malformedSubject = { ...result.properties.subject, properties: { ...result.properties.subject.properties, id: { type: "number" } } };
  assert.match(check(input, { ...result, properties: { ...result.properties, subject: malformedSubject } }).join(), /subject context v1 input\/output contract/);
  const wrong = { ...subject, action: { ...subject.action, output_schema: { type: "object" } } };
  assert.equal(inspectActionDeclarations([wrong], undefined).length, 1);
});

test("STRIP-05: the Host keeps a landing only in the object the Send carries and at a position it knows; then the round is told it as facts", { timeout: 60_000 }, async t => {
  const f = await fixture(t, []);
  try {
    f.notes.set("bg", { text: "background", version: 4 });
    // Another note its owner can read: only the object match keeps a landing in it out of the round.
    f.notes.set("other", { text: "other note", version: 1 });
    const landing = (id: string, position: string) => ({ plugin_id: NOTES_PLUGIN_ID, object: { kind: "note", id }, position, heading_path: ["步骤"], before: "第二步，" });
    const asked = async (text: string, context: Record<string, unknown>) => {
      await f.service.send({ text, request_id: `req-${text}`, context: { source: { surface: NOTES_PLUGIN_ID, title: "Notes" }, captured_at: new Date().toISOString(), ...context } } as never, { project_ref: f.project });
      return JSON.stringify(await until(() => f.requests.find(body => JSON.stringify(body).includes(text)), text));
    };
    const prefix = "p".repeat(200), full = prefix + "/actual";
    f.notes.set(prefix, { text: "WRONG_SHORT_OBJECT", version: 1 });
    f.notes.set(full, { text: "所有者が確認した名前", version: 2 });
    const exact = await asked("landing-long-id", { object: { kind: "note", id: full }, landing: landing(full, "cursor") });
    assert.doesNotMatch(exact, /WRONG_SHORT_OBJECT/);
    assert.deepEqual(roundMaterial(exact, "landing"), {
      source: "page", object: { label: "所有者が確認した名前", kind: "note", id: full }, position: "cursor", heading_path: ["步骤"], before: "第二步，",
    });
    const object = { object: { kind: "note", id: "bg", version: 4, title: "background" } };
    const told = await asked("landing-kept", { ...object, landing: landing("bg", "cursor") });
    assert.deepEqual(roundMaterial(told, "landing"), {
      source: "page", object: { label: "background", kind: "note", id: "bg" }, position: "cursor", heading_path: ["步骤"], before: "第二步，",
    });
    assert.equal(roundMaterial(await asked("landing-other-object", { ...object, landing: landing("other", "cursor") }), "landing"), undefined,
      "a landing in another object than the one the Send carries is dropped");
    assert.equal(roundMaterial(await asked("landing-no-object", { landing: landing("bg", "cursor") }), "landing"), undefined,
      "a landing without the object going with the Send is dropped");
    const inherited = await asked("landing-prototype-key", { ...object, landing: landing("bg", "constructor") });
    assert.equal(roundMaterial(inherited, "landing"), undefined, "a position outside the surface contract is dropped");
    assert.doesNotMatch(inherited, /function Object/);
  } finally { await f.close(); }
});

// Decision 91: what the person selected at the landing goes to the round whole, in parts the runtime takes, and its headings and object name stay as written.
test("decision 91 a landing keeps the selection, headings and object name whole and reaches the round in parts that join back to it", async () => {
  const selected = "选中的文字 🟢\n".repeat(9_000), headings = ["第一章 🟢", "一节", "二节", "三节", "四节", "五节", `很长的小节标题${"题".repeat(300)}`];
  const title = `对象🟢${"名".repeat(300)}`;
  const object = { kind: "note", id: "n1", title };
  const context = { source: { surface: NOTES_PLUGIN_ID }, object, captured_at: "2026-12-09T00:00:00.000Z",
    landing: { plugin_id: NOTES_PLUGIN_ID, object, position: "selection" as const, heading_path: headings, selected } };
  const landing = checkLanding(context).landing!;
  assert.deepEqual([landing.selected, landing.heading_path, landing.object.title], [selected, headings, title]);
  const parts = await landingMaterials({ readReferences: async () => [{ label: title }] }, "project", { ...context, landing }, () => ({}));
  assert.ok(parts.length > 1, "longer than one material: split");
  assert.ok(parts.every(part => part.text.length <= MATERIAL_PART_UNITS));
  const all = parts.map(part => part.text).join("");
  const split = all.indexOf("\n\n");
  assert.deepEqual(JSON.parse(all.slice(0, split)), { source: "page", object: { label: title, kind: "note", id: "n1" },
    position: "selection", heading_path: headings });
  assert.equal(all.slice(split + 2), selected, "the parts joined hold the selection whole");
  assert.deepEqual(await landingMaterials({ readReferences: async () => [null] }, "project", { ...context, landing }, () => ({})), []);
  // The saved object's words stay while it can be read; edits nobody saved, and a selection of no object, are lent to the round alone.
  assert.deepEqual([parts[0]!.quotes?.map(one => one.subject), parts[0]!.this_round_only], [[{ kind: "note", id: "n1" }], undefined]);
  const [unsaved] = await landingMaterials({ readReferences: async () => [{ label: title }] }, "project", { ...context, landing, unsaved: true }, () => ({}));
  assert.deepEqual([unsaved!.this_round_only, unsaved!.quotes], [true, undefined]);
  assert.deepEqual(afterItsPage({ source: context.source, selection: { text: "x" }, captured_at: context.captured_at }, () => ({})), { this_round_only: true });
});

// 120-3: under each attachment the page says what the round's own record proves, and only once the round is over.
test("120-3: an attachment says whether a reply cites it, the AI opened it or never did; what came with a later message is not judged", { timeout: 60_000 }, async t => {
  const long = (name: string) => `${name}\n` + "一行内容\n".repeat(20_000), seen: Array<string | undefined>[] = [];
  let f: Awaited<ReturnType<typeof fixture>>, work = "";
  const uses = async () => (await f.service.read(work)).rounds[0]!.materials.map(item => item.use);
  const answer = async (body: unknown) => {
    seen.push(await uses());
    const cited = JSON.stringify(body).match(/#ref-[\w-]+-1-L1/u)?.[0];
    assert.ok(cited, "the short text came with an address to cite");
    return reply(undefined, `按[票价表](${cited})写好了。`);
  };
  f = await fixture(t, [
    async () => {
      // What a message sent meanwhile brings joins the round it was given to.
      f.store.joinRound(work, (await f.service.read(work)).rounds[0]!.run_id, { material_id: "later", kind: "text", title: "补充", explicit: true, text: "现场只收现金" });
      return reply({ name: "read-round-text", input: { id: "material-opened", offset: 0 } });
    },
    answer,
  ]);
  try {
    const text = (material_id: string, content: string) => ({ material_id, kind: "text" as const, title: material_id, explicit: true, text: content });
    work = (await f.service.send({ text: "写票价说明", request_id: "req-00000901", materials: [text("cited", "成人票 60 元"), text("opened", long("场地")), text("unopened", long("往年")), text("given", "周六晚上")] }, { project_ref: f.project })).work.work_id;
    const view = await until(async () => { const v = await f.service.read(work); return v.work.state === "completed" ? v : undefined; }, "the round's end");
    assert.deepEqual(seen, [Array(seen[0]!.length).fill(undefined)], "nothing is settled while the round goes on");
    const said = Object.fromEntries(view.rounds[0]!.materials.map(item => [item.material_id, item.use]));
    assert.deepEqual(said, { cited: "cited", opened: "opened", unopened: "unopened", given: "given", later: undefined });
  } finally { await f.close(); }
});

test("120-3: nothing is said of an attachment the record cannot settle: only its name was given, or a step read something and does not say what", { timeout: 60_000 }, async t => {
  const long = "往年方案\n" + "一行内容\n".repeat(20_000), note = (id: string, text?: string) => ({ material_id: id, kind: "object" as const, title: id, explicit: true, object: { kind: "note", id }, ...(text ? { text } : {}) });
  const f = await fixture(t, [
    () => reply(undefined, "写好了。"),
    () => reply({ name: "read-capability", input: { ...ref("fixture.notes.subject.read"), input: { subject_id: "long" } } }),
    () => reply(undefined, "又看了一遍。"),
  ]);
  try {
    f.notes.set("long", { text: long, version: 1 }); f.notes.set("named", { text: "短", version: 1 });
    let work: string | undefined;
    const uses = async (request_id: string) => {
      const sent = await f.service.send({ ...(work ? { work_id: work } : {}), text: "写票价说明", request_id, materials: [note("long", long), note("named")] }, { project_ref: f.project });
      work = sent.work.work_id;
      const round = await until(async () => { const v = await f.service.read(work!); return v.work.state === "completed" && v.rounds.at(-1)!.run_id === sent.run_id ? v.rounds.at(-1) : undefined; }, "the round's end");
      return Object.fromEntries(round.materials.map(item => [item.material_id, item.use]));
    };
    assert.deepEqual(await uses("req-00000903"), { long: "unopened", named: undefined });
    assert.deepEqual(await uses("req-00000904"), { long: undefined, named: undefined }, "its owner was asked for a text, and the record does not name which");
  } finally { await f.close(); }
});

test("120-3: a conversation goes by the person's words only until it is named, and says so to its object's page from the start", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [() => reply(undefined, "好。")]);
  try {
    f.notes.set("n1", { text: "底稿", version: 1 });
    const words = "把和供应商吵架的事也写进去", unnamed = async () => (await f.service.reads.related("project", { kind: "note", id: "n1" })).map(row => row.unnamed);
    // A work stands with its object before its first round is kept, and stays so when that round cannot start.
    const early = f.store.create({ actor_id: "web-user", title: words, title_is_words: true, scope: "project", origin: null, project_ref: f.project });
    f.store.relations.link({ work_id: early.work_id, project_id: "project" }, "origin", { kind: "note", id: "n1", revision: "1" }, "test");
    assert.deepEqual(await unnamed(), [true]);
    await f.service.rename(early.work_id, words);
    assert.deepEqual(await unnamed(), [undefined], "named by the person, even with the same words, it has a name");
  } finally { await f.close(); }
});
