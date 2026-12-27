import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { PluginHostExecutor, runningPluginPlatform, runningProjectPluginPlatforms } from "@molis-ai/molis-work-app-local-host/testing";
import { PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions, type VersionedPartitionPluginMembership, type VersionedProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { SCHEDULE_PLUGIN_ID } from "@molis-ai/molis-work-plugin-schedule";
import { registration as schedule } from "@molis-ai/molis-work-plugin-schedule/registration";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { deferred, person, serveHomeRuntime } from "./fixtures/home-runtime.js";

const getMembership = { ...partitionPluginActions.get, provider_id: PROJECT_WORKSPACE_PROVIDER_ID };
const setMembership = { ...partitionPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID };
const settingsPath = (id: string) => `/api/settings/projects/${encodeURIComponent(id)}/plugins`;

function membershipEvents(home: string, projectId: string) {
  const db = openTestSqlite(join(home, "projects", "catalog.db"), { readonly: true });
  try {
    return db.prepare(`SELECT type, actor_id, json_extract(payload_json, '$.plugin_id') AS plugin_id FROM project_events
      WHERE project_id = ? AND type IN ('project.plugin_added', 'project.plugin_removed') ORDER BY rowid`).all(projectId);
  } finally { db.close(); }
}

async function fromIndex(f: Awaited<ReturnType<typeof serveHomeRuntime>>, projectId: string): Promise<VersionedProjectPluginMembership> {
  const response = await f.request("/api/settings/project-plugins");
  assert.equal(response.status, 200, await response.clone().text());
  const { projects } = await response.json() as { projects: Array<VersionedProjectPluginMembership & { project_id: string }> };
  const row = projects.find(row => row.project_id === projectId);
  assert.ok(row?.revision);
  return { plugins: row.plugins, revision: row.revision };
}

test("SPC-C08 public membership actions and HTTP use the same observation, accept local saves without CAS refusal, and drop a forged identity or project", async t => {
  const opened: string[] = [];
  const f = await serveHomeRuntime(t, { onRuntimeOpen: reference => { opened.push(reference.project_id); } });
  const project = await f.project("Membership A"), other = await f.project("Membership B");
  const observed = await fromIndex(f, project.project_id), outside = await fromIndex(f, other.project_id);
  assert.deepEqual(opened, [], "the settings index cannot wake either project runtime");
  await f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: f.home }, catalog => {
    const id = project.project_id;
    assert.deepEqual(catalog.projectPluginMembership(id), { plugins: observed.plugins });
    assert.deepEqual(catalog.projectPluginMembershipWithRevision(id), observed, "the versioned read is the same observation");
  });
  const caller = { ...person(["projects:settings"], project.project_id), actor_id: "test-action-person" };
  const client = f.host.actionClient(project.reference, false), actions = bindActionClient(client, () => caller);
  /** The action names the partition too; the settings index names it `project_id`. */
  const read = async () => { const { partition_id, ...membership } = await actions.invoke(getMembership, {}); assert.equal(partition_id, project.project_id); return membership; };
  assert.deepEqual(await read(), observed);
  assert.deepEqual(await client.invoke({ ...caller, audience: "agent", permissions: [] }, getMembership, {}), { partition_id: project.project_id, ...observed });
  const input = { changes: [{ plugin_id: builtinPluginUuid("schedule"), enabled: false }], expected_revision: observed.revision };
  for (const forbidden of [{ ...caller, permissions: [] }, { ...caller, audience: "agent" as const }]) {
    await assert.rejects(client.invoke(forbidden, setMembership, input), { code: "actions.forbidden" });
  }
  await assert.rejects(client.invoke({ ...caller, project_id: other.project_id }, setMembership, input), { code: "actions.scope_mismatch" });
  const post = (method: string, body: object) => f.request(settingsPath(project.project_id), { method, body });
  for (const body of [
    // A non-string id is refused by the action's input schema, not by a second field list in the transport.
    { plugin_id: 7, expected_revision: observed.revision },
    // `enabled` is the transport's own value (POST/DELETE); like the old envelope, a client value is refused.
    { plugin_id: builtinPluginUuid("schedule"), expected_revision: observed.revision, enabled: false }]) {
    const refused = await post("DELETE", body);
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).code, "actions.input_invalid");
  }
  assert.deepEqual(await read(), observed);
  assert.deepEqual(membershipEvents(f.home, project.project_id), []);

  // An identity or another project named in the input is dropped before the change: it is the caller's own change of this project
  // (the events below name the caller, and the other project is untouched).
  const { partition_id, ...disabled } = await actions.invoke(setMembership, { ...input, actor_id: "forged", project_id: other.project_id } as never);
  assert.equal(partition_id, project.project_id);
  assert.equal(disabled.plugins.includes(builtinPluginUuid("schedule")), false);
  assert.notEqual(disabled.revision, observed.revision);
  assert.deepEqual(await fromIndex(f, project.project_id), disabled);
  const stale = await post("DELETE", { plugin_id: builtinPluginUuid("schedule"), expected_revision: observed.revision });
  assert.equal(stale.status, 200, "local membership change with an older revision succeeds idempotently (Decision 70)");
  assert.deepEqual(await stale.json(), { project_id: project.project_id, ...disabled });
  const enabled = await post("POST", { plugin_id: builtinPluginUuid("schedule"), project_id: other.project_id, actor_id: "forged" });
  assert.equal(enabled.status, 200, await enabled.clone().text());
  const current = await read();
  assert.deepEqual(await enabled.json(), { project_id: project.project_id, ...current });
  assert.deepEqual(opened, [], "the membership actions and HTTP saves keep unopened projects out of the Host's runtime set");
  assert.deepEqual(await f.host.withProject(project.reference, runtime => runningProjectPluginPlatforms(runtime.store, project.project_id)), [],
    "saving project settings does not start a plugin platform");
  assert.deepEqual(current.plugins, observed.plugins);
  assert.notEqual(current.revision, observed.revision, "the revision still advances across an ABA");
  const afterAba = await post("POST", { plugin_id: builtinPluginUuid("schedule"), expected_revision: observed.revision });
  assert.equal(afterAba.status, 200);
  assert.deepEqual(await read(), current);
  assert.deepEqual(await fromIndex(f, other.project_id), outside);
  assert.deepEqual(membershipEvents(f.home, project.project_id), [
    { type: "project.plugin_removed", actor_id: caller.actor_id, plugin_id: builtinPluginUuid("schedule") },
    { type: "project.plugin_added", actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: builtinPluginUuid("schedule") },
  ]);
  assert.deepEqual(membershipEvents(f.home, other.project_id), []);
});

