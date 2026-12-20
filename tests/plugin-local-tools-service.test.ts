import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { grantPartitionFixture, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { withPartitionLibrary } from "./fixtures/partition-plugin-fixture-b.js";
import { grantLocalTools, localToolsProbe } from "./fixtures/plugin-local-tools.js";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { PLUGIN_LOCAL_TOOLS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";

// specs/archive/repository-anti-corruption/slices/platform-local-tools-home-scope.md, PG-112: the Host looks for the tools a Manifest declares,
// with file-system queries only, and gives the answer to a plugin that holds the permission and is still running.

const PATH_ENV = "MOLIS_WORK_LOCAL_TOOLS_PATH", SWITCH_ENV = "MOLIS_WORK_LOCAL_TOOLS";

function pinned(t: TestContext, ...names: string[]) {
  const directory = mkdtempSync(join(tmpdir(), "local-tools-")), prior = { path: process.env[PATH_ENV], off: process.env[SWITCH_ENV] };
  for (const name of names) { writeFileSync(join(directory, name), "#!/bin/sh\n", { mode: 0o755 }); }
  process.env[PATH_ENV] = directory; delete process.env[SWITCH_ENV];
  t.after(() => {
    for (const [name, value] of [[PATH_ENV, prior.path], [SWITCH_ENV, prior.off]] as const) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

/**
 * The probe runs in a project's partition (batch 109-3: no Home runtime runs an ordinary plugin), as a per-partition plugin, the only project
 * plugin this machine's tools are told to, whoever built it (S-79); its actions are called as the person there.
 */
async function served(t: TestContext, probe: ReturnType<typeof localToolsProbe>) {
  withPartitionLibrary(probe, { read: "storage:private", write: "storage:private" });
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  return { ...f, space: await f.project("Local tools") };
}

async function started(t: TestContext, probe = localToolsProbe()) {
  const f = await served(t, probe);
  const granted = await grantLocalTools(f.host, f.space, probe), action = f.host.actionClient(f.space.reference), caller = probe.caller(f.space.project_id);
  return { ...f, ...granted, probe, find: () => action.invoke(caller, probe.find, {}) as Promise<{ tool_id: string; executable: string | null }[]>,
    check: (path: string) => action.invoke(caller, probe.check, { path }), refresh: () => action.invoke(caller, probe.refresh, {}) };
}

test("RAC-732 a plugin that declares no local_tools is given no service, and one that declares them is given it", async t => {
  const none = localToolsProbe("toolsnone", null);
  const f = await served(t, none);
  await grantPartitionFixture(f.host, f.space, none.id);
  assert.equal(none.contexts.at(-1)?.services?.localTools, undefined);
  const withTools = await started(t);
  assert.ok(withTools.probe.contexts.at(-1)?.services?.localTools);
});

test("RAC-732 find answers each declared tool with the runnable file in the pinned directory, and null where there is none or the file is not runnable", async t => {
  const directory = pinned(t, "alpha-cli");
  writeFileSync(join(directory, "beta-cli"), "not runnable", { mode: 0o644 });
  mkdirSync(join(directory, "alpha"));
  const f = await started(t);
  assert.deepEqual(await f.find(), [{ tool_id: "alpha", executable: join(directory, "alpha-cli") }, { tool_id: "beta", executable: null }]);
});

test("a manifest can name a multilingual executable in a multilingual directory", async t => {
  const directory = join(pinned(t), "文書");
  mkdirSync(directory);
  const executable = join(directory, "查看器");
  writeFileSync(executable, "#!/bin/sh\n", { mode: 0o755 });
  process.env[PATH_ENV] = directory;
  const f = await started(t, localToolsProbe("toolsjp", { tools: [{ tool_id: "viewer", binaries: ["查看器"] }], directories: ["~/文書/bin"] }));
  assert.deepEqual(await f.find(), [{ tool_id: "viewer", executable }]);
});

test("RAC-732 isExecutable answers yes or no for a path the person gave, and refuses what is not an absolute path or when the Manifest did not declare custom_executables", async t => {
  const directory = pinned(t, "mine");
  const f = await started(t);
  assert.equal(await f.check(join(directory, "mine")), true);
  assert.equal(await f.check(join(directory, "missing")), false, "no reason is given for a no");
  assert.equal(await f.check(directory), false, "a directory is not a runnable file");
  symlinkSync(join(directory, "mine"), join(directory, "link"));
  assert.equal(await f.check(join(directory, "link")), true, "a link to a runnable file is what the person's shell would run too");
  for (const path of ["mine", "./mine", "", `${directory}/mine\u0000`, "/" + "a".repeat(4100)]) {
    await assert.rejects(f.check(path), { code: "plugin.local_tools_input_invalid" }, JSON.stringify(path.slice(0, 20)));
  }
  const closed = await started(t, localToolsProbe("toolsclosed", { tools: [{ tool_id: "alpha", binaries: ["alpha"] }] }));
  await assert.rejects(closed.check(join(directory, "mine")), { code: "plugin.local_tools_custom_undeclared" });
});

// BL-411: once the instance has stopped, a service call its left-running code makes does nothing: a promise that never settles, or
// nothing at all for a synchronous method (`inertAfterStop`), instead of an error nobody catches.
test("RAC-732 a plugin that is stopped gets nothing back: no answer, no search", async t => {
  pinned(t, "alpha-cli");
  const f = await started(t), client = f.probe.client();
  assert.equal((await client.find()).length, 2);
  await f.platform.runtime.stop(f.install.install_id);
  const settled = (promise: Promise<unknown>) => Promise.race([promise.then(() => true, () => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 200))]);
  assert.equal(await settled(client.find()), false, "a stopped plugin's find never answers");
  assert.equal(await settled(client.isExecutable("/bin/sh")), false, "a stopped plugin's isExecutable never answers");
  assert.equal(client.refresh(), undefined);
});

test("RAC-732 a plugin the person did not grant local-tools:read is refused", async t => {
  pinned(t, "alpha-cli");
  const probe = localToolsProbe("toolsnogrant"), f = await served(t, probe);
  // A plugin of the Host's build holds every permission it declares; this is the installation without local-tools:read.
  await grantLocalTools(f.host, f.space, probe, ["storage:private"]);
  // A partition instance's runtime refuses a service it holds no grant for as it refuses any (`plugin.grant_denied`, batch 109-3).
  await assert.rejects(probe.client().find(), { code: "plugin.grant_denied" });
  await assert.rejects(probe.client().isExecutable("/bin/sh"), { code: "plugin.grant_denied" });
});

test("RAC-732 local-tools:read looks at this computer and runs nothing, yet only the person's agreement lets it through: the space's default does not, and turning it off refuses", async t => {
  pinned(t, "alpha-cli");
  const f = await started(t), service = f.host.permissions!.service, subjectKey = pluginSubjectKey(f.probe.id), item = capability.service(PLUGIN_LOCAL_TOOLS_PERMISSION);
  assert.equal((await f.probe.client().find()).length, 2, "the agreement the install recorded lets it look");
  const kept = await service.listGrants({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] }, { scopeKey: permissionScopeKey({ kind: "home" }), subjectKey, capabilityPrefix: item }, { page_size: 10 });
  assert.ok(kept.items.some(row => row.capability === item), "kept in the Home scope, like every service that reaches this computer itself");
  for (const row of kept.items) await service.revoke({ principal: { kind: "human", entry: "workbench" }, project_id: null }, row.grantId);
  await assert.rejects(f.probe.client().find(), { code: "plugin.grant_denied" }, "with the agreement gone, being asked as a read is no scope default");
  await service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: null }, { scope: { kind: "home" }, subjectKey, capability: item, enabled: true });
  assert.equal((await f.probe.client().find()).length, 2, "the person turning it back on lets it look again");
  await service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: null }, { scope: { kind: "home" }, subjectKey, capability: item, enabled: false });
  await assert.rejects(f.probe.client().isExecutable("/bin/sh"), { code: "plugin.grant_denied" }, "turned off is refused");
});

