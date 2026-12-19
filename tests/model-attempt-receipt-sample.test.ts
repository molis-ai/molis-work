// The sample #receipts-104-1 (specs/post-anticorruption-roadmap/reference/batches/104.md) checks 104-1a, 63-1 and 75-A against: the person
// has confirmed backup B; A refuses once in passing (503) and is retried, then says its quota is spent until long after this call could
// wait (429 with a Retry-After beyond the call's deadline), so the Runtime goes on to B, which answers, and Pages saves once. One business
// operation, three requests on record each with its own id (first, retry, fallback), one document in effect.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test, { type TestContext } from "node:test";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { observationActions, type ObservationSummary } from "@molis-ai/molis-work-contracts/services/observation";
import { PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cachedAnswer } from "./fixtures/cached-model-answer.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { observed } from "./fixtures/observation-block.js";
import { openTestHome } from "./fixtures/test-home.js";

type Reply = (response: ServerResponse) => void;
const refuse = (code: number, retryAfterSeconds: number): Reply => response => {
  response.writeHead(code, { "content-type": "application/json", "retry-after": String(retryAfterSeconds) });
  response.end(JSON.stringify({ error: { message: `status ${code}` } }));
};
const answer = (text: string): Reply => response => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(`data: ${JSON.stringify({ model: "b-model", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`);
};

/** A local model server answering its requests in turn. */
async function modelServer(t: TestContext, replies: Reply[]) {
  let served = 0;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    request.resume().on("end", () => replies[Math.min(served++, replies.length - 1)]!(response));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address !== "string");
  return { requests: () => served, origin: `http://127.0.0.1:${address.port}`, endpoint: `http://127.0.0.1:${address.port}/v1` };
}