test("SPC-C08 the final synchronous fence refuses a membership write whose authority changed while waiting for SQLite", async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Blocked membership write");
  const observed = await fromIndex(f, project.project_id);
  const catalog = await f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: f.home }, value => value);
  const blocker = openTestSqlite(join(f.home, "projects", "catalog.db"));
  const commit = catalog.commit;
  let checks = 0, revoked = false;
  t.mock.method(catalog, "commit", <T>(write: () => T, check?: () => Promise<void>) => commit(write, async () => {
    await check?.();
    if (++checks === 2) {
      // The second acquisition check follows an actual SQLITE_BUSY. Revoke after the async guard returned, before the owner transaction.
      revoked = true;
      blocker.exec("ROLLBACK");
    }
  }));
  blocker.exec("BEGIN IMMEDIATE");
  const caller = { ...person(["projects:settings"], project.project_id), assert_authority_current() {
    if (revoked) throw new ActionError("actions.forbidden", "Fixture grant revoked before commit", { text_key: "" });
  } };
  try {
    await assert.rejects(f.host.actionClient(project.reference, false).invoke(caller, setMembership,
      { changes: [{ plugin_id: builtinPluginUuid("schedule"), enabled: false }], expected_revision: observed.revision }), { code: "actions.forbidden" });
  } finally { blocker.close(); }
  assert.equal(checks, 2);
  assert.deepEqual(await fromIndex(f, project.project_id), observed);
  assert.deepEqual(membershipEvents(f.home, project.project_id), []);
});

test("SPC-C08 closing the project's existing runtime cancels a pending membership write", { timeout: 30_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Closing during a membership write");
  const observed = await fromIndex(f, project.project_id);
  await f.host.withProject(project.reference, () => undefined);
  const catalog = await f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: f.home }, value => value);
  const entered = deferred(), release = deferred(), commit = catalog.commit;
  t.mock.method(catalog, "commit", async <T>(write: () => T, check?: () => Promise<void>) => {
    entered.resolve();
    await release.promise;
    return commit(write, check);
  });
  const caller = person(["projects:settings"], project.project_id);
  const refused = assert.rejects(f.host.actionClient(project.reference, false).invoke(caller, setMembership,
    { changes: [{ plugin_id: builtinPluginUuid("schedule"), enabled: false }], expected_revision: observed.revision }), { code: "host.project_closing" });
  try {
    await entered.promise;
    assert.equal(await f.host.closeProject(project.reference), true);
  } finally { release.resolve(); }
  await refused;
  assert.deepEqual(await fromIndex(f, project.project_id), observed);
  assert.deepEqual(membershipEvents(f.home, project.project_id), []);
});

