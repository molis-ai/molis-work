import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import assert from "node:assert/strict";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONTINUE_JOB, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ExtensionHost, PARTITION_PLUGIN_IDLE_MS, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { createPluginBackgroundClient, currentPluginInvocation, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { jobProbe } from "./fixtures/plugin-jobs.js";
import { codeBundle, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, packageAuthor } from "./fixtures/code-package.js";
import { caller as packageCaller, installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { partitionStop } from "./fixtures/partition-stop.js";
import { deferred, partitionInstallation, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";

// S-52 (PG-038): the jobs an activation keeps (`services.background.keep`) belong to the installation, not to the call that kept them.
// A plugin runs in each partition (batch 109-3): these jobs are kept by the probe's instance in the project its call names.

/**
 * The probe in projects of an isolated Home behind the actual Host, started in each. `actions` calls the way that project's page does:
 * the caller's project names which one. `stored` reads a project's instance storage; `platform` and `install_id` are the first project's.
 */
async function partitionJobs(t: TestContext, probe: ReturnType<typeof jobProbe>, names: readonly string[] = ["p1"]) {
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [partitionStop(probe).definition] } });
  const spaces = new Map<string, Awaited<ReturnType<typeof f.project>>>();
  for (const name of names) {
    const space = await f.project(name);
    spaces.set(name, space);
    await f.host.inspectActions(person(probe.permissions, space.project_id), space.reference);
  }
  const space = (name = names[0]!) => spaces.get(name)!;
  const byId = (projectId: string | null) => [...spaces.values()].find(item => item.project_id === projectId)!;
  const { platform, install } = await partitionInstallation(f.host, space(), probe.id);
  const actions = { invoke: (caller: ActionCallContext, action: ActionReference, input: unknown) => f.host.actionClient(byId(caller.project_id).reference).invoke(caller, action, input) };
  const caller = (name?: string) => person(probe.permissions, space(name).project_id);
  const stored = (key: string, name?: string) => probe.contexts.findLast(context => context.project_id === space(name).project_id)!.services!.storage!.get(key);
  /** Deletes the project the way its settings do; resolves once the deletion returned. */
  const remove = async (name: string) => {
    const response = await f.request(`/api/settings/projects/${space(name).project_id}/delete`, { method: "POST", body: { delete_confirmed: true, idempotency_key: `activation-jobs-${name}` } });
    assert.equal(response.status, 200, await response.clone().text());
    return true;
  };
  /** A closed project's storage, read by the instance that opening it again starts. */
  const reopenedStored = async (key: string, name?: string) => {
    await f.host.inspectActions(person(probe.permissions, space(name).project_id), space(name).reference);
    return stored(key, name);
  };
  const platformOf = async (name: string) => (await f.host.withProject(space(name).reference, runtime => runningPluginPlatform(runtime.store, space(name).project_id, probe.id)))!;
  return { f, home: f.home, host: f.host, actions, caller, space, stored, reopenedStored, remove, platform, platformOf, install_id: install.install_id };
}

/** Changes the installation's record over a connection of its own, as another process would. */
function changeRecord(home: string, installId: string, change: (record: PluginInstanceRecord) => PluginInstanceRecord) {
  const db = new DatabaseSync(join(home, "home", "home.db"));
  try { const records = new SqlitePluginRuntimeRepository(db); records.save(change(records.get(installId)!)); } finally { db.close(); }
}

/** A job that waits for `release`, then checks and writes `result.<id>`; `finished` settles however it ends. */
function held(probe: ReturnType<typeof jobProbe>, onEnter = () => {}) {
  const release = deferred(), finished = deferred();
  probe.behavior.work = async (context, control, id) => {
    onEnter();
    try { await release.promise; await control.beforeEffect(); context.services!.storage!.set(`result.${id}`, control.job); } finally { finished.resolve(); }
  };
  return { release, finished };
}

test("S-52 PG-038 a call that has not passed its last authority check keeps no job: before its check, after a refused one, or as a query", async t => {
  const probe = jobProbe("jobprobe", "project"), { actions, caller } = await partitionJobs(t, probe);
  probe.behavior.order = "unchecked";
  await assert.rejects(actions.invoke(caller(), probe.keep, { id: "unchecked" }), { code: "plugin.background_job_unchecked" });
  probe.behavior.order = "despite";
  for (const mode of ["cancelled", "revoked"] as const) {
    const controller = new AbortController();
    let permitted = true;
    probe.behavior.beforeCheck = async () => { if (mode === "cancelled") controller.abort(); else permitted = false; };
    await assert.rejects(actions.invoke({ ...caller(), signal: controller.signal,
      assert_authority_current: () => { if (!permitted) throw new ActionError("actions.forbidden", "caller revoked", { text_key: "" }); } }, probe.keep, { id: mode }),
    { code: "plugin.background_job_unchecked" });
  }
  assert.equal(probe.refused.length, 2, "both calls were refused at their own check");
  probe.behavior.beforeCheck = async () => {}; probe.behavior.order = "checked";
  await assert.rejects(actions.invoke(caller(), probe.peek, { id: "query" }), { code: "plugin.background_job_origin" });
  assert.equal(probe.kept.length, 0, "nothing was kept");
  for (const id of ["unchecked", "cancelled", "revoked", "query"]) assert.equal(probe.stored(`result.${id}`), null);
});

