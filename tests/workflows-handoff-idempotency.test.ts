import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { WORKFLOWS_ACTION_PERMISSIONS, createWorkflowContentPorts, handoffKey, workflowsActions as w, type Workflow, type WorkflowInstance } from "@molis-ai/molis-work-plugin-workflows";
import { openPagesStore, openWorkflowsStore } from "./fixtures/plugin-home-stores.js";
import { openLingguangStore } from "./fixtures/plugin-home-stores.js";
import { MolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { pageText } from "./fixtures/page-text.js";

const PROJECT = "project-handoff";

test("a handoff is delivered once: a lost race delivers nothing but keeps its model answer, and a retry re-sends the saved result without asking the model again", { timeout: 120_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "workflows-handoff-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const dbPath = join(home, "project.db");
  seedDemoBoard(dbPath, PROJECT);
  const db = new LocalProjectDatabase(dbPath);
  const feed = createLocalFeedApplication(db.db);
  const source = (await createLocalFeedSourceService(db.db, PROJECT).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
  for (const id of ["a", "b"]) feed.ingestItem({ source, externalId: id, title: `消息 ${id}`, summary: "摘要", body: `消息 ${id} 的正文`, occurredAt: new Date().toISOString(), attention: false });
  let prompts = 0;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: async () => { const n = ++prompts; await new Promise(resolve => setTimeout(resolve, 30)); return JSON.stringify({ title: `整理稿 ${n}`, body: "只交一次。" }); } });
  const reference = molisWorkHostProjectReference({ databasePath: dbPath, projectId: PROJECT });
  const caller = { actor_id: "test-user", project_id: PROJECT, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...WORKFLOWS_ACTION_PERMISSIONS, ...(await host.localPersonContext(reference)).permissions] };
  const actions = bindActionClient(host.actionClient(reference), () => caller);
  const pages = () => { const store = openPagesStore(home, PROJECT); try { return store.list().length; } finally { store.close(); } };
  try {
    const { workflow } = await actions.invoke(w.create, { title: "交接一次", chain: { stations: [{ plugin: "feed" }, { plugin: "pages" }, { plugin: "lingguang" }],
      links: [{ kind: "ai", title_template: "", body_template: "", instructions: "整理成一页" }, { kind: "function", title_template: "{title}", body_template: "{body}", instructions: "" }] } });
    const items = (await actions.invoke(w.stationItems, { plugin: "feed" })).items;
    const start = async (itemId: string) => (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: itemId })).instance;

    // Two windows hand over the same step at once: exactly one delivery wins. Decision 70: the other call's model answer came back,
    // so it is kept on the step (`kept_handoffs`) and not handed on; its write does not break the winner's delivery.
    const raced = await start(items[0]!.item_id);
    const before = pages(), asked = prompts;
    const results = await Promise.allSettled([actions.invoke(w.continue, { id: raced.instance_id }), actions.invoke(w.continue, { id: raced.instance_id })]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 2, JSON.stringify(results.map(result => result.status === "rejected" ? String(result.reason) : "ok")));
    assert.equal(prompts - asked, 2, "both calls asked the model");
    assert.equal(pages(), before + 1, "the losing call delivered nothing");
    const winner = (await actions.invoke(w.instance, { id: raced.instance_id })).instance;
    assert.equal(winner.current, 1);
    assert.equal(winner.steps[0]!.handoff?.key, handoffKey(raced, 0));
    assert.equal(winner.steps[0]!.pending, undefined, "the delivered handoff no longer waits");
    const kept = winner.steps[0]!.kept_handoffs ?? [];
    assert.equal(kept.length, 1, "the losing call's answer is kept on the step");
    assert.equal(kept[0]!.actor, "ai");
    assert.match(kept[0]!.output.title, /^整理稿 \d+$/);
    assert.notEqual(kept[0]!.output.title, winner.steps[0]!.handoff?.output.title, "the kept answer is the other call's, not the one handed on");

    // A crash between delivery and recording: the fixed handoff was saved and the page already exists. W4-6-03: the delivery
    // before the crash and the resumed one carry the same request id, `workflow:<instance>:<step>`, so they make one page.
    const crashed = await start(items[1]!.item_id);
    const { instance: previewed } = await actions.invoke(w.instance, { id: crashed.instance_id });
    const input = (await actions.invoke(w.preview, { id: crashed.instance_id })).input;
    const pending = { key: handoffKey(crashed, 0), kind: "ai" as const, actor: "ai" as const, at: new Date().toISOString(), input,
      output: { title: "崩溃前的整理稿", body: "已经送达，只是没来得及记录。", url: null, source: null }, rule: "整理成一页" };
    const store = openWorkflowsStore(home, PROJECT);
    try { const raw = store.instance(crashed.instance_id); store.saveInstance(raw, { ...raw, chain: previewed.chain, steps: raw.steps.map((step, index) => index === 0 ? { ...step, pending } : step), updated_at: new Date().toISOString() }); }
    finally { store.close(); }
    const delivered = await createWorkflowContentPorts(bindActionClient(host.actionClient(reference), () => ({ ...caller, audience: "workflow" })))
      .receive("pages", pending.output, `workflow:${crashed.instance_id}:1`);
    const modelCalls = prompts, pageCount = pages();
    const resumed = (await actions.invoke(w.continue, { id: crashed.instance_id })).instance;
    assert.equal(prompts, modelCalls, "the saved result is re-sent; the model is not asked again");
    assert.equal(pages(), pageCount, "the page delivered before the crash is reused");
    assert.equal(resumed.steps[1]!.item?.item_id, delivered.item_id);
    assert.equal(resumed.steps[0]!.handoff?.output.title, "崩溃前的整理稿");

    // The next station receives idempotently too: a retried Lingguang delivery returns the same spark.
    const lingguang = createWorkflowContentPorts(bindActionClient(host.actionClient(reference), () => ({ ...caller, audience: "workflow" })));
    const once = await lingguang.receive("lingguang", { title: "灵光", body: "只记一次" }, "workflow:retry-instance:2");
    const twice = await lingguang.receive("lingguang", { title: "灵光", body: "只记一次" }, "workflow:retry-instance:2");
    assert.equal(twice.item_id, once.item_id);
    const sparks = openLingguangStore(home, PROJECT);
    try { assert.equal(sparks.list().filter(spark => spark.summary === "只记一次").length, 1, "the list carries each spark's first line, not its body"); } finally { sparks.close(); }
  } finally {
    await host.close(); db.close();
    rmSync(home, { recursive: true, force: true });
  }
});