test("SPC-C08 revoking the original browser session while the membership write waits leaves no event", { timeout: 30_000 }, async t => {
  const opened: string[] = [];
  const f = await serveHomeRuntime(t, { onRuntimeOpen: reference => { opened.push(reference.project_id); } });
  const project = await f.project("Revoked browser edit");
  const initial = await fromIndex(f, project.project_id);
  const page = await fetch(f.origin + "/settings/appearance");
  assert.equal(page.status, 200);
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(await page.text())?.[1];
  const cookie = page.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  assert.ok(proof && cookie);
  const headers = { cookie, "x-molis-work-page-session": proof };
  const catalog = await f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: f.home }, value => value);
  const blocker = openTestSqlite(join(f.home, "projects", "catalog.db"));
  const waiting = deferred(), finished = deferred(), commit = catalog.commit;
  let checks = 0;
  t.mock.method(catalog, "commit", <T>(write: () => T, check?: () => Promise<void>) => commit(write, async () => {
    await check?.();
    if (++checks === 2) waiting.resolve();
  }).finally(finished.resolve));
  blocker.exec("BEGIN IMMEDIATE");
  try {
    const pending = f.request(settingsPath(project.project_id), { method: "DELETE", authorized: false, headers,
      body: { plugin_id: builtinPluginUuid("schedule"), expected_revision: initial.revision } }).then(response => response.status, () => "disconnected");
    await Promise.race([waiting.promise, pending.then(status => assert.fail(`the write answered ${status} before waiting for the lock`))]);
    const revoked = await f.request("/api/web-session", { method: "DELETE", authorized: false, headers });
    assert.equal(revoked.status, 200);
    blocker.exec("ROLLBACK");
    assert.equal(await pending, "disconnected");
    await finished.promise;
  } finally { blocker.close(); }
  assert.deepEqual(await fromIndex(f, project.project_id), initial);
  assert.deepEqual(membershipEvents(f.home, project.project_id), []);
  assert.deepEqual(opened, [], "revoking the original browser session never opens the project runtime");
});

function failingScheduleStart(t: TestContext, fail: () => void) {
  const origStart = PluginHostExecutor.prototype.start;
  t.mock.method(PluginHostExecutor.prototype, "start", async function (this: PluginHostExecutor, ...args: Parameters<PluginHostExecutor["start"]>) {
    if (args[0].manifest.plugin_uuid === schedule.manifest.plugin_uuid) fail();
    return origStart.apply(this, args);
  });
}

