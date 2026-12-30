import { HOST_CODE_OWNERS, PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MemoryPluginRuntimeRepository, PluginRuntime, PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import m_in_process_host_assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as m_in_process_host_join } from "node:path";
import m_in_process_host_test from "node:test";
import { ActionError as m_in_process_host_ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { homeProbePlugin, probePlugin } from "./fixtures/probe-plugin.js";
import { preinstalled } from "./fixtures/preinstalled-fixture.js";
import { listedPackage, ownersOf } from "./fixtures/isolated-host.js";

// BL-588, S-75 ⑥ (RAC-990～993): no code runs in the Host's process unless the Host's own code admitted that very definition object; the
// release's preinstalled packages run in the extension process like every package (129-6 ②). The refusal is `plugin.in_process_denied`,
// before any record, consent or private data, and again before every start.

/** A package the release preinstalls whose Manifest declares no presentation (these Runtimes check none). */
const LISTED = PREINSTALLED_LIST.find(entry => !entry.manifest.presentation)!;

const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;

function manifest(pluginId = "62cafdef-3146-422c-9f75-e67835ffaa86"): PluginManifest {
  return { plugin_uuid: pluginId, name: "In-process fixture",
    publisher: { publisher_id: "inproc" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } };
}
/** A definition whose code runs in the Host's process (`execution` left at its default), counting how often that code was started. */
function inProcessDefinition(value = manifest(), starts: string[] = []): PluginDefinition {
  return { manifest: value, async start() { starts.push("start"); return { views: [] }; }, async stop() {} };
}
const sandboxedDefinition = (value = manifest()): PluginDefinition =>
  ({ manifest: value, execution: "sandbox", async start() { return { views: [] }; }, async stop() {} }) as PluginDefinition;

/** Everything an install may leave behind, so a refusal can be shown to leave none of it. */
function observed(admit?: Set<PluginDefinition>) {
  const repository = new MemoryPluginRuntimeRepository(), consents = new MemoryPluginConsentLedger(), effects: string[] = [];
  const privateData = { value: "kept" };
  const ledger = { record: (entry: Parameters<MemoryPluginConsentLedger["record"]>[0]) => { effects.push("consent"); return consents.record(entry); },
    consents: (id: string) => consents.consents(id), consent: (id: string) => consents.consent(id), revoke: (id: string, at: string) => consents.revoke(id, at) };
  const storage = { get: repository.get.bind(repository), list: repository.list.bind(repository), save: (r: PluginInstanceRecord) => { effects.push("save"); repository.save(r); } };
  const executor = { start: async (d: PluginDefinition, c: Parameters<PluginDefinition["start"]>[0]) => { effects.push("start"); return { contribution: await d.start(c) }; },
    stop: async (d: PluginDefinition, c: Parameters<NonNullable<PluginDefinition["stop"]>>[0]) => { effects.push("stop"); await d.stop?.(c); },
    uninstalled: () => { effects.push("uninstalled"); }, keptDataDiscarded: () => { effects.push("discard"); },
    capturePrivateData: () => { effects.push("capture"); return { ...privateData }; },
    restorePrivateData: (_installId: string, snapshot: unknown) => { effects.push("restore"); Object.assign(privateData, snapshot); } };
  const runtime = new PluginRuntime(storage, executor, { owners: HOST_CODE_OWNERS, consents: ledger, ...admit ? { inProcess: { admit } } : {} });
  const snapshot = () => ({ installs: runtime.list(), effects: [...effects], consents: runtime.list().flatMap(r => consents.consents(r.plugin_id)), privateData: { ...privateData } });
  return { runtime, repository, effects, privateData, snapshot };
}

for (const state of ["running", "disabled"] as const) {
  test(`RAC-990-UPGRADE-01 S-75 a ${state} install refuses an unadmitted upgrade before its callback, stop or private data`, async () => {
    const original = inProcessDefinition(), admit = new Set([original]), h = observed(admit);
    const { install } = h.runtime.install({ definition: original, deployment: "local", grants: [] });
    await h.runtime.start(install.install_id);
    if (state === "disabled") await h.runtime.stop(install.install_id);
    let starts = 0;
    const target: PluginDefinition = { ...inProcessDefinition({ ...manifest(), name: "In-process fixture, replacement" }),
      async start() { starts++; h.privateData.value = "upgraded"; return { views: [] }; } };
    const before = h.snapshot(), contribution = h.runtime.contribution(install.install_id);
    await assert.rejects(h.runtime.upgrade({ install_id: install.install_id, definition: target }), code("plugin.in_process_denied"));
    assert.equal(starts, 0, "the unadmitted code never starts");
    assert.deepEqual(h.snapshot(), before, "no stop, record, consent, capture or data mutation precedes the refusal");
    assert.equal(h.runtime.contribution(install.install_id), contribution, "the old live instance is unchanged");
    admit.add(target);
    const upgraded = await h.runtime.upgrade({ install_id: install.install_id, definition: target });
    assert.equal(upgraded.install.install_id, install.install_id);
    assert.equal(upgraded.install.state, state, "upgrading keeps the person's disabled state");
    assert.equal(starts, state === "running" ? 1 : 0);
    // User 2026-12-06 §5.4 (decision 70): validateUpgrade deleted, so replacing a disabled install does not run plugin code until enabled.
    assert.equal(h.privateData.value, state === "running" ? "upgraded" : "kept");
    await h.runtime.stop(install.install_id);
  });
}

test("RAC-990 S-75 a Runtime that admits no definition refuses code the Host does not own in its process, before any record, consent or data", () => {
  const h = observed(new Set());
  const before = h.snapshot();
  assert.throws(() => h.runtime.install({ definition: inProcessDefinition(manifest()), deployment: "local", grants: [] }), code("plugin.in_process_denied"));
  assert.deepEqual(h.snapshot(), before, "a refusal leaves no install, consent or effect");
  assert.deepEqual(h.runtime.list(), []);
});

test("RAC-990 S-75 nothing is exempt in the Host's process, a preinstalled plugin included; the release's own package and sandboxed definitions are not what the rule refuses", () => {
  const h = observed(new Set()), before = h.snapshot();
  assert.throws(() => h.runtime.install({ definition: inProcessDefinition(LISTED.manifest), deployment: "local" }), code("plugin.id_namespace_conflict"));
  assert.deepEqual(h.snapshot(), before, "a refusal leaves no install, consent or effect");
  assert.equal(h.runtime.install({ definition: preinstalled(inProcessDefinition(LISTED.manifest)), deployment: "local" }).install.execution, "sandbox");
  assert.equal(h.runtime.install({ definition: sandboxedDefinition(manifest("bd6899d5-6347-48e4-9e31-470ff3492e16")), deployment: "local", grants: [] }).install.execution, "sandbox");
});

test("RAC-991 S-75 a definition is admitted as the object the Host named, not by what it says or looks like", async () => {
  const starts: string[] = [], admitted = inProcessDefinition(manifest(), starts), lookalike = inProcessDefinition(manifest(), starts);
  const h = observed(new Set([admitted]));
  assert.throws(() => h.runtime.install({ definition: lookalike, deployment: "local", grants: [] }), code("plugin.in_process_denied"), "same manifest, another object");
  assert.throws(() => h.runtime.install({ definition: { ...admitted }, deployment: "local", grants: [] }), code("plugin.in_process_denied"), "a copy of the admitted object");
  const { install } = h.runtime.install({ definition: admitted, deployment: "local", grants: [] });
  await h.runtime.start(install.install_id);
  assert.deepEqual(starts, ["start"]);
  const elsewhere = observed(new Set());
  assert.throws(() => elsewhere.runtime.install({ definition: admitted, deployment: "local", grants: [] }), code("plugin.in_process_denied"), "admission belongs to the Runtime that was given it");
});

test("RAC-992 S-75 a stored record is rechecked before every start and recovery, and a refusal is not retried until quarantine", async () => {
  const starts: string[] = [], plugin = inProcessDefinition(manifest(), starts), repository = new MemoryPluginRuntimeRepository();
  // The record is from a real public install in a Runtime that checks nothing (a test's bare Runtime), then the Host starts it under a strict one.
  const installed = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS }).install({ definition: plugin, deployment: "local", grants: [] }).install;
  assert.equal(installed.execution, "host");
  const strict = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS, inProcess: { admit: new Set() } });
  strict.register(plugin);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await assert.rejects(attempt === 0 ? strict.start(installed.install_id) : strict.recover(installed.install_id), code("plugin.in_process_denied"));
    const record = strict.get(installed.install_id);
    assert.equal(record.state, "crashed", "never quarantined by a refusal that retrying cannot change");
    assert.equal(record.last_error_code, "plugin.in_process_denied");
    assert.equal(record.recovery_count, 0);
  }
  assert.deepEqual(starts, [], "the plugin's code never ran");
  // Admitting the object is a change of the Host's facts, and the same path then recovers it.
  const admitting = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS, inProcess: { admit: new Set([plugin]) } });
  admitting.register(plugin);
  await admitting.recover(installed.install_id);
  assert.equal(admitting.get(installed.install_id).state, "running");
  assert.deepEqual(starts, ["start"]);
});