for (const mode of ["cancelled", "revoked"] as const) {
  test(`S-52 PG-038 a call ${mode} after it passed its last authority check keeps no job: keep() asks the call again`, async t => {
    const probe = jobProbe("jobprobe", "project"), controller = new AbortController();
    let permitted = true;
    probe.behavior.beforeKeep = async () => { if (mode === "cancelled") controller.abort(new ActionError("actions.cancelled", "caller cancelled", { text_key: "" })); else permitted = false; };
    const { actions, caller } = await partitionJobs(t, probe);
    await assert.rejects(actions.invoke({ ...caller(), signal: controller.signal,
      assert_authority_current: () => { if (!permitted) throw new ActionError("actions.forbidden", "caller revoked", { text_key: "" }); } }, probe.keep, { id: mode }),
    { code: mode === "cancelled" ? "actions.cancelled" : "actions.forbidden" });
    assert.equal(probe.kept.length, 0, "the call had passed its check once, and still kept nothing");
    assert.equal(probe.controls.length, 0); assert.equal(probe.stored(`result.${mode}`), null);
  });
}

test("S-52 a job a call keeps, and the job that one keeps, are still for the piece of work the call was made for, and for the plugins and the model given what it answers", async t => {
  const probe = jobProbe("jobforwork", "project"), over = deferred(), seen: unknown[] = [], piece = { plugin_uuid: "workflows", work: "run-1" };
  const note = () => { const now = currentPluginInvocation()?.caller as ActionCallContext | undefined; seen.push([now?.pieces_of_work, now?.answers_plugins, now?.for_model]); };
  probe.behavior.work = async context => { note(); context.services!.background!.keep("resume", async () => { note(); over.resolve(); }); };
  const { actions, caller } = await partitionJobs(t, probe);
  await actions.invoke({ ...caller(), pieces_of_work: [piece], answers_plugins: ["asker"] }, probe.keep, { id: "worked" });
  await over.promise;
  assert.deepEqual(seen, [[[piece], ["asker"], undefined], [[piece], ["asker"], undefined]], "what they change is not taken for somebody else's change");
  // What the person keeps from AI stays kept in a job an AI's call left (S-52): it reads for the model that asked, however long after.
  const later = deferred(); seen.length = 0;
  probe.behavior.work = async context => { note(); context.services!.background!.keep("resume", async () => { note(); later.resolve(); }); };
  await actions.invoke({ ...caller(), for_model: true }, probe.keep, { id: "for-a-model" });
  await later.promise;
  assert.deepEqual(seen, [[undefined, undefined, true], [undefined, undefined, true]]);
});

test("S-52 PG-038 a job stopped with its deleted project keeps no successor there, and nothing is written", async t => {
  const probe = jobProbe("jobsuccessor", "project"), entered = deferred(), release = deferred(), tried = deferred();
  let refusal: unknown, successor: { done: Promise<void> } | undefined;
  probe.behavior.work = async (context, _control, id) => {
    entered.resolve(); await release.promise;
    try {
      successor = context.services!.background!.keep("resume", async control => { context.services!.storage!.set(`result.${id}-next`, control.job); });
    } catch (error) { refusal = error; } finally { tried.resolve(); }
  };
  const { actions, caller, remove } = await partitionJobs(t, probe);
  await actions.invoke(caller("p1"), probe.keep, { id: "p1" }); await entered.promise;
  const clearing = remove("p1");
  await assert.rejects(probe.kept[0]!.done, { code: "actions.cancelled" });
  release.resolve(); await tried.promise; await successor?.done.catch(() => undefined);
  assert.equal(await clearing, true);
  assert.equal(successor, undefined, "the stopped job kept nothing");
  assert.equal((refusal as { code?: string } | undefined)?.code, "actions.cancelled");
  assert.equal(probe.kept.length, 1, "the deleted project's instance kept no successor, so nothing wrote `result.p1-next`");
});

