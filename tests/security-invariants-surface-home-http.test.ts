import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { replaceHomeSlice } from "@molis-ai/molis-work-app-workbench/testing";
import { pluginPagesFor } from "../apps/local-host/dist/plugin-page-authority.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { bindActionHandler, defineWorkEventsAction, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePresentationOverviewAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { SurfaceDescription } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { PluginHostExecutor, pluginInstallRecords, readPartitionPrivateValues, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { join } from "node:path";
import { PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions, type VersionedPartitionPluginMembership, type VersionedProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { registration as inbox } from "@molis-ai/molis-work-plugin-inbox/registration";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { probePlugin } from "./fixtures/probe-plugin.js";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";

const route = "/api/host/surface-home";
const findCard = (description: SurfaceDescription, owner: string) => description.groups.find(group => group.kind === "plugin" && group.owner_plugin_id === owner);

async function json<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json() as T;
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const INBOX = "41df8c2c-f1c7-4cd6-8f20-e59848760bc1";

/** The person's membership as the settings page reads it, with the revision a write must name. */
async function members(f: Fixture): Promise<VersionedProjectPluginMembership> {
  const { projects } = await json<{ projects: Array<VersionedProjectPluginMembership & { project_id: string }> }>(await f.request("/api/settings/project-plugins"));
  const row = projects.find(item => item.project_id === f.project.project_id);
  assert.ok(row);
  return { plugins: row.plugins, revision: row.revision };
}

async function setMember(f: Fixture, plugin_id: string, enabled: boolean) {
  const path = "/api/settings/projects/" + f.project.project_id + "/plugins";
  await json(await f.request(path, { method: enabled ? "POST" : "DELETE", body: { plugin_id, expected_revision: (await members(f)).revision } }));
}

function memberEvents(f: Fixture) {
  const db = openTestSqlite(join(f.home, "projects", "catalog.db"), { readonly: true });
  try {
    return db.prepare(`SELECT type, json_extract(payload_json, '$.plugin_id') AS plugin_id FROM project_events
      WHERE project_id = ? AND type IN ('project.plugin_added', 'project.plugin_removed') ORDER BY rowid`).all(f.project.project_id);
  } finally { db.close(); }
}

async function inboxRecords(f: Fixture) {
  const records = await f.host.withProject(f.project.reference, runtime => pluginInstallRecords(runtime.store.db));
  const record = () => { const found = records.list().find(item => item.plugin_id === INBOX); assert.ok(found); return found; };
  return { records, record };
}

/** Inbox chosen, warmed and then removed: its home card is the restore card. */
async function removedInbox(f: Fixture) {
  await setMember(f, builtinPluginUuid("inbox"), true);
  await f.warm();
  await setMember(f, builtinPluginUuid("inbox"), false);
  const card = findCard(await f.read(), INBOX);
  assert.equal(card?.state, "disabled");
  const enable = card.plugin_card?.enable;
  assert.ok(enable?.kind === "project_membership");
  return enable;
}

async function fixture(t: TestContext, slowEvents?: "declared" | "undeclared", agentProjectAction = false) {
  const dual = probePlugin("surface-dual", true);
  if (agentProjectAction) Object.assign(dual.actions.project.action, { audiences: ["user", "agent"] });
  // The overview's start is the project action, so it declares a starting point on its intake (contract-design §2.4); with no form it is called as it is.
  Object.assign(dual.actions.project.action, { intake: { intake_id: "surface-dual.project", item_kind: "surface-dual-item", title: "Item", verb: "Start",
    describe: "Start a blank item", accepts: [], examples: [], start: { title: "Start an item", hint: "Begin with a blank one." } } });
  const overview = definePresentationOverviewAction("surface-dual.overview", "Project overview", [dual.read]);
  const start = { capability_id: dual.actions.project.capability_id };
  const slow = defineWorkEventsAction("surface-dual.events", ["surface-dual-item"], "Slow work line", [dual.read], slowEvents === "declared" ? ["saved"] : undefined);
  dual.manifest.actions = [...dual.manifest.actions ?? [], overview, ...(slowEvents ? [slow] : [])];
  let eventReads = 0, fastReads = 0;
  const answer = (surface: string, id: string, at: string) => ({ source: { surface, title: "Notes", icon: "note" }, events: [{
    event_id: id, event_kind: "saved", subject: { id, kind: "surface-dual-item" }, title: id, summary: "", content: "", facts: [],
    placement: "occurred" as const, category: "personal" as const, needs_attention: false, open: null, occurred_at: at,
  }] });
  const fast = probePlugin("surface-fast");
  const fastAction = defineWorkEventsAction("surface-fast.events", ["surface-dual-item"], "Fast source", [fast.read], ["saved"]);
  fast.manifest.actions = [...fast.manifest.actions ?? [], fastAction];
  const fastPlugin = fast.definition(() => ({ actions: [bindActionHandler(fastAction, input => { fastReads++; return answer(fast.id, "fast", input.now); })] }));
  const eventRelease = deferred(); t.after(() => eventRelease.resolve());
  dual.manifest.presentation = { objects: [], overview: { capability_id: overview.capability_id, 
    note: { key: `${dual.id}.note` }, start: [start] } };
  let reads = 0, starts = 0, modelCalls = 0;
  let wait: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  const projectHalf = dual.definition(() => ({ actions: [bindActionHandler(overview, async (_input, caller) => {
    reads++;
    const paused = wait;
    if (paused) { paused.entered.resolve(); await paused.release.promise; }
    return { summary: { key: `${dual.id}.project-summary`, args: [{ name: "project", kind: "text" as const, text: caller.project_id! }] }, items: [], next_cursor: null, start: [start] };
  }), ...(slowEvents ? [bindActionHandler(slow, async input => { eventReads++; await eventRelease.promise;
    return answer(dual.id, "slow", input.now); })] : [])] }));
  const counted: PluginDefinition = { ...projectHalf, start(context) { starts++; return projectHalf.start(context); } };
  const crashing = probePlugin("surface-crashing");
  const crashed: PluginDefinition = { manifest: { ...crashing.manifest, actions: [], ports: undefined, events: undefined, routes: [],
    artifacts: { produces: [], consumes: [] } }, start() { throw new Error("Fixture plugin crashed on its actual startup"); } };
  // Both run in each partition (batch 109-3): the crashing one fails its real startup there.
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [counted, crashed, ...(slowEvents === "declared" ? [fastPlugin] : [])] },
    completeText: async () => { modelCalls++; throw new Error("Homepage must not invoke the model"); } });
  const project = await f.project("Homepage"), prefix = "/projects/" + project.project_id;
  const post = (path: string, body: unknown = {}, headers?: Record<string, string>) => f.request(prefix + path, { method: "POST", body, headers });
  const read = (body: unknown = {}) => post(route, body).then(response => json<SurfaceDescription>(response));
  const click = (owner_plugin_id: string, target: unknown) => post(route + "/click", { owner_plugin_id, target });
  const warm = async () => { await f.host.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, permissions: [], audience: "user", principal: { kind: "human", entry: "workbench" } }, project.reference); };
  return { ...f, project, prefix, post, read, click, warm, dual, crashing, counts: () => ({ reads, starts, modelCalls }),
    fast, eventRelease, eventReads: () => eventReads, fastReads: () => fastReads, holdOverview() { return wait = { entered: deferred(), release: deferred() }; } };
}