test("RAC-733 the answer is kept for a while and asked again after refresh or when the pinned directory changes; concurrent asks share one search", async t => {
  const directory = pinned(t, "alpha-cli");
  const f = await started(t);
  const [first, second] = await Promise.all([f.find(), f.find()]);
  assert.deepEqual(first, second);
  writeFileSync(join(directory, "beta-cli"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal((await f.find()).find(entry => entry.tool_id === "beta")?.executable, null, "a recent answer is reused");
  await f.refresh();
  assert.equal((await f.find()).find(entry => entry.tool_id === "beta")?.executable, join(directory, "beta-cli"));
  const other = mkdtempSync(join(tmpdir(), "local-tools-other-"));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  process.env[PATH_ENV] = other;
  assert.deepEqual((await f.find()).map(entry => entry.executable), [null, null], "a different pin is a different question");
});

test("RAC-734 MOLIS_WORK_LOCAL_TOOLS=off finds nothing and says no to every path", async t => {
  const directory = pinned(t, "alpha-cli");
  const f = await started(t);
  process.env[SWITCH_ENV] = "off";
  assert.deepEqual((await f.find()).map(entry => entry.executable), [null, null]);
  assert.equal(await f.check(join(directory, "alpha-cli")), false);
});

test("RAC-735 discovering and checking an executable never runs it", async t => {
  const directory = pinned(t, "alpha-cli");
  const executable = join(directory, "alpha-cli"), marker = join(directory, "executed");
  writeFileSync(executable, '#!/bin/sh\n: > "${0%/*}/executed"\n', { mode: 0o755 });
  const f = await started(t);
  assert.equal((await f.find()).find(entry => entry.tool_id === "alpha")?.executable, executable);
  assert.equal(await f.check(executable), true);
  assert.equal(existsSync(marker), false);
});

test("completed local tool lookups release the shared caller signal", async () => {
  const { EventEmitter } = await import("node:events");
  const { createPluginLocalToolsPort } = await import("../apps/local-host/dist/plugin-local-tools-service.js");
  const port = createPluginLocalToolsPort();
  const stop = new AbortController(), options = { signal: stop.signal };
  const declaration = { tools: [{ tool_id: "absent", binaries: ["molis-fixture-absent-tool"] }] };
  for (let i = 0; i < 12; i++) {
    await port.find(declaration, options);
    assert.equal(EventEmitter.getEventListeners(options.signal, "abort").length, 0);
  }
  stop.abort();
  await assert.rejects(port.find(declaration, options), { name: "AbortError" });
});