test("S-52 PG-038 a call under way when its project is deleted keeps no job there, and a call begun after in another project keeps its own", async t => {
  const probe = jobProbe("jobdeleting", "project"), waiting = deferred(), go = deferred();
  // A queued call holds its project's line, and closing the project waits for it; a concurrent one (a call that waits on something outside)
  // is what closing cancels as it starts (`local-host-project-line`), so the call under way is one.
  (probe.keep.action as { scheduling?: string }).scheduling = "concurrent";
  let signal: AbortSignal | undefined;
  probe.behavior.beforeKeep = async caller => { signal = caller.signal; waiting.resolve(); await go.promise; };
  const { actions, caller, remove, stored } = await partitionJobs(t, probe, ["p1", "p2"]);
  const underway = actions.invoke(caller("p1"), probe.keep, { id: "underway" });
  await waiting.promise;
  // The call goes on only once the deletion has given it up (its signal aborted): it then tries to keep its job.
  const deleting = remove("p1");
  await new Promise<void>(resolve => { if (signal!.aborted) resolve(); else signal!.addEventListener("abort", () => resolve(), { once: true }); });
  go.resolve();
  // The probe runs in the project's partition (batch 109-3), so the call under way is given up with the project line's own closing reason.
  await assert.rejects(underway, { code: "host.project_closing" });
  assert.equal(await deleting, true);
  assert.equal(probe.kept.length, 0, "the call had passed its check before the project went, and still kept nothing there");
  probe.behavior.beforeKeep = async () => {};
  assert.equal(await actions.invoke(caller("p2"), probe.keep, { id: "after" }), "kept");
  await probe.kept[0]!.done;
  assert.equal(stored("result.underway", "p2"), null); assert.equal(stored("result.after", "p2"), "follow");
});

test("S-52 PG-038 outside every action and job a job is kept only while start() runs, not after it returned nor from a timer it set", async t => {
  const probe = jobProbe("jobprobe", "project"), later = deferred(), tried = deferred();
  let late: unknown;
  probe.behavior.onStart = (_context, keep) => {
    keep("resume", "resumed");
    void later.promise.then(() => { try { keep("follow", "late"); } catch (error) { late = error; } tried.resolve(); });
  };
  await partitionJobs(t, probe);
  await probe.kept[0]!.done;
  assert.equal(probe.stored("result.resumed"), "resume");
  later.resolve(); await tried.promise;
  assert.equal((late as { code?: string } | undefined)?.code, "plugin.background_job_origin");
  assert.throws(() => probe.contexts.at(-1)!.services!.background!.keep("follow", async () => {}), { code: "plugin.background_job_origin" });
  assert.equal(probe.kept.length, 1);
});

test("S-52 PG-038 only a job the Manifest declares is kept, and a declaration may only name permissions the Manifest declares", async t => {
  const probe = jobProbe("jobprobe", "project"), { actions, caller } = await partitionJobs(t, probe);
  await assert.rejects(actions.invoke(caller(), probe.keep, { id: "other", job: "undeclared" }), { code: "plugin.background_undeclared" });
  assert.equal(probe.kept.length, 0);
  const manifest = probe.definition.manifest, job = { job_id: "follow", reason: "跟到底", permissions: ["storage:private"] };
  assert.throws(() => parsePluginManifest({ ...manifest, background: { jobs: [{ ...job, permissions: ["undeclared:write"] }] } }), declarationRefusal(/undeclared permission/u));
  assert.throws(() => parsePluginManifest({ ...manifest, background: { jobs: [job, job] } }), declarationRefusal(/Background job is repeated/u));
  assert.throws(() => parsePluginManifest({ ...manifest, background: { jobs: [{ ...job, reason: " " }] } }), declarationRefusal(/purpose/u));
});

test("S-52 PG-038 stopping the plugin stops its jobs, and the platform refuses a write after that even when the job never asks", async t => {
  const probe = jobProbe("jobprobe", "project"), entered = deferred(), release = deferred(), wrote = deferred();
  let refusal: unknown;
  probe.behavior.work = async (context, _control, id) => {
    entered.resolve(); await release.promise;
    try { context.services!.storage!.set(`result.${id}`, "late"); } catch (error) { refusal = error; } finally { wrote.resolve(); }
  };
  const { actions, caller, platform, install_id } = await partitionJobs(t, probe);
  assert.equal(await actions.invoke(caller(), probe.keep, { id: "stopped" }), "kept");
  await entered.promise;
  const stopped = assert.rejects(probe.kept[0]!.done, { code: "actions.plugin_unavailable" });
  await platform.runtime.stop(install_id); await stopped;
  assert.equal(probe.controls[0]!.signal.aborted, true);
  await assert.rejects(probe.controls[0]!.beforeEffect(), { code: "actions.expired" });
  release.resolve(); await wrote.promise;
  assert.ok(refusal instanceof Error && "code" in refusal, "the platform's storage refused the stopped job's write itself");
  await platform.supervisor.restart(probe.id);
  assert.equal(probe.stored("result.stopped"), null);
});