test("S-surface-composition SCS-07 SCS-08 protected HTTP does not start a cold project, a plugin or a model; the plugin's partition instance supplies one card", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  assert.equal((await f.request(f.prefix + route, { method: "POST", body: {}, authorized: false })).status, 403);
  const before = f.counts();
  // The personal space exists from Home initialization (UPP-01) and is never in the person's project list; a protected read still does not start it.
  const personalOpen = () => f.host.projects().some(project => project.project_id === "personal");
  assert.equal(personalOpen(), false);
  await json(await f.request("/projects/personal" + route, { method: "POST", body: {} }), 503);
  assert.equal(personalOpen(), false, "a read does not start the unopened personal space");
  assert.equal(f.host.projects().some(project => project.project_id === f.project.project_id), false);
  await json(await f.post(route), 503);
  assert.equal(f.host.projects().some(project => project.project_id === f.project.project_id), false);
  await f.host.withProject(f.project.reference, () => undefined);
  const cold = await f.read();
  assert.equal(findCard(cold, f.dual.id), undefined);
  assert.deepEqual(f.counts(), before, "even the already-open project read cannot prepare providers or call a model");

  await f.warm();
  const result = await f.read();
  assert.equal(result.groups.filter(group => group.owner_plugin_id === f.dual.id).length, 1);
  assert.equal(findCard(result, f.dual.id)?.state, "ok");
  assert.equal(findCard(result, "9a903d36-2794-4606-886d-299f0c0e6422"), undefined);
  const card = findCard(result, f.dual.id)?.plugin_card;
  assert.ok(card?.open);
  assert.deepEqual(card.summary, { owner: f.dual.id, key: `${f.dual.id}.project-summary`, args: [{ name: "project", kind: "text", text: f.project.project_id }] });
  assert.equal(card.open.installation.scope, "project");
  assert.equal(card.start?.[0]?.installation.scope, "project");
  assert.equal(f.counts().reads, 1, "a card reads its actual project overview once");
  assert.equal(f.counts().modelCalls, 0);

  const open = await json<{ kind: string; producer: string; selection: unknown; shell_key: string }>(await f.click(f.dual.id, card.open));
  assert.deepEqual([open.kind, open.shell_key, open.selection], ["stage", f.dual.id, { surface: "workbench", id: "stage", intent: "open" }]);
  assert.ok(open.producer);
  const mount = { contribution_id: f.dual.view, surface: "workbench", target_slot_id: "workbench.main" };
  const page = await json<{ page_id: string }>(await f.post("/api/host/plugin-pages", { plugin_id: f.dual.id, mount, producer: open.producer }));
  assert.ok(page.page_id);
  await json(await f.post("/api/host/plugin-pages", { plugin_id: f.dual.id, mount, producer: open.producer + "-changed" }), 409);
  await json(await f.post(route, {}, { "x-molis-plugin-page": page.page_id }), 403);
  await json(await f.click(f.dual.id, { ...card.open, installation: { ...card.open.installation, scope: "home" } }), 409);
  await json(await f.click(f.dual.id, { ...card.start![0], input: { call: "arbitrary" } }), 409);
  assert.equal(await f.host.withProject(f.project.reference, () =>
    readPartitionPrivateValues(partitionRoot(f.home, f.project.project_id), card.start![0]!.installation.install_id, f.home).length
  ), 0, "opening and rejected clicks leave plugin data alone");
  f.dual.inside(async caller => { await caller.beforeEffect(); f.dual.services.project!.storage!.set("clicks", "one"); });
  const invoked = await json<{ kind: string; result: unknown }>(await f.click(f.dual.id, card.start![0]));
  assert.deepEqual(invoked, { kind: "invoked", result: { project_id: f.project.project_id } });
  assert.equal(f.dual.services.project!.storage!.get("clicks"), "one");
});