for (const stage of ["preparation", "response"] as const) test(`workflow AI revocation during ${stage} prevents dispatch or commit and allows authorized recovery`, { timeout: 30_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "workflow-ai-authority-")), dbPath = join(home, "project.db");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  seedDemoBoard(dbPath, PROJECT);
  const db = new LocalProjectDatabase(dbPath);
  const source = (await createLocalFeedSourceService(db.db, PROJECT).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
  const item = createLocalFeedApplication(db.db).ingestItem({ source, externalId: "ai-authority", title: "原材料", summary: "摘要", body: "只能在仍有权限时生成与保存。", occurredAt: new Date().toISOString(), attention: false }).item;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let allowed = true, dispatched = 0;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: async (_prompt, options) => {
    if (stage === "preparation") { entered.resolve(); await release.promise; }
    await options?.beforeDispatch?.();
    dispatched++;
    if (stage === "response") { entered.resolve(); await release.promise; }
    return JSON.stringify({ title: "整理稿", body: "已获授权的正文。" });
  } });
  const reference = molisWorkHostProjectReference({ databasePath: dbPath, projectId: PROJECT });
  const caller = { actor_id: "user", project_id: PROJECT, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...WORKFLOWS_ACTION_PERMISSIONS, ...(await host.localPersonContext(reference)).permissions],
    validate_authority: () => { if (!allowed) throw new ActionError("actions.revoked", "原调用已撤权", { text_key: "" }); } };
  const actions = bindActionClient(host.actionClient(reference), () => caller);
  const pages = openPagesStore(home, PROJECT);
  try {
    const { workflow } = await actions.invoke(w.create, { title: "持续授权", chain: { stations: [{ plugin: "feed" }, { plugin: "pages" }],
      links: [{ kind: "ai", instructions: "整理材料", title_template: "", body_template: "" }] } });
    const original = (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance;
    const pending = actions.invoke(w.continue, { id: original.instance_id });
    const rejected = assert.rejects(pending, { code: "actions.revoked" });
    await Promise.race([entered.promise, pending]);
    allowed = false; release.resolve(); await rejected;
    assert.equal(dispatched, stage === "preparation" ? 0 : 1);
    assert.equal(pages.list().length, 0);
    const store = openWorkflowsStore(home, PROJECT);
    try { assert.deepEqual(store.instance(original.instance_id), original, "no handoff or bookkeeping may commit after revocation"); }
    finally { store.close(); }
    allowed = true;
    const done = (await actions.invoke(w.continue, { id: original.instance_id })).instance;
    assert.equal(done.status, "done");
    assert.equal(pages.list().length, 1);
  } finally { release.resolve(); pages.close(); await host.close(); db.close(); rmSync(home, { recursive: true, force: true }); }
});

