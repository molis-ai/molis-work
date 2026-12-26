import assert from "node:assert/strict";
import test from "node:test";
import { applySqliteBaseline, LocalSqliteStorage, openPartitionLibrary, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { FEED_DATABASE, FEED_PLUGIN_ID, FeedOutRuleStore, feedManifest, createFeedPlugin } from "@molis-ai/molis-work-plugin-feed";
import { fromProjectConnection } from "@molis-ai/molis-work-plugin-feed/store";
import { partitionPluginScope, pluginSyncDatabaseDeclaration, pluginSyncNamespace } from "@molis-ai/molis-work-app-local-host/testing";
import { partitionPluginSyncFixture } from "./fixtures/project-plugin-sync.js";

const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
const projectId = "project-one";
function fixture() {
  const owner = partitionPluginSyncFixture({space, projectId, definition:createFeedPlugin(), collectionId:'capture_rules'});
  const scope = partitionPluginScope(owner.home, projectId, FEED_PLUGIN_ID, `${FEED_PLUGIN_ID}-test`);
  const storage = new LocalSqliteStorage(scope.libraryPath());
  return {...owner, scope, db:storage.db, rules:new FeedOutRuleStore(fromProjectConnection(storage.db)), close(){try{storage.close();}finally{owner.close();}}};
}

test("Feed capture rule transfers per project but is disabled until locally enabled", () => {
  const a = fixture(), b = fixture();
  try {
    const rule = a.rules.create(projectId, { name: "关注发布", match: { contains: "发布" }, enabled: true });
    const mutation = a.replica.next();
    assert.ok(mutation);
    assert.equal(mutation.key, JSON.stringify([projectId, "feed_rule", rule.rule_id]));
    b.replica.receive({ ...mutation, revision: 1 });
    assert.equal(b.rules.get(projectId, rule.rule_id).name, "关注发布");
    assert.equal(b.rules.get(projectId, rule.rule_id).enabled, false);
    assert.equal(b.replica.next(), null, "remote restore does not echo");
    a.replica.receive({ ...mutation, revision: 1 });
    assert.equal(a.rules.get(projectId, rule.rule_id).enabled, true, "receipt does not disable source");
    assert.equal(a.replica.next(), null);
  } finally { a.close(); b.close(); }
});

test("Feed rejects foreign or malformed envelopes and preserves an active local rule", () => {
  const a = fixture(), b = fixture();
  try {
    const rule = a.rules.create(projectId, { name: "关注发布", match: { contains: "发布" }, enabled: true });
    const mutation = a.replica.next();
    assert.ok(mutation);
    const bad = structuredClone(mutation.value) as { rule: { project_id: string } };
    bad.rule.project_id = "foreign-project";
    b.replica.receive({ ...mutation, value: bad, revision: 1 });
    assert.equal(b.replica.conflicts().length, 1);
    assert.equal((b.db.prepare("SELECT COUNT(*) AS n FROM feed_out_rules").get() as { n: number } | undefined)?.n, 0);
    assert.throws(() => b.replica.resolve(mutation.key, "remote"), { code: "feed.sync_invalid" });

    const c = fixture();
    try {
      c.db.prepare(`INSERT INTO feed_out_rules
        (rule_id,name,enabled,match_json,created_at,updated_at,admission,judgment_json,revision)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(rule.rule_id, "本机活跃规则", 1, '{"contains":"本机"}',
        rule.created_at, rule.updated_at, "suggest", null, "local-revision");
      c.replica.receive({ ...mutation, revision: 1 });
      assert.equal(c.replica.conflicts().length, 1);
      assert.equal(c.rules.get(projectId, rule.rule_id).name, "本机活跃规则");
      assert.throws(() => c.replica.resolve(mutation.key, "remote"), { code: "feed.sync_busy" });
    } finally { c.close(); }
  } finally { a.close(); b.close(); }
});

test("Feed rule edits and deletion produce independent deltas", () => {
  const a = fixture(), b = fixture();
  try {
    const rule = a.rules.create(projectId, { name: "旧规则", match: { contains: "旧" }, enabled: false });
    const first = a.replica.next();
    assert.ok(first);
    b.replica.receive({ ...first, revision: 1 });
    a.replica.receive({ ...first, revision: 1 });
    const judgment = { capability_id: "judge.release", provider_id: "system.functions" };
    const updated = a.rules.prepareUpdate(projectId, rule.rule_id, { name: "新规则", judgment });
    a.rules.saveUpdate(updated, rule.revision);
    const second = a.replica.next();
    assert.ok(second);
    b.replica.receive({ ...second, revision: 2 });
    a.replica.receive({ ...second, revision: 2 });
    assert.equal(b.rules.get(projectId, rule.rule_id).name, "新规则");
    assert.deepEqual(b.rules.get(projectId, rule.rule_id).judgment, judgment);
    a.rules.delete(projectId, rule.rule_id);
    const deleted = a.replica.next();
    assert.ok(deleted);
    assert.equal(deleted.value, null);
    b.replica.receive({ ...deleted, revision: 3 });
    assert.equal((b.db.prepare("SELECT COUNT(*) AS n FROM feed_out_rules").get() as { n: number } | undefined)?.n, 0);
    assert.equal(b.replica.next(), null);
  } finally { a.close(); b.close(); }
});

test("SLIM-05.5: Feed partition library reopens idempotently when a sync table is missing while preserving rules and refusing foreign spaces (C-11)", () => {
  const owner = fixture();
  try {
    const rule = owner.rules.create(projectId, { name: "旧设备上的规则", match: { contains: "消息" } });
    const namespace = pluginSyncNamespace(feedManifest, "capture_rules");
    const compiled = pluginSyncDatabaseDeclaration(feedManifest, FEED_DATABASE);
    const openFeedLibrary = () => openPartitionLibrary({
      homeDirectory: owner.home,
      partitionRoot: owner.scope.root,
      pluginUuid: owner.scope.plugin_id,
      initialize: db => applySqliteBaseline(db, owner.scope.libraryPath(), compiled),
    });
    owner.db.exec(`DROP TABLE "${namespace}_replica_changes"`);
    const reopened = openFeedLibrary();
    try {
      const recreated = reopened.reader.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(`${namespace}_replica_changes`);
      assert.ok(recreated, "idempotent open recreates the missing sync table");
    } finally { reopened.close(); }
    assert.equal(owner.rules.get(projectId, rule.rule_id).name, "旧设备上的规则", "existing rules are preserved");
    // C-11: a foreign storage space is still refused intact.
    const foreign = personalStorageSpace("http://127.0.0.1:8787", "work", "other-person");
    owner.db.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ? WHERE singleton = 1").run(foreign.spaceId, JSON.stringify(foreign));
    assert.throws(() => openFeedLibrary(), /SPACE_OWNERSHIP_MISMATCH|space_ownership_mismatch/);
  } finally { owner.close(); }
});
