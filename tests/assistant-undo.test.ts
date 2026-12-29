import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantService } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantRoundActions } from "../apps/local-host/dist/assistant/assistant-round-actions.js";
import { actionKey } from "../apps/local-host/dist/assistant/change-undos.js";
import { capabilityStepReader } from "../apps/local-host/dist/action-words.js";
import { pageText } from "./fixtures/page-text.js";
import { observeRoundCatalog, roundMaterial, roundParts, roundSourceTexts } from "./fixtures/round-parts.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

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

const noteSchema = { type: "object", properties: { text: { type: "string", title: "内容" } }, required: ["text"] };
// Saving a note says how it is taken back: remove the note its output names.
const noteAction = { capability_id: "fixture.notes.add", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" };
const add: ActionDefinition = { capability_id: "fixture.notes.add", operation: "command", action: {
  title: "Add a note", description: "Store a note", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: ["notes:write"], subject_kinds: [],
  input_schema: noteSchema, output_schema: { type: "object", properties: { note: { type: "object", properties: { id: { type: "string" } } } } },
  undo: { capability_id: "fixture.notes.remove", input: { note_id: "note.id" } } } };
const remove: ActionDefinition = { capability_id: "fixture.notes.remove", operation: "command", action: {
  title: "Remove a note", description: "Remove a note", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "agent"], permissions: ["notes:write"], subject_kinds: [],
  input_schema: { type: "object", properties: { note_id: { type: "string" } }, required: ["note_id"] } } };

test("an undo is declared only on a change that can be taken back, pointing at its input in the output", () => {
  assert.deepEqual(inspectActionDeclarations([add, remove], []), []);
  const onQuery = { ...add, operation: "query" as const };
  assert.match(inspectActionDeclarations([onQuery], []).join(), /undo must be a reversible command/);
  const irreversible = { ...add, action: { ...add.action, effect: "destructive" as const } };
  assert.match(inspectActionDeclarations([irreversible], []).join(), /undo must be a reversible command/);
  const badPath = { ...add, action: { ...add.action, undo: { capability_id: "fixture.notes.remove", input: { note_id: "not a path" } } } };
  assert.match(inspectActionDeclarations([badPath], []).join(), /undo must be a reversible command/);
});