test("RAC-992 S-75 a live instance is rechecked when it is started again, and withdrawn if it is no longer admitted", async () => {
  const starts: string[] = [], plugin = inProcessDefinition(manifest(), starts), admit = new Set([plugin]), h = observed(admit);
  const { install } = h.runtime.install({ definition: plugin, deployment: "local", grants: [] });
  await h.runtime.start(install.install_id);
  assert.equal(h.runtime.get(install.install_id).state, "running");
  admit.delete(plugin);
  await assert.rejects(h.runtime.start(install.install_id), code("plugin.in_process_denied"));
  assert.equal(h.runtime.get(install.install_id).state, "crashed");
  assert.equal(h.runtime.contribution(install.install_id), null, "its contribution is withdrawn");
});

test("RAC-996 S-75 a start entry the Host's code did not admit runs nowhere in a strict Runtime; the release's own package and an admitted fixture do", async () => {
  const forgotten = inProcessDefinition(manifest("5f676660-fbad-4136-8448-4f3c026b8579")), shipped = listedPackage(inProcessDefinition(manifest("d816edfb-1ff5-4964-bb10-5e9ffe1f0617")));
  const fixture = inProcessDefinition(manifest("da452664-b412-41d7-8d1e-4f9e1282fdde"));
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ownersOf([shipped]), inProcess: { admit: new Set([fixture]) } });
  const supervisor = new PluginSupervisor(runtime);
  const report = await supervisor.start([{ definition: forgotten }, { definition: shipped, grants: [] }, { definition: fixture }]);
  assert.deepEqual(report.running.sort(), ["d816edfb-1ff5-4964-bb10-5e9ffe1f0617", "da452664-b412-41d7-8d1e-4f9e1282fdde"]);
  assert.deepEqual(report.failed.map(state => [state.plugin_id, state.code]), [["5f676660-fbad-4136-8448-4f3c026b8579", "plugin.in_process_denied"]]);
  assert.deepEqual(runtime.list().filter(record => record.plugin_id === "5f676660-fbad-4136-8448-4f3c026b8579"), [], "nothing of it was installed");
});

