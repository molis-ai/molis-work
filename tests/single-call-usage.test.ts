// A single call to a model is on the usage record under the project, and the plugin, whose work it is: the platform records it, no caller does.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { recurrenceReadAction } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { hostJudgment } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { grantPartitionFixture, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { observed } from "./fixtures/observation-block.js";
import { CALLERS_READ, callerPlugin } from "./fixtures/plugin-callers.js";

test("a single model call counts for the project it was asked in, and for the plugin that asked", { timeout: 90_000 }, async t => {
  const server = createServer((request, response) => void request.resume().on("end", () => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ model: "m", choices: [{ index: 0, delta: { content: "{}" }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`);
  }));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address(); assert.ok(address && typeof address !== "string");

  const base = callerPlugin("asksmodel", { "model:invoke": true });
  const relay: ActionDefinition<Record<string, never>, object> = { capability_id: `${base.id}.relay`, operation: "query",
    action: { title: "读重复", description: "Read a repeat rule.", kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions: [CALLERS_READ],
      subject_kinds: [], input_schema: { type: "object", properties: {} }, output_schema: { type: "object" } } };
  const input = { text: "每周一", start: "2026-12-28" };
  const definition: PluginDefinition = { ...base.definition, manifest: { ...base.definition.manifest, actions: [relay] }, async start(context: PluginStartContext) {
    await base.definition.start(context);
    return { views: [], actions: [{ ...relay, handle: async () => {
      // As its judgments are asked: no action is called, the platform sends one request for the plugin whose handler runs.
      await hostJudgment(home)({ questions: { keep: { type: "choice", instruction: "Keep it?", options: { yes: "yes", no: "no" } } }, material: { text: "x" } } as never).catch(() => undefined);
      return {};
    } }] };
  } };
  let home = "";
  const f = await serveHomeRuntime(t, { completeText: undefined, pluginFixtures: { project: [definition] } });
  home = f.home;
  await seedConfiguredModels(f.home, [{ provider_id: "p", model_id: "m" }], `http://127.0.0.1:${address.port}/v1`,
    f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog);
  const project = await f.project("用量");
  await grantPartitionFixture(f.host, project, base.id, base.held);
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const recorded = () => {
    const { layer } = f.host.observation!;
    layer.flush();
    return observed(layer, db => readRecords(db, { fact: "agent.usage" }))!.value.map(row => [row.project_id, row.install_id ?? null, row.conditions.model?.model_id, row.detail.input_tokens]);
  };
  await client.invoke(person, recurrenceReadAction, input).catch(() => undefined);
  assert.deepEqual(recorded(), [[project.project_id, null, "m", 7]]);
  await client.invoke(person, relay, {});
  assert.deepEqual(recorded().at(-1), [project.project_id, base.context(project.project_id).install_id, "m", 7]);
  assert.equal(recorded().length, 2, "each call once");
  const { totals } = await client.invoke(person, observationActions.recordsSummarize, { project_id: project.project_id, group_by: "model" }) as { totals: { model: { requests: number } } };
  assert.equal(totals.model.requests, 2);
});