test("S-surface-composition SCS-08 SCS-09 a real overview suspended at the owner cannot return after grant withdrawal", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  await f.warm();
  const records = await f.host.withProject(f.project.reference, runtime => pluginInstallRecords(runtime.store.db));
  const record = records.list().find(item => item.plugin_id === f.dual.id);
  assert.ok(record);
  assert.ok(record.grants.includes(f.dual.read));
  const wait = f.holdOverview(), pending = f.post(route);
  try {
    await Promise.race([wait.entered.promise, pending.then(async answer => assert.fail("The overview did not wait: " + await answer.clone().text()))]);
    records.save({ ...record, grants: record.grants.filter(grant => grant !== f.dual.read) });
    wait.release.resolve();
    const answer = await json<{ code: string; groups?: unknown }>(await pending, 403);
    assert.equal(answer.code, "actions.plugin_permission");
    assert.equal(answer.groups, undefined);
  } finally { wait.release.resolve(); records.save(record); }
  assert.equal(f.counts().reads, 1);
});

test("SCS-07 SCS-08 Catalog hiding, actual member removal and an actual failed startup remain different", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  // The crashing fixture is no catalog plugin: a Host fixture runs in each partition and is enabled where it runs (batch 109-3,
  // `partitionPluginMembers`), so only the catalog's Inbox is added here.
  await setMember(f, builtinPluginUuid("inbox"), true);
  await f.warm();
  const read = await f.read();
  assert.equal(findCard(read, "41df8c2c-f1c7-4cd6-8f20-e59848760bc1")?.state, "ok");
  assert.equal(findCard(read, "e09bb1cc-e709-492a-a1f8-b27ed89514c8"), undefined, "Todo runs only where it is added (batch 108), and this project has not");
  const crashedState = await f.host.withProject(f.project.reference, async runtime =>
    (await runningPluginPlatform(runtime.store, f.project.project_id, f.crashing.id))?.runtime.list().find(record => record.plugin_id === f.crashing.id)?.state);
  assert.ok(crashedState && crashedState !== "running", `the crashing plugin is installed and not running: ${crashedState}`);
  assert.equal(findCard(read, f.crashing.id)?.state, "unreadable");
  assert.equal(findCard(read, f.crashing.id)?.plugin_card?.enable, undefined);

  // Reopening replays any event Inbox has not yet acknowledged, and that delivery may start Inbox before the read (a legitimate
  // background activation, seen on loaded CI runners). Once delivered nothing is pending, so a later reopen stays cold; on a slow
  // runner the delivery is given time to finish and be acknowledged before the next close cuts it off.
  let cold: ReturnType<typeof findCard> = undefined;
  for (let attempt = 0; attempt < 5; attempt++) {
    await f.host.closeProject(f.project.reference);
    await f.host.withProject(f.project.reference, () => undefined);
    cold = findCard(await f.read(), "41df8c2c-f1c7-4cd6-8f20-e59848760bc1");
    if (cold?.state !== "ok") break;
    await new Promise(resolve => setTimeout(resolve, 1_000 * (attempt + 1)));
  }
  assert.equal(cold?.state, "unreadable", "a selected native plugin with no current activation is not an explicit disable");
  assert.deepEqual(cold.plugin_card, {});
  await f.warm();

  await setMember(f, builtinPluginUuid("inbox"), false);
  const next = await f.read();
  const disabled = findCard(next, "41df8c2c-f1c7-4cd6-8f20-e59848760bc1");
  assert.equal(disabled?.state, "disabled");
  const { enable, ...rest } = disabled.plugin_card ?? {};
  assert.deepEqual(rest, {}, "removal gives no stage or summary");
  assert.ok(enable?.kind === "project_membership");
  assert.equal(enable.expected_revision, (await members(f)).revision, "the restore card carries the revision of this same Catalog read");
  assert.deepEqual(enable.action, { ref: partitionPluginActions.set.capability_id, provider_id: PROJECT_WORKSPACE_PROVIDER_ID, primary: true });
  assert.equal(findCard(next, "e09bb1cc-e709-492a-a1f8-b27ed89514c8"), undefined);
  assert.equal(findCard(next, f.crashing.id)?.state, "unreadable");
  assert.equal(findCard(next, "4195638c-0ef3-4d89-9f95-e97baad5e8c8"), undefined);
});

