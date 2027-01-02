import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// QEA-09: these calls exercise the shared binding through real Feed actions, including owner rules and persistence.
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import { rssIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { feedCaptureFixture } from "./feed-capture-fixture.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, bindActionClient, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { ATTENTION_TABLE_SQL } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ownedFeedPartitionAttention } from "./fixtures/feed-assembly.js";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import {
  createFeedRuleHandlers, feedRuleActions, FEED_CAPTURE_USE_ID, INBOX_ADMIT_OPTION_ID, type FeedRuleJudgmentSelection,
} from "@molis-ai/molis-work-plugin-feed";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { FEED_API, feedTestRoutes } from "./fixtures/feed-http.js";
import { undoInput } from "./fixtures/declared-undo.js";
import { readFeedFrame } from "./workbench-renderer-fixture.js";

const TOKEN = "feed-out-rules-test-token-0123456789012345";

async function harness(options?: Parameters<typeof createLocalFeedApplication>[1]) {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-out-rules-"));
  const path = join(directory, "project.sqlite");
  seedDemoBoard(path);
  const store = new LocalProjectDatabase(path);
  /** What the rules handed over to be kept: the item and the rules that matched it. How it is kept is tests/feed-runtime-ports.test.ts. */
  const captured: Array<{ item_id: string; rules: string[] }> = [];
  const feed = createLocalFeedApplication(store.db, { deferCapture: (item, matched) => { captured.push({ item_id: item.item_id, rules: matched.map(rule => rule.rule_id) }); }, ...options });
  const source = (await createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({
    kind: "web_query",
    query: "launch coverage",
  })).source;
  return { directory, store, captured, feed, source };
}

function close(data: Awaited<ReturnType<typeof harness>>): void {
  data.store.close();
  rmSync(data.directory, { recursive: true, force: true });
}

test("a new Feed item matching an out rule is handed over once and makes no Inbox row", async () => {
  const data = await harness();
  try {
    const rule = data.feed.outRules.create(DEMO_PROJECT_ID, {
      name: "发布相关",
      match: { contains: "launch" },
    });
    const ingested = data.feed.ingestItem({
      source: data.source,
      externalId: "launch-1",
      title: "Product launch checklist",
      summary: "Ship the launch notes",
      tags: ["launch"],
      occurredAt: "2026-09-15T00:00:00.000Z",
      attention: false,
    });
    assert.equal(ingested.created, true);
    assert.deepEqual(data.captured, [{ item_id: ingested.item.item_id, rules: [rule.rule_id] }]);
    assert.equal(
      data.feed.listInboxEntries(DEMO_PROJECT_ID).filter((entry) => entry.reason === "artifact_out_failed").length,
      0,
    );
    assert.equal(data.feed.getFeedItem(DEMO_PROJECT_ID, ingested.item.item_id).item_id, ingested.item.item_id);
  } finally {
    close(data);
  }
});

test("out-rule judgment records a suggestion without admitting the Feed Item", async () => {
  const fixture = feedCaptureFixture(() => ({ status: "ok", suggested_behavior_ids: [INBOX_ADMIT_OPTION_ID] }));
  const data = await harness(fixture.options);
  fixture.attach(data.feed, DEMO_PROJECT_ID);
  try {
    const rule = data.feed.outRules.create(DEMO_PROJECT_ID, {
      name: "发布相关",
      match: { contains: "launch" },
      judgment: fixture.reference,
    });
    assert.throws(() => data.feed.outRules.update(DEMO_PROJECT_ID, rule.rule_id, { name: " " }), { code: "feed.out_rule_invalid" });
    assert.throws(() => data.feed.outRules.update(DEMO_PROJECT_ID, "missing-rule", { name: "替换" }), { code: "feed.out_rule_not_found" });
    assert.deepEqual(data.feed.outRules.list(DEMO_PROJECT_ID)[0]?.judgment, fixture.reference);
    const ingested = data.feed.ingestItem({
      source: data.source,
      externalId: "launch-judge",
      title: "Product launch checklist",
      summary: "Ship the launch notes",
      tags: ["launch"],
      occurredAt: "2026-09-15T00:00:00.000Z",
      attention: false,
    });
    await data.feed.flushPendingJudgments();
    assert.equal(fixture.history[0]?.use_id, FEED_CAPTURE_USE_ID);
    assert.equal(
      data.feed.listInboxEntries(DEMO_PROJECT_ID).filter((entry) => entry.subject_id === ingested.item.item_id).length,
      0,
    );
  } finally {
    close(data);
  }
});