for (const backupFormat of ["openai-chat-completions", "anthropic-messages"] as const) test(`104-1 receipts sample: one Pages generation, three requests (A, A again, then backup B), one document, every request on record (${backupFormat})`, { timeout: 60_000 }, async t => {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  // Past the longest wait any call here may take (a timer's 2^31-1 ms), so waiting for A would pass the deadline.
  const a = await modelServer(t, [refuse(503, 0), refuse(429, 2_200_000)]), b = await modelServer(t, [(backupFormat === "anthropic-messages" ? cachedAnswer : answer)("# 生效文稿\n\n整理好的正文。")]);
  for (const [provider_id, display_name, server, model_id] of [["a-primary", "A primary", a, "a-model"], ["b-backup", "B backup", b, "b-model"]] as const) {
    await seedConfiguredModels(env.home, [{ provider_id, model_id, display_name }], server.endpoint, env.withCatalog);
  }
  // 75-A: the person priced both models (per million tokens). The price is the settings' own; nothing else holds one.
  const price = { currency: "USD", input: 4, output: 16, cache_read: 0.5, cache_write: 5 };
  await env.withCatalog({ homeDirectory: env.home }, catalog => {
    for (const id of ["a-primary", "b-backup"]) {
      const provider = catalog.models.get(id)!;
      catalog.models.upsert({ ...provider, api_format: id === "a-primary" ? "openai-chat-completions" : backupFormat, models: provider.models.map(model => ({ ...model, price })) });
    }
  });
  const db = openHomeSqliteDatabase(env.home, "home");
  try {
    new AssistantStore(db).preferences.set(LOCAL_PERSON_ACTOR_ID, "model_fallback", JSON.stringify({ provider_id: "b-backup", model_id: "b-model", confirmed_origin: b.origin }));
  } finally { db.close(); }

  const { project_id, reference } = await env.createProject("Receipts sample", [PAGES_PLUGIN_ID]);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: PAGES_ACTION_PERMISSIONS };
  const pages = bindActionClient(env.host.actionClient(reference), () => caller);
  const material = { entry_plugin_uuid: builtinPluginUuid("inbox"), entry_id: "entry-1", item_id: "item-1", revision: 1, title: "材料 1",
    body: "会议记录：周五前定稿。", url: null, source_label: "来源", captured_at: "initial", provenance: [] };
  const generation = { request_id: "sample", request_hash: "sample", title: "样例文稿", instructions: "整理成文稿。", inputs: [material] };
  const made = await pages.invoke(pagesActions.generate, generation);

  assert.equal(made.replayed, false);
  assert.deepEqual([a.requests(), b.requests()], [2, 1], "A, A again, then B: three requests");
  assert.equal((await pages.invoke(pagesActions.list, {})).items.filter(item => item.id === made.document.id).length, 1, "one document in effect");

  const observation = env.host.observation!.layer;
  observation.flush();
  const usage = observed(observation, db => readRecords(db, { fact: "agent.usage", project_id }))!.value.filter(record => record.stage === "inference");
  assert.deepEqual(usage.map(record => [record.detail.attempt, record.detail.attempt_kind, record.conditions.model?.model_id, record.outcome]),
    [[1, "first", "a-model", "failed"], [2, "retry", "a-model", "failed"], [3, "fallback", "b-model", "succeeded"]]);
  assert.equal(new Set(usage.map(record => record.detail.call_id)).size, 3, "each request has its own id");
  assert.equal(new Set(usage.map(record => record.work.run_id)).size, 1, "all of them belong to the one operation");
  // What came back is reported; what never came back is unknown, never zero; what was sent is an estimate and says so.
  assert.deepEqual(usage.map(record => [record.detail.input_tokens_source, record.detail.output_tokens_source, record.detail.output_tokens ?? null]),
    [...Array(2).fill(["estimated", "unknown", null]), ["reported", "reported", 3]]);
  // 75-A: at the person's price, the request whose usage came back is estimated and says so; A's, never answered, stay unknown even priced.
  // Where the provider did not say what it cached (the OpenAI-compatible answer here), a cache price leaves the amount unknown, never the full one.
  const anthropic = backupFormat === "anthropic-messages";
  assert.deepEqual(usage.map(record => record.detail.cost_source), ["unknown", "unknown", anthropic ? "estimated" : "unknown"]);
  // 30 input at 4, 3 output at 16, 8 read from the cache at 0.5 and 2 written to it at 5: 182 per million.
  if (anthropic) assert.deepEqual([usage[2]!.detail.cost, usage[2]!.detail.currency], [0.000182, "USD"]);
  assert.deepEqual(usage.map(record => record.detail.failure_code ?? null), ["MODEL_HTTP_ERROR", "MODEL_HTTP_ERROR", null]);
  assert.equal(usage[2]!.detail.reported_model, "b-model");
  assert.deepEqual(usage.map(row => row.detail.prompt_includes_cache), [true, true, backupFormat === "openai-chat-completions"]);
  if (backupFormat === "anthropic-messages") {
    const detail = usage[2]!.detail;
    assert.deepEqual([detail.input_tokens, detail.cache_read_tokens, detail.cache_write_tokens], [30, 8, 2]);
  }
  const calls = observed(observation, db => readRecords(db, { fact: "action.call", project_id }))!.value
    .filter(record => record.subjects.some(subject => subject.kind === "action" && subject.id === pagesActions.generate.capability_id));
  assert.equal(calls.length, 1, "one business operation");

  // 63-1: the platform's one summary says the same three requests, each under the model it went to, and never the last one's name for all.
  const { totals, groups } = await bindActionClient(env.host.actionClient(reference), () => caller).invoke(observationActions.recordsSummarize, { project_id, group_by: "model" });
  assert.deepEqual([totals.model.requests, totals.model.kinds, totals.model.outcomes, totals.model.model_unknown],
    [3, { first: 1, retry: 1, fallback: 1, unknown: 0 }, { failed: 2, succeeded: 1 }, 0]);
  const by = new Map(groups.map(group => [group.key.slice(group.key.lastIndexOf("/") + 1), group.model]));
  assert.deepEqual([by.get("a-model")!.requests, by.get("b-model")!.requests, by.size], [2, 1, 2]);
  assert.deepEqual([by.get("a-model")!.tokens.output, by.get("b-model")!.tokens.output],
    [{ known: 0, reported: 0, estimated: 0, unknown: 2 }, { known: 3, reported: 1, estimated: 0, unknown: 0 }], "what a refused request used is unknown, not zero and not B's");
  assert.equal(by.get("a-model")!.tokens.input.estimated, 2, "an estimate is counted apart from what a provider reported");
  assert.deepEqual(by.get("b-model")!.tokens.prompt, { known: backupFormat === "anthropic-messages" ? 40 : 7, reported: 1, estimated: 0, unknown: 0 },
    "the whole prompt, whether the provider counts its cache inside the input or beside it");
  assert.equal(totals.actions.commands_succeeded >= 1, true);
  // 75-A: the same summary says what it cost and what the cache saved, at that price: 8 read at 4 − 0.5, 2 written at 5 instead of 4.
  assert.deepEqual(by.get("a-model")!.cost, { by_currency: [], unknown: 2, local: 0 });
  assert.deepEqual(by.get("b-model")!.cost, anthropic
    ? { by_currency: [{ currency: "USD", amount: 0.000182, requests: 1, estimated: 1, estimated_amount: 0.000182 }], unknown: 0, local: 0 } : { by_currency: [], unknown: 1, local: 0 });
  assert.deepEqual(by.get("b-model")!.cache_saving, anthropic ? { by_currency: [{ currency: "USD", amount: (8 * 3.5 - 2) / 1_000_000, requests: 1 }], unpriced: 0 } : { by_currency: [], unpriced: 0 });

  // The same request reaches the saved document. Neither the provider nor the user's statistics record a fourth model call.
  const repeated = await pages.invoke(pagesActions.generate, generation);
  assert.deepEqual([repeated.replayed, repeated.document.id, a.requests(), b.requests()], [true, made.document.id, 2, 1]);
  assert.equal((await pages.invoke(pagesActions.list, {})).items.filter(item => item.id === made.document.id).length, 1);
  observation.flush();
  await env.web.post("/api/observation/settings/set", { uses: { statistics: true, evaluation: false } });
  const stats = await env.web.post<ObservationSummary>("/api/observation/summary", {
    use: "statistics", project_id, since: usage[0]!.occurred_at, until: new Date().toISOString(), group_by: "model",
  });
  assert.deepEqual(stats.totals.model, totals.model);
  assert.deepEqual(stats.groups.map(group => [group.key, group.model]), groups.map(group => [group.key, group.model]));
});