test("SCS-11 a committed homepage command keeps its fact if the original authority changes before the reply", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  await f.warm();
  const start = findCard(await f.read(), f.dual.id)?.plugin_card?.start?.[0];
  assert.ok(start?.kind === "invoke");
  const { records } = await f.host.withProject(f.project.reference, runtime => ({
    records: pluginInstallRecords(runtime.store.db),
  }));
  const original = records.get(start.installation.install_id);
  assert.ok(original);
  assert.ok(original.grants.includes(f.dual.read));
  f.dual.inside(async caller => {
    await caller.beforeEffect();
    f.dual.services.project!.storage!.set("committed-click", "once");
  });
  const log = f.host.callLog!;
  const record = log.record;
  let committed = 0;
  log.record = function (caller, action, outcome) {
    record.call(this, caller, action, outcome);
    // The real Kernel has finished the command and accepted its output, before the waiting HTTP entry can deliver it.
    if (action.capability_id === f.dual.actions.project.capability_id && outcome.ok) {
      committed++;
      records.save({ ...original, grants: original.grants.filter(grant => grant !== f.dual.read) });
    }
  };
  try {
    const response = await json<{ code: string; result?: unknown }>(await f.click(f.dual.id, start), 500);
    assert.equal(response.code, "actions.outcome_unknown");
    assert.equal(response.result, undefined);
    assert.equal(committed, 1);
    assert.deepEqual(readPartitionPrivateValues(partitionRoot(f.home, f.project.project_id), original.install_id, f.home), [{ item_key: "committed-click", item_value: "once" }]);
    const executions = log.list(f.project.project_id).filter(call => call.capability_id === f.dual.actions.project.capability_id);
    assert.equal(executions.reduce((count, call) => count + (call.count ?? 1), 0), 1, "the entry never retries an already committed command");
  } finally { log.record = record; records.save(original); }
});

