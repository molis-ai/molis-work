import assert from "node:assert/strict";
import test from "node:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openPartitionPluginDatabase, partitionPluginScope } from "@molis-ai/molis-work-app-local-host";
import { IssueStore, ISSUES_ACTIONS, ISSUES_PLUGIN_ID, issueActionHandlers, issuesActions, issuesManifest } from "@molis-ai/molis-work-plugin-issues";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { actionReachesAudience, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionCallContext, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { mkdtempSync, rmSync } from "node:fs";
import { openIssuesSyncStore } from "./fixtures/plugin-sync-stores.js";
import type { PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";
import { simulatedPrincipal } from "./fixtures/principals.js";

const openIssueDb = (home: string, check: () => void = () => {}) =>
  openPartitionPluginDatabase(partitionPluginScope(home, "personal", ISSUES_PLUGIN_ID, "issues-test"), home, issuesManifest, check, { install_id: "issues-test", installation_generation: "1" });

const caller: ActionExecutionContext = { actor_id: "external-client", project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: "external-client" }, permissions: ["issues:read", "issues:write"], beforeEffect: async () => {} };
const picture = { name: "截图.png", data_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7x8AAAAASUVORK5CYII=" };
const original = { title: "记录窗口切换问题", type: "experience" as const, description: "  原话\n第二行\n", images: [picture] };

test("ISSUE-03 actions explicitly declare their read, local_write and destructive effects", () => {
  for (const action of [issuesActions.list, issuesActions.read]) assert.equal(action.action.effect, "read");
  for (const action of [issuesActions.create, issuesActions.update]) assert.equal(action.action.effect, "local_write");
  assert.equal(issuesActions.delete.action.effect, "destructive");
  assert.equal(actionReachesAudience(issuesActions.delete.action, "plugin"), false);
});

test("ISSUE-09 images persist with the issue, unrelated edits preserve them, and lists omit image bodies", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-images-")), connection = openIssueDb(home);
  t.after(async () => { connection.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(connection.client, "owner"), { creation_token: _token, ...saved } = await store.create(original, caller);
  assert.equal(typeof _token, "string");
  assert.equal("creation_token" in store.read(saved.id), false, "read never discloses creation_token");
  assert.deepEqual(saved.images, [picture]); assert.equal(saved.image_count, 1);
  assert.equal("supplement" in saved.context, false);
  assert.equal("images" in store.list({}).items[0]!, false);
  assert.equal(JSON.stringify(store.list({})).includes("base64"), false);
  await store.update({ id: saved.id, expected_version: 1, title: "只改标题" }, caller);
  assert.deepEqual(store.read(saved.id).images, [picture]);
  await store.update({ id: saved.id, expected_version: 2, images: [{ ...picture, name: "新截图.png" }] }, caller);
  assert.equal(store.read(saved.id).images[0]!.name, "新截图.png");
  assert.equal(store.read(saved.id).image_count, 1);
  await store.update({ id: saved.id, images: [] }, caller);
  assert.deepEqual(store.read(saved.id).images, []);
  assert.equal(store.read(saved.id).context.recorded_at, saved.context.recorded_at);
  await store.delete({ id: saved.id }, caller);
  assert.equal(connection.client.get("SELECT count(*) AS n FROM issues")!.n, 0);
});

test("ISSUE-09 image type, payload and count limits reject the whole write and preserve existing content", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-images-invalid-")), connection = openIssueDb(home);
  t.after(async () => { connection.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(connection.client, "owner"), { creation_token: _token, ...saved } = await store.create(original, caller);
  assert.equal(typeof _token, "string");
  assert.equal("creation_token" in store.read(saved.id), false, "read never discloses creation_token");
  const invalid = [
    [{...picture,data_url:"https://example.com/image.png"}],
    [{...picture,data_url:"data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="}],
    [{...picture,data_url:"data:image/png;base64,SGVsbG8="}],
    [{...picture,data_url:picture.data_url.replace("image/png","image/jpeg")}],
    [{...picture,data_url:"data:image/png;base64,"+"A".repeat(3*1024*1024)}],
    Array.from({length:7},()=>picture),
  ];
  for (const images of invalid) {
    await assert.rejects(store.update({id:saved.id,expected_version:1,title:"must not persist",images},caller),{code:"actions.input_invalid"});
    assert.deepEqual(store.read(saved.id),saved);
  }
  const large = Buffer.alloc(2*1024*1024); Buffer.from(picture.data_url.split(",")[1]!,"base64").copy(large);
  await assert.rejects(store.create({...original,images:Array.from({length:5},()=>({...picture,data_url:"data:image/png;base64,"+large.toString("base64")}))},caller),{code:"actions.input_invalid"});
  assert.equal(store.list({}).items.length,1);
});

test("ISSUE-03 ISSUE-04 store preserves original words, persists versions and allows local saves across connections", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-store-"));
  const one = openIssueDb(home), two = openIssueDb(home);
  t.after(async () => { one.close(); two.close(); await rm(home, { recursive: true, force: true }); });
  const first = new IssueStore(one.client, "home-owner"), second = new IssueStore(two.client, "home-owner");
  const issue = await first.create(original, caller);
  assert.equal(issue.description, "  原话\n第二行\n"); assert.equal(issue.version, 1); assert.equal(issue.submitter_id, "home-owner");
  assert.equal(issue.entered_via, "mcp"); assert.equal(issue.context.caller.actor_id, "external-client"); assert.equal(issue.context.page, null);
  assert.equal(second.read(issue.id).title, original.title);
  const waiting = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  const delayed = first.update({ id: issue.id, expected_version: 1, title: "晚到的修改" }, { ...caller,
    beforeEffect: async () => { entered.resolve(); await waiting.promise; } });
  await entered.promise;
  const saved = await second.update({ id: issue.id, expected_version: 1, title: "另一窗口的修改" }, caller);
  assert.equal(saved.version, 2); assert.equal(first.read(issue.id).title, "另一窗口的修改");
  waiting.resolve();
  const afterDelayed = await delayed;
  assert.equal(afterDelayed.version, 3); assert.equal(second.read(issue.id).title, "晚到的修改");
  assert.equal(second.read(issue.id).description, original.description);
  assert.equal(new IssueStore(two.client, "another-owner").list({}).items.length, 0);
  assert.throws(() => new IssueStore(two.client, "another-owner").read(issue.id), { code: "actions.missing" });
  await first.delete({ id: issue.id, expected_version: 1 }, caller);
  assert.throws(() => second.read(issue.id), { code: "actions.missing" });
});

test("ISSUE-03 SLIM-20 issue pages keep their place across a newer record and a deleted cursor row", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-pages-")), connection = openIssueDb(home);
  t.after(async () => { connection.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(connection.client, "owner");
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
  const before: string[] = [];
  for (let n = 0; n < 5; n++) before.push((await store.create({ ...original, title: String(n) }, caller)).id);
  before.sort().reverse(); // Tied timestamps sort by descending id.
  await store.create({ ...original, type: "bug" }, caller);
  const page = store.list({ type: "experience", page_size: 2, cursor: null });
  assert.deepEqual(page.items.map(item => item.id), before.slice(0, 2));
  assert.equal(typeof page.next_cursor, "string");
  t.mock.timers.tick(1);
  await store.create({ ...original, title: "newer" }, caller);
  await store.delete({ id: page.items[1]!.id, expected_version: 1 }, caller);
  const rest = store.list({ type: "experience", page_size: 5, cursor: page.next_cursor });
  assert.deepEqual([...page.items, ...rest.items].map(item => item.id), before);
  assert.equal(rest.next_cursor, null);
  const selected = store.list({ id: before[0] });
  assert.deepEqual(selected.items, [page.items[0]]);
  assert.equal("images" in selected.items[0]!, false);
  assert.deepEqual(new IssueStore(connection.client, "another-owner").list({ id: before[0] }).items, []);
  assert.throws(() => store.list({ cursor: "broken" }), { code: "actions.input_invalid" });
  assert.throws(() => store.list({ page_size: 101 }), { code: "actions.input_invalid" });
  await assert.rejects(store.create({ ...original, title: " \n" }, caller), { code: "actions.input_invalid" });
});

test("ISSUE-04 ISSUE-05 cancellation, revocation, async bodies and failures leave no business writes", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-transaction-"));
  let granted = true;
  const connection = openIssueDb(home, () => { if (!granted) throw new Error("revoked"); });
  t.after(async () => { connection.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(connection.client, "owner");
  await assert.rejects(store.create(original, { ...caller, beforeEffect: async () => { throw new Error("cancelled"); } }), /cancelled/u);
  await assert.rejects(store.create(original, { ...caller, beforeEffect: async () => { granted = false; } }), /revoked/u);
  granted = true; assert.equal(store.list({}).items.length, 0);
  const issue = await store.create(original, caller);
  await assert.rejects(connection.client.transaction(caller.beforeEffect, tx => {
    tx.run("UPDATE issues SET title='rollback' WHERE id=?", [issue.id]); throw new Error("rollback requested");
  }), /rollback requested/u);
  let escaped: PluginDatabaseTransaction | undefined;
  const resume = Promise.withResolvers<void>();
  await assert.rejects(connection.client.transaction(caller.beforeEffect, async tx => {
    escaped = tx; tx.run("UPDATE issues SET title='async' WHERE id=?", [issue.id]); await resume.promise;
    tx.run("DELETE FROM issues WHERE id=?", [issue.id]);
  }), { code: "actions.async_required" });
  assert.throws(() => escaped!.run("DELETE FROM issues WHERE id=?", [issue.id]), /事务已结束/u);
  resume.resolve(); await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(store.read(issue.id).title, original.title);
  assert.throws(() => connection.client.get("UPDATE issues SET title='bypass' RETURNING id"), /读取仅接受/u);
  assert.throws(() => connection.client.all("ATTACH DATABASE ':memory:' AS other"), /跨库/u);
  assert.equal(store.read(issue.id).title, original.title);
  connection.close(); assert.throws(() => store.read(issue.id), { code: "actions.plugin_unavailable" });
});

test("ISSUE-01 ISSUE-05 persistence survives reopening, another Home is empty, foreign space library is refused (C-11)", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-reopen-")), other = await mkdtemp(join(tmpdir(), "issue-other-"));
  t.after(async () => { await rm(home, { recursive: true, force: true }); await rm(other, { recursive: true, force: true }); });
  const initial = openIssueDb(home);
  const saved = await new IssueStore(initial.client, "owner").create(original, caller); initial.close();
  const reopened = openIssueDb(home), isolated = openIssueDb(other);
  assert.equal(new IssueStore(reopened.client, "owner").read(saved.id).description, original.description);
  assert.deepEqual(new IssueStore(reopened.client, "owner").read(saved.id).images, original.images);
  assert.deepEqual(new IssueStore(isolated.client, "owner").list({}).items, []);
  reopened.close(); isolated.close();
  // C-11: copying a partition library bound to another Home into this Home is refused without mutating it.
  const foreign = await mkdtemp(join(tmpdir(), "issue-foreign-"));
  t.after(async () => { await rm(foreign, { recursive: true, force: true }); });
  const srcPath = partitionPluginScope(home, "personal", ISSUES_PLUGIN_ID, "issues-test").libraryPath();
  const dstPath = partitionPluginScope(foreign, "personal", ISSUES_PLUGIN_ID, "issues-test").libraryPath();
  mkdirSync(dirname(dstPath), { recursive: true });
  copyFileSync(srcPath, dstPath);
  assert.throws(() => openIssueDb(foreign), /SPACE_OWNERSHIP_MISMATCH/u);
});
test("RAC-1662 an issue's title, description and image name are counted in Unicode characters: 200, 100000 and 200 🟢 are kept on create and update; one more is refused and nothing is written", async t => {
  // The action schema (src/actions.ts) and the table's CHECKs (src/database.ts) count characters; one 🟢 is one character but two UTF-16 units.
  const home = await mkdtemp(join(tmpdir(), "issue-wide-")), connection = openIssueDb(home);
  t.after(async () => { connection.close(); await rm(home, { recursive: true, force: true }); });
  const wide = (count: number) => "🟢".repeat(count);
  const store = new IssueStore(connection.client, "owner");
  const created = await store.create({ title: wide(200), type: "bug", description: wide(100_000), images: [{ ...picture, name: wide(200) }] }, caller);
  assert.deepEqual([created.title, created.description, created.images[0]!.name], [wide(200), wide(100_000), wide(200)], "create keeps all three at the limit");
  const short = await store.create(original, caller);
  const updated = await store.update({ id: short.id, expected_version: 1, title: wide(200), description: wide(100_000), images: [{ ...picture, name: wide(200) }] }, caller);
  assert.deepEqual([updated.title, updated.description, updated.images[0]!.name], [wide(200), wide(100_000), wide(200)], "update keeps all three at the limit");
  await assert.rejects(store.create({ title: wide(201), type: "bug", description: "原文" }, caller),
    { code: "actions.input_invalid", message: "标题格式不正确或太长" }, "a 201-character title is still past the limit");
  await assert.rejects(store.create({ title: "描述太长", type: "bug", description: wide(100_001) }, caller),
    { code: "actions.input_invalid", message: "描述格式不正确或太长" }, "100001 characters of description is still past the limit");
  await assert.rejects(store.update({ id: updated.id, expected_version: 2, title: wide(201) }, caller),
    { code: "actions.input_invalid", message: "标题格式不正确或太长" }, "update is held to the same title limit");
  await assert.rejects(store.update({ id: updated.id, expected_version: 2, description: wide(100_001) }, caller),
    { code: "actions.input_invalid", message: "描述格式不正确或太长" }, "update is held to the same description limit");
  await assert.rejects(store.update({ id: updated.id, expected_version: 2, images: [{ ...picture, name: wide(201) }] }, caller),
    { code: "actions.input_invalid", message: "图片名称或大小不正确，单张最多 2 MiB" }, "a 201-character image name is still past the limit");
  assert.deepEqual(store.read(updated.id), updated, "no refused update changed the record");
  assert.equal(store.list({}).items.length, 2, "no refused create wrote a record");
});

test("C-08 S-issues-discard-token: issues.discard requires the one-time creation token and never deletes unowned or edited issues", async t => {
  assert.deepEqual(inspectActionDeclarations([issuesActions.create, issuesActions.capture, issuesActions.discard], undefined), []);
  const home = await mkdtemp(join(tmpdir(), "issue-discard-c08-")), connection = openIssueDb(home);
  t.after(async () => { connection.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(connection.client, "owner");
  const service = new ActionService(undefined, { pluginPermits: permitsInOneSpace });
  const dispose = service.registerProvider({
    provider: { provider_id: issuesManifest.plugin_uuid, title: "Issues", kind: "plugin", plugin_id: issuesManifest.plugin_uuid, project_id: "a" },
    definitions: ISSUES_ACTIONS,
    handlers: issueActionHandlers(store),
  });
  t.after(() => dispose());
  const ownerCtx: ActionCallContext = { actor_id: "owner", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "a", permissions: ["issues:read", "issues:write"] };
  const bound = bindActionClient(service, () => ownerCtx);

  const victim = await bound.invoke(issuesActions.create, { title: "Victim issue", type: "bug", description: "Original text" });
  const decoy = await bound.invoke(issuesActions.create, { title: "Decoy issue", type: "feature", description: "Other text" });
  assert.equal(typeof victim.creation_token, "string");
  assert.ok(victim.creation_token!.length >= 32);
  assert.notEqual(victim.creation_token, decoy.creation_token);
  assert.equal(JSON.stringify(await bound.invoke(issuesActions.read, { id: victim.id })).includes(victim.creation_token!), false);
  assert.equal(JSON.stringify(await bound.invoke(issuesActions.list, {})).includes(victim.creation_token!), false);

  // Non-creator agent and same-space plugin callers with only (id, version) or forged/cross-issue tokens are refused with 0 rows deleted.
  const agent: ActionCallContext = { ...ownerCtx, actor_id: "agent-1", audience: "agent", principal: simulatedPrincipal("agent", "agent-1") };
  const plugin: ActionCallContext = { ...ownerCtx, actor_id: "plugin:other", audience: "plugin", principal: simulatedPrincipal("plugin", "plugin:other") };
  assert.ok(service.discover(plugin).some(view => view.capability_id === "issues.discard"), "same-space plugin reaches local_write issues.discard and must be stopped by creation_token");
  for (const actor of [agent, plugin, ownerCtx]) {
    await assert.rejects(service.invoke(actor, issuesActions.discard, { id: victim.id, expected_version: victim.version } as never), { code: "actions.input_invalid" });
    await assert.rejects(service.invoke(actor, issuesActions.discard, { id: victim.id, creation_token: "forged-token", expected_version: victim.version } as never), { code: "actions.missing" });
    await assert.rejects(service.invoke(actor, issuesActions.discard, { id: victim.id, creation_token: decoy.creation_token! }), { code: "actions.missing" });
  }
  assert.equal(store.list({}).items.length, 2, "refused discards delete 0 rows");

  // Another owner cannot redeem this owner's creation token.
  const otherOwner = new IssueStore(connection.client, "other-owner");
  await assert.rejects(otherOwner.discard({ id: victim.id, creation_token: victim.creation_token! }, caller), { code: "actions.missing" });

  // Editing invalidates discard even with the genuine token.
  await bound.invoke(issuesActions.update, { id: victim.id, title: "Edited by human" });
  await assert.rejects(bound.invoke(issuesActions.discard, { id: victim.id, creation_token: victim.creation_token! }), { code: "actions.conflict" });
  assert.equal(store.read(victim.id).version, 2, "edited issue stays intact");

  // Deleting via issues.delete invalidates the creation token too.
  const deleted = await bound.invoke(issuesActions.create, { title: "Deleted issue", type: "bug", description: "Gone" });
  await bound.invoke(issuesActions.delete, { id: deleted.id });
  await assert.rejects(bound.invoke(issuesActions.discard, { id: deleted.id, creation_token: deleted.creation_token! }), { code: "actions.missing" });

  // Genuine token deletes the untouched issue once, then reusing it is refused.
  assert.deepEqual(await bound.invoke(issuesActions.discard, { id: decoy.id, creation_token: decoy.creation_token! }), { id: decoy.id, discarded: true });
  assert.equal(store.list({}).items.length, 1);
  await assert.rejects(bound.invoke(issuesActions.discard, { id: decoy.id, creation_token: decoy.creation_token! }), { code: "actions.missing" });
});

test("Issues update and delete succeed without expected_version or with stale expected_version", async t => {
  const root = mkdtempSync(join(tmpdir(), "issues-local-cas-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const issuesOwner = openIssuesSyncStore(join(root, "issues-home"), "alice");
  t.after(() => issuesOwner.close());
  const issueCaller = {
    actor_id: "alice", project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: ["issues:read", "issues:write"], beforeEffect: async () => {},
  };
  const issue = await issuesOwner.store.create({ title: "Initial", type: "bug", description: "desc" }, issueCaller);
  const issueV2 = await issuesOwner.store.update({ id: issue.id, title: "No version" }, issueCaller);
  assert.equal(issueV2.title, "No version");
  assert.equal(issueV2.version, 2);
  const issueV3 = await issuesOwner.store.update({ id: issue.id, expected_version: 1, title: "Stale version ok" }, issueCaller);
  assert.equal(issueV3.title, "Stale version ok");
  assert.equal(issueV3.version, 3);
  const deleted = await issuesOwner.store.delete({ id: issue.id, expected_version: 1 }, issueCaller);
  assert.equal(deleted.deleted, true);
});