test("S-52 PG-038 the person turning the job's permission off stops it on the shared check, and its beforeEffect refuses", async t => {
  const probe = jobProbe("jobprobe", "project"), entered = deferred(), { release, finished } = held(probe, () => entered.resolve());
  const { host, actions, caller, space } = await partitionJobs(t, probe);
  await actions.invoke(caller(), probe.keep, { id: "revoked" }); await entered.promise;
  // Batch 113 P3 (统筹 12-05): storage:private is the Host's one permission service's to answer, not the installation record's; the person's
  // switch there is what stops the waiting job (C-09).
  const partitionId = space().project_id, theirs = { principal: { kind: "human", entry: "workbench" }, project_id: partitionId } as const;
  const toggle = (enabled: boolean) => host.permissions!.service.patchToggle(theirs,
    { scope: { kind: "partition", partitionId }, subjectKey: `plugin:${probe.id}`, capability: capability.service("storage:private"), enabled });
  const stopped = assert.rejects(probe.kept[0]!.done, { code: "plugin.grant_denied" }), since = Date.now();
  await toggle(false);
  await stopped;
  assert.ok(Date.now() - since < 2_000, "the job heard of it while it was still waiting");
  assert.throws(() => probe.controls[0]!.assert_authority_current(), { code: "actions.expired" });
  await toggle(true);
  release.resolve(); await finished.promise;
  assert.equal(probe.stored("result.revoked"), null, "turning it on again does not bring the stopped job back");
});

test("S-52 PG-038 a job of another installation generation or an earlier activation writes nothing, and the next start() keeps its own", async t => {
  const probe = jobProbe("jobprobe", "project"), entered = deferred();
  let starts = 0;
  probe.behavior.onStart = (_context, keep) => { if (starts++) keep("resume", `resumed-${starts}`); };
  const release0 = deferred(), finished0 = deferred(), release1 = deferred(), finished1 = deferred();
  probe.behavior.work = async (context, control, id) => {
    const release = id === "replaced" ? release0 : release1;
    const finished = id === "replaced" ? finished0 : finished1;
    if (id === "replaced") entered.resolve();
    try { await release.promise; await control.beforeEffect(); context.services!.storage!.set(`result.${id}`, control.job); } finally { finished.resolve(); }
  };
  t.after(() => { release0.resolve(); release1.resolve(); });
  const { home, actions, caller, platform, install_id } = await partitionJobs(t, probe);
  await actions.invoke(caller(), probe.keep, { id: "replaced" }); await entered.promise;
  const generation = platform.runtime.get(install_id)!.installation_generation;
  changeRecord(home, install_id, record => ({ ...record, installation_generation: `${generation}-other` }));
  // P1-11: with 200ms polling removed, the stale generation is refused synchronously at `beforeEffect()` with zero writes.
  release0.resolve();
  await assert.rejects(probe.kept[0]!.done, { code: "actions.forbidden" });
  await finished0.promise;
  changeRecord(home, install_id, record => ({ ...record, installation_generation: generation }));
  await actions.invoke(caller(), probe.keep, { id: "earlier" });
  await platform.supervisor.restart(probe.id);
  await assert.rejects(probe.kept[1]!.done, { code: "actions.plugin_unavailable" });
  await assert.rejects(probe.controls[0]!.beforeEffect(), { code: "actions.expired" });
  await assert.rejects(probe.controls[1]!.beforeEffect(), { code: "actions.expired" });
  release1.resolve(); await finished1.promise;
  probe.behavior.work = async (context, control, id) => { await control.beforeEffect(); context.services!.storage!.set(`result.${id}`, control.job); };
  await probe.kept[2]!.done;
  assert.equal(probe.stored("result.resumed-2"), "resume", "the new activation's start() kept a job of its own");
  assert.equal(probe.stored("result.replaced"), null); assert.equal(probe.stored("result.earlier"), null);
});

test("S-52 PG-038 closing a project stops the jobs a plugin kept there, and its jobs in another project run on", { timeout: 60_000 }, async t => {
  const probe = jobProbe("jobprojects", "project"), entered = deferred();
  let waiting = 0;
  const releases = new Map<string, ReturnType<typeof deferred>>();
  probe.behavior.work = async (context, control, id) => {
    const release = deferred(); releases.set(id, release);
    if (++waiting === 2) entered.resolve();
    await release.promise; await control.beforeEffect(); context.services!.storage!.set(`result.${id}`, control.job);
  };
  t.after(() => { for (const release of releases.values()) release.resolve(); });
  const { f, actions, caller, space, stored, reopenedStored } = await partitionJobs(t, probe, ["Closed project", "Open project"]);
  const closed = space("Closed project"), open = space("Open project");
  for (const name of ["Closed project", "Open project"]) {
    assert.equal(await actions.invoke(caller(name), probe.keep, { id: space(name).project_id }), "kept");
  }
  await entered.promise;
  const control = (projectId: string) => probe.controls.find(item => item.project_id === projectId)!;
  const closing = f.host.closeProject(closed.reference);
  await assert.rejects(probe.kept[0]!.done, { code: "actions.cancelled" });
  assert.equal(control(closed.project_id).signal.aborted, true); assert.equal(control(open.project_id).signal.aborted, false);
  releases.get(closed.project_id)!.resolve();
  // D0039-05: closing must finish while the other project's work is still held.
  assert.equal(await Promise.race([closing, setTimeout(2_000, "blocked-by-other-project")]), true);
  assert.equal(control(open.project_id).signal.aborted, false);
  releases.get(open.project_id)!.resolve(); await probe.kept[1]!.done;
  assert.equal(await reopenedStored(`result.${closed.project_id}`, "Closed project"), null);
  assert.equal(stored(`result.${open.project_id}`, "Open project"), "follow");
});