test("SPC-C08 HTTP reports both failed runtime switches after commit and reopening repairs only the runtime", async t => {
  let failStart = false, failReadback = false;
  failingScheduleStart(t, () => {
    if (!failStart) return;
    failReadback = true;
    throw new Error("fixture Schedule start failed");
  });
  const f = await serveHomeRuntime(t), project = await f.project("Runtime refresh receipts");
  const page = () => f.request(`/projects/${project.project_id}/`);
  assert.equal((await page()).status, 200);
  const schedulePlatform = () => f.host.withProject(project.reference, runtime => runningPluginPlatform(runtime.store, project.project_id, SCHEDULE_PLUGIN_ID));
  const platform = await schedulePlatform();
  assert.ok(platform);
  const installId = platform.supervisor.state(SCHEDULE_PLUGIN_ID)?.install_id;
  assert.ok(installId);
  const switchSchedule = (method: "POST" | "DELETE", revision: string) => f.request(settingsPath(project.project_id), {
    method, body: { plugin_id: builtinPluginUuid("schedule"), expected_revision: revision },
  });
  const receipt = async (response: Response) => {
    assert.equal(response.status, 503, await response.clone().text());
    const answer = await response.json() as { code: string; details: { committed: boolean; membership?: VersionedPartitionPluginMembership; committed_membership?: VersionedPartitionPluginMembership } };
    assert.equal(answer.code, "host.project_plugins_refresh_failed");
    assert.equal(answer.details.committed, true);
    return answer.details;
  };
  // The instance's stop is refused while `refuseStop` holds. Since batch 109-3 a stop is the partition instance's own (the Home's one install
  // table records installs, not stops), so the failure is put on the instance's Runtime rather than on a project library's install table.
  const stop = platform.runtime.stop.bind(platform.runtime);
  const failedStops: string[] = [];
  let refuseStop = false;
  t.mock.method(platform.runtime, "stop", async (...args: Parameters<typeof stop>) => {
    try {
      if (refuseStop && args[0] === installId) throw new Error("fixture Schedule stop failed");
      return await stop(...args);
    } catch (error) { if (args[0] === installId) failedStops.push(String(error)); throw error; }
  });
  const initial = await fromIndex(f, project.project_id);
  refuseStop = true;
  let disabled: VersionedProjectPluginMembership;
  try {
    const details = await receipt(await switchSchedule("DELETE", initial.revision));
    disabled = await fromIndex(f, project.project_id);
    assert.deepEqual(details.membership, { partition_id: project.project_id, ...disabled });
    assert.equal(details.committed_membership, undefined);
    assert.notEqual(disabled.revision, initial.revision);
    assert.equal(disabled.plugins.includes(builtinPluginUuid("schedule")), false);
    assert.ok(failedStops.length >= 1, "the explicitly awaited stop failed");
    for (const error of failedStops) assert.match(error, /fixture Schedule stop failed/u);
    assert.equal(platform.runtime.get(installId).state, "running");
    assert.equal(platform.supervisor.enabledPluginIds().includes(SCHEDULE_PLUGIN_ID), false);
  } finally { refuseStop = false; }
  assert.equal(membershipEvents(f.home, project.project_id).length, 1);
  assert.equal((await page()).status, 200);
  assert.equal(await schedulePlatform(), null);
  assert.deepEqual(await fromIndex(f, project.project_id), disabled);
  assert.equal(membershipEvents(f.home, project.project_id).length, 1);

  const catalog = await f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: f.home }, value => value);
  const read = catalog.partitionPluginMembership.bind(catalog);
  t.mock.method(catalog, "partitionPluginMembership", (...args: Parameters<typeof read>) => {
    if (failReadback) throw new Error("fixture versioned readback failed");
    return read(...args);
  });
  failStart = true;
  const details = await receipt(await switchSchedule("POST", disabled.revision));
  assert.equal(details.membership, undefined, "the failed readback must not be called the latest observation");
  const crashedPlatform = await schedulePlatform();
  assert.ok(crashedPlatform);
  assert.equal(crashedPlatform.runtime.get(installId).state, "crashed");
  assert.equal(membershipEvents(f.home, project.project_id).length, 2);
  failReadback = false;
  const enabled = await fromIndex(f, project.project_id);
  assert.deepEqual(details.committed_membership, { partition_id: project.project_id, ...enabled });
  assert.equal(enabled.plugins.includes(builtinPluginUuid("schedule")), true);
  assert.notEqual(enabled.revision, disabled.revision);
  const repeated = await switchSchedule("POST", enabled.revision);
  assert.equal(repeated.status, 200, await repeated.clone().text());
  assert.equal(membershipEvents(f.home, project.project_id).length, 2, "a current no-op neither refreshes nor writes an event");
  const unrelated = await f.request(settingsPath(project.project_id), { method: "POST", body: { plugin_id: builtinPluginUuid("git"), expected_revision: enabled.revision } });
  assert.equal(unrelated.status, 200, await unrelated.clone().text());
  assert.ok((await unrelated.json()).plugins.includes(builtinPluginUuid("git")));
  assert.equal(crashedPlatform.runtime.get(installId).state, "crashed", "an unrelated pending failure must not turn this save into a 503");
  failReadback = false;
  const beforeRecovery = await fromIndex(f, project.project_id), events = membershipEvents(f.home, project.project_id);
  failStart = false;
  assert.equal((await page()).status, 200);
  assert.equal((await schedulePlatform())?.runtime.get(installId).state, "running");
  assert.deepEqual(await fromIndex(f, project.project_id), beforeRecovery);
  assert.deepEqual(membershipEvents(f.home, project.project_id), events);
});

test("adding a plugin that was switched off here switches it on; every answer says which members are still off", async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Switched off");
  const id = builtinPluginUuid("schedule"), other = builtinPluginUuid("todo");
  const catalog = f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog);
  const client = bindActionClient(f.host.actionClient(project.reference), () => person(["projects:settings"], project.project_id));
  for (const plugin of [id, other]) await client.invoke(setMembership, { changes: [{ plugin_id: plugin, enabled: true }] });
  await catalog.withCatalog({ homeDirectory: f.home }, opened => { for (const plugin of [id, other]) opened.setPartitionPluginDisabled(project.project_id, plugin, LOCAL_PERSON_ACTOR_ID, true); });
  const { revision } = await client.invoke(getMembership, {});
  const answered = await f.request(settingsPath(project.project_id), { method: "POST", body: { plugin_id: id, expected_revision: revision } });
  assert.equal(answered.status, 200, await answered.clone().text());
  const { plugins, switched_off } = await answered.json() as VersionedProjectPluginMembership;
  assert.deepEqual([plugins.includes(id), plugins.includes(other), switched_off], [true, true, [other]]);
  const { projects } = await (await f.request("/api/settings/project-plugins")).json() as { projects: Array<VersionedProjectPluginMembership & { project_id: string }> };
  for (const row of [await client.invoke(getMembership, {}), projects.find(row => row.project_id === project.project_id)!]) assert.deepEqual([row.plugins, row.switched_off], [plugins, [other]]);
  assert.deepEqual(await catalog.withCatalog({ homeDirectory: f.home }, opened => opened.disabledPartitionPlugins(project.project_id)), [other]);
});