test("creating a rule does not backfill historical Feed Items", async () => {
  const data = await harness();
  try {
    const historical = data.feed.ingestItem({
      source: data.source,
      externalId: "already-there",
      title: "Product launch yesterday",
      summary: "Historical",
      tags: ["launch"],
      occurredAt: "2026-09-14T00:00:00.000Z",
      attention: false,
    });
    data.feed.outRules.create(DEMO_PROJECT_ID, {
      name: "发布相关",
      match: { contains: "launch" },
    });
    const replay = data.feed.ingestItem({
      source: data.source,
      externalId: "already-there",
      title: "Product launch yesterday",
      summary: "Historical",
      tags: ["launch"],
      occurredAt: "2026-09-14T00:00:00.000Z",
      attention: false,
    });
    assert.equal(replay.created, false);
    assert.equal(replay.updated, false);
    assert.deepEqual(data.captured, []);
    assert.equal(data.feed.getFeedItem(DEMO_PROJECT_ID, historical.item.item_id).title, "Product launch yesterday");
  } finally {
    close(data);
  }
});

test("source_rule Attention can coexist with a capture", async () => {
  const data = await harness();
  try {
    const rule = data.feed.outRules.create(DEMO_PROJECT_ID, {
      name: "发布相关",
      match: { contains: "launch" },
    });
    const ingested = data.feed.ingestItem({
      source: data.source,
      externalId: "launch-both",
      title: "Launch review request",
      summary: "Needs a human look and a capture",
      occurredAt: "2026-09-15T00:00:00.000Z",
      attention: { reason: "source_rule", detail: { matched: "launch" } },
    });
    const entries = data.feed.listInboxEntries(DEMO_PROJECT_ID).filter((entry) =>
      entry.subject_id === ingested.item.item_id
    );
    assert.equal(entries.some((entry) => entry.reason === "source_rule"), true);
    assert.equal(entries.some((entry) => entry.reason === "artifact_out_failed"), false);
    assert.deepEqual(data.captured, [{ item_id: ingested.item.item_id, rules: [rule.rule_id] }]);
  } finally {
    close(data);
  }
});

test("out-rule CRUD rejects an empty match and can disable a rule", async () => {
  const data = await harness();
  try {
    assert.equal(data.feed.outRules.list(DEMO_PROJECT_ID).length, 0);
    assert.throws(
      () => data.feed.outRules.create(DEMO_PROJECT_ID, { name: "空规则", match: {} }),
      (error: unknown) => error instanceof ActionError && error.code === "feed.out_rule_invalid",
    );
    const rule = data.feed.outRules.create(DEMO_PROJECT_ID, {
      name: "发布相关",
      match: { contains: "launch" },
    });
    data.feed.outRules.update(DEMO_PROJECT_ID, rule.rule_id, { enabled: false });
    data.feed.ingestItem({
      source: data.source,
      externalId: "launch-disabled",
      title: "Launch ignored",
      summary: "Rule is off",
      occurredAt: "2026-09-15T00:00:00.000Z",
      attention: false,
    });
    assert.deepEqual(data.captured, [], "a rule that is off captures nothing");
    data.feed.outRules.delete(DEMO_PROJECT_ID, rule.rule_id);
    assert.equal(data.feed.outRules.list(DEMO_PROJECT_ID).length, 0);
    const rules = data.feed.outRules;
    for (const id of ["rule-z", "rule-a", "rule-m"]) {
      const prepared = rules.prepareCreate(DEMO_PROJECT_ID, { name: id, match: { contains: "launch" } });
      rules.saveCreate({ ...prepared, rule_id: id, created_at: "2026-11-01T00:00:00Z" });
    }
    const first = rules.page(DEMO_PROJECT_ID, { page_size: 1 });
    assert.deepEqual(first.items.map(row => row.rule_id), ["rule-a"]);
    assert.ok(first.next_cursor);
    rules.delete(DEMO_PROJECT_ID, "rule-a");
    const rest = rules.page(DEMO_PROJECT_ID, { cursor: first.next_cursor, page_size: 2 });
    assert.deepEqual(rest.items.map(row => row.rule_id), ["rule-m", "rule-z"]);
    assert.equal(rest.next_cursor, null);
  } finally {
    close(data);
  }
});