test("C-09 surface-home run intent checks authority at beforeEffect and returns actions.outcome_unknown if authority changes after commit", { timeout: 60_000 }, async t => {
  const f = await fixture(t, undefined, true);
  await f.warm();
  const { records } = await f.host.withProject(f.project.reference, runtime => ({
    records: pluginInstallRecords(runtime.store.db),
  }));
  const original = records.list().find(item => item.plugin_id === f.dual.id)!;
  assert.ok(original && original.grants.includes(f.dual.read));
  const reference = { provider_id: f.dual.id, capability_id: f.dual.actions.project.capability_id };

  // 1. Authority withdrawn before effect commits: refused cleanly with 403 and no write.
  f.dual.inside(async caller => {
    records.save({ ...original, grants: original.grants.filter(grant => grant !== f.dual.read) });
    await caller.beforeEffect();
    f.dual.services.project!.storage!.set("run-revoked", "never");
  });
  try {
    const refused = await json<{ code: string }>(await f.post(route, { run: { reference, input: {} } }), 403);
    assert.equal(refused.code, "actions.plugin_permission");
    assert.deepEqual(readPartitionPrivateValues(partitionRoot(f.home, f.project.project_id), original.install_id, f.home), []);
  } finally { records.save(original); }

  // 2. Authority withdrawn after command commits: returns actions.outcome_unknown without hiding commit.
  f.dual.inside(async caller => {
    await caller.beforeEffect();
    f.dual.services.project!.storage!.set("committed-run", "once");
  });
  const log = f.host.callLog!;
  const record = log.record;
  let committed = 0;
  log.record = function (caller, action, outcome) {
    record.call(this, caller, action, outcome);
    if (action.capability_id === f.dual.actions.project.capability_id && outcome.ok) {
      committed++;
      records.save({ ...original, grants: original.grants.filter(grant => grant !== f.dual.read) });
    }
  };
  try {
    const response = await json<{ code: string; output?: unknown }>(await f.post(route, { run: { reference, input: {} } }), 500);
    assert.equal(response.code, "actions.outcome_unknown");
    assert.equal(response.output, undefined);
    assert.equal(committed, 1);
    assert.deepEqual(readPartitionPrivateValues(partitionRoot(f.home, f.project.project_id), original.install_id, f.home), [{ item_key: "committed-run", item_value: "once" }]);
  } finally { log.record = record; records.save(original); }
});

// 129-6 ④a: the home card follows the one package host, so a preinstalled plugin the person switched off at the settings door (F1) offers its own
// installation back as an installed package's card does (SCS-11), and the click turns on that installation only.
test("SCS-11 129-6 ④a a preinstalled plugin switched off at the settings door offers its own installation back on its home card", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  await setMember(f, builtinPluginUuid("inbox"), true);
  await f.warm();
  assert.ok(findCard(await f.read(), INBOX), "Inbox has its home card while it runs");
  await json(await f.post("/api/plugin-trust/installed/disable", { plugin_id: INBOX }));
  const card = findCard(await f.read(), INBOX);
  assert.equal(card?.state, "disabled");
  const enable = card.plugin_card?.enable;
  assert.ok(enable?.kind === "project_installation", "the card offers back the installation it shows");
  assert.deepEqual(await json(await f.click(INBOX, enable)), { kind: "enabled" });
  const { record } = await inboxRecords(f);
  assert.equal(record().state, "running");
});

