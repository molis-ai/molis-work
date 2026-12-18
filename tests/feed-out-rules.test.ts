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
import { ActionError, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { ATTENTION_TABLE_SQL } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ownedFeedPartitionAttention } from "./fixtures/feed-assembly.js";
import { DEMO_PROJECT_ID, LocalProjectDatabase, openProjectVersionStores, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import {
  FEED_CAPTURE_ARTIFACT_TYPE_ID,
  feedCaptureArtifactId,
  createFeedRuleHandlers, feedRuleActions,
} from "@molis-ai/molis-work-plugin-feed";
import { FEED_CAPTURE_SCENE_ID, INBOX_ADMIT_OPTION_ID } from "@molis-ai/molis-work-plugin-feed";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { FEED_API, feedTestRoutes } from "./fixtures/feed-http.js";
import { readFeedFrame } from "./workbench-renderer-fixture.js";
import { installProducers } from "./fixtures/installed-producers.js";

const TOKEN = "feed-out-rules-test-token-0123456789012345";

async function harness(artifacts?: Parameters<typeof createLocalFeedApplication>[1]) {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-out-rules-"));
  const path = join(directory, "project.sqlite");
  seedDemoBoard(path);
  const store = new LocalProjectDatabase(path);
  installProducers(store.db, { plugin_id: builtinPluginUuid("feed"), artifact_types: [FEED_CAPTURE_ARTIFACT_TYPE_ID] });
  const app = openProjectVersionStores(store);
  const feed = createLocalFeedApplication(store.db, artifacts);
  const source = (await createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({
    kind: "web_query",
    query: "launch coverage",
  })).source;
  return { directory, store, app, feed, source };
}

function close(data: Awaited<ReturnType<typeof harness>>): void {
  data.store.close();
  rmSync(data.directory, { recursive: true, force: true });
}

test("FVR-01 FVR-02 a capture line adds a version only when the captured content changes, including after a Feed upgrade", async () => {
  const data = await harness();
  try {
    const rule = data.feed.outRules.create(DEMO_PROJECT_ID, { name: "发布相关", match: { contains: "launch" } });
    const ingest = (revision: number, title: string) => data.feed.ingestItem({
      source: data.source,
      externalId: "launch-replay",
      signal: { signal_id: "sig-replay", revision },
      title,
      summary: "s",
      occurredAt: "2026-09-15T00:00:00.000Z",
      attention: false,
    });
    const { item } = ingest(1, "Launch notes");
    const artifactId = feedCaptureArtifactId(item.item_id, rule.rule_id);
    const versions = () => data.app.artifacts.query.listArtifactVersions(DEMO_PROJECT_ID, artifactId);
    const line = () => versions().map(version => [version.version, version.supersedes_version]);
    const tryRules = async () => { for (let run = 0; run < 3; run++) await data.feed.evaluateItems(DEMO_PROJECT_ID, [item.item_id]); };

    // The message is edited once: the line reaches v2, and stays there when the rules are tried by hand or the source re-sends the same content.
    assert.equal(ingest(2, "Launch notes revised").updated, true);
    assert.deepEqual(line(), [[1, null], [2, 1]]);
    await tryRules();
    assert.deepEqual(line(), [[1, null], [2, 1]], "trying the rules over unchanged content writes nothing");
    assert.equal(ingest(3, "Launch notes revised").updated, true);
    assert.deepEqual(line(), [[1, null], [2, 1]], "a source re-sending the same content writes nothing");

    const beforeUpgradeReplay = versions();
    await tryRules();
    assert.deepEqual(versions(), beforeUpgradeReplay, "trying the rules over unchanged content leaves the stored versions intact");
    assert.equal(ingest(4, "Launch notes revised").updated, true);
    assert.deepEqual(versions(), beforeUpgradeReplay, "a source re-sending the same captured content writes nothing");
    assert.equal(data.feed.listInboxEntries(DEMO_PROJECT_ID).some(entry =>
      entry.subject_id === item.item_id && entry.reason === "artifact_out_failed"), false);

    assert.equal(ingest(5, "Launch notes final").updated, true);
    assert.deepEqual(line(), [[1, null], [2, 1], [3, 2]]);
    const afterContentChange = versions();
    assert.deepEqual(afterContentChange.slice(0, 2), beforeUpgradeReplay);
    const newest = afterContentChange[2];
    assert.ok(newest);
    assert.equal(newest.title, "Launch notes final");
    assert.equal((newest.payload as { title: string }).title, "Launch notes final");
    await tryRules();
    assert.deepEqual(versions(), afterContentChange);
  } finally {
    close(data);
  }
});

test("new Feed Item matching an out rule leaves an exact Artifact and no success Inbox row", async () => {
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
    const artifactId = feedCaptureArtifactId(ingested.item.item_id, rule.rule_id);
    const artifact = data.app.artifacts.query.latestArtifactVersion(DEMO_PROJECT_ID, artifactId);
    assert.ok(artifact);
    assert.equal(artifact.version, 1);
    assert.equal(artifact.artifact_type_id, FEED_CAPTURE_ARTIFACT_TYPE_ID);
    const payload = artifact.payload as { title?: string; tags?: string[] };
    assert.equal(payload.title, "Product launch checklist");
    assert.deepEqual(payload.tags, ["launch"]);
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
    assert.equal(fixture.history[0]?.scene_id, FEED_CAPTURE_SCENE_ID);
    assert.equal(
      data.feed.listInboxEntries(DEMO_PROJECT_ID).filter((entry) => entry.subject_id === ingested.item.item_id).length,
      0,
    );
  } finally {
    close(data);
  }
});