test("D0039-01 S-52 closing a project waits for the real job cleanup after its cancelled done settles", { timeout: 60_000 }, async t => {
  const probe = jobProbe("jobclosewait", "project"), entered = deferred();
  const { release, finished } = held(probe, () => entered.resolve());
  const { f, actions, caller, space, reopenedStored } = await partitionJobs(t, probe);
  await actions.invoke(caller(), probe.keep, { id: "close" });
  await entered.promise;
  const closing = f.host.closeProject(space().reference);
  try {
    await assert.rejects(probe.kept[0]!.done, { code: "actions.cancelled" });
    assert.equal(await Promise.race([closing.then(() => "closed"), setTimeout(200, "waiting")]), "waiting", "cancelled done is not proof that work exited");
  } finally { release.resolve(); }
  await finished.promise;
  assert.equal(await closing, true);
  assert.equal(await reopenedStored("result.close"), null, "the late work still cannot write");
});

test("D0039-02 S-52 deleting project data waits for actual job cleanup before returning", { timeout: 60_000 }, async t => {
  const probe = jobProbe("jobdeletewait", "project"), entered = deferred(), release = deferred(), finished = deferred();
  let refusal: unknown;
  probe.behavior.work = async (context, control, id) => {
    entered.resolve();
    try { await release.promise; await control.beforeEffect(); context.services!.storage!.set(`result.${id}`, control.job); }
    catch (error) { refusal = error; } finally { finished.resolve(); }
  };
  const { actions, caller, remove } = await partitionJobs(t, probe);
  await actions.invoke(caller(), probe.keep, { id: "delete" });
  await entered.promise;
  const clearing = remove("p1");
  try {
    await assert.rejects(probe.kept[0]!.done, { code: "actions.cancelled" });
    assert.equal(await Promise.race([clearing.then(() => "cleared"), setTimeout(200, "waiting")]), "waiting", "deletion waits beyond the handle's cancellation");
  } finally { release.resolve(); }
  await finished.promise;
  assert.equal(await clearing, true);
  assert.ok(refusal instanceof Error, "the late work's own check refused, so it wrote nothing");
});

test("D0039-04 S-52 project plugin activation jobs also finish before the project store closes", { timeout: 60_000 }, async t => {
  const probe = partitionStop(jobProbe("projectjobcleanup", "project")), entered = deferred();
  const { release, finished } = held(probe, () => entered.resolve());
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const project = await f.project("Project activation cleanup");
  await f.host.actionClient(project.reference).invoke(person(probe.permissions, project.project_id), probe.keep, { id: "project" });
  await entered.promise;
  const closing = f.host.closeProject(project.reference);
  try {
    await assert.rejects(probe.kept[0]!.done, { code: "actions.cancelled" });
    assert.equal(await Promise.race([closing.then(() => "closed"), setTimeout(200, "waiting")]), "waiting");
  } finally { release.resolve(); }
  await finished.promise;
  assert.equal(await closing, true);
});

test("S-52 PG-038 deleting a project stops the jobs kept there, and only those", async t => {
  const probe = jobProbe("jobdeletion", "project"), entered = deferred();
  let waiting = 0;
  const { release } = held(probe, () => { if (++waiting === 2) entered.resolve(); });
  const { actions, caller, space, stored, remove } = await partitionJobs(t, probe, ["p1", "p2"]);
  for (const project of ["p1", "p2"]) await actions.invoke(caller(project), probe.keep, { id: project });
  await entered.promise;
  const clearing = remove("p1");
  await assert.rejects(probe.kept[0]!.done, { code: "actions.cancelled" });
  const control = (name: string) => probe.controls.find(item => item.project_id === space(name).project_id)!;
  assert.equal(control("p1").signal.aborted, true); assert.equal(control("p2").signal.aborted, false);
  release.resolve(); await Promise.allSettled(probe.kept.map(job => job.done));
  assert.equal(await clearing, true);
  await assert.rejects(control("p1").beforeEffect(), { code: "actions.expired" }, "the deleted project's job may write nothing");
  assert.equal(stored("result.p2", "p2"), "follow");
});