test("RAC-993 S-75 nothing a plugin, a package or a caller writes opens the Host's process to it", () => {
  const strict = () => new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS, inProcess: { admit: new Set() } });
  // A Manifest cannot name it: not under any spelling of the option, nor with a trust claim or a `host` execution of its own.
  const claimed = inProcessDefinition(Object.assign(manifest(), { inProcess: { admit: true }, in_process: true, admit: true, execution: "host", trust: { level: "host" }, bundled: true }));
  assert.throws(() => strict().install({ definition: claimed, deployment: "local", grants: [] }), code("plugin.in_process_denied"));
  // A caller's install input cannot carry it either: the option is the Runtime's, set at construction.
  const plain = inProcessDefinition();
  const smuggled = { inProcess: { admit: new Set([plain]) }, admit: new Set([plain]) };
  assert.throws(() => strict().install({ definition: plain, deployment: "local", grants: [], ...smuggled }), code("plugin.in_process_denied"));
});

test("RAC-993 S-75 the option exists only in the Runtime package: no contracts or plugin SDK source names it", () => {
  // Every source file of the two packages plugin authors install, exported or not, so nothing they can import names the option.
  const files = (dir: string): string[] => readdirSync(dir).flatMap(name => statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]);
  const sources = ["packages/contracts/src", "packages/plugin-sdk/src"].flatMap(files).filter(file => /\.(?:ts|mts)$/u.test(file));
  assert.ok(sources.length > 20, "the package sources are read");
  for (const file of sources) assert.doesNotMatch(readFileSync(file, "utf8"), /\binProcess\b|InProcessAdmission|in_process_admit/u, file);
});


// --- Consolidated from tests/security-invariants-in-process-host.test.ts ---
{
// BL-588, S-75 ⑥ (RAC-996): in the resident Host, what runs in its process without `host` trust is the Host's test fixtures, as the very objects it
// was given, and nothing else: another definition is refused by the project's Runtime. Batch 113-4 ① removed HomePluginHost; Shelf is a
// fixed platform part (`ShelfPart`) with no plugin install surface.

const denied = (error: unknown) => error instanceof m_in_process_host_ActionError && error.code === "plugin.in_process_denied";

m_in_process_host_test("RAC-996 S-75 the project's Runtime runs the Host's fixtures and refuses other unadmitted code in the process", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(m_in_process_host_join(tmpdir(), "in-process-host-"));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "进程内", actor_id: "owner" }));
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const given = probePlugin("inproc"), other = probePlugin("outsider"), otherHome = homeProbePlugin("outsider-home");
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [given.project] } });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });

  await host.shelf!.ready();
  m_in_process_host_assert.equal("runtime" in host.shelf!, false, "the fixed platform Shelf mount exposes no plugin install runtime");
  await host.localPersonContext(reference); // looking at the project's actions starts its Runtime
  const projectPlatform = await host.withProject(reference, runtime => runningPluginPlatform(runtime.store, runtime.project_id, given.id));
  m_in_process_host_assert.ok(projectPlatform, "the project's platform is running");
  m_in_process_host_assert.equal(projectPlatform.supervisor.state(given.id)?.status, "running", "the project's fixture runs");

  for (const definition of [other.project, otherHome.definition]) {
    m_in_process_host_assert.throws(() => projectPlatform.runtime.install({ definition, deployment: "local", grants: [] }), denied, "project: a definition the Host was not given");
    m_in_process_host_assert.deepEqual(projectPlatform.runtime.list().filter(record => record.plugin_id === definition.manifest.plugin_uuid), [], "project: nothing of it was installed");
  }
  // Being the same plugin by name is not being the fixture: a copy of a fixture's definition is another object.
  m_in_process_host_assert.throws(() => projectPlatform.runtime.install({ definition: { ...given.project }, deployment: "local", grants: [] }), denied);
});
}