test("re-ingesting the same envelope does not create a new Artifact lineage", async () => {
  const data = await harness();
  try {
    const rule = data.feed.outRules.create(DEMO_PROJECT_ID, {
      name: "发布相关",
      match: { contains: "launch" },
    });
    const first = data.feed.ingestItem({
      source: data.source,
      externalId: "launch-2",
      signal: { signal_id: "sig-launch", revision: 1 },
      title: "Launch notes",
      summary: "Same payload",
      occurredAt: "2026-09-15T00:00:00.000Z",
      attention: false,
    });
    const artifactId = feedCaptureArtifactId(first.item.item_id, rule.rule_id);
    const replay = data.feed.ingestItem({
      source: data.source,
      externalId: "launch-2",
      signal: { signal_id: "sig-launch", revision: 2 },
      title: "Launch notes",
      summary: "Same payload",
      occurredAt: "2026-09-15T01:00:00.000Z",
      attention: false,
    });
    assert.equal(replay.created, false);
    assert.equal(replay.updated, true);
    const versions = data.app.artifacts.query.listArtifactVersions(DEMO_PROJECT_ID, artifactId);
    assert.equal(versions.length, 1);
    assert.equal(versions[0]?.version, 1);

    const changed = data.feed.ingestItem({
      source: data.source,
      externalId: "launch-2",
      signal: { signal_id: "sig-launch", revision: 3 },
      title: "Launch notes revised",
      summary: "Changed payload",
      occurredAt: "2026-09-15T02:00:00.000Z",
      attention: false,
    });
    assert.equal(changed.updated, true);
    const updated = data.app.artifacts.query.listArtifactVersions(DEMO_PROJECT_ID, artifactId);
    assert.equal(updated.length, 2);
    assert.equal(data.app.artifacts.query.latestArtifactVersion(DEMO_PROJECT_ID, artifactId)?.version, 2);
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
    assert.equal(
      data.app.artifacts.query.listArtifacts(DEMO_PROJECT_ID, {
        artifact_type_id: FEED_CAPTURE_ARTIFACT_TYPE_ID,
      }).length,
      0,
    );
    assert.equal(data.feed.getFeedItem(DEMO_PROJECT_ID, historical.item.item_id).title, "Product launch yesterday");
  } finally {
    close(data);
  }
});

test("registerVersion failure writes artifact_out_failed Attention and keeps the Feed Item", async () => {
  const data = await harness({
    artifacts: {
      // The 成果库 refuses the capture itself, not the call: Feed records it as the item's failed capture.
      capture: (_projectId, write) => write({
        head: () => null,
        publish() {
          throw Object.assign(new Error("injected artifact failure"), { code: "artifacts.artifact.unavailable" });
        },
      }),
    },
  });
  try {
    data.feed.outRules.create(DEMO_PROJECT_ID, {
      name: "发布相关",
      match: { contains: "launch" },
    });
    const ingested = data.feed.ingestItem({
      source: data.source,
      externalId: "launch-fail",
      title: "Launch blocked",
      summary: "Need to retry capture",
      occurredAt: "2026-09-15T00:00:00.000Z",
      attention: false,
    });
    const failures = data.feed.listInboxEntries(DEMO_PROJECT_ID).filter((entry) =>
      entry.subject_id === ingested.item.item_id && entry.reason === "artifact_out_failed"
    );
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.status, "open");
    assert.deepEqual(failures[0]?.detail.error_codes, ["artifacts.artifact.unavailable"]);
    assert.equal(data.feed.getFeedItem(DEMO_PROJECT_ID, ingested.item.item_id).item_id, ingested.item.item_id);
    assert.equal(
      data.app.artifacts.query.listArtifacts(DEMO_PROJECT_ID, {
        artifact_type_id: FEED_CAPTURE_ARTIFACT_TYPE_ID,
      }).length,
      0,
    );
  } finally {
    close(data);
  }
});