test("Attention records an Inbox entry for a failed 成果 output", () => {
  const db = openTestSqlite(":memory:");
  db.exec(ATTENTION_TABLE_SQL);
  const attention = ownedFeedPartitionAttention(db);
  const created = attention.commands.create({
    project_id: "board",
    subject_type: "feed_item",
    subject_id: "item-new",
    reason: "artifact_out_failed",
    detail: { rule_ids: ["rule-1"], error_codes: ["artifacts.artifact.unavailable"] },
  });
  assert.equal(created.created, true);
  assert.equal(created.entry.reason, "artifact_out_failed");
});

test("Feed out-rule HTTP CRUD is owned by Feed plugin routes", async (t) => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-feed-out-http-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const created = await catalog.createProject({ display_name: "Out 规则项目", actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  catalog.close();
  const server = createMolisWorkWebServer({ homeDirectory, controlToken: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  let sequence = 0;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(homeDirectory, { recursive: true, force: true });
  });

  for (const plugin_id of [builtinPluginUuid("feed"), rssIntegrationManifest.plugin_uuid]) {
    const added = await fetch(`${origin}/api/settings/projects/${project.project_id}/plugins`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "x-molis-work-control-token": TOKEN,
        "x-molis-work-idempotency-key": "add-" + plugin_id,
      },
      body: JSON.stringify({ plugin_id, expected_revision: await projectPluginRevisionAt(origin, project.project_id) }),
    });
    assert.equal(added.status, 200);
  }

  const prefix = `/projects/${encodeURIComponent(project.project_id)}`;
  // Out-rules belong to a Source; a new project has none until one is added.
  const registered = await webFetch(`${origin}${prefix}${FEED_API}/sources`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} }) });
  assert.equal(registered.status, 201, await registered.clone().text());
  const stage = await webFetch(`${origin}${prefix}/api/stage/${builtinPluginUuid("feed")}`);
  const page = await readFeedFrame(stage, prefix);
  // A rule by description is one of the person's judgment rules, written only in the personal space (统筹 12-05 ruling 2, #2657, not the
  // user's words): a project's Feed offers no such field and points there instead. Was: the field was offered in every project.
  assert.doesNotMatch(page, /data-feed-rule-instructions/);
  assert.match(page, /data-feed-rule-elsewhere/);
  assert.match(page, /data-feed-out-rule-function-key/);
  const directory = await (await webFetch(`${origin}${prefix}${FEED_API}/out-rules/judgments`)).json() as { choices: { reference: { capability_id: string } }[] };
  assert.ok(directory.choices.some(choice => choice.reference.capability_id === "functions.rule.system_admit_inbox"));
  assert.doesNotMatch(page, /data-feed-add-out-rule-function-key/);

  const published = (key: string) => ({ capability_id: `functions.rule.${key}`, provider_id: "system.functions" });
  const unpublished = await webFetch(`${origin}${prefix}${FEED_API}/out-rules`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "坏判断", contains: "launch", judgment: published("not_a_published_function") }),
  });
  assert.equal(unpublished.status, 404, "a rule no longer in the library is said as deleted");
  const emptyAfterUnpublished = await webFetch(`${origin}${prefix}${FEED_API}/out-rules`);
  assert.equal(((await emptyAfterUnpublished.json()) as { rules: unknown[] }).rules.length, 0);

  const mismatched = await webFetch(`${origin}${prefix}${FEED_API}/out-rules`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "首页判断", contains: "launch", judgment: published("system_pick_home_dock") }),
  });
  assert.equal(mismatched.status, 400);
  const emptyAfterMismatch = await webFetch(`${origin}${prefix}${FEED_API}/out-rules`);
  assert.equal(((await emptyAfterMismatch.json()) as { rules: unknown[] }).rules.length, 0);

  const bound = await webFetch(`${origin}${prefix}${FEED_API}/out-rules`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "发布判断", contains: "launch", judgment: published("system_admit_inbox") }),
  });
  assert.equal(bound.status, 201);
  const boundBody = await bound.json() as { rule: { rule_id: string; judgment: unknown } };
  assert.deepEqual(boundBody.rule.judgment, published("system_admit_inbox"));
  const deletedBound = await webFetch(`${origin}${prefix}${FEED_API}/out-rules/${encodeURIComponent(boundBody.rule.rule_id)}`, {
    method: "DELETE",
  });
  assert.equal(deletedBound.status, 200);

  const request_id = crypto.randomUUID();
  const submit = (contains = "launch", key = request_id) => webFetch(`${origin}${prefix}${FEED_API}/out-rules`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "发布相关", contains, request_id: key }),
  });
  const [createdRule, repeated] = await Promise.all([submit(), submit()]);
  assert.equal(createdRule.status, 201);
  const createdBody = await createdRule.json() as { rule: { rule_id: string; enabled: boolean; match: { contains?: string } } };
  assert.equal(createdBody.rule.match.contains, "launch");
  assert.equal(repeated.status, 201);
  assert.deepEqual(await repeated.json(), createdBody);
  assert.equal((await submit("changed")).ok, false, "a different keyword is a different request");

  const listed = await webFetch(`${origin}${prefix}${FEED_API}/out-rules`);
  assert.equal(listed.status, 200);
  const listedBody = await listed.json() as { rules: Array<{ rule_id: string }> };
  assert.equal(listedBody.rules.length, 1);
  const receipt = (key = request_id) => webFetch(`${origin}${prefix}${FEED_API}/out-rules?request_id=${key}`);
  const otherKey = crypto.randomUUID();
  const other = await (await submit("launch", otherKey)).json() as typeof createdBody;
  assert.notEqual(other.rule.rule_id, createdBody.rule.rule_id, "a second intentional save is independent");
  assert.deepEqual(await (await receipt()).json(), listedBody);
  assert.deepEqual(await (await receipt(otherKey)).json(), { rules: [other.rule] });
  assert.deepEqual(await (await receipt(crypto.randomUUID())).json(), { rules: [] }, "another request has no receipt for this rule");

  const patched = await webFetch(`${origin}${prefix}${FEED_API}/out-rules/${encodeURIComponent(createdBody.rule.rule_id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(patched.status, 200);
  const patchedBody = await patched.json() as { rule: { enabled: boolean } };
  assert.equal(patchedBody.rule.enabled, false);
  assert.equal((await submit()).ok, false, "never re-enable or claim success for a changed rule");
  assert.equal((await receipt()).status, 409);

  const deleted = await webFetch(`${origin}${prefix}${FEED_API}/out-rules/${encodeURIComponent(createdBody.rule.rule_id)}`, {
    method: "DELETE",
  });
  assert.equal(deleted.status, 200);
  assert.equal((await submit()).ok, false, "do not restore a deleted rule from a missing reply");
  assert.equal((await receipt()).status, 404, "do not mistake the other identical rule for this one");
  assert.equal((await webFetch(`${origin}${prefix}${FEED_API}/out-rules/${encodeURIComponent(other.rule.rule_id)}`, { method: "DELETE" })).status, 200);
  const after = await webFetch(`${origin}${prefix}${FEED_API}/out-rules`);
  assert.equal(((await after.json()) as { rules: unknown[] }).rules.length, 0);

  const empty = await webFetch(`${origin}${prefix}${FEED_API}/out-rules`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "空规则" }),
  });
  assert.equal(empty.status, 400);

  function webFetch(input: string, init: RequestInit = {}): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "GET") return fetch(input, init);
    const headers = new Headers(init.headers);
    headers.set("origin", origin);
    headers.set("x-molis-work-control-token", TOKEN);
    if (!headers.has("x-molis-work-idempotency-key")) {
      sequence += 1;
      headers.set("x-molis-work-idempotency-key", `feed-out-${sequence}`);
    }
    return fetch(input, { ...init, headers });
  }
});


const selection: FeedRuleJudgmentSelection = {
  validate: async reference => reference,
  catalog: async () => ({ choices: [], uses: [] }), recommendations: async () => ({ recommendations: [] }),
  preview: async () => ({ status: "ok", suggested_behavior_ids: [] }),
  slots: () => ({ use_id: "feed.capture", slots: [] }), changeSlot: async () => { throw new Error("unused"); },
};

test("Feed rule preview matches recent source messages without writes or backfill", async () => {
  const data = await harness();
  try {
    const another = (await createLocalFeedSourceService(data.store.db, DEMO_PROJECT_ID).register({ kind: "web_query", query: "another source" })).source;
    const privateSample = ["sk", "proj", "preview1234567890abcdef"].join("-");
    for (let index = 0; index < 7; index++) data.feed.ingestItem({
      source: data.source, externalId: `preview-${index}`, title: index === 6 ? "LAUNCH now" : `Message ${index}`,
      summary: index === 5 ? "launch in summary" : "summary",
      body: index === 4 ? `launch in body ${privateSample}\n  original ending` : "body", tags: index === 3 ? ["launch"] : [],
      ...(index === 2 && {
        attachments: [{ attachment_id: "file-id", name: "退款申请.pdf", media_type: "application/pdf", byte_length: 972 }],
        material: { material_id: "receipt", title: "Order", canonical_url: null, source_name: "Shop", published_at: null,
          preview: "Order", content_hash: "hash", content_ref: "receipt-ref", content_available: true,
          content_type: "text/plain", character_count: 8, captured_at: null, provenance: {} },
      }),
      occurredAt: `2026-09-${String(index + 10).padStart(2, "0")}T00:00:00.000Z`, attention: false,
    });
    data.feed.ingestItem({ source: another, externalId: "foreign", title: "launch from another source", summary: "foreign", occurredAt: "2026-09-30T00:00:00.000Z", attention: false });
    const service = new ActionService(), tried: string[] = [], read: string[] = [];
    service.registerProvider({ provider: { provider_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", title: "Feed", kind: "plugin", project_id: "preview-project" },
      definitions: Object.values(feedRuleActions), handlers: createFeedRuleHandlers(data.feed, DEMO_PROJECT_ID, item => {
        read.push(item.item_id);
        return { ...item, materials: item.materials.map(material => ({ ...material, content: "Order 82" })) };
      }, { ...selection, preview: async (_, input) => { tried.push(input); return { status: "ok", suggested_behavior_ids: [] }; } }) });
    const routes = feedTestRoutes(bindActionClient(service, () => ({ actor_id: "preview", project_id: "preview-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["feed:read", "model:invoke"] })));
    const writesBefore = data.store.db.prepare("SELECT total_changes() AS n").get();
    const before = data.feed.snapshot(DEMO_PROJECT_ID);
    const request = { method: "POST" as const, pathname: `${FEED_API}/out-rules/preview`, query: new URLSearchParams(), body: { source_id: data.source.source_id, contains: "launch" } };
    const response = await routes.handle(request);
    assert.equal(response?.status, 200);
    const samples = (response?.body as { samples: { item_id: string; title: string; matched: boolean; input: string }[] }).samples;
    assert.deepEqual(samples.map(item => [item.title, item.matched]), [["LAUNCH now", true], ["Message 5", true], ["Message 4", true], ["Message 3", true], ["Message 2", false]]);
    assert.equal(samples[0]?.input, "LAUNCH now\nsummary\nbody");
    assert.equal(samples[2]!.input.includes(privateSample), false);
    assert.ok(samples[2]!.input.endsWith("\n  original ending"));
    const original = data.feed.snapshot(DEMO_PROJECT_ID).feed_items.find(item => item.title === "Message 4");
    assert.ok(original && data.feed.getFeedItem(DEMO_PROJECT_ID, original.item_id).body?.includes(privateSample), "only the judgment input is redacted");
    assert.equal(tried.length, 0);
    const trial = await routes.handle({ ...request, pathname: request.pathname + "-judgment", body: { item_id: samples[4]!.item_id, judgment: { capability_id: "fixture.judgment", provider_id: "fixture" } } });
    assert.equal(trial?.status, 200);
    assert.deepEqual(read, [samples[4]!.item_id], "only the message sent for judgment needs material text");
    assert.equal(tried.length, 1);
    const input = tried[0]!;
    assert.ok(input.includes("Order 82") && input.includes("退款申请.pdf"));
    assert.ok(!input.includes("file-id") && !input.includes("receipt-ref"));
    assert.deepEqual(data.feed.snapshot(DEMO_PROJECT_ID), before);
    assert.deepEqual(data.store.db.prepare("SELECT total_changes() AS n").get(), writesBefore);
    await assert.rejects(() => routes.handle({ ...request, body: { source_id: "source-from-another-project", contains: "launch" } }), { code: "feed.invalid_transition", text_key: "feed.error.rule-project-source" });
    // The keyword has no length cap of Feed's own: a long phrase is previewed like a short one.
    assert.equal((await routes.handle({ ...request, body: { source_id: data.source.source_id, contains: "x".repeat(201) } }))?.status, 200);
  } finally { close(data); }
});

test("a capture rule's creation, edit and deletion are each undone to the exact rule, and refused after a later edit", async () => {
  const data = await harness();
  try {
    const service = new ActionService(), rules = data.feed.outRules, get = (id: string) => rules.list(DEMO_PROJECT_ID).find(rule => rule.rule_id === id);
    service.registerProvider({ provider: { provider_id: "be12dc48-72ad-4a8e-a0ad-13586feddc6c", title: "Feed", kind: "plugin", project_id: DEMO_PROJECT_ID },
      definitions: Object.values(feedRuleActions), handlers: createFeedRuleHandlers(data.feed, DEMO_PROJECT_ID, item => item) });
    const client = bindActionClient(service, () => ({ actor_id: "fixture", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["feed:read", "feed:write"] }));
    const undo = (made: ActionDefinition, output: unknown) => {
      const target = Object.values(feedRuleActions).find(one => one.capability_id === made.action.undo!.capability_id)! as ActionDefinition;
      return client.invoke(target, undoInput(made, target, output));
    };
    const created = await client.invoke(feedRuleActions.create, { name: "发布", match: { contains: "launch" } }), id = created.rule.rule_id;
    const edited = await client.invoke(feedRuleActions.update, { rule_id: id, patch: { name: "改名", match: { contains: "release" } } });
    await assert.rejects(undo(feedRuleActions.create, created), { code: "feed.revision_conflict" });
    await undo(feedRuleActions.update, edited);
    assert.deepEqual(get(id), created.rule);
    const removed = await client.invoke(feedRuleActions.delete, { rule_id: id });
    await undo(feedRuleActions.delete, removed);
    assert.deepEqual(get(id), created.rule);
    await assert.rejects(undo(feedRuleActions.delete, removed), { code: "feed.revision_conflict" }, "it is already back");
    const again = await client.invoke(feedRuleActions.update, { rule_id: id, patch: { enabled: false } });
    rules.update(DEMO_PROJECT_ID, id, { name: "又改了" });
    await assert.rejects(undo(feedRuleActions.update, again), { code: "feed.revision_conflict" });
    assert.equal(get(id)!.name, "又改了");
  } finally { close(data); }
});

test("Feed rule saves the fields it gives and keeps a field edited elsewhere while its selected capability was being checked", async () => {
  const data = await harness();
  try {
    const rule = data.feed.outRules.create(DEMO_PROJECT_ID, { name: "原规则", match: { contains: "launch" } });
    const service = new ActionService();
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    service.registerProvider({ provider: { provider_id: "be12dc48-72ad-4a8e-a0ad-13586feddc6c", title: "Feed", kind: "plugin", project_id: DEMO_PROJECT_ID },
      definitions: Object.values(feedRuleActions), handlers: createFeedRuleHandlers(data.feed, DEMO_PROJECT_ID, item => item, {
        ...selection,
        validate: async reference => { entered(); await new Promise<void>(resolve => { release = resolve; }); return reference; },
      }) });
    const client = bindActionClient(service, () => ({ actor_id: "fixture", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["feed:read", "feed:write"] }));
    const pending = client.invoke(feedRuleActions.update, { rule_id: rule.rule_id, patch: {
      judgment: { capability_id: "fixture.judgment", provider_id: "fixture" }, name: "旧页面修改" } });
    await ready;
    data.feed.outRules.update(DEMO_PROJECT_ID, rule.rule_id, { match: { contains: "另一窗口的新关键词" } });
    release(); await pending;
    // On this machine the last save wins (spec slimming §5.8), field by field: this save's name and judgment land, the other window's keyword stays.
    const saved = data.feed.outRules.list(DEMO_PROJECT_ID).find(value => value.rule_id === rule.rule_id)!;
    assert.equal(saved.name, "旧页面修改"); assert.equal(saved.judgment?.capability_id, "fixture.judgment");
    assert.equal(saved.match.contains, "另一窗口的新关键词");
  } finally { close(data); }
});

test("Feed rule save checks what it writes after the wait: no field it did not give, no unchecked judgment turned on, no automatic admission without inbox:write", async () => {
  const data = await harness();
  try {
    const J1 = { capability_id: "fixture.judgment", provider_id: "fixture" }, J2 = { capability_id: "fixture.other", provider_id: "fixture" };
    let entered!: () => void, release!: () => void, ready!: Promise<void>;
    const gate = () => { ready = new Promise<void>(resolve => { entered = resolve; }); };
    const service = new ActionService();
    service.registerProvider({ provider: { provider_id: "be12dc48-72ad-4a8e-a0ad-13586feddc6c", title: "Feed", kind: "plugin", project_id: DEMO_PROJECT_ID },
      definitions: Object.values(feedRuleActions), handlers: createFeedRuleHandlers(data.feed, DEMO_PROJECT_ID, item => item, {
        ...selection,
        validate: async reference => { entered(); await new Promise<void>(resolve => { release = resolve; }); return reference; },
      }) });
    const client = bindActionClient(service, () => ({ actor_id: "fixture", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["feed:read", "feed:write"] }));
    const read = (id: string) => data.feed.outRules.list(DEMO_PROJECT_ID).find(value => value.rule_id === id)!;
    const turnOn = async (id: string, meanwhile: () => void) => {
      gate();
      const pending = client.invoke(feedRuleActions.update, { rule_id: id, patch: { enabled: true } });
      await ready; meanwhile(); release();
      return pending;
    };

    // Turned on while another window renamed it: the checked judgment is the one on the rule, the other window's name stays.
    const named = data.feed.outRules.create(DEMO_PROJECT_ID, { name: "原规则", match: { contains: "launch" }, enabled: false, judgment: J1 });
    await turnOn(named.rule_id, () => data.feed.outRules.update(DEMO_PROJECT_ID, named.rule_id, { name: "另一窗口改名" }));
    assert.equal(read(named.rule_id).enabled, true); assert.equal(read(named.rule_id).name, "另一窗口改名");
    assert.equal(read(named.rule_id).judgment?.capability_id, "fixture.judgment");

    // Another window put a different judgment on it meanwhile: this save did not give a judgment, so it neither writes the one it read
    // before nor turns on the new one it never checked.
    const swapped = data.feed.outRules.create(DEMO_PROJECT_ID, { name: "换判断", match: { contains: "launch" }, enabled: false, judgment: J1 });
    await assert.rejects(turnOn(swapped.rule_id, () => data.feed.outRules.update(DEMO_PROJECT_ID, swapped.rule_id, { judgment: J2 })),
      (error: unknown) => error instanceof ActionError && error.code === "actions.binding_changed");
    assert.equal(read(swapped.rule_id).enabled, false); assert.equal(read(swapped.rule_id).judgment?.capability_id, "fixture.other");

    // Another window set it to admit into Inbox meanwhile: a caller without inbox:write cannot turn on automatic admission.
    const admitted = data.feed.outRules.create(DEMO_PROJECT_ID, { name: "入箱", match: { contains: "launch" }, enabled: false, judgment: J1, admission: "suggest" });
    await assert.rejects(turnOn(admitted.rule_id, () => data.feed.outRules.update(DEMO_PROJECT_ID, admitted.rule_id, { admission: "inbox" })),
      (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
    assert.equal(read(admitted.rule_id).enabled, false); assert.equal(read(admitted.rule_id).admission, "inbox");
  } finally { close(data); }
});