test("S-surface-composition SCS-12 a removed native plugin comes back from its home card through Projects' setter, and only with the revision it showed", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  const stale = await removedInbox(f), events = memberEvents(f).length;
  await setMember(f, builtinPluginUuid("inbox"), true);
  await setMember(f, builtinPluginUuid("inbox"), false);
  assert.equal((await members(f)).plugins.includes(builtinPluginUuid("inbox")), false, "an ABA leaves the same members under a new revision");
  await json(await f.click(INBOX, stale), 409);
  assert.equal(memberEvents(f).length, events + 2, "the stale card writes nothing");

  const { records, record } = await inboxRecords(f);
  const card = findCard(await f.read(), INBOX)?.plugin_card?.enable;
  assert.ok(card?.kind === "project_membership");
  const before = await members(f), original = record();
  records.save({ ...original, installation_generation: original.installation_generation + 1 });
  try {
    await json(await f.click(INBOX, card), 409);
  } finally { records.save(original); }
  assert.deepEqual(await members(f), before, "an unchanged revision does not cover a replaced installation");

  const restored = await json<{ kind: string }>(await f.click(INBOX, card));
  assert.deepEqual(restored, { kind: "enabled" });
  const after = await members(f);
  assert.ok(after.plugins.includes(builtinPluginUuid("inbox")));
  assert.notEqual(after.revision, before.revision);
  assert.deepEqual(memberEvents(f).at(-1), { type: "project.plugin_added", plugin_id: builtinPluginUuid("inbox") });
  assert.equal(record().state, "running", "the Runtime switched the restored member on");
  assert.equal(findCard(await f.read(), INBOX)?.state, "ok");
  const count = memberEvents(f).length;
  await json(await f.click(INBOX, card), 409);
  assert.equal(memberEvents(f).length, count, "the same card is spent once it was used");
});

test("S-surface-composition SCS-12 a membership restore queued behind the Catalog writes nothing when its card or the page authority changed meanwhile", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  const card = await removedInbox(f), before = await members(f), events = memberEvents(f).length;
  const { records, record } = await inboxRecords(f), original = record();
  const catalog = await f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: f.home }, value => value);
  const commit = catalog.commit;
  let waiting = deferred(), checks = 0;
  t.mock.method(catalog, "commit", <T>(write: () => T, check?: () => Promise<void>) => commit(write, async () => {
    await check?.();
    // The second acquisition check follows an actual SQLITE_BUSY: the change lands before the owner transaction's synchronous fence.
    if (++checks === 2) waiting.resolve();
  }));
  const queued = async (send: () => Promise<number | string>, during: () => Promise<unknown> | void) => {
    checks = 0; waiting = deferred();
    const blocker = openTestSqlite(join(f.home, "projects", "catalog.db"));
    blocker.exec("BEGIN IMMEDIATE");
    try {
      const pending = send();
      await Promise.race([waiting.promise, pending.then(status => assert.fail(`the restore answered ${status} before waiting for the Catalog`))]);
      await during();
      blocker.exec("ROLLBACK");
      return await pending;
    } finally { blocker.close(); }
  };
  try {
    const status = await queued(() => f.click(INBOX, card).then(response => response.status),
      () => records.save({ ...original, installation_generation: original.installation_generation + 1 }));
    assert.equal(status, 409);
  } finally { records.save(original); }

  const page = await fetch(f.origin + "/settings/appearance");
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(await page.text())?.[1];
  const cookie = page.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  assert.ok(proof && cookie);
  const headers = { cookie, "x-molis-work-page-session": proof };
  const status = await queued(() => f.request(f.prefix + route + "/click", { method: "POST", authorized: false, headers, body: { owner_plugin_id: INBOX, target: card } })
    .then(response => response.status, () => "disconnected"), async () => {
    assert.equal((await f.request("/api/web-session", { method: "DELETE", authorized: false, headers })).status, 200);
  });
  assert.ok(status !== 200, `a revoked page could still restore (${status})`);
  assert.deepEqual(await members(f), before);
  assert.equal(memberEvents(f).length, events, "neither a replaced installation nor a revoked page left a membership event");
  assert.equal(record().state, "installed");
});

