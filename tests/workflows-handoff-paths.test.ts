import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { homeExtensionHost } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { nodeFromUnknown } from "@molis-ai/molis-work-plugin-pages";
import { WORKFLOWS_ACTION_PERMISSIONS, WORKFLOWS_PLUGIN_ID, workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { loopbackModel, type LoopbackModelRequest } from "@molis-ai/molis-work-test-kit";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { openPagesStore, openWorkflowsStore } from "./fixtures/plugin-home-stores.js";
import { openTestHome, type TestHome } from "./fixtures/test-home.js";

const winner = { title: "交付给下一站", body: "只有这一份正文写进文档。" };

async function handoff(t: TestContext, home: TestHome, firstAnswer: (request: LoopbackModelRequest) => Response | Promise<Response>) {
  const { project_id, reference } = await home.createProject("AI 交接", ["feed", "pages", "workflows"].map(builtinPluginUuid));
  const item = await home.host.withProject(reference, async ({ store }) => {
    const source = (await createLocalFeedSourceService(store.db, project_id).register({ kind: "web_query", query: "release notes" })).source;
    const feed = createLocalFeedApplication(store.db);
    const { item } = feed.ingestItem({ source, externalId: "release", title: "原始材料", summary: "待整理", body: "交接前的正文",
      occurredAt: new Date().toISOString(), attention: false });
    await feed.flushPendingJudgments();
    return item;
  });
  // Count only this workflow's handoff requests: their first line names the steps and the person's instructions. The project
  // library also asks the model, in the background, for a card on the document the handoff delivers; that is not a handoff.
  const instructions = `整理为一篇短文 ${randomUUID()}`;
  const isHandoff = (body: string) => {
    const content = (JSON.parse(body) as { messages: { content: string | { text?: string }[] }[] }).messages[0]!.content;
    const first = (typeof content === "string" ? content : content.map(part => part.text ?? "").join("")).split("\n", 1)[0]!;
    try { return (JSON.parse(first) as { instructions?: unknown }).instructions === instructions; } catch { return false; }
  };
  let requests = 0;
  const endpoint = await loopbackModel(t, (_, request) => !isHandoff(request.body) ? cogniaModelResponse("not a handoff")
    : ++requests === 1 ? firstAnswer(request) : cogniaScriptedResponse({ name: "submit_answer", input: winner }));
  await seedConfiguredModels(home.home, undefined, new URL(endpoint).origin, home.withCatalog);
  const permissions = [...WORKFLOWS_ACTION_PERMISSIONS, ...(await home.host.localPersonContext(reference)).permissions];
  const client = home.host.actionClient(reference);
  type Control = Pick<ActionCallContext, "signal" | "validate_authority">;
  const actions = (control?: Control) => bindActionClient(client, () => ({ actor_id: "owner", project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions, ...control }));
  const { workflow } = await actions().invoke(w.create, { title: "整理为文稿", chain: {
    stations: [{ plugin: "feed" }, { plugin: "pages" }],
    links: [{ kind: "ai", instructions, title_template: "", body_template: "" }],
  } });
  const { instance } = await actions().invoke(w.start, { id: workflow.workflow_id, item_id: item.item_id });
  const id = instance.instance_id;
  const store = openWorkflowsStore(home.home, project_id), pages = openPagesStore(home.home, project_id);
  t.after(() => { store.close(); pages.close(); });
  const read = () => store.instance(id);
  const before = read();
  // Pages deduplicates repeated deliveries. Count actual receive calls as well as persisted documents.
  const receive = instance.chain.stations[1]!.content!.actions.receive!;
  const invoke = t.mock.method(ActionService.prototype, "invoke");
  const deliveries = () => invoke.mock.calls.filter(({ arguments: [caller, target] }) =>
    caller.project_id === project_id && target.capability_id === receive.capability_id).length;
  function assertUnchanged() {
    assert.equal(deliveries(), 0);
    assert.deepEqual(pages.list(), []);
    assert.deepEqual(read(), before, "no pending handoff, retained answer, attempt or other run update");
    assert.equal(requests, 1);
  }
  function assertDeliveredOnce() {
    assert.equal(requests, 2);
    assert.equal(deliveries(), 1);
    const run = read(), step = run.steps[0]!;
    assert.equal(run.status, "done");
    assert.equal(step.pending, undefined);
    assert.equal(step.handoff?.output.title, winner.title);
    assert.equal(step.handoff?.output.body, winner.body);
    const documents = pages.list();
    assert.equal(documents.length, 1);
    const page = documents[0]!;
    assert.equal(page.id, run.steps[1]!.item?.item_id);
    assert.equal(page.title, winner.title);
    assert.equal(nodeFromUnknown(page.body).textContent, winner.body);
    return step.kept_handoffs ?? [];
  }
  return {
    advance: (control?: Control) => actions(control).invoke(w.continue, { id, updated_at: before.updated_at }),
    reopen: async () => (await actions().invoke(w.instance, { id })).instance,
    requests: () => requests, assertUnchanged, assertDeliveredOnce,
  };
}

test("104-1b T1 Workflows: a second AI handoff wins after the first answer, before its transaction", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t, { host: { completeText: undefined } });
  const extension = await homeExtensionHost(home.home), load = extension.load.bind(extension);
  let returned: string | undefined;
  // Observe the real model client after its return checks, not the earlier moment the HTTP server sends a reply.
  t.mock.method(extension, "load", async (...args: Parameters<typeof load>): ReturnType<typeof load> => {
    const plugin = await load(...args);
    if (args[2].plugin_uuid !== WORKFLOWS_PLUGIN_ID) return plugin;
    return { ...plugin, start(context) {
      const services = context.services!, model = services.model!;
      const observed: PluginModelClient = { ...model, async complete(prompt, options) {
        const result = await model.complete(prompt, options);
        returned ??= result.text;
        return result;
      } };
      return plugin.start({ ...context, services: { ...services, model: observed } });
    } };
  });
  const raw = "  原回答  有两个空格\n下一行也要留下。  ";
  const run = await handoff(t, home, () => cogniaModelResponse(raw));
  const writing = Promise.withResolvers<string>(), release = Promise.withResolvers<void>();
  // Only the first call waits. Its next authority check after complete() is the transaction's beforeEffect, before BEGIN.
  const first = run.advance({ async validate_authority() {
    if (returned === undefined) return;
    writing.resolve(returned);
    await release.promise;
  } });
  try {
    const answer = await Promise.race([writing.promise, first.then(() => assert.fail("handoff finished before the write barrier"))]);
    assert.equal(answer, raw);
    run.assertUnchanged();
    const second = await run.advance();
    assert.equal(second.instance.status, "done");
    assert.deepEqual(run.assertDeliveredOnce(), []);
  } finally { release.resolve(); }
  const result = await first;
  assert.equal(result.json_invalid, true);
  const kept = run.assertDeliveredOnce();
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.actor, "ai");
  assert.equal(kept[0]!.output.body, raw);
  assert.equal(kept[0]!.json_invalid, true);
  assert.deepEqual((await run.reopen()).steps[0]!.kept_handoffs, kept);
});

