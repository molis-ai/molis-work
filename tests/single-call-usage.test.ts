// A single call to a model is on the usage record under the project, and the plugin, whose work it is: the platform records it, no caller does.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { recurrenceReadAction } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { grantPartitionFixture, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { observed } from "./fixtures/observation-block.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { CALLERS_WRITE, callerPlugin } from "./fixtures/plugin-callers.js";

test("a single model call counts for the project it was asked in, and for the plugin that asked", { timeout: 90_000 }, async t => {
  const server = createServer((request, response) => void request.resume().on("end", () => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ model: "m", choices: [{ index: 0, delta: { content: "{}" }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`);
  }));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address(); assert.ok(address && typeof address !== "string");

  const base = callerPlugin("asksmodel", { "judgments:use": true, [CALLERS_WRITE]: true }), use_id = `${base.id}.arrived`;
  const relay: ActionDefinition<Record<string, never>, object> = { capability_id: `${base.id}.relay`, operation: "command",
    action: { title: "判断", description: "Judge a text.", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user", "plugin"], permissions: [CALLERS_WRITE],
      subject_kinds: [], input_schema: { type: "object", properties: {} }, output_schema: { type: "object" } } };
  const input = { text: "每周一", start: "2026-12-28" }, options = [{ key: "keep", title: "Keep" }, { key: "skip", title: "Skip" }];
  const uses = [{ use_id, title: "Arrived", description: "A text arrived", trigger: "arrived", subject_kinds: ["feedback"], options,
    default_rule: { function_key: "asksmodel_arrived", name: "Keep it?", instructions: "Keep it?", subject_kinds: ["feedback"], options: options.map(({ key, title }) => ({ key, description: title })) } }];
  let refused: { code?: string } | undefined;
  const definition: PluginDefinition = { ...base.definition, manifest: { ...base.definition.manifest, actions: [relay], judgment_uses: uses }, async start(context: PluginStartContext) {
    await base.definition.start(context);
    return { views: [], actions: [{ ...relay, handle: async () => {
      // The platform asks the rule as the person who called the plugin; it is the plugin's work all the same.
      const judgments = context.services!.judgments!, rule = (await judgments.rules(use_id)).find(({ function_key }) => function_key === "asksmodel_arrived");
      await judgments.judge({ use_id, rule: rule!.reference, content: "A text" }).catch(error => { refused = error; });
      return {};
    } }] };
  } };
  // Another plugin that has this one ask.
  const through = callerPlugin("asksthrough", { "actions:invoke": true, [CALLERS_WRITE]: true }), pass = { ...relay, capability_id: `${through.id}.pass` };
  const outer: PluginDefinition = { ...through.definition, manifest: { ...through.definition.manifest, actions: [pass] }, async start(context: PluginStartContext) {
    await through.definition.start(context);
    return { views: [], actions: [{ ...pass, handle: async () => (await context.services!.actions!.dependencies!.invoke({ capability_id: relay.capability_id, provider_id: base.id }, {})) as object }] };
  } };
  const f = await serveHomeRuntime(t, { completeText: undefined, pluginFixtures: { project: [definition, outer] } });
  await seedConfiguredModels(f.home, [{ provider_id: "p", model_id: "m" }], `http://127.0.0.1:${address.port}/v1`,
    f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog);
  const project = await f.project("用量", [builtinPluginUuid("todo")]);
  for (const plugin of [base, through]) await grantPartitionFixture(f.host, project, plugin.id, plugin.held);
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const recorded = () => {
    const { layer } = f.host.observation!;
    layer.flush();
    return observed(layer, db => readRecords(db, { fact: "agent.usage" }))!.value.map(row => [row.project_id, row.install_id ?? null, row.conditions.model?.model_id, row.detail.input_tokens]);
  };
  await client.invoke(person, recurrenceReadAction, input).catch(() => undefined);
  assert.deepEqual(recorded(), [[project.project_id, null, "m", 7]]);
  await client.invoke(person, relay, {});
  assert.equal(refused?.code, "functions.provider_failed", "it was asked, and this service's answer picks nothing");
  assert.deepEqual(recorded().at(-1), [project.project_id, base.context(project.project_id).install_id, "m", 7]);
  assert.equal(recorded().length, 2, "each call once");
  await client.invoke(person, pass, {});
  assert.deepEqual(recorded().slice(2), [[project.project_id, base.context(project.project_id).install_id, "m", 7]], "the one that asked, not the one that had it ask");
  // The pointer bar asks from a page, in no action: it is asked in this project all the same.
  const judged = await f.request(`/projects/${project.project_id}/api/contextual/judge`, { method: "POST", body: { pane_id: "main", focus: { context_id: "c1", plugin_id: builtinPluginUuid("pages"),
    activity: "selecting", granularity: "range", object: { kind: "pages_document", id: "d1", version: 1, title: "Plan" }, targets: [{ kind: "text_range", role: "paragraph", text: "Starting is the hard part." }] } } });
  assert.equal(judged.status, 200, await judged.clone().text());
  assert.equal(((await judged.json()) as { receipt: { candidate_count: number } }).receipt.candidate_count, 1);
  assert.deepEqual(recorded().slice(3), [[project.project_id, null, "m", 7]]);
  const { totals } = await client.invoke(person, observationActions.recordsSummarize, { project_id: project.project_id, group_by: "model" }) as { totals: { model: { requests: number } } };
  assert.equal(totals.model.requests, 4);
});