test("S-surface-composition SCS-12 a restore saved before its Runtime switch failed answers Projects' 503, and the card is not retried", { timeout: 60_000 }, async t => {
  let fail = false;
  const origStart = PluginHostExecutor.prototype.start;
  t.mock.method(PluginHostExecutor.prototype, "start", async function (this: PluginHostExecutor, ...args: Parameters<PluginHostExecutor["start"]>) {
    // Fail the switch once, at the executor shared by immediate and deferred package startup.
    if (fail && args[0].manifest.plugin_uuid === inbox.manifest.plugin_uuid) {
      fail = false;
      throw new Error("fixture Inbox start failed");
    }
    return origStart.apply(this, args);
  });
  const f = await fixture(t);
  const card = await removedInbox(f), events = memberEvents(f).length;
  fail = true;
  const answer = await json<{ code: string; details: { committed: boolean; membership?: VersionedPartitionPluginMembership } }>(await f.click(INBOX, card), 503);
  assert.equal(answer.code, "host.project_plugins_refresh_failed");
  assert.equal(answer.details.committed, true);
  const saved = await members(f);
  assert.deepEqual(answer.details.membership, { partition_id: f.project.project_id, ...saved });
  assert.ok(saved.plugins.includes(builtinPluginUuid("inbox")), "the choice is saved although the switch did not finish");
  assert.equal(memberEvents(f).length, events + 1);
  await json(await f.click(INBOX, card), 409);
  assert.equal(memberEvents(f).length, events + 1, "a retry with the shown card writes nothing");
  assert.equal(fail, false, "the switch's start was the one that failed");
  assert.equal((await f.request(f.prefix + "/")).status, 200);
  const { record } = await inboxRecords(f);
  assert.equal(record().state, "running", "reopening the project page repairs only the Runtime");
  assert.deepEqual(await members(f), saved);
});


test("Recent excludes an undeclared blocked source before HTTP gathering so the other Home slices render", { timeout: 30_000 }, async t => {
  const f = await fixture(t, "undeclared"); await f.warm();
  const home = await f.read();
  assert.equal(findCard(home, f.dual.id)?.state, "ok");
  assert.equal(f.eventReads(), 0, "the work-line-only promise is never entered by Home");
});

test("Recent displays fast declared events and refreshes their slice while another declared source is still pending", { timeout: 30_000 }, async t => {
  const f = await fixture(t, "declared"); await f.warm();
  const page = await fetch(f.origin + "/settings/appearance");
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(await page.text())?.[1];
  const cookie = page.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  assert.ok(proof && cookie);
  const read = (body: unknown) => f.request(f.prefix + route, { method: "POST", authorized: false,
    headers: { cookie, "x-molis-work-page-session": proof }, body }).then(response => json<SurfaceHomeDisplay>(response));
  const events = pluginPagesFor(f.home).events, notified = deferred();
  const late = events.late.bind(events);
  t.mock.method(events, "late", (...args: Parameters<typeof late>) => {
    late(...args);
    if (args[0].plugin_uuid === f.dual.id && args[1] === "home") notified.resolve();
  });
  try {
    const initial = await read({});
    assert.equal(findCard(initial, f.dual.id)?.state, "ok");
    assert.deepEqual(initial.recent?.events.map(event => event.event_id), ["fast"]);
    assert.equal(f.eventReads(), 1);
    const slice = (plugin: string) => read({ slice: plugin, slice_partition: f.project.project_id });
    const update = replaceHomeSlice(initial, await slice(f.fast.id), f.fast.id, f.project.project_id);
    assert.deepEqual(update.recent?.events.map(event => event.event_id), ["fast"]);
    assert.equal(f.eventReads(), 1); assert.equal(f.fastReads(), 2);
    const stillPending = await slice(f.dual.id);
    assert.deepEqual(stillPending.recent?.events, [], "a repeated read before release leaves the handoff available");
    f.eventRelease.resolve(); await notified.promise;
    const recovered = replaceHomeSlice(update, await slice(f.dual.id), f.dual.id, f.project.project_id);
    assert.deepEqual(recovered.recent?.events.map(event => event.event_id), ["fast", "slow"]);
    assert.equal(f.eventReads(), 1, "the late answer was picked up without repeating the query");
    assert.equal(f.fastReads(), 2, "the late refresh left the other installation alone");
  } finally { f.eventRelease.resolve(); }
});