test("S-52 PG-038 closing the Home stops every job, and none writes after", async t => {
  const probe = jobProbe("jobprobe", "project"), entered = deferred();
  let waiting = 0;
  const { release } = held(probe, () => { if (++waiting === 2) entered.resolve(); });
  const { home, host, actions, caller, space } = await partitionJobs(t, probe);
  for (const id of ["one", "two"]) await actions.invoke(caller(), probe.keep, { id });
  await entered.promise;
  // Closing stops both jobs first, then waits for their work to exit (D0039-01): the work is let go once both were stopped.
  const closing = host.close();
  try {
    for (const job of probe.kept) await assert.rejects(job.done, { code: "actions.cancelled" });
    assert.deepEqual(probe.controls.map(control => control.signal.aborted), [true, true]);
  } finally { release.resolve(); }
  await closing; await Promise.allSettled(probe.kept.map(job => job.done));
  const reopened = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [probe.definition] } });
  try {
    await reopened.inspectActions(caller(), space().reference);
    assert.equal(probe.stored("result.one"), null); assert.equal(probe.stored("result.two"), null);
  } finally { await reopened.close(); }
});

for (const mode of ["cancelled", "revoked"] as const) {
  test(`S-52 PG-038 A2 C-09 a call ${mode} after its last authority check aborts its kept job with zero writes`, async t => {
    const probe = jobProbe("jobprobe", "project"), controller = new AbortController(), entered = deferred(), { release, finished } = held(probe, () => entered.resolve());
    t.after(() => release.resolve());
    let permitted = true;
    const { actions, caller } = await partitionJobs(t, probe);
    assert.equal(await actions.invoke({ ...caller(), signal: controller.signal,
      assert_authority_current: () => { if (!permitted) throw new ActionError("actions.forbidden", "caller revoked", { text_key: "" }); } }, probe.keep, { id: mode }), "kept");
    await entered.promise;
    if (mode === "cancelled") {
      controller.abort(new ActionError("actions.cancelled", "caller cancelled", { text_key: "" }));
      assert.equal(probe.controls[0]!.signal.aborted, true, "cancelling the originating call immediately aborts the kept job (C-09)");
      await assert.rejects(probe.kept[0]!.done, { code: "actions.cancelled" });
      release.resolve(); await finished.promise;
    } else {
      permitted = false;
      release.resolve();
      await assert.rejects(probe.kept[0]!.done, { code: "actions.forbidden" });
      await finished.promise;
    }
    assert.equal(probe.stored(`result.${mode}`), null, "C-09 A2: cancelled or revoked originating call leaves zero job writes");
  });
}

test("S-52 S-continuation-start the job the platform runs for a session answers to no call, even when it is asked for from inside one", async t => {
  const probe = jobProbe("jobprobe", "project"), controller = new AbortController(), entered = deferred(), release = deferred();
  t.after(() => release.resolve());
  const manifest = probe.definition.manifest, start = probe.definition.start;
  probe.definition.manifest = { ...manifest, background: { jobs: [...manifest.background!.jobs!, { job_id: CONTINUE_JOB, reason: "会话等的事有了结果，接着开下一轮", permissions: ["storage:private"] }] } };
  probe.definition.start = async context => ({ ...await start(context), onContinue: async (session, control) => {
    entered.resolve(); await release.promise; await control.beforeEffect(); context.services!.storage!.set("result.went-on", control.job);
    return { run: { run_id: "r2", session_id: session.session_id } };
  } });
  const { actions, caller, platform, install_id, stored } = await partitionJobs(t, probe);
  // A wait can end inside a call of the plugin's own (it stopped the command the session waited on), after that call's authority check.
  let answer: ReturnType<typeof platform.continueRound> | undefined;
  probe.behavior.beforeKeep = async () => {
    answer = platform.continueRound({ plugin_id: probe.id, install_id }, { runtime_id: "prologue", session_id: "s", request_key: "k", wait_id: "w" }, true);
    void answer.catch(() => undefined);
    await entered.promise;
  };
  await actions.invoke({ ...caller(), signal: controller.signal }, probe.keep, { id: "call" });
  controller.abort(new ActionError("actions.cancelled", "caller cancelled", { text_key: "" }));
  release.resolve();
  assert.deepEqual(await answer, { run: { run_id: "r2", session_id: "s" } });
  assert.equal(stored("result.went-on"), CONTINUE_JOB);
});