test("an AI handoff whose run changed while the model wrote is written over the run as it is now, not dropped (decision 70)", { timeout: 30_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "workflow-ai-kept-")), dbPath = join(home, "project.db");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  seedDemoBoard(dbPath, PROJECT);
  const db = new LocalProjectDatabase(dbPath);
  const source = (await createLocalFeedSourceService(db.db, PROJECT).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
  const item = createLocalFeedApplication(db.db).ingestItem({ source, externalId: "ai-kept", title: "原材料", summary: "摘要", body: "回来的整理稿要留下。", occurredAt: new Date().toISOString(), attention: false }).item;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: async () => {
    entered.resolve(); await release.promise; return JSON.stringify({ title: "留下的整理稿", body: "运行变了也照样留下。" });
  } });
  const reference = molisWorkHostProjectReference({ databasePath: dbPath, projectId: PROJECT });
  const caller = { actor_id: "user", project_id: PROJECT, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...WORKFLOWS_ACTION_PERMISSIONS, ...(await host.localPersonContext(reference)).permissions] };
  const actions = bindActionClient(host.actionClient(reference), () => caller);
  const pages = openPagesStore(home, PROJECT);
  try {
    const { workflow } = await actions.invoke(w.create, { title: "运行变了", chain: { stations: [{ plugin: "feed" }, { plugin: "pages" }],
      links: [{ kind: "ai", instructions: "整理材料", title_template: "", body_template: "" }] } });
    const original = (await actions.invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id })).instance;
    const pending = actions.invoke(w.continue, { id: original.instance_id });
    await entered.promise;
    // Another writer moves the run's token while the model writes (here its title): the old compare-and-set dropped the answer.
    const store = openWorkflowsStore(home, PROJECT);
    try { const raw = store.instance(original.instance_id); store.saveInstance(raw, { ...raw, title: "改过的标题", updated_at: new Date().toISOString() }); }
    finally { store.close(); }
    release.resolve();
    const done = (await pending).instance;
    assert.equal(done.status, "done");
    assert.equal(done.title, "改过的标题", "the other writer's change stays");
    assert.equal(done.steps[0]!.handoff?.actor, "ai");
    assert.equal(done.steps[0]!.handoff?.output.title, "留下的整理稿");
    assert.equal(pages.list().length, 1, "the kept answer was handed on once");
  } finally { release.resolve(); pages.close(); await host.close(); db.close(); rmSync(home, { recursive: true, force: true }); }
});

function cut(text: string) {
  const events = [
    { type: "message_start", message: { id: "cut", type: "message", role: "assistant", model: "fixture-model", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 10 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } });
}