test("a change that can be undone runs when asked without a confirmation, and the person can take it back once; set to confirm each time it asks first", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-undo-"));
  const notes = new DatabaseSync(":memory:");
  notes.exec("CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project", storage_key: "memory:project" };
  let next = 0;
  const unregister = local.actionRegistry(project).registerProvider({ provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, definitions: [add, remove],
    handlers: [{ ...add, handle(_context, input) { const id = `note-${++next}`; notes.prepare("INSERT INTO notes VALUES (?, ?)").run(id, (input as { text: string }).text); return { note: { id } }; } },
      { ...remove, handle(_context, input) { notes.prepare("DELETE FROM notes WHERE id = ?").run((input as { note_id: string }).note_id); return { removed: true }; } }] });
  const script: Array<(body: any) => Response> = [
    () => reply({ name: "change-reversible", input: { capability_id: "fixture.notes.add", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "周三前交方案" } } }),
    () => reply(undefined, "记下了，可以在工作面板撤销。"),
    () => reply(undefined, "好的，不再记这条。"),
    // Second work, after the person asks to confirm this capability each time: the direct route is refused, the ordinary one asks.
    () => reply({ name: "change-reversible", input: { capability_id: "fixture.notes.add", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "周五复盘" } } }),
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.add", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "周五复盘" } } }),
    () => reply(undefined, "已提交，等你确认。"),
  ];
  const requests: string[] = [];
  let turn = 0;
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    requests.push(body);
    return (script[turn++] ?? (() => reply()))(JSON.parse(body));
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-undo-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => store.disabledActions("web-user"), undefined, (view, input, output) => service.outcomes.recordResult(work, view, input, output),
      undefined, undefined, undefined, () => store.confirmAlways("web-user")),
    // The person's own actions, for taking a change back by their click.
    scopeActions: async () => ({ discover: async () => local.actionClient(project).discover({ actor_id: "web-user", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:write"] }),
      invoke: async (action, input) => local.actionClient(project).invoke({ actor_id: "web-user", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:write"] }, action, input) }),
    projectTitle: async () => "Fixture project", timeZone: "Asia/Shanghai" }, "web-user");
  try {
    const capabilities = observeRoundCatalog(t, host, "capabilities");
    const sent = await service.send({ text: "记一下：周三前交方案", request_id: "undo-send-1" }, { project_ref: project });
    await until(() => requests[0], "first request");
    const direct = (body: string) => JSON.parse(capabilities(body)!).available.find(
      (row: { provider_id: string; capability_ids?: string[] }) =>
        row.provider_id === "51356ef3-5972-4da7-acd6-9636384c01ff" && row.capability_ids?.includes("fixture.notes.add"),
    )?.direct_with_undo;
    assert.equal(direct(requests[0]!), true, "the directory marks what may run without asking");
    assert.ok(JSON.parse(requests[0]!).tools.some((tool: { name: string }) => tool.name === "change-reversible"), JSON.stringify(JSON.parse(requests[0]!).tools.map((tool: { name: string }) => tool.name)));
    const done = await until(async () => { const v = await service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "round");
    assert.equal(done.reviews.length, 0, "nothing waited for a confirmation");
    assert.deepEqual(done.rounds[0]!.activity.map(item => `${item.verb}:${item.state}`), ["change:completed"], JSON.stringify(done.rounds[0]!.activity));
    assert.equal(notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
    assert.deepEqual(done.undoable?.map(item => [item.title, item.state]), [["Notes · Add a note", "available"]]);
    // The page that owns the note rereads once it is taken back: the view names the capability that takes it back.
    assert.equal(done.undoable![0]!.capability_id, "fixture.notes.remove");

    // Taken back once, by the person's click; the owner's own undo runs, and a second click is refused.
    const undone = await service.outcomes.undo(sent.work.work_id, done.undoable![0]!.undo_id);
    assert.equal(notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    assert.equal(undone.undoable![0]!.state, "undone");
    await assert.rejects(service.outcomes.undo(sent.work.work_id, done.undoable![0]!.undo_id), { code: "assistant.state", text_key: "workbench.assistant.error.undone" });
    // What became of a change stays with the round that made it, however many come after.
    const kept = store.undos("web-user", sent.work.work_id)[0]!;
    for (let n = 0; n < 12; n++) store.saveUndo(store.get("web-user", sent.work.work_id), { ...kept, undo_id: `later-${n}`, state: "available" });
    assert.deepEqual((await service.read(sent.work.work_id)).undoable!.slice(0, 1).map(item => [item.undo_id, item.state]), [[kept.undo_id, "undone"]]);
    // The next round of the work hears it was taken back, once.
    await service.send({ text: "好", request_id: "undo-send-1b", work_id: sent.work.work_id }, {});
    await until(async () => { const v = await service.read(sent.work.work_id); return v.rounds.length === 2 && v.work.state === "completed"; }, "second round");
    assert.deepEqual(roundMaterial(requests.at(-1)!, "undone"), [{ action: noteAction, undone_at: undone.undoable![0]!.undone_at }],
      "the next round sees the actual reversal and its time");

    // Set to confirm each time: the same change is no longer marked, the direct route is refused and the ordinary one asks.
    store.setConfirmAlways("web-user", actionKey({ capability_id: "fixture.notes.add", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" }), true);
    const again = await service.send({ text: "记一下：周五复盘", request_id: "undo-send-2" }, { project_ref: project });
    const waiting = await until(async () => { const v = await service.read(again.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    assert.equal(direct(requests.at(-1)!), false, "the same capability now requires review");
    assert.equal(waiting.rounds[0]!.activity[0]!.state, "failed", "the direct route is refused for it");
    assert.equal(notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "nothing ran before the person confirms");
  } finally { unregister(); service.continuations.close(); await adapter.close(); await local.close(); notes.close(); await rm(home, { recursive: true, force: true }); }
});

test("an undo says whether it takes back the making of the object or an edit of it, also when one round did both", () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, host: async () => { throw new Error("not used"); }, authority: async () => { throw new Error("not used"); } }, "web-user");
  const work = store.create({ actor_id: "web-user", title: "交接", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const about = (definition: ActionDefinition, more: object) => ({ ...definition, action: { ...definition.action, subject_kinds: ["note"], result_subject: { id: "note.id", revision: "note.version" }, ...more },
    provider: { provider_id: noteAction.provider_id, kind: "plugin", title: "Notes" }, availability: { available: true } }) as never;
  const record = (view: never, input: unknown, version: number, call_id: string) => service.outcomes.recordResult(work, view, input, { note: { id: "n1", version } }, true, { run_id: "run-1", call_id });
  record(about(add, { intake: { item_kind: "note" } }), { text: "初稿" }, 1, "c1");
  record(about(add, {}), { id: "n1", text: "改过" }, 2, "c2");
  assert.deepEqual(store.undos("web-user", work.work_id).map(undo => undo.made), [{ run_id: "run-1", kind: "note", id: "n1", change: "created" }, { run_id: "run-1", kind: "note", id: "n1", change: "updated" }]);
});

test("a round that makes exactly an offered undo's change spends that undo: the panel stops offering a take-back that can only fail", () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, host: async () => { throw new Error("not used"); }, authority: async () => { throw new Error("not used"); } }, "web-user");
  const work = store.create({ actor_id: "web-user", title: "今日要闻", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const view = (definition: ActionDefinition) => ({ ...definition, provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true } }) as never;
  service.outcomes.recordResult(work, view(add), { text: "周三前交方案" }, { note: { id: "note-1" } });
  assert.deepEqual(store.undos("web-user", work.work_id).map(undo => undo.state), ["available"]);
  // Another note removed: the offered undo stands.
  service.outcomes.recordResult(work, view(remove), { note_id: "note-9" }, { removed: true });
  assert.deepEqual(store.undos("web-user", work.work_id).map(undo => undo.state), ["available"]);
  // The round removed that very note itself (seen: asked to drop a document it made, it discarded the document).
  service.outcomes.recordResult(work, view(remove), { note_id: "note-1" }, { removed: true });
  assert.deepEqual(store.undos("web-user", work.work_id).map(undo => undo.state), ["undone"]);
});

/** The undo fixture's service over a runtime whose model can be switched off, and a notes provider whose removal takes a moment. */
async function undoFixture(t: import("node:test").TestContext, script: Array<(body: any) => Response>) {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-undo-"));
  const notes = new DatabaseSync(":memory:");
  notes.exec("CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project", storage_key: "memory:project" };
  let next = 0;
  const removes: string[] = [];
  const unregister = local.actionRegistry(project).registerProvider({ provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, definitions: [add, remove],
    handlers: [{ ...add, handle(_context, input) { const id = `note-${++next}`; notes.prepare("INSERT INTO notes VALUES (?, ?)").run(id, (input as { text: string }).text); return { note: { id } }; } },
      { ...remove, async handle(_context, input) {
        removes.push((input as { note_id: string }).note_id);
        await new Promise(resolve => setTimeout(resolve, 30));
        if (!notes.prepare("DELETE FROM notes WHERE id = ?").run((input as { note_id: string }).note_id).changes) throw Object.assign(new Error("note not_found"), { code: "notes.not_found" });
        return { removed: true };
      } }] });
  const requests: string[] = [];
  let turn = 0;
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    requests.push(body);
    return (script[turn++] ?? (() => reply()))(JSON.parse(body));
  }));
  const flags = { model: true }, wordReads: string[] = [];
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-undo-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => flags.model ? { protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" } : null, resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    stepWords: async work => { wordReads.push(work.work_id); return capabilityStepReader({ homeDirectory: home }); },
    authority: async work => assistantRoundActions(local, work, () => store.disabledActions("web-user"), undefined, (view, input, output) => service.outcomes.recordResult(work, view, input, output),
      undefined, undefined, undefined, () => store.confirmAlways("web-user")),
    scopeActions: async () => ({ discover: async () => local.actionClient(project).discover({ actor_id: "web-user", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:write"] }),
      invoke: async (action, input) => local.actionClient(project).invoke({ actor_id: "web-user", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:write"] }, action, input) }),
    projectTitle: async () => "Fixture project", timeZone: "Asia/Shanghai" }, "web-user");
  const noteAdded = () => reply({ name: "change-reversible", input: { capability_id: "fixture.notes.add", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "周三前交方案" } } });
  return { service, store, host, requests, flags, removes, project, notes, noteAdded, wordReads,
    close: async () => { unregister(); service.continuations.close(); await adapter.close(); await local.close(); notes.close(); await rm(home, { recursive: true, force: true }); } };
}

test("an assistant snapshot resolves a round and its changes in the same project and language once", async t => {
  const f = await undoFixture(t, [() => reply()]);
  try {
    const { work: { work_id } } = await f.service.send({ text: "Show changes", request_id: "undo-title" }, { project_ref: f.project });
    await until(async () => (await f.service.read(work_id)).work.state === "completed", "round");
    const work = f.store.get("web-user", work_id);
    for (const id of ["a", "b"]) {
      f.service.outcomes.recordResult(work, { ...add, availability: { available: true },
        provider: { kind: "system", provider_id: "system.notes", title: "Notes", title_text: { owner: "workbench", key: "workbench.provider.action-usages" } },
        action: { ...add.action, title_text: { key: "workbench.capability-library.system-assistant-panel--assistant-panel-send.title" } } }, { text: id }, { note: { id } });
    }
    for (const lang of ["zh", "en", "ja"] as const) {
      f.wordReads.length = 0;
      const result = await inAssistantPage(lang, () => f.service.read(work_id));
      const say = pageText(lang), title = say("workbench.provider.action-usages") + " · " + say("workbench.capability-library.system-assistant-panel--assistant-panel-send.title");
      assert.deepEqual(result.undoable?.map(item => item.title), [title, title]);
      assert.deepEqual(f.wordReads, [work_id]);
      assert.ok(!("undoTitles" in result));
    }
  } finally { await f.close(); }
});

test("W2-18-JOB-03: a round that could not start has told the next one nothing: undone changes, ended background work and settled changes are still to be told", { timeout: 60_000 }, async t => {
  const f = await undoFixture(t, [() => f.noteAdded(), () => reply(undefined, "记下了。"), () => reply(undefined, "好的。"), () => reply(undefined, "好的。")]);
  try {
    const sent = await f.service.send({ text: "记一下：周三前交方案", request_id: "undo-told-1" }, { project_ref: f.project });
    const workId = sent.work.work_id;
    const done = await until(async () => { const v = await f.service.read(workId); return v.work.state === "completed" ? v : undefined; }, "round");
    await f.service.outcomes.undo(workId, done.undoable![0]!.undo_id);
    // Background work that ended (its step on the work's graph, §6.0o) and a change that settled after a stop: both for the next round to hear once.
    const at = new Date().toISOString(), works = f.host.adapter("prologue").collaboration!.boards!, taskboard_id = f.store.get("web-user", workId).taskboard_id!;
    const { node_id } = await works.follow({ taskboard_id, key: `${workId}.research`, job_id: "job-1", title: "Research · Start research", deadline_ms: 3_600_000, every: { first_ms: 60_000, max_ms: 60_000 },
      query: { action: { capability_id: "fixture.jobs.status", provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278" }, input: { id: "job-1" }, path: ["status"], done: ["completed"], failed: ["failed"] } });
    await works.end({ taskboard_id, node_id, note: "不再跟进" });
    f.store.saveUnsettled("web-user", { change_id: "chg-1", work_id: workId, action: noteAction, title: "メモを追加", started_at: at, state: "completed", settled_at: at });
    const untold = () => ({ undos: f.store.undos("web-user", workId).filter(undo => undo.state === "undone" && !undo.told).length, unsettled: f.store.unsettled("web-user", workId, true).length });
    assert.deepEqual(untold(), { undos: 1, unsettled: 1 });

    // The send fails before any round exists (no model): nothing was told.
    f.flags.model = false;
    await assert.rejects(inAssistantPage("zh", () => f.service.send({ text: "继续", request_id: "undo-told-2", work_id: workId }, {})), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
    assert.deepEqual(untold(), { undos: 1, unsettled: 1 }, "a round that never started told nobody");
    assert.equal((await f.service.read(workId)).rounds.length, 1);

    // The next round that does start hears all three, and then they are told.
    f.flags.model = true;
    await f.service.send({ text: "继续", request_id: "undo-told-3", work_id: workId }, {});
    await until(async () => { const v = await f.service.read(workId); return v.rounds.length === 2 && v.work.state === "completed"; }, "second round");
    const beforeRetry = f.requests.at(-1)!;
    const reversal = f.store.undos("web-user", workId)[0]!;
    assert.deepEqual(roundMaterial(beforeRetry, "undone"), [{ action: noteAction, undone_at: reversal.undone_at }]);
    assert.deepEqual(roundMaterial(beforeRetry, "jobs"), [
      { action: { capability_id: "fixture.jobs.status", provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278" }, job_id: "job-1", state: "unchecked" },
    ]);
    assert.deepEqual(roundMaterial(beforeRetry, "unsettled"), [{ action: noteAction, state: "completed" }]);
    // ADH-12: the data says what happened; what follows from it (not redoing, not re-sending) is the role's, said once.
    const round = roundParts(f.requests.at(-1)!);
    assert.doesNotMatch(round.data, /除非用户再次要求|不要重新做|不要再次提交|Do not redo a change|never resubmit it/);
    assert.ok(round.role.includes("Do not redo a change the person undid unless requested again") && round.role.includes("never resubmit it"), "the role says it");
    assert.deepEqual(untold(), { undos: 0, unsettled: 0 }, "told once the round has started");
    await f.service.send({ text: "再继续", request_id: "undo-told-4", work_id: workId }, {});
    await until(async () => { const v = await f.service.read(workId); return v.rounds.length === 3 && v.work.state === "completed"; }, "third round");
    const told = (raw: string, id: string) => roundSourceTexts(raw).filter(text => text.startsWith("{") && JSON.parse(text.split("\n\n", 1)[0]!).material_id === id).length;
    for (const id of ["undone", "jobs", "unsettled"]) assert.deepEqual([told(beforeRetry, id), told(f.requests.at(-1)!, id)], [1, 1], id + " is not repeated");
  } finally { await f.close(); }
});

test("two undo requests at once run the owner's undo once and agree on the outcome; a later failure never overwrites 'undone'", { timeout: 60_000 }, async t => {
  const f = await undoFixture(t, [() => f.noteAdded(), () => reply(undefined, "记下了。")]);
  try {
    const sent = await f.service.send({ text: "记一下：周三前交方案", request_id: "undo-claim-1" }, { project_ref: f.project });
    const workId = sent.work.work_id;
    const done = await until(async () => { const v = await f.service.read(workId); return v.work.state === "completed" ? v : undefined; }, "round");
    const undoId = done.undoable![0]!.undo_id;
    const results = await Promise.allSettled([f.service.outcomes.undo(workId, undoId), f.service.outcomes.undo(workId, undoId)]);
    assert.deepEqual(results.map(result => result.status), ["fulfilled", "fulfilled"], JSON.stringify(results.map(result => result.status === "rejected" ? String(result.reason) : "ok")));
    assert.equal(f.removes.length, 1, "the owner's undo ran once");
    assert.deepEqual(f.store.undos("web-user", workId).map(undo => [undo.state, undo.detail ?? null]), [["undone", null]]);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);

    // The owner cannot take it back, but the round itself had already removed the note meanwhile: the undo is spent, not failed.
    const second = await f.service.send({ text: "再记一条", request_id: "undo-claim-2", work_id: workId }, {});
    assert.equal(second.outcome, "started");
    await until(async () => { const v = await f.service.read(workId); return v.rounds.length === 2 && v.work.state === "completed"; }, "second round");
    const work = f.store.get("web-user", workId);
    const view = { ...remove, provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true } } as never;
    f.service.outcomes.recordResult(work, { ...add, provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true } } as never, { text: "x" }, { note: { id: "note-gone" } });
    const fresh = f.store.undos("web-user", workId).find(undo => undo.state === "available")!;
    const running = f.service.outcomes.undo(workId, fresh.undo_id);
    f.service.outcomes.recordResult(work, view, { note_id: "note-gone" }, { removed: true });
    const settled = await running;
    assert.deepEqual(f.removes, ["note-1"], "the round spent the undo while opening the action, before a second removal could be sent");
    assert.deepEqual(settled.undoable!.find(undo => undo.undo_id === fresh.undo_id)!.state, "undone", "the owner's later 'not found' did not turn a spent undo into a failed one");
    // A genuine failure is still a failure, and can be tried again.
    f.service.outcomes.recordResult(work, { ...add, provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true } } as never, { text: "y" }, { note: { id: "note-gone-2" } });
    const failing = f.store.undos("web-user", workId).find(undo => undo.state === "available")!;
    await assert.rejects(f.service.outcomes.undo(workId, failing.undo_id), { code: "assistant.failed", text_key: "workbench.assistant.error.undo-failed", text_args: { title: failing.title } });
    assert.equal(f.store.undos("web-user", workId).find(undo => undo.undo_id === failing.undo_id)!.state, "failed");
    f.notes.prepare("INSERT INTO notes VALUES ('note-gone-2', 'back')").run();
    await f.service.outcomes.undo(workId, failing.undo_id);
    assert.equal(f.store.undos("web-user", workId).find(undo => undo.undo_id === failing.undo_id)!.state, "undone", "a failed undo can be tried again");
  } finally { await f.close(); }
});

test("F-host-subsystems-02 undo still persists undone after external commit even if the client disconnects", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  let undoCalls = 0;
  let disconnectAfterCommit = false;
  const controller = new AbortController();
  const service = new AssistantService(store, {
    personalSpace,
        host: async () => { throw new Error("not used"); },
    authority: async () => { throw new Error("not used"); },
    scopeActions: async () => ({
      discover: async () => [],
      invoke: async () => {
        undoCalls += 1;
        if (disconnectAfterCommit) controller.abort(new Error("client disconnected"));
        return { removed: true };
      },
    }),
  }, "web-user");
  try {
    const work = store.create({ actor_id: "web-user", title: "断连撤销", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    const view = { ...add, provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true } } as never;
    service.outcomes.recordResult(work, view, { text: "只撤销一次" }, { note: { id: "note-disconnect" } });
    const [record] = store.undos("web-user", work.work_id);
    assert.ok(record);
    disconnectAfterCommit = true;
    await service.outcomes.undo(work.work_id, record.undo_id, {
      project_id: personalPartition.project_id,
      entry: undefined,
      signal: controller.signal,
      beforeEffect: async () => controller.signal.throwIfAborted(),
      assertCurrent: () => controller.signal.throwIfAborted(),
    });
    assert.equal(undoCalls, 1);
    assert.equal(store.undos("web-user", work.work_id)[0]!.state, "undone", "committed undo must be persisted despite post-commit disconnect");
    await assert.rejects(service.outcomes.undo(work.work_id, record.undo_id), { code: "assistant.state", text_key: "workbench.assistant.error.undone" });
    assert.equal(undoCalls, 1, "retry must not re-run an already committed undo");
  } finally {
    service.continuations.close();
  }
});