test("104-1b T2 Workflows: cancelling an in-flight AI handoff writes and delivers nothing until an explicit retry", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t, { host: { completeText: undefined } });
  const entered = Promise.withResolvers<AbortSignal>(), release = Promise.withResolvers<void>();
  const run = await handoff(t, home, async request => {
    entered.resolve(request.signal);
    await release.promise;
    return cogniaScriptedResponse({ name: "submit_answer", input: { title: "旧回答", body: "取消的交接" } });
  });
  const controller = new AbortController();
  const pending = run.advance({ signal: controller.signal });
  try {
    const signal = await Promise.race([entered.promise, pending.then(() => assert.fail("handoff finished before the model answered"))]);
    run.assertUnchanged();
    assert.equal(signal.aborted, false);
    const disconnected = once(signal, "abort", { signal: t.signal });
    controller.abort();
    await Promise.all([assert.rejects(pending, { name: "AbortError" }), disconnected]);
  } finally { release.resolve(); }
  run.assertUnchanged();
  await run.advance();
  assert.deepEqual(run.assertDeliveredOnce(), []);
});

test("104-1b T3 Workflows: the model connection changes after the answer, so that handoff is refused and nothing is asked again", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t, { host: { completeText: undefined } });
  const run = await handoff(t, home, () => cogniaScriptedResponse({ name: "submit_answer", input: { title: "旧回答", body: "连接改过之前的回答" } }));
  let changed = false;
  // The answer is in; before the handoff is written the person reconnects the model.
  const validate_authority = () => {
    if (changed || run.requests() === 0) return;
    changed = true;
    withConnectorConnections(home.home, store => {
      const connection = store.list("model-api")[0]!;
      store.setEnabled(connection.connection_id, false);
      store.setEnabled(connection.connection_id, true);
    });
  };
  await assert.rejects(run.advance({ validate_authority }), { code: "actions.configuration_changed" });
  assert.ok(changed);
  run.assertUnchanged();
  await run.advance();
  assert.deepEqual(run.assertDeliveredOnce(), []);
});