test("S-52 PG-038 A2 C-09 a job kept through MCP aborts immediately when the grant is revoked, while an unrevoked job runs as the installation", { timeout: 30_000 }, async t => {
  const probe = partitionStop(jobProbe("jobmcp", "project"));
  const entered = new Map<string, ReturnType<typeof deferred>>();
  const releases = new Map<string, ReturnType<typeof deferred>>();
  const finished = new Map<string, ReturnType<typeof deferred>>();
  for (const id of ["mcp-revoked", "mcp-allowed"]) {
    entered.set(id, deferred()); releases.set(id, deferred()); finished.set(id, deferred());
  }
  t.after(() => { for (const r of releases.values()) r.resolve(); });
  const outcomes: { note?: unknown; mcp?: unknown } = {};
  probe.behavior.work = async (context, control, id) => {
    entered.get(id)!.resolve(); await releases.get(id)!.promise;
    try {
      await control.beforeEffect(); context.services!.storage!.set(`result.${id}`, control.job);
      outcomes.note = await context.services!.actions!.invoke(probe.note, { id });
      outcomes.mcp = await context.services!.actions!.invoke(probe.mcpOnly, { id }).catch((error: unknown) => error);
    } finally { finished.get(id)!.resolve(); }
  };
  const f = await openTestHome(t, { host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await f.createProject("Jobs through MCP");
  await f.host.inspectActions(person(probe.permissions, project.project_id), project.reference);
  const actor = "runtime:job-client";
  await f.grant(actor, project.project_id, [probe.keep]);
  const { client, caller } = await f.mcp(actor, project.project_id);

  // Unrevoked MCP-kept job runs as the installation: no MCP-only action, no audit record of the client.
  assert.equal(await client.invoke(caller, probe.keep, { id: "mcp-allowed" }), "kept");
  await entered.get("mcp-allowed")!.promise;
  releases.get("mcp-allowed")!.resolve();
  await finished.get("mcp-allowed")!.promise;
  await probe.kept[0]!.done;
  assert.equal(probe.stored("result.mcp-allowed"), "follow");
  assert.equal(outcomes.note, "noted");
  assert.ok(outcomes.mcp instanceof Error, "an action offered only to MCP is out of the installation's reach");
  assert.deepEqual(probe.noted.map(item => [item.actor_id, item.audience]), [[LOCAL_PERSON_ACTOR_ID, "plugin"]], "the installation called, not the MCP client");
  const rows = readFileSync(join(f.home, "logs", "action-calls.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { capability_id: string; actor_id: string; audience: string; call_id: string });
  const kept = rows.find(row => row.capability_id === probe.keep.capability_id)!, made = rows.filter(row => [probe.note.capability_id, probe.mcpOnly.capability_id].includes(row.capability_id));
  assert.equal(kept.actor_id, actor); assert.ok(made.length >= 1);
  for (const row of made) {
    assert.notEqual(row.actor_id, actor); assert.equal(row.audience, "plugin"); assert.notEqual(row.call_id, kept.call_id, "the job is an operation of its own");
  }

  // C-09 A2: revoking the MCP grant immediately aborts the kept job via event-driven onRevoked (zero polling, zero writes).
  assert.equal(await client.invoke(caller, probe.keep, { id: "mcp-revoked" }), "kept");
  await entered.get("mcp-revoked")!.promise;
  const aborted = assert.rejects(probe.kept[1]!.done, { code: "mcp.action_revoked" });
  await f.revoke(actor, project.project_id, [probe.keep]);
  await aborted;
  assert.equal(probe.controls[1]!.signal.aborted, true, "MCP grant revocation immediately aborts kept job");
  releases.get("mcp-revoked")!.resolve();
  await finished.get("mcp-revoked")!.promise;
  assert.equal(probe.stored("result.mcp-revoked"), null, "C-09 A2: revoked MCP job writes nothing");
  assert.equal(probe.noted.length, 1, "C-09 A2: revoked MCP job triggers no follow-on action");
});

// B103-01: a project with a job a command kept in it is not put to sleep; its plugin platform says so per project, and no longer once it
// ends. A job the activation's start() keeps (a standing loop every opening keeps again) does not hold the project open.
test("B103-01 a job a command kept counts as work running in its project, and only there, until it ends", async t => {
  const probe = jobProbe("jobliveness", "project"), { release, finished } = held(probe);
  const { actions, caller, space, platformOf } = await partitionJobs(t, probe, ["p1", "p2"]);
  const working = async (name: string) => (await platformOf(name)).hasProjectWork(space(name).project_id);
  assert.equal(await working("p1"), false);
  await actions.invoke(caller("p1"), probe.keep, { id: "p1" });
  assert.equal(await working("p1"), true, "the job runs in p1");
  assert.equal(await working("p2"), false, "and not in another project");
  release.resolve(); await finished.promise; await probe.kept[0]!.done.catch(() => undefined);
  await setTimeout(0);
  assert.equal(await working("p1"), false, "nothing runs once it ended");
});

test("S-52 a start after the first ends what the code before it kept, even a job that has not begun, and leaves the platform's own work", async t => {
  const enabled = deferred(), hold = deferred(), ran: string[] = [];
  let waits = true;
  const background = createPluginBackgroundClient({ install_id: "install-again", installation_generation: "g1", installationPermissions: [], assertActive: () => {}, requireGrant: () => {},
    jobs: { actor_id: LOCAL_PERSON_ACTOR_ID, plugin_uuid: "again", project_id: "p1", declarations: [{ job_id: "resume", reason: "Pick up", permissions: [] }],
      assertInstallationCurrent: () => {}, enabling: () => waits ? enabled.promise : undefined } });
  t.after(() => { hold.resolve(); background.close(); });
  const keep = (id: string) => background.client.keep("resume", async () => { ran.push(id); });
  const before = background.starting(() => keep("before"));
  await setTimeout(0);
  waits = false;
  const platform = background.runJob("continue", async () => { ran.push("platform"); await hold.promise; return "went on"; });
  await setTimeout(0);
  const again = background.starting(() => keep("again"));
  await assert.rejects(before.done, { code: "actions.plugin_unavailable" });
  await again.done;
  enabled.resolve(); hold.resolve();
  assert.equal(await platform, "went on");
  assert.deepEqual(ran, ["platform", "again"], "the job kept before never ran beside the new one");
});

/**
 * A package whose `start()` keeps a job, as Schedule, Goals, Git, Feed and Workflows do. The job notes that it ran, then stays (`standing`) or
 * ends. A standing one's `start()` also tries to keep one from a timer, which is too late (the function it hands over would hold the worker of
 * the other as in use). The list answers how often the job ran and what the timer heard; adding "exit" ends the worker inside the call.
 */
const startJobCode = (standing: boolean) => `export default {
  start(context) {
    const { storage, background } = context.services;
    let late = ${JSON.stringify(standing ? "" : "not tried")};
    background.keep("resume", async control => {
      await control.beforeEffect();
      storage.set("runs", String(Number(storage.get("runs") ?? "0") + 1));
      ${standing ? 'await new Promise(resolve => control.signal.addEventListener("abort", resolve, { once: true }));' : ""}
    });
    if (!late) setTimeout(() => { try { background.keep("resume", async () => {}); late = "kept"; } catch (error) { late = error.code; } }, 20);
    return { views: [], actions: [
      { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, handle: () => [{ id: "runs", text: storage.get("runs") ?? "0" }, { id: "late", text: late }] },
      { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.add)}, handle: (_caller, input) => { if (input.text === "exit") process.exit(1); return true; } },
    ] };
  },
};\n`;

async function startJobPackage(t: TestContext, standing: boolean) {
  const h = await installedPackageHost();
  t.after(() => h.close());
  const loads = t.mock.method(ExtensionHost.prototype, "load");
  await h.install(codeBundle(packageAuthor(), (files, manifest) => {
    files["index.mjs"] = startJobCode(standing);
    manifest.background = { jobs: [{ job_id: "resume", reason: "Pick up what was left", permissions: ["storage:private"] }] };
  }));
  const list = (await h.operation("notes.list"))!, add = (await h.operation("notes.add"))!;
  const read = async () => Object.fromEntries((await h.client.invoke(packageCaller, list, {}) as { id: string; text: string }[]).map(row => [row.id, row.text]));
  /** What the package says once the job of its `start`th start ran and its timer fired: what earlier ones counted is still kept until then. */
  const settled = async (start: number) => {
    for (let turn = 0; ; turn++) {
      const said = await read();
      if (said.late && Number(said.runs) >= start) return said;
      assert.ok(turn < 200, `the job and the timer answered: ${JSON.stringify(said)}`);
      await setTimeout(25);
    }
  };
  const own = () => loads.mock.calls.filter(call => call.arguments[2].plugin_uuid === PACKAGE_PLUGIN_ID);
  return { h, settled, starts: () => own().length, extensionHost: () => own().at(-1)!.this as ExtensionHost,
    exit: () => h.client.invoke(packageCaller, add, { text: "exit" }) };
}

test("S-52 a plugin whose worker ended starts again on its next call: its start() keeps its job once, and still none after it returned", sandboxTimeout, async t => {
  const { settled, starts, exit } = await startJobPackage(t, true);
  assert.deepEqual(await settled(1), { runs: "1", late: "plugin.background_job_origin" });
  for (const round of [2, 3]) {
    await assert.rejects(exit(), { code: "extension_host.plugin_stopped" });
    assert.deepEqual(await settled(round), { runs: String(round), late: "plugin.background_job_origin" });
    assert.equal(starts(), round, "one start for each worker that ended");
  }
});

test("S-52 a plugin started afresh because the computer changed zones keeps its start() job again, once", sandboxTimeout, async t => {
  const kept = process.env.TZ;
  t.after(() => { if (kept === undefined) delete process.env.TZ; else process.env.TZ = kept; });
  process.env.TZ = "Asia/Shanghai";
  const log: HostLogEntry[] = [];
  t.after(captureHostLog(log));
  const { settled, starts, extensionHost } = await startJobPackage(t, false);
  assert.deepEqual(await settled(1), { runs: "1", late: "not tried" });
  process.env.TZ = "America/Los_Angeles";
  // A worker still answering waits for a later sweep.
  for (let turn = 0; starts() < 2; turn++) {
    assert.ok(turn < 200, "the idle plugin was started afresh");
    await extensionHost().sweepIdle(Date.now() - PARTITION_PLUGIN_IDLE_MS);
    await setTimeout(25);
  }
  assert.deepEqual(await settled(2), { runs: "2", late: "not tried" });
  assert.equal(starts(), 2, "the sweep's own start served, and the call after it needed no other");
  assert.deepEqual(log.filter(entry => entry.event === "plugin_renew_failed"), [], "nor did any shipped plugin of the project fail to start again");
});