for (const truncated of [false, true]) test(`QEA-64 · a real ${truncated ? "truncated" : "generated"} pending handoff can finish after its model is disabled, without generating or receiving twice`, { timeout: 60_000 }, async t => {
  const secondEntered = Promise.withResolvers<void>(), releaseSecond = Promise.withResolvers<void>();
  t.after(() => releaseSecond.resolve());
  const home = await realpath(await mkdtemp(join(tmpdir(), "workflow-pending-model-")));
  const body = truncated ? '  {"title":"未写完","body":"保留  空格 🟢\n第二行  ' : "这一份生成正文只交付一次。";
  const model = await recordingTextModel(t, home, () => truncated ? cut(body) : JSON.stringify({ title: "已生成的固定标题", body }));
  const f = await serveHomeRuntime(t, { homeDirectory: home, completeText: undefined });
  const proj = await f.project("生成后恢复项目", ["feed", "pages", "workflows"].map(builtinPluginUuid));
  const project = proj.project_id;
  const path = `/projects/${project}/api/plugins/738c293f-f4f6-4752-9526-2580d65c2ae4/workflows`;
  const item = await f.host.withProject(proj.reference, async ({ store }) => {
    const source = (await createLocalFeedSourceService(store.db, project).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "pending-generated-content" } })).source;
    const feed = createLocalFeedApplication(store.db);
    const ingested = feed.ingestItem({ source, externalId: "original", title: "原始材料", summary: "待整理", body: "本次原始材料的正文", occurredAt: new Date().toISOString(), attention: false }).item;
    await feed.flushPendingJudgments();
    return ingested;
  });

  const workflow = (await f.web.post<{ workflow: Workflow }>(path, {
    title: "生成后恢复",
    chain: {
      stations: [{ plugin: "feed" }, { plugin: "pages" }],
      links: [{ kind: "ai", title_template: "", body_template: "", instructions: "整理为一篇保留完整正文的短文" }],
    },
  })).workflow;
  const start = async () => (await f.web.post<{ instance: WorkflowInstance }>(`${path}/${workflow.workflow_id}/instances`, { item_id: item.item_id })).instance;
  const run = await start(), fresh = await start();
  const store = openWorkflowsStore(f.home, project), pages = openPagesStore(f.home, project);
  t.after(() => { store.close(); pages.close(); });
  const receive = run.chain.stations[1]!.content!.actions.receive!;
  const invoke = ActionService.prototype.invoke;
  let deliveries = 0;
  t.mock.method(ActionService.prototype, "invoke", async function (this: ActionService, ...args: Parameters<typeof invoke>) {
    const result = await invoke.apply(this, args);
    if (args[1].capability_id === receive.capability_id && args[0].project_id === project) {
      deliveries++;
      if (deliveries === 1) throw new Error("Fixture generated delivery receipt lost");
      if (deliveries === 2) { secondEntered.resolve(); await releaseSecond.promise; }
    }
    return result;
  });

  // First continue generates content via the real SDK and delivers to Pages, then loses the receipt.
  const firstFail = await f.request(`${path}/instances/${run.instance_id}/continue`, { method: "POST", body: {} });
  assert.ok(firstFail.status >= 400, `lost delivery receipt must fail HTTP response (${firstFail.status})`);
  const pending = store.instance(run.instance_id).steps[0]!.pending!;
  assert.ok(pending);
  assert.equal(pending.output.body, body);
  assert.equal(pending.output.title, truncated ? "原始材料" : "已生成的固定标题");
  assert.equal(pending.truncated, truncated || undefined);
  assert.equal(pending.json_invalid, truncated || undefined);
  assert.equal(deliveries, 1);
  assert.equal(pages.list().length, 1);
  const calls = model.requests.length;
  assert.equal(calls, 1, "one handoff asks the model exactly once");

  // Disable the configured model via settings HTTP route.
  await f.web.post("/api/settings/models/local-only", {
    display_name: "fixture", base_url: model.base, api_format: "anthropic-messages",
    enabled: false, prompt_cache: "off", models: [{ model_id: "fixture-model", enabled: true }], check_connection: true,
  });
  const readRun = await f.web.get<{ instance: WorkflowInstance; ai_available: boolean }>(`${path}/instances/${run.instance_id}`);
  assert.equal(readRun.ai_available, false);
  assert.deepEqual(readRun.instance.steps[0]!.pending, pending, "the run page can reopen the entire pending answer with the model disabled");
  assert.equal(model.requests.length, calls);
  assert.equal(deliveries, 1);

  // Continuing the already-generated pending handoff completes without calling the model again or creating a duplicate page.
  const resuming = f.request(`${path}/instances/${run.instance_id}/continue`, { method: "POST", body: {} });
  await secondEntered.promise;
  assert.equal(model.requests.length, calls, "resuming a fixed pending output does not ask the model again");
  releaseSecond.resolve();
  const resumedResp = await resuming;
  assert.equal(resumedResp.status, 200, await resumedResp.clone().text());
  const resumed = await resumedResp.json() as { instance: WorkflowInstance; truncated?: true; json_invalid?: true };
  assert.equal(resumed.truncated, truncated || undefined);
  assert.equal(resumed.json_invalid, truncated || undefined);
  const finished = store.instance(run.instance_id);
  assert.equal(finished.status, "done");
  assert.equal(finished.steps[0]!.handoff?.key, pending.key);
  assert.deepEqual(finished.steps[0]!.handoff?.output, pending.output);
  assert.equal(finished.steps[0]!.handoff?.truncated, truncated || undefined);
  assert.equal(finished.steps[0]!.handoff?.json_invalid, truncated || undefined);
  assert.deepEqual(resumed.instance.steps[0]!.handoff, finished.steps[0]!.handoff);
  assert.equal(deliveries, 2);
  assert.equal(pages.list().length, 1, "idempotent Pages receive does not duplicate the page");
  assert.equal(model.requests.length, calls);

  // A fresh unprepared AI link still requires an enabled model and cannot continue.
  const freshFail = await f.request(`${path}/instances/${fresh.instance_id}/continue`, { method: "POST", body: {} });
  assert.equal(freshFail.status, 503, "an unprepared AI link needs an enabled model");
  const freshBody = await freshFail.json() as { code?: string; text_key?: string; error?: string; recovery?: string };
  assert.equal(freshBody.code, "actions.model_required");
  assert.equal(freshBody.text_key, "common.error.model-required");
  assert.equal(freshBody.recovery, "open_model_settings");
  assert.equal(freshBody.error, pageText("zh")(freshBody.text_key));
  assert.equal(store.instance(fresh.instance_id).steps[0]!.pending, undefined);
  assert.equal(model.requests.length, calls);
  assert.equal(pages.list().length, 1);
});