// RAC-510: a capture is pinned in the commit of its item, and a refusal of the call itself there (cancelled, revoked, stopped, a permission
// withdrawn from the running installation, the provider replaced) is the call's, not a failed capture: it goes up, so the Runtime rolls the
// whole commit back, and Feed records no artifact_out_failed for it.
for (const [what, refusal, expected] of [
  ["revoked", new ActionError("actions.forbidden", "所属安装已停止或撤权"), { code: "actions.forbidden" }],
  ["permission withdrawn", new ActionError("actions.plugin_permission", "插件所需授权已撤销"), { code: "actions.plugin_permission" }],
  ["provider replaced", new ActionError("actions.provider_changed", "所需能力的提供方已变化，原引用不能自动替换"), { code: "actions.provider_changed" }],
  ["cancelled", new DOMException("This operation was aborted", "AbortError"), { name: "AbortError" }],
] as const) {
  test(`RAC-510 a refusal of the call while capturing (${what}) goes up and is not recorded as a failed capture`, async () => {
    const data = await harness({
      artifacts: { capture: () => { throw refusal; } },
    });
    try {
      data.feed.outRules.create(DEMO_PROJECT_ID, { name: "发布相关", match: { contains: "launch" } });
      assert.throws(() => data.feed.ingestItem({
        source: data.source,
        externalId: "launch-refused",
        title: "Launch refused",
        summary: "The call was refused",
        occurredAt: "2026-09-15T00:00:00.000Z",
        attention: false,
      }), expected);
      assert.equal(data.feed.listInboxEntries(DEMO_PROJECT_ID).filter((entry) => entry.reason === "artifact_out_failed").length, 0);
    } finally {
      close(data);
    }
  });
}

// Anything else a capture throws is the item's failed capture, as on main, an error without a code too (a TypeError of the content, a SQLite
// error): the item stays, so one item that cannot be captured does not hold its batch back on every retry.
test("RAC-510 a capture that throws without a code is recorded as feed_artifact_register_failed and keeps the Feed Item", async () => {
  const data = await harness({
    artifacts: { capture: (_projectId, write) => write({ head: () => null, publish() { throw new TypeError("不是可保存的 JSON 值"); } }) },
  });
  try {
    data.feed.outRules.create(DEMO_PROJECT_ID, { name: "发布相关", match: { contains: "launch" } });
    const ingested = data.feed.ingestItem({
      source: data.source,
      externalId: "launch-uncapturable",
      title: "Launch uncapturable",
      summary: "The content cannot be saved",
      occurredAt: "2026-09-15T00:00:00.000Z",
      attention: false,
    });
    const failures = data.feed.listInboxEntries(DEMO_PROJECT_ID).filter((entry) =>
      entry.subject_id === ingested.item.item_id && entry.reason === "artifact_out_failed");
    assert.deepEqual(failures.map((entry) => entry.detail.error_codes), [["feed_artifact_register_failed"]]);
    assert.equal(data.feed.getFeedItem(DEMO_PROJECT_ID, ingested.item.item_id).item_id, ingested.item.item_id);
  } finally {
    close(data);
  }
});

