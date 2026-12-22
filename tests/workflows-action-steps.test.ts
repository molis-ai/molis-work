import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { WORKFLOWS_ACTION_PERMISSIONS, WORKFLOWS_PLUGIN_ID, workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { openWorkflowsStore } from "./fixtures/plugin-home-stores.js";
import { scheduleActions } from "@molis-ai/molis-work-plugin-schedule";
import { defineAction, definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { serveTestHost } from "./fixtures/test-home.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { installRecordsOf } from "./fixtures/plugin-installations.js";

test("a workflow step runs any registered action — even one the Host never heard of — by mapping handed-over fields", { timeout: 120_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), "workflows-action-steps-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  // The Home is served so that the project and the MCP client's grant are made the way a person makes them; this file keeps its own host (it needs `src` types of the workflows runtime).
  const served = await serveTestHost(t, { home, host });
  const { project_id: PROJECT, database_path: dbPath, reference } = await served.createProject("工作流动作步骤", ["feed", "workflows"].map(builtinPluginUuid));
  const seed = new LocalProjectDatabase(dbPath);
  const source = (await createLocalFeedSourceService(seed.db, PROJECT).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
  createLocalFeedApplication(seed.db).ingestItem({ source, externalId: "bug", title: "导出失败", summary: "客户反馈", body: "客户的周报导出一直失败。", occurredAt: new Date().toISOString(), attention: false });
  seed.close();

  // A plugin the Host code knows nothing about: its manifest and handler are all it takes.
  const TICKETS_PLUGIN_ID = "3d929e86-b096-4214-b2d1-5ff786680be5";
  const tickets: { title: string; detail: string; priority: string }[] = [];
  let failNext = false;
  let pauseTicket: (() => Promise<void>) | undefined;
  let failAfterWrite: string | undefined;
  // The owner's own undo: the ticket it took back, and a refusal when the ticket changed since.
  const discarded: number[] = [];
  let refuseDiscard = false;
  let failDiscardAfterWrite = false;
  let pauseDiscard: (() => Promise<void>) | undefined;
  let afterDiscard: (() => void) | undefined;
  const notes: string[] = [];
  const create = defineAction<{ title: string; detail?: string; priority: "low" | "high" }, { ticket_id: number; note?: string; trace?: string }>({ capability_id: "fixture.tickets.create", operation: "command",
    action: { title: "新建工单", description: "在工单插件里建一张工单", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp"], permissions: ["tickets:write"],
      subject_kinds: ["ticket"], result_view: { summary: "工单已创建", title_pointer: "/missing_title", text_pointer: "/note",
        link: { label: "打开工单", href_template: `/projects/{project_id}/?openPlugin=${TICKETS_PLUGIN_ID}&openItem={/ticket_id}` } }, input_schema: { type: "object", properties: { title: { type: "string", minLength: 1, description: "工单标题" }, detail: { type: "string" },
        priority: { type: "string", enum: ["low", "high"] } }, required: ["title", "priority"] },
      output_schema: { type: "object", properties: { ticket_id: { type: "integer" }, note: { type: "string" }, trace: { type: "string" } }, required: ["ticket_id"] },
      undo: { capability_id: "fixture.tickets.discard", input: { ticket_id: "ticket_id" } } } },
    async (_context, input) => {
      await pauseTicket?.();
      if (failNext) { failNext = false; throw new Error("工单系统超时"); }
      tickets.push({ title: input.title, detail: input.detail ?? "", priority: input.priority });
      if (failAfterWrite) { const code = failAfterWrite; failAfterWrite = undefined; throw new ActionError(code, "工单已写入，后续步骤失败", { text_key: "" }); }
      return { ticket_id: tickets.length, ...(tickets.length === 1 ? { note: "工单正文".repeat(1500), trace: "内部诊断".repeat(6000) } : {}) };
    });
  const discard = defineAction<{ ticket_id: number }, { ok: true }>({ capability_id: "fixture.tickets.discard", operation: "command",
    action: { title: "撤回工单", description: "撤回刚建的工单", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp"], permissions: ["tickets:write"],
      subject_kinds: ["ticket"], input_schema: { type: "object", properties: { ticket_id: { type: "integer" } }, required: ["ticket_id"] },
      output_schema: { type: "object", properties: { ok: { const: true } }, required: ["ok"] } } },
    async (_context, input) => {
      await pauseDiscard?.();
      if (refuseDiscard) throw new ActionError("fixture.tickets.changed", "工单之后又改过，不能撤回", { kind: "conflict", text_key: "tickets.error.changed" });
      discarded.push(input.ticket_id);
      if (failDiscardAfterWrite) { failDiscardAfterWrite = false; throw new Error("工单系统没有应答"); }
      afterDiscard?.();
      return { ok: true as const };
    });
  // An undo a workflow cannot reach: its command is not offered to the workflow audience, so the step keeps no undo.
  const note = defineAction<{ title: string }, { note_id: number }>({ capability_id: "fixture.tickets.note", operation: "command",
    action: { title: "记一笔", description: "在工单插件里记一笔", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "workflow"], permissions: ["tickets:write"],
      subject_kinds: ["ticket"], input_schema: { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"] },
      output_schema: { type: "object", properties: { note_id: { type: "integer" } }, required: ["note_id"] },
      undo: { capability_id: "fixture.tickets.unnote", input: { note_id: "note_id" } } } },
    async (_context, input) => { notes.push(input.title); return { note_id: notes.length }; });
  const unnote = defineAction<{ note_id: number }, { ok: true }>({ capability_id: "fixture.tickets.unnote", operation: "command",
    action: { title: "撤回记录", description: "撤回刚记的一笔", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: ["tickets:write"],
      subject_kinds: ["ticket"], input_schema: { type: "object", properties: { note_id: { type: "integer" } }, required: ["note_id"] },
      output_schema: { type: "object", properties: { ok: { const: true } }, required: ["ok"] } } },
    async () => ({ ok: true as const }));
  const plugin = definePlugin({ manifest: { plugin_uuid: TICKETS_PLUGIN_ID, name: "工单",
    publisher: { publisher_id: "test" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "tickets:write", reason: "建工单" }], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [create.definition, discard.definition, note.definition, unnote.definition] },
    async start() { return { actions: [create.handler, discard.handler, note.handler, unnote.handler] }; } });
  // Its release is archived as a real install keeps one: a presentation check reads every installed plugin's declared actions and
  // refuses an installation whose Manifest it cannot read, which would keep Feed (it declares a presentation) from starting.
  const runtime = await host.withProject(reference, project =>
    new PluginRuntime(installRecordsOf(project.store.db), undefined, { owners: ISOLATED_OWNERS, actions: { registry: host.actionRegistry(reference), project_id: PROJECT } }),
  );
  const installed = runtime.install({ definition: plugin, deployment: "local", grants: ["tickets:write"] }).install;
  await runtime.start(installed.install_id);

  const caller = { actor_id: "web-user", project_id: PROJECT, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: [...WORKFLOWS_ACTION_PERMISSIONS, ...(await host.localPersonContext(reference)).permissions, "schedule:read", "schedule:write", "tickets:write"] };
  const actions = bindActionClient(host.actionClient(reference), () => caller);
  try {
    const offered = await workflowChoices(cursor => actions.invoke(w.actionSteps, { cursor }));
    const ticketStep = offered.find(row => row.ref.capability_id === "fixture.tickets.create")!;
    const scheduleStep = offered.find(row => row.ref.capability_id === scheduleActions.create.capability_id)!;
    assert.ok(ticketStep && scheduleStep, "the directory decides which steps exist");
    assert.equal(ticketStep.group, "工单");
    assert.deepEqual(ticketStep.fields.map(field => [field.name, field.required]), [["title", true], ["detail", false], ["priority", true]]);
    assert.ok(!offered.some(row => row.ref.capability_id.startsWith("workflows.")), "a workflow does not offer its own management");

    const station = (step: typeof ticketStep, mapping: Record<string, unknown>) => ({ plugin: "action", action: { ref: step.ref, title: step.title, group: step.group, mapping } });
    const template = { kind: "function", title_template: "工单：{title}", body_template: "{body}", instructions: "" };
    const pass = { kind: "function", title_template: "", body_template: "{body}", instructions: "" };
    const chain = (ticketMapping: Record<string, unknown>) => ({ stations: [{ plugin: "feed" }, station(ticketStep, ticketMapping),
      station(scheduleStep, { title: { from: "title" }, instructions: { from: "body" }, at: { value: "2031-01-06T09:00:00+08:00" } })], links: [template, pass] });
    const priority = { action: ticketStep.title, field: "priority" };
    await assert.rejects(actions.invoke(w.create, { title: "缺字段", chain: chain({ title: { from: "title" } }) }),
      { code: "workflows.not_ready", text_key: "workflows.error.action-field-required", text_args: priority });
    await assert.rejects(actions.invoke(w.create, { chain: { stations: [{ plugin: "feed" },
      { plugin: "action", action: { ref: ticketStep.ref, mapping: { title: { from: "title" } } } }], links: [pass] } }),
      { code: "workflows.not_ready", text_key: "workflows.error.action-field-required", text_args: priority }, "use the action title from the directory when the step has none");
    await assert.rejects(actions.invoke(w.create, { title: "越界", chain: chain({ title: { from: "title" }, priority: { value: "urgent" } }) }),
      { code: "workflows.not_ready", text_key: "workflows.error.action-field-choice", text_args: priority });
    await assert.rejects(actions.invoke(w.create, { title: "动作不能开头", chain: { stations: [station(ticketStep, { title: { from: "title" }, priority: { value: "low" } }), { plugin: "feed" }], links: [pass] } }),
      { code: "workflows.invalid", text_key: "workflows.step.start-with-picker" });
    const { workflow } = await actions.invoke(w.create, { title: "反馈建单并提醒", chain: chain({ title: { from: "title" }, detail: { from: "body" }, priority: { value: "high" } }) });

    const item = (await actions.invoke(w.stationItems, { plugin: "feed" })).items[0]!;
    const run = (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance;
    const afterTicket = (await actions.invoke(w.continue, { id: run.instance_id })).instance;
    assert.deepEqual(tickets, [{ title: "工单：导出失败", detail: "客户的周报导出一直失败。", priority: "high" }]);
    // B-1: a step keeps the whole result it was given, however long (no 20 KB cut-off); the next step and the run page read all of it.
    assert.deepEqual(afterTicket.steps[1]!.result, { ticket_id: 1, note: "工单正文".repeat(1500), trace: "内部诊断".repeat(6000) });
    assert.deepEqual(afterTicket.steps[1]!.result_presentation, { summary: "工单已创建", text: "工单正文".repeat(1500), link: { label: "打开工单", href: `/projects/${PROJECT}/?openPlugin=${TICKETS_PLUGIN_ID}&openItem=1` } });
    const reopened = openWorkflowsStore(home, PROJECT);
    try {
      const stored = reopened.instance(run.instance_id).steps[1]!;
      assert.deepEqual(stored.result_presentation, afterTicket.steps[1]!.result_presentation);
      assert.deepEqual(stored.result, afterTicket.steps[1]!.result, "and the store keeps it whole");
    } finally { reopened.close(); }
    const done = (await actions.invoke(w.continue, { id: run.instance_id })).instance;
    assert.equal(done.status, "done");
    const tasks = (await actions.invoke(scheduleActions.list, {})).items;
    assert.deepEqual(tasks.map(task => [task.title, task.instructions, task.next_at]), [["工单：导出失败", "客户的周报导出一直失败。", "2031-01-06T01:00:00.000Z"]]);

    // The ticket step keeps its owner's undo, read from what it returned; the schedule step declares none and keeps none.
    assert.equal(done.steps[1]!.undo?.reference.capability_id, "fixture.tickets.discard");
    assert.deepEqual(done.steps[1]!.undo?.input, { ticket_id: 1 });
    assert.equal(done.steps[2]!.undo, undefined);
    await assert.rejects(actions.invoke(w.undoStep, { id: run.instance_id, step: 2 }), { code: "workflows.invalid" });
    // Undoing calls the owner's own command with that input and marks only this step; the later step and its result stay.
    const undone = (await actions.invoke(w.undoStep, { id: run.instance_id, step: 1 })).instance;
    assert.deepEqual(discarded, [1]);
    assert.ok(undone.steps[1]!.undone_at);
    assert.equal(undone.status, "done");
    assert.deepEqual(undone.steps[2]!.result, done.steps[2]!.result);
    assert.equal(undone.steps[2]!.undone_at, undefined);
    assert.ok((await actions.invoke(w.instance, { id: run.instance_id })).instance.steps[1]!.undone_at, "a reload reads it undone");
    await assert.rejects(actions.invoke(w.undoStep, { id: run.instance_id, step: 1 }), { code: "workflows.conflict" });
    assert.deepEqual(discarded, [1], "a second undo does not reach the owner");

    // A run that stopped while the action was being called: nothing is repeated until the person says so.
    const second = (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance;
    const preview = await actions.invoke(w.preview, { id: second.instance_id });
    const store = openWorkflowsStore(home, PROJECT);
    try {
      const raw = store.instance(second.instance_id);
      store.saveInstance(raw, { ...raw, steps: raw.steps.map((step, index) => index === 0 ? { ...step, pending: { key: `${raw.instance_id}:0`, kind: "function" as const, actor: "function" as const,
        at: new Date().toISOString(), input: preview.input, output: { ...preview.input, title: "工单：导出失败" }, attempted_at: new Date().toISOString() } } : step), updated_at: new Date().toISOString() });
    } finally { store.close(); }
    await assert.rejects(actions.invoke(w.continue, { id: second.instance_id }), {
      code: "workflows.uncertain", text_key: "workflows.error.action-unconfirmed", recovery: "check_result",
      text_args: { action: ticketStep.title, place: ticketStep.group },
    });
    assert.equal(tickets.length, 1);
    await actions.invoke(w.continue, { id: second.instance_id, retry_action: true });
    assert.equal(tickets.length, 2);
    // The owner decides whether its undo still applies: its refusal comes back as it is. Batch 113 B2 security review (12-05): once the
    // undo is sent no error proves nothing happened, so the step keeps "sent" with what the owner said, an ordinary undo sends nothing
    // again, and only the person's "undo again" (`retry`) does. What it said is kept as words the run page reads in its current language,
    // never the owner's own wording: the shared sentence for its kind of failure, or a Workflows sentence for an error with no kind.
    const secondTicket = ((await actions.invoke(w.instance, { id: second.instance_id })).instance.steps[1]!.result as { ticket_id: number }).ticket_id;
    refuseDiscard = true;
    await assert.rejects(actions.invoke(w.undoStep, { id: second.instance_id, step: 1 }), { code: "fixture.tickets.changed" });
    refuseDiscard = false;
    const refusedStep = (await actions.invoke(w.instance, { id: second.instance_id })).instance.steps[1]!;
    assert.equal(refusedStep.undone_at, undefined);
    assert.ok(refusedStep.undo_sent_at, "the refused undo stays marked sent");
    assert.deepEqual(refusedStep.undo_error, { owner: "workbench", key: "common.error.conflict" });
    await assert.rejects(actions.invoke(w.undoStep, { id: second.instance_id, step: 1 }), { code: "workflows.conflict", text_key: "workflows.error.undo-unconfirmed" });
    assert.deepEqual(discarded, [1]);
    // The owner took the ticket back and then failed with an error that is not its own refusal: the same, with what it said this time.
    failDiscardAfterWrite = true;
    await assert.rejects(actions.invoke(w.undoStep, { id: second.instance_id, step: 1, retry: true }), { message: "工单系统没有应答" });
    const failed = (await actions.invoke(w.instance, { id: second.instance_id })).instance.steps[1]!;
    assert.deepEqual(discarded, [1, secondTicket], "the owner wrote before it failed");
    assert.ok(failed.undo_sent_at);
    assert.equal(failed.undone_at, undefined);
    assert.deepEqual(failed.undo_error, { owner: WORKFLOWS_PLUGIN_ID, key: "workflows.result.undo-owner-unknown" });
    const stored = JSON.stringify((await actions.invoke(w.instance, { id: second.instance_id })).instance);
    assert.ok(!stored.includes("工单系统没有应答") && !stored.includes("工单之后又改过"), "the owner's own wording is not kept on the run");
    await assert.rejects(actions.invoke(w.undoStep, { id: second.instance_id, step: 1 }), { code: "workflows.conflict", text_key: "workflows.error.undo-unconfirmed" });
    assert.deepEqual(discarded, [1, secondTicket], "an ordinary undo does not send it again");
    const settled = (await actions.invoke(w.undoStep, { id: second.instance_id, step: 1, retry: true })).instance.steps[1]!;
    assert.ok(settled.undone_at);
    assert.equal(settled.undo_sent_at, undefined);
    assert.equal(settled.undo_error, undefined);
    assert.deepEqual(discarded, [1, secondTicket, secondTicket]);

    // An undo command this caller cannot reach through the workflow is not kept, so the run page offers nothing.
    const noteStep = (await workflowChoices(cursor => actions.invoke(w.actionSteps, { cursor }))).find(row => row.ref.capability_id === "fixture.tickets.note")!;
    const { workflow: noting } = await actions.invoke(w.create, { title: "记一笔", chain: { stations: [{ plugin: "feed" }, station(noteStep, { title: { from: "title" } })], links: [pass] } });
    const noted = (await actions.invoke(w.continue, { id: (await actions.invoke(w.start, { id: noting.workflow_id, item_id: item.item_id })).instance.instance_id })).instance;
    assert.deepEqual(noted.steps[1]!.result, { note_id: 1 });
    assert.equal(noted.steps[1]!.undo, undefined);

    // The provider failed after the call reached it: the step says what it said and still waits for the person.
    failNext = true;
    const failing = (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance;
    await assert.rejects(actions.invoke(w.continue, { id: failing.instance_id }), /工单系统超时/);
    await assert.rejects(actions.invoke(w.continue, { id: failing.instance_id }), {
      code: "workflows.uncertain", text_key: "workflows.error.action-failed", recovery: "check_result",
      text_args: { action: ticketStep.title, place: ticketStep.group },
    });
    const unconfirmed = (await actions.invoke(w.instance, { id: failing.instance_id })).instance;
    assert.ok(unconfirmed.steps[0]!.pending?.attempted_at);
    assert.equal(unconfirmed.steps[0]!.pending?.attempt_error, "工单系统超时");
    await actions.invoke(w.continue, { id: failing.instance_id, retry_action: true });
    assert.equal(tickets.length, 3);

    // W5-01-WORKFLOWS-06: the directory pre-check (`check`) rejects an empty mapped title before dispatch; no attempt is recorded.
    const { workflow: noUrl } = await actions.invoke(w.create, { title: "链接建单", chain: { stations: [{ plugin: "feed" }, station(ticketStep, { title: { from: "url" }, priority: { value: "low" } })], links: [pass] } });
    const refused = (await actions.invoke(w.start, { id: noUrl.workflow_id, item_id: item.item_id })).instance;
    await assert.rejects(actions.invoke(w.continue, { id: refused.instance_id }), { code: "actions.input_invalid" });
    await assert.rejects(actions.invoke(w.continue, { id: refused.instance_id }), { code: "actions.input_invalid" });
    assert.equal(tickets.length, 3);
    assert.equal((await actions.invoke(w.instance, { id: refused.instance_id })).instance.steps[0]!.pending?.attempted_at, undefined);

    // The same unknown plugin's action for an external MCP client: nothing without an exact grant, then it runs under the client's own identity.
    const view = (await host.actionClient(reference).discover(caller)).find(row => row.capability_id === "fixture.tickets.create")!;
    const mcp = await served.mcp("client-tickets", PROJECT);
    await assert.rejects(mcp.client.invoke(mcp.caller, ticketStep.ref, { title: "未授权", priority: "low" }), { code: "mcp.action_revoked" });
    assert.equal(tickets.length, 3);
    await served.grant("client-tickets", PROJECT, [view]);
    assert.deepEqual(await mcp.client.invoke(mcp.caller, ticketStep.ref, { title: "MCP 建单", priority: "low" }), { ticket_id: 4 });
    assert.equal(tickets[3]!.title, "MCP 建单");
    assert.ok(host.callLog!.list(PROJECT).some(row => row.capability_id === "fixture.tickets.create" && row.actor_id === "client-tickets" && row.audience === "mcp" && row.ok),
      "the call log names the client, not the local user");

    // The nested action has already started. A cancelled outer call must retain the
    // uncertain attempt exactly as it was, even when the nested provider reports failure.
    for (const fail of [false, true]) {
      const instance = (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance;
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      pauseTicket = async () => { entered.resolve(); await release.promise; };
      const controller = new AbortController();
      const pending = host.actionClient(reference).invoke({ ...caller, signal: controller.signal }, w.continue, { id: instance.instance_id });
      const rejected = assert.rejects(pending, { name: "AbortError" });
      await entered.promise;
      const read = () => { const store = openWorkflowsStore(home, PROJECT); try { return store.instance(instance.instance_id); } finally { store.close(); } };
      const before = read();
      assert.ok(before.steps[0]!.pending?.attempted_at);
      controller.abort(); failNext = fail; release.resolve();
      await rejected;
      assert.deepEqual(read(), before, "cancelled outer calls cannot save completion or failure bookkeeping");
      pauseTicket = undefined;
      await assert.rejects(actions.invoke(w.continue, { id: instance.instance_id }), { code: "workflows.uncertain" });
    }

    // Directory-like errors can come from downstream after the original handler already wrote.
    // Neither authorization nor validation codes are proof that an ordinary continue is safe.
    for (const code of ["actions.forbidden", "actions.input_invalid"]) {
      const before: number = tickets.length;
      failAfterWrite = code;
      const partial = (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance;
      await assert.rejects(actions.invoke(w.continue, { id: partial.instance_id }), { code });
      assert.equal(tickets.length, before + 1);
      const saved = (await actions.invoke(w.instance, { id: partial.instance_id })).instance;
      assert.ok(saved.steps[0]!.pending?.attempted_at);
      assert.equal(saved.steps[0]!.pending?.attempt_error, "工单已写入，后续步骤失败");
      await assert.rejects(actions.invoke(w.continue, { id: partial.instance_id }), { code: "workflows.uncertain" });
      assert.equal(tickets.length, before + 1, "ordinary continue must not repeat the write");
      await actions.invoke(w.continue, { id: partial.instance_id, retry_action: true });
      assert.equal(tickets.length, before + 2, "only an explicit retry sends another call");
    }

    // Batch 113 B2 review: the owner's undo is sent once. Two undos of one step at the same time (two tabs, or MCP and the page) share the
    // first one's outcome: the owner is called once and both read the step undone.
    const twice = (await actions.invoke(w.continue, { id: (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance.instance_id })).instance;
    const twiceTicket = (twice.steps[1]!.result as { ticket_id: number }).ticket_id;
    const discardEntered = Promise.withResolvers<void>(), discardRelease = Promise.withResolvers<void>();
    pauseDiscard = async () => { discardEntered.resolve(); await discardRelease.promise; };
    const first = actions.invoke(w.undoStep, { id: twice.instance_id, step: 1 });
    const again = actions.invoke(w.undoStep, { id: twice.instance_id, step: 1 });
    await discardEntered.promise;
    pauseDiscard = undefined; discardRelease.resolve();
    const [one, other] = await Promise.all([first, again]);
    assert.equal(discarded.filter(id => id === twiceTicket).length, 1, "the owner's undo is called once");
    assert.ok(one.instance.steps[1]!.undone_at);
    assert.equal(other.instance.steps[1]!.undone_at, one.instance.steps[1]!.undone_at);
    assert.equal(one.instance.steps[1]!.undo_sent_at, undefined);

    // Batch 113 quick fix (C-09, C-11): sharing a running undo is no way around the joiner's own reach or stop. While one undo runs, a
    // caller without the owner's undo permission and a caller already stopped are refused, not handed the running one's outcome, and
    // neither writes anything: the owner is still called once and the step changes only by the first call.
    const guarded = (await actions.invoke(w.continue, { id: (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance.instance_id })).instance;
    const guardedTicket = (guarded.steps[1]!.result as { ticket_id: number }).ticket_id;
    const guardEntered = Promise.withResolvers<void>(), guardRelease = Promise.withResolvers<void>();
    pauseDiscard = async () => { guardEntered.resolve(); await guardRelease.promise; };
    const owner = actions.invoke(w.undoStep, { id: guarded.instance_id, step: 1 });
    await guardEntered.promise;
    // Both start while the owner's undo is out (the second call of the case above shared its outcome at this point). The stopped caller
    // is stopped right after its call is sent, so the Host's own entry lets it through to the handler.
    const client = host.actionClient(reference);
    const unpermitted = { ...caller, permissions: caller.permissions.filter(permission => permission !== "tickets:write") };
    const refusedUnpermitted = assert.rejects(client.invoke(unpermitted, w.undoStep, { id: guarded.instance_id, step: 1 }), { code: "workflows.unavailable" });
    const cancelled = new AbortController();
    const refusedCancelled = assert.rejects(client.invoke({ ...caller, signal: cancelled.signal }, w.undoStep, { id: guarded.instance_id, step: 1 }), { name: "AbortError" });
    cancelled.abort();
    pauseDiscard = undefined; guardRelease.resolve();
    const [allowed] = await Promise.all([owner, refusedUnpermitted, refusedCancelled]);
    assert.ok(allowed.instance.steps[1]!.undone_at);
    assert.deepEqual((await actions.invoke(w.instance, { id: guarded.instance_id })).instance.steps[1], allowed.instance.steps[1], "the refused callers wrote nothing");
    assert.equal(discarded.filter(id => id === guardedTicket).length, 1, "the owner's undo is called once, by the caller allowed to");

    // P0-10 (createInFlightCoalescer): when Caller 2 joins an in-flight undo and then aborts while Caller 1 is still blocked in flight,
    // Caller 2 exits immediately with AbortError BEFORE the owner undo resolves, and Caller 1 still finishes cleanly once.
    const handoffUndo = (await actions.invoke(w.continue, { id: (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance.instance_id })).instance;
    const handoffTicket = (handoffUndo.steps[1]!.result as { ticket_id: number }).ticket_id;
    const handoffEntered = Promise.withResolvers<void>(), handoffRelease = Promise.withResolvers<void>();
    pauseDiscard = async () => { handoffEntered.resolve(); await handoffRelease.promise; };
    const leaderCall = actions.invoke(w.undoStep, { id: handoffUndo.instance_id, step: 1 });
    await handoffEntered.promise;
    const peerAbort = new AbortController();
    const peerCall = client.invoke({ ...caller, signal: peerAbort.signal }, w.undoStep, { id: handoffUndo.instance_id, step: 1 });
    // Wait briefly so peerCall passes mayUndo and parks inside createInFlightCoalescer before aborting.
    await new Promise(resolve => setTimeout(resolve, 40));
    peerAbort.abort();
    await assert.rejects(peerCall, { name: "AbortError" });
    pauseDiscard = undefined;
    handoffRelease.resolve();
    const leaderOutcome = await leaderCall;
    assert.ok(leaderOutcome.instance.steps[1]!.undone_at, "leader completes undo cleanly after waiting peer aborts mid-flight");
    assert.equal(discarded.filter(id => id === handoffTicket).length, 1, "owner undo was still called exactly once");

    // The owner took the undo back but the call stopped before the run was marked: the run keeps "sent", an ordinary undo sends nothing
    // again, and only the person's explicit "undo again" (`retry`) does.
    const stopped = (await actions.invoke(w.continue, { id: (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance.instance_id })).instance;
    const stoppedTicket = (stopped.steps[1]!.result as { ticket_id: number }).ticket_id;
    const controller = new AbortController();
    afterDiscard = () => controller.abort();
    await assert.rejects(host.actionClient(reference).invoke({ ...caller, signal: controller.signal }, w.undoStep, { id: stopped.instance_id, step: 1 }), { name: "AbortError" });
    afterDiscard = undefined;
    const unsure = (await actions.invoke(w.instance, { id: stopped.instance_id })).instance.steps[1]!;
    assert.ok(unsure.undo_sent_at, "the run says the undo was sent");
    assert.equal(unsure.undone_at, undefined);
    await assert.rejects(actions.invoke(w.undoStep, { id: stopped.instance_id, step: 1 }), { code: "workflows.conflict", text_key: "workflows.error.undo-unconfirmed" });
    assert.equal(discarded.filter(id => id === stoppedTicket).length, 1, "an ordinary undo does not send it again");
    const retried = (await actions.invoke(w.undoStep, { id: stopped.instance_id, step: 1, retry: true })).instance.steps[1]!;
    assert.equal(discarded.filter(id => id === stoppedTicket).length, 2, "undo again sends it once more");
    assert.ok(retried.undone_at);
    assert.equal(retried.undo_sent_at, undefined);

    // Undoing one step while the next one runs: the next step's result and undo are kept, and so is the undo.
    const { workflow: double } = await actions.invoke(w.create, { title: "两张工单", chain: { stations: [{ plugin: "feed" }, station(ticketStep, { title: { from: "title" }, priority: { value: "low" } }),
      station(ticketStep, { title: { from: "title" }, priority: { value: "high" } })], links: [template, pass] } });
    const running = (await actions.invoke(w.continue, { id: (await actions.invoke(w.start, { id: double.workflow_id, item_id: item.item_id })).instance.instance_id })).instance;
    const ticketEntered = Promise.withResolvers<void>(), ticketRelease = Promise.withResolvers<void>();
    pauseTicket = async () => { ticketEntered.resolve(); await ticketRelease.promise; };
    const next = actions.invoke(w.continue, { id: running.instance_id });
    await ticketEntered.promise;
    pauseTicket = undefined;
    // The owner's undo command waits behind the running step in the project's queue, so the two writes meet once that step returns,
    // in either order; the store's own test pins the stale write's merge.
    const undoMeanwhile = actions.invoke(w.undoStep, { id: running.instance_id, step: 1 });
    ticketRelease.resolve();
    const [advancedRun, undoneMeanwhile] = await Promise.all([next, undoMeanwhile]);
    assert.ok(undoneMeanwhile.instance.steps[1]!.undone_at);
    const advanced = (await actions.invoke(w.instance, { id: running.instance_id })).instance;
    assert.deepEqual(advancedRun.instance.steps[2], advanced.steps[2], "the next step returns what a reload reads");
    assert.equal(advanced.status, "done", "the next step's commit is not lost to the undo");
    assert.ok(advanced.steps[1]!.undone_at, "and the undo stays");
    assert.ok((advanced.steps[2]!.result as { ticket_id?: number }).ticket_id);
    assert.equal(advanced.steps[2]!.undo?.reference.capability_id, "fixture.tickets.discard");
    const fromUndoCases = 6;

    // The plugin goes away: the step keeps its reference, says why, and does not run.
    const third = (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance;
    await runtime.stop(installed.install_id);
    assert.deepEqual((await actions.invoke(w.instance, { id: run.instance_id })).instance.steps[1]!.result_presentation, afterTicket.steps[1]!.result_presentation, "removing the provider does not rewrite the historical return");
    const described = (await actions.invoke(w.get, { id: workflow.workflow_id })).workflow;
    assert.equal((described.stations[1]! as { availability?: { available: boolean } }).availability?.available, false);
    assert.equal(described.stations[1]!.action?.ref.capability_id, "fixture.tickets.create");
    await assert.rejects(actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id }), { code: "workflows.unavailable" });
    await assert.rejects(actions.invoke(w.continue, { id: third.instance_id }), { code: "workflows.unavailable" });
    assert.equal(tickets.length, 9 + fromUndoCases, "includes the successful nested call already dispatched before cancellation and the undo cases' tickets; nothing after the plugin went away");
  } finally {
    await runtime.stop(installed.install_id).catch(() => undefined);
    await served.close();
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("P1-03 S-inflight-dedupe C-08/C-09: real-host undoStep survives leader abort or non-abort revocation with a surviving same-principal peer, aborts when all waiters end, and blocks cross-principal handoff", { timeout: 120_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), "workflows-undo-real-host-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const served = await serveTestHost(t, { home, host });
  const { project_id: PROJECT, database_path: dbPath, reference } = await served.createProject("工作流撤销并发合并", ["feed", "workflows"].map(builtinPluginUuid));
  const seed = new LocalProjectDatabase(dbPath);
  const source = (await createLocalFeedSourceService(seed.db, PROJECT).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
  createLocalFeedApplication(seed.db).ingestItem({ source, externalId: "bug-undo", title: "导出失败", summary: "客户反馈", body: "并发撤销真实宿主集成测试。", occurredAt: new Date().toISOString(), attention: false });
  seed.close();

  const TICKETS_PLUGIN_ID = "8b404b5f-4eb3-43e1-ae9e-2984f12e0d41";
  const tickets: number[] = [];
  const discarded: number[] = [];
  let discardSignal: AbortSignal | undefined;
  let pauseDiscard: ((signal?: AbortSignal) => Promise<void>) | undefined;
  const create = defineAction<{ title: string }, { ticket_id: number }>({
    capability_id: "fixture.tickets.create",
    operation: "command",
    action: {
      title: "新建工单",
      description: "新建工单",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      audiences: ["user", "workflow", "mcp"],
      permissions: ["tickets:write"],
      subject_kinds: ["ticket"],
      input_schema: { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"] },
      output_schema: { type: "object", properties: { ticket_id: { type: "integer" } }, required: ["ticket_id"] },
      undo: { capability_id: "fixture.tickets.discard", input: { ticket_id: "ticket_id" } },
    },
  }, async () => {
    const id = tickets.length + 1;
    tickets.push(id);
    return { ticket_id: id };
  });
  const discard = defineAction<{ ticket_id: number }, { ok: true }>({
    capability_id: "fixture.tickets.discard",
    operation: "command",
    action: {
      title: "撤回工单",
      description: "撤回工单",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      audiences: ["user", "workflow", "mcp"],
      permissions: ["tickets:write"],
      subject_kinds: ["ticket"],
      input_schema: { type: "object", properties: { ticket_id: { type: "integer" } }, required: ["ticket_id"] },
      output_schema: { type: "object", properties: { ok: { const: true } }, required: ["ok"] },
    },
  }, async (context, input) => {
    discardSignal = context.signal;
    await pauseDiscard?.(context.signal);
    await context.beforeEffect();
    context.signal?.throwIfAborted();
    discarded.push(input.ticket_id);
    return { ok: true as const };
  });
  const plugin = definePlugin({
    manifest: {
      plugin_uuid: TICKETS_PLUGIN_ID,
      name: "工单",
      publisher: { publisher_id: "test" },
      entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [{ permission: "tickets:write", reason: "建工单与撤回工单" }],
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
      ui: { contributions: [] },
      actions: [create.definition, discard.definition],
    },
    async start() { return { actions: [create.handler, discard.handler] }; },
  });
  const runtime = await host.withProject(reference, project =>
    new PluginRuntime(installRecordsOf(project.store.db), undefined, { owners: ISOLATED_OWNERS, actions: { registry: host.actionRegistry(reference), project_id: PROJECT } }),
  );
  const installed = runtime.install({ definition: plugin, deployment: "local", grants: ["tickets:write"] }).install;
  await runtime.start(installed.install_id);

  const caller = {
    actor_id: "web-user",
    project_id: PROJECT,
    audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: [...WORKFLOWS_ACTION_PERMISSIONS, ...(await host.localPersonContext(reference)).permissions, "tickets:write"],
  };
  const client = host.actionClient(reference);
  const actions = bindActionClient(client, () => caller);
  // Workflows runs across the ExtensionHost IPC boundary; wait long enough after Host-side `directory.check`
  // for the worker to receive the reply and park the peer inside `createInFlightCoalescer`.
  const settle = () => new Promise(resolve => setTimeout(resolve, 100));
  const waitForPeerAttach = () => {
    let checks = 0;
    const ready = Promise.withResolvers<void>();
    return {
      ready: ready.promise,
      onValidate: (ref: { capability_id: string }) => {
        if (ref.capability_id === "fixture.tickets.discard" && ++checks >= 2) ready.resolve();
      },
    };
  };
  const readStoredStep = (instanceId: string) => {
    const store = openWorkflowsStore(home, PROJECT);
    try { return store.instance(instanceId).steps[1]!; } finally { store.close(); }
  };

  try {
    const ticketStep = (await workflowChoices(cursor => actions.invoke(w.actionSteps, { cursor }))).find(row => row.ref.capability_id === "fixture.tickets.create")!;
    const { workflow } = await actions.invoke(w.create, {
      title: "并发撤销流程",
      chain: {
        stations: [{ plugin: "feed" }, { plugin: "action", action: { ref: ticketStep.ref, title: ticketStep.title, group: ticketStep.group, mapping: { title: { from: "title" } } } }],
        links: [{ kind: "function", title_template: "{title}", body_template: "{body}", instructions: "" }],
      },
    });
    const item = (await actions.invoke(w.stationItems, { plugin: "feed" })).items[0]!;
    const makeRun = async () => {
      const started = (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance;
      const done = (await actions.invoke(w.continue, { id: started.instance_id })).instance;
      return { instanceId: done.instance_id, ticketId: (done.steps[1]!.result as { ticket_id: number }).ticket_id };
    };

    // 1. Leader A aborts mid-flight while surviving authorized peer B (same principal) is joined:
    //    downstream discard stays alive, commits once, and peer B writes `undone_at` cleanly (not stuck at `undo_sent_at`).
    {
      const { instanceId, ticketId } = await makeRun();
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), peer = waitForPeerAttach();
      pauseDiscard = async () => { entered.resolve(); await release.promise; };
      const leaderAbort = new AbortController();
      let leaderCall: Promise<unknown> | undefined, peerCall: Promise<unknown> | undefined;
      try {
        leaderCall = client.invoke({ ...caller, signal: leaderAbort.signal }, w.undoStep, { id: instanceId, step: 1 });
        await entered.promise;
        peerCall = client.invoke({
          ...caller,
          validate_authority: async ref => { peer.onValidate(ref); },
        }, w.undoStep, { id: instanceId, step: 1 });
        await peer.ready;
        await settle();
        leaderAbort.abort();
        await assert.rejects(leaderCall, { name: "AbortError" });
        assert.equal(discardSignal?.aborted, false, `aborting leader A must not abort in-flight delegated discard while peer B survives (reason=${String(discardSignal?.reason)})`);
        pauseDiscard = undefined;
        release.resolve();
        const peerOutcome = await peerCall as { instance: { steps: Array<{ undone_at?: string; undo_sent_at?: string }> } };
        assert.ok(peerOutcome.instance.steps[1]!.undone_at, "peer B finishes undo and writes undone_at");
        assert.equal(peerOutcome.instance.steps[1]!.undo_sent_at, undefined, "undo_sent_at is cleared after completion");
        const stored = readStoredStep(instanceId);
        assert.ok(stored.undone_at);
        assert.equal(stored.undo_sent_at, undefined);
        assert.equal(discarded.filter(id => id === ticketId).length, 1, "owner undo executed exactly once");
      } finally {
        pauseDiscard = undefined;
        release.resolve();
        await Promise.allSettled([leaderCall, peerCall].filter(Boolean));
      }
    }

    // 2. Leader A suffers non-abort revocation mid-flight (signal NOT aborted, authority revoked):
    //    leader A is rejected with actions.forbidden, while surviving peer B completes and writes `undone_at`.
    {
      const { instanceId, ticketId } = await makeRun();
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), peer = waitForPeerAttach();
      pauseDiscard = async () => { entered.resolve(); await release.promise; };
      let leaderValid = true;
      const assertLeader = () => { if (!leaderValid) throw new ActionError("actions.forbidden", "leader authority revoked", { text_key: "" }); };
      let leaderCall: Promise<unknown> | undefined, peerCall: Promise<unknown> | undefined;
      try {
        leaderCall = client.invoke({
          ...caller,
          assert_authority_current: assertLeader,
          validate_authority: async () => { assertLeader(); },
        }, w.undoStep, { id: instanceId, step: 1 });
        await entered.promise;
        peerCall = client.invoke({
          ...caller,
          validate_authority: async ref => { peer.onValidate(ref); },
        }, w.undoStep, { id: instanceId, step: 1 });
        await peer.ready;
        await settle();
        leaderValid = false;
        pauseDiscard = undefined;
        release.resolve();
        await assert.rejects(leaderCall, { code: "actions.forbidden" });
        const peerOutcome = await peerCall as { instance: { steps: Array<{ undone_at?: string; undo_sent_at?: string }> } };
        assert.ok(peerOutcome.instance.steps[1]!.undone_at, "surviving peer B writes undone_at after leader A non-abort revocation");
        assert.equal(peerOutcome.instance.steps[1]!.undo_sent_at, undefined);
        const stored = readStoredStep(instanceId);
        assert.ok(stored.undone_at);
        assert.equal(stored.undo_sent_at, undefined);
        assert.equal(discarded.filter(id => id === ticketId).length, 1, "owner undo executed exactly once");
      } finally {
        pauseDiscard = undefined;
        release.resolve();
        await Promise.allSettled([leaderCall, peerCall].filter(Boolean));
      }
    }

    // 3a. When BOTH leader A and peer B abort mid-flight, downstream discard is immediately aborted and zero writes occur (C-09).
    {
      const { instanceId, ticketId } = await makeRun();
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), peer = waitForPeerAttach();
      pauseDiscard = async () => { entered.resolve(); await release.promise; };
      const leaderAbort = new AbortController(), peerAbort = new AbortController();
      let leaderCall: Promise<unknown> | undefined, peerCall: Promise<unknown> | undefined;
      try {
        leaderCall = client.invoke({ ...caller, signal: leaderAbort.signal }, w.undoStep, { id: instanceId, step: 1 });
        await entered.promise;
        peerCall = client.invoke({
          ...caller,
          signal: peerAbort.signal,
          validate_authority: async ref => { peer.onValidate(ref); },
        }, w.undoStep, { id: instanceId, step: 1 });
        await peer.ready;
        await settle();
        const beforeAbort = readStoredStep(instanceId);
        assert.ok(beforeAbort.undo_sent_at);
        leaderAbort.abort();
        await assert.rejects(leaderCall, { name: "AbortError" });
        assert.equal(discardSignal?.aborted, false, "still live while peer B waits");
        peerAbort.abort();
        await assert.rejects(peerCall, { name: "AbortError" });
        assert.equal(discardSignal?.aborted, true, "downstream discard signal aborts immediately once all waiters leave (C-09)");
        pauseDiscard = undefined;
        release.resolve();
        await settle();
        const afterAbort = readStoredStep(instanceId);
        assert.deepEqual(afterAbort, beforeAbort, "zero subsequent DB writes after all waiters abort");
        assert.equal(discarded.filter(id => id === ticketId).length, 0, "aborted discard performed no effect after beforeEffect");
      } finally {
        pauseDiscard = undefined;
        release.resolve();
        await Promise.allSettled([leaderCall, peerCall].filter(Boolean));
      }
    }

    // 3b. When BOTH leader A and peer B suffer non-abort revocation mid-flight, both reject and zero writes occur (C-09).
    {
      const { instanceId, ticketId } = await makeRun();
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), peer = waitForPeerAttach();
      pauseDiscard = async () => { entered.resolve(); await release.promise; };
      let leaderValid = true, peerValid = true;
      const assertLeader = () => { if (!leaderValid) throw new ActionError("actions.forbidden", "leader revoked", { text_key: "" }); };
      const assertPeer = () => { if (!peerValid) throw new ActionError("actions.forbidden", "peer revoked", { text_key: "" }); };
      let leaderCall: Promise<unknown> | undefined, peerCall: Promise<unknown> | undefined;
      try {
        leaderCall = client.invoke({
          ...caller,
          assert_authority_current: assertLeader,
          validate_authority: async () => { assertLeader(); },
        }, w.undoStep, { id: instanceId, step: 1 });
        await entered.promise;
        peerCall = client.invoke({
          ...caller,
          assert_authority_current: assertPeer,
          validate_authority: async ref => { assertPeer(); peer.onValidate(ref); },
        }, w.undoStep, { id: instanceId, step: 1 });
        await peer.ready;
        await settle();
        const beforeRevoke = readStoredStep(instanceId);
        assert.ok(beforeRevoke.undo_sent_at);
        leaderValid = false;
        peerValid = false;
        pauseDiscard = undefined;
        release.resolve();
        await assert.rejects(leaderCall, { code: "actions.forbidden" });
        await assert.rejects(peerCall, { code: "actions.forbidden" });
        const afterRevoke = readStoredStep(instanceId);
        assert.deepEqual(afterRevoke, beforeRevoke, "zero subsequent DB writes after all waiters lose authority");
        assert.equal(discarded.filter(id => id === ticketId).length, 0, "revoked discard performed no effect after beforeEffect");
      } finally {
        pauseDiscard = undefined;
        release.resolve();
        await Promise.allSettled([leaderCall, peerCall].filter(Boolean));
      }
    }

    // 4. Simultaneous arrival (`Promise.all`) where both pass mayUndo before reach.invoke starts:
    //    leader A aborting mid-flight still lets peer B complete cleanly via pending-check adoption.
    {
      const { instanceId, ticketId } = await makeRun();
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), peerChecked = Promise.withResolvers<void>();
      pauseDiscard = async () => { entered.resolve(); await release.promise; };
      const leaderAbort = new AbortController();
      let leaderCall: Promise<unknown> | undefined, peerCall: Promise<unknown> | undefined;
      try {
        leaderCall = client.invoke({ ...caller, signal: leaderAbort.signal }, w.undoStep, { id: instanceId, step: 1 });
        peerCall = client.invoke({
          ...caller,
          validate_authority: async ref => { if (ref.capability_id === "fixture.tickets.discard") peerChecked.resolve(); },
        }, w.undoStep, { id: instanceId, step: 1 });
        await Promise.all([entered.promise, peerChecked.promise]);
        await settle();
        leaderAbort.abort();
        await assert.rejects(leaderCall, { name: "AbortError" });
        assert.equal(discardSignal?.aborted, false, "simultaneously arrived peer keeps delegated discard alive");
        pauseDiscard = undefined;
        release.resolve();
        const peerOutcome = await peerCall as { instance: { steps: Array<{ undone_at?: string; undo_sent_at?: string }> } };
        assert.ok(peerOutcome.instance.steps[1]!.undone_at);
        assert.equal(peerOutcome.instance.steps[1]!.undo_sent_at, undefined);
        assert.equal(discarded.filter(id => id === ticketId).length, 1);
      } finally {
        pauseDiscard = undefined;
        release.resolve();
        await Promise.allSettled([leaderCall, peerCall].filter(Boolean));
      }
    }

    // 5. Security boundary (S-15 / S-43): a different principal (MCP client) cannot co-sponsor and keep
    //    a human caller's aborted delegated invocation alive under the human's actor/direct-person identity.
    {
      const { instanceId } = await makeRun();
      const views = await client.discover(caller);
      const undoView = views.find(view => view.capability_id === w.undoStep.capability_id)!;
      const discardView = views.find(view => view.capability_id === "fixture.tickets.discard")!;
      const mcp = await served.mcp("client-undo-cross", PROJECT);
      await served.grant("client-undo-cross", PROJECT, [undoView, discardView]);
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      pauseDiscard = async () => { entered.resolve(); await release.promise; };
      const humanAbort = new AbortController();
      let humanCall: Promise<unknown> | undefined, mcpCall: Promise<unknown> | undefined;
      try {
        humanCall = client.invoke({ ...caller, signal: humanAbort.signal }, w.undoStep, { id: instanceId, step: 1 });
        await entered.promise;
        mcpCall = mcp.client.invoke(mcp.caller, w.undoStep, { id: instanceId, step: 1 });
        await settle();
        humanAbort.abort();
        await assert.rejects(humanCall, { name: "AbortError" });
        assert.equal(discardSignal?.aborted, true, "MCP peer cannot keep aborted human's delegated scope alive");
        pauseDiscard = undefined;
        release.resolve();
        // Over the action gateway, joining the aborted human's in-flight undo rethrows the uncoded AbortError as
        // `actions.execution_failed`, while arriving after settlement hits `undo_sent_at`
        // (`workflows.conflict` / `workflows.error.undo-unconfirmed`); either way MCP cannot complete the human's undo.
        await assert.rejects(mcpCall, (error: unknown) => error instanceof ActionError
          && (error.code === "actions.execution_failed"
            || (error.code === "workflows.conflict" && error.text_key === "workflows.error.undo-unconfirmed")));
      } finally {
        pauseDiscard = undefined;
        release.resolve();
        await Promise.allSettled([humanCall, mcpCall].filter(Boolean));
      }
    }
  } finally {
    await runtime.stop(installed.install_id).catch(() => undefined);
    await served.close();
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});