test("source_rule Attention can coexist with a successful out capture", async () => {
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
    assert.ok(data.app.artifacts.query.latestArtifactVersion(
      DEMO_PROJECT_ID,
      feedCaptureArtifactId(ingested.item.item_id, rule.rule_id),
    ));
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
    assert.equal(
      data.app.artifacts.query.listArtifacts(DEMO_PROJECT_ID, {
        artifact_type_id: FEED_CAPTURE_ARTIFACT_TYPE_ID,
      }).length,
      0,
    );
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
  assert.equal(unpublished.status, 400);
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

  const createdRule = await webFetch(`${origin}${prefix}${FEED_API}/out-rules`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "发布相关", contains: "launch" }),
  });
  assert.equal(createdRule.status, 201);
  const createdBody = await createdRule.json() as { rule: { rule_id: string; enabled: boolean; match: { contains?: string } } };
  assert.equal(createdBody.rule.match.contains, "launch");

  const listed = await webFetch(`${origin}${prefix}${FEED_API}/out-rules`);
  assert.equal(listed.status, 200);
  const listedBody = await listed.json() as { rules: Array<{ rule_id: string }> };
  assert.equal(listedBody.rules.length, 1);

  const patched = await webFetch(`${origin}${prefix}${FEED_API}/out-rules/${encodeURIComponent(createdBody.rule.rule_id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(patched.status, 200);
  const patchedBody = await patched.json() as { rule: { enabled: boolean } };
  assert.equal(patchedBody.rule.enabled, false);

  const deleted = await webFetch(`${origin}${prefix}${FEED_API}/out-rules/${encodeURIComponent(createdBody.rule.rule_id)}`, {
    method: "DELETE",
  });
  assert.equal(deleted.status, 200);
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


test("Feed rule preview matches recent source messages without writes or backfill", async () => {
  const data = await harness();
  try {
    const another = (await createLocalFeedSourceService(data.store.db, DEMO_PROJECT_ID).register({ kind: "web_query", query: "another source" })).source;
    for (let index = 0; index < 7; index++) data.feed.ingestItem({
      source: data.source, externalId: `preview-${index}`, title: index === 6 ? "LAUNCH now" : `Message ${index}`,
      summary: index === 5 ? "launch in summary" : "summary",
      body: index === 4 ? "launch in body" : "body", tags: index === 3 ? ["launch"] : [],
      occurredAt: `2026-09-${String(index + 10).padStart(2, "0")}T00:00:00.000Z`, attention: false,
    });
    data.feed.ingestItem({ source: another, externalId: "foreign", title: "launch from another source", summary: "foreign", occurredAt: "2026-09-30T00:00:00.000Z", attention: false });
    const service = new ActionService();
    service.registerProvider({ provider: { provider_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", title: "Feed", kind: "plugin", project_id: "preview-project" },
      definitions: Object.values(feedRuleActions), handlers: createFeedRuleHandlers(data.feed, DEMO_PROJECT_ID, item => item) });
    const routes = feedTestRoutes(bindActionClient(service, () => ({ actor_id: "preview", project_id: "preview-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["feed:read"] })));
    const writesBefore = data.store.db.prepare("SELECT total_changes() AS n").get();
    const before = data.feed.snapshot(DEMO_PROJECT_ID);
    const request = { method: "POST" as const, pathname: `${FEED_API}/out-rules/preview`, query: new URLSearchParams(), body: { source_id: data.source.source_id, contains: "launch" } };
    const response = await routes.handle(request);
    assert.equal(response?.status, 200);
    const samples = (response?.body as { samples: { title: string; matched: boolean; input: string }[] }).samples;
    assert.deepEqual(samples.map(item => [item.title, item.matched]), [["LAUNCH now", true], ["Message 5", true], ["Message 4", true], ["Message 3", true], ["Message 2", false]]);
    assert.equal(samples[0]?.input, "LAUNCH now\nsummary\nbody");
    assert.deepEqual(data.feed.snapshot(DEMO_PROJECT_ID), before);
    assert.deepEqual(data.store.db.prepare("SELECT total_changes() AS n").get(), writesBefore);
    await assert.rejects(() => routes.handle({ ...request, body: { source_id: "source-from-another-project", contains: "launch" } }), { code: "feed.invalid_transition", text_key: "feed.error.rule-project-source" });
    // The keyword has no length cap of Feed's own: a long phrase is previewed like a short one.
    assert.equal((await routes.handle({ ...request, body: { source_id: data.source.source_id, contains: "x".repeat(201) } }))?.status, 200);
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
        catalog: async () => ({ choices: [], usages: [] }), recommendations: async () => ({ recommendations: [] }),
        preview: async () => ({ status: "ok", suggested_behavior_ids: [] }),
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
        catalog: async () => ({ choices: [], usages: [] }), recommendations: async () => ({ recommendations: [] }),
        preview: async () => ({ status: "ok", suggested_behavior_ids: [] }),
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
