import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { promisify } from "node:util";
import {
  ActionError,
  actionErrorFromAvailability,
  LOCAL_PERSON_ACTOR_ID,
  type ActionCallContext,
  type ActionClient,
  type ActionAvailability,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { inspectThinkingChoice } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { contextFileSkip } from "@molis-ai/molis-work-contracts/services/materials";
import type { PluginDefinition, PluginExecutionControl, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  assertJsonMatches,
  collectPagesSync,
  finishCursorPage,
  manifestAdvisories,
  pageByKey,
  parsePluginManifest,
} from "@molis-ai/molis-work-plugin-sdk";
import {
  PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL,
  PluginRuntime,
  PluginSupervisor,
  SqlitePluginRuntimeRepository,
  pluginManifestDigest,
  readInstalledManifest,
  type PluginOwners,
} from "@molis-ai/molis-work-plugin-runtime";
import {
  assertCodeRoots,
  confinedNodeArgs,
  EXTENSION_HOST_DIRECTORY,
  ExtensionHost,
  extensionHostCodeRoots,
  extensionHostLaunch,
  isRoutedControl,
  linuxIsolatedLaunch,
  mcpToolEffect,
  PLUGIN_INSTALL_PERMISSIONS,
  pluginInstallActions,
  projectRouteControl,
  runRefreshAction,
  seatbeltProfile,
  type ExtensionHostLaunch,
} from "@molis-ai/molis-work-app-local-host";
import { PERMISSION_WORDS, permissionWords } from "@molis-ai/molis-work-app-workbench";
import {
  ensureStorageSpace,
  releaseHeldHomeSqlite,
  withHeldHomeSqlite,
  type SqliteBaseline,
} from "@molis-ai/molis-work-storage";
import { createPluginProject, packPluginProject } from "@molis-ai/molis-work-plugin-cli";
import { openTestHome } from "./fixtures/test-home.js";
import { ref } from "./fixtures/home-sandbox.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test("P0-07 P2-10: create --kind app escapes --name markup, packs bundled index.mjs + prompts + skills, installs in ExtensionHost and fires onDue", { timeout: 120_000 }, async t => {
  const work = await mkdtemp(join(tmpdir(), "molis-1131-app-e2e-"));
  t.after(() => rm(work, { recursive: true, force: true }));

  const projectDir = join(work, "field-tracker");
  const created = await createPluginProject({
    directory: projectDir,
    name: 'Field <Tracker> & "App"',
    kind: "app",
  });
  const pluginId = created.plugin_id;

  // P2-10: generated locale files escape markup characters in --name.
  const enLocale = JSON.parse(await readFile(join(projectDir, "locales/en.json"), "utf8")) as { messages: Record<string, string> };
  const titleText = enLocale.messages[`${pluginId}.main.title`] ?? "";
  assert.equal(titleText.includes("<"), false, `unescaped '<' in locale: ${titleText}`);
  assert.equal(titleText.includes(">"), false, `unescaped '>' in locale: ${titleText}`);
  assert.ok(titleText.includes("Field") && titleText.includes("Tracker"), titleText);

  // Pack the app plugin via CLI packager (esbuild bundling + prompts/*.md + skills/*/SKILL.md).
  const bundlePath = join(work, "field-tracker.bundle.json");
  const bundle = await packPluginProject(projectDir, bundlePath);
  assert.equal(bundle.payload.manifest.kind, "app");
  assert.equal("version" in bundle.payload.manifest, false, "app plugin manifest is versionless");
  const packedFiles = new Map(bundle.payload.files.map(file => [file.path, Buffer.from(file.content_base64, "base64").toString("utf8")]));
  assert.ok(packedFiles.has("manifest.json"));
  assert.ok(packedFiles.has("index.mjs"));
  assert.ok(packedFiles.has("prompts/helper.md"), "CLI pack includes prompts/helper.md");
  assert.ok(packedFiles.has("skills/guide/SKILL.md"), "CLI pack includes skills/guide/SKILL.md");
  const bundledIndex = packedFiles.get("index.mjs")!;
  assert.equal(bundledIndex.includes('from "@molis-ai/molis-work-plugin-sdk"'), false, "SDK imports are bundled into self-contained index.mjs");
  assert.equal(bundledIndex.includes('from "@molis-ai/molis-work-contracts"'), false, "contracts imports are bundled into self-contained index.mjs");

  // Also verify examples/plugin-sample packs cleanly as a versionless kind: "app" package.
  const sampleBundle = await packPluginProject(join(REPO_ROOT, "examples/plugin-sample"), join(work, "sample.bundle.json"));
  assert.equal(sampleBundle.payload.manifest.kind, "app");
  assert.equal("version" in sampleBundle.payload.manifest, false);
  const sampleIndex = Buffer.from(sampleBundle.payload.files.find(file => file.path === "index.mjs")!.content_base64, "base64").toString("utf8");
  assert.equal(sampleIndex.includes('from "@molis-ai/molis-work-plugin-sdk"'), false);

  // Install into a real Home, run in confined ExtensionHost, register a due entry via services.due, and observe real DueTimer firing onDue.
  const home = await openTestHome(t);
  const project = await home.createProject("App E2E Space");
  const person: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: project.project_id,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [...PLUGIN_INSTALL_PERMISSIONS, "storage:private"],
    user_action: { source: "management", conversation_ref: "e2e", message_ref: "install-app" },
  };
  const client = home.host.actionClient(project.reference);
  const preview = await client.invoke(person, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(person, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });

  const statusRef = { capability_id: `${pluginId}.status`, provider_id: pluginId };
  const scheduleRef = { capability_id: `${pluginId}.reminders.schedule`, provider_id: pluginId };

  const before = await client.invoke(person, statusRef, {}) as { delivered_count: number; last_entry_key: string | null };
  assert.deepEqual(before, { delivered_count: 0, last_entry_key: null });

  await client.invoke(person, scheduleRef, {
    entry_key: "due-e2e-1",
    due_at: new Date(Date.now() - 1000).toISOString(),
    title: "Check field tracker",
  });

  // Poll briefly for DueTimer to fire onDue on the installed packaged plugin inside ExtensionHost.
  const deadline = Date.now() + 15_000;
  let after: { delivered_count: number; last_entry_key: string | null } = before;
  while (Date.now() < deadline) {
    after = await client.invoke(person, statusRef, {}) as { delivered_count: number; last_entry_key: string | null };
    if (after.delivered_count >= 1) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(after.delivered_count, 1, "DueTimer woke installed external app plugin in ExtensionHost and fired onDue");
  assert.equal(after.last_entry_key, "due-e2e-1");
});

test("P1-07 C-03: assertCodeRoots rejects sibling ..cache/..keys paths, seatbeltProfile enforces C-03 floors with localAccess, and linuxIsolatedLaunch wraps network isolation", async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "molis-1131-launch-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, "home");
  const allowed = join(home, "plugin-packages");
  const sibling = join(home, "..cache");
  await mkdir(allowed, { recursive: true });
  await mkdir(sibling, { recursive: true });

  // Sibling path starting with `..` must NOT pass `within(home, ...)` or `within(allowed, ...)`.
  assert.throws(() => assertCodeRoots([sibling], { home, allowedInHome: [allowed] }), (error: unknown) =>
    error instanceof ActionError && error.code === "extension_host.code_root_refused");
  assert.deepEqual(assertCodeRoots([allowed], { home, allowedInHome: [allowed] }), [allowed]);

  // macOS seatbeltProfile default denies network & file-write; localAccess opens approved capability while keeping C-03 hard floors.
  const locked = seatbeltProfile({ node: process.execPath, libraries: [], roots: [allowed], protectedPaths: [home] });
  assert.match(locked, /\(deny network\*\)/);
  assert.match(locked, /\(deny file-write\*\)/);

  const withAccess = seatbeltProfile({
    node: process.execPath,
    libraries: [],
    roots: [allowed],
    localAccess: { files: true, network: true },
    protectedPaths: [home, "/Users/test/.ssh"],
  });
  assert.match(withAccess, /\(allow network-outbound\)/);
  assert.match(withAccess, /\(allow file-write\*\)/);
  const denyLine = withAccess.split("\n").find(line => line.startsWith("(deny file-read* file-write* ")) ?? "";
  assert.ok(denyLine.includes('(subpath "/Users/test/.ssh")'), denyLine);
  assert.ok(denyLine.includes(`(subpath "${home}")`), denyLine);

  // Linux network namespace isolation helper.
  const nodeArgs = ["--permission", "--allow-fs-read=/tmp", "host.js"];
  const withBwrap = linuxIsolatedLaunch("/usr/bin/node", nodeArgs, "/app", { tool: "bwrap", command: "/usr/bin/bwrap" });
  assert.equal(withBwrap.command, "/usr/bin/bwrap");
  assert.ok(withBwrap.args.includes("--unshare-net"));
  assert.ok(withBwrap.args.includes("/usr/bin/node"));

  const withUnshare = linuxIsolatedLaunch("/usr/bin/node", nodeArgs, "/app", { tool: "unshare", command: "/usr/bin/unshare" });
  assert.equal(withUnshare.command, "/usr/bin/unshare");
  assert.deepEqual(withUnshare.args.slice(0, 3), ["-rn", "--", "/usr/bin/node"]);

  const withNetworkAllowed = linuxIsolatedLaunch("/usr/bin/node", nodeArgs, "/app", { tool: "bwrap", command: "/usr/bin/bwrap" }, { network: true });
  assert.equal(withNetworkAllowed.command, "/usr/bin/node");
  assert.deepEqual(withNetworkAllowed.args, nodeArgs);

  // Linux bwrap C-03 masking under local:files (both with and without local:network).
  const fakeSsh = join(home, "fake-ssh");
  await mkdir(fakeSsh, { recursive: true });
  const bwrapFilesOnly = linuxIsolatedLaunch(
    "/usr/bin/node",
    nodeArgs,
    "/app",
    { tool: "bwrap", command: "/usr/bin/bwrap" },
    { files: true },
    { roots: [allowed], protectedPaths: [fakeSsh, home] },
  );
  assert.equal(bwrapFilesOnly.command, "/usr/bin/bwrap");
  assert.ok(bwrapFilesOnly.args.includes("--unshare-net"), "files-only keeps network namespace isolated");
  assert.ok(bwrapFilesOnly.args.includes("--tmpfs") && bwrapFilesOnly.args.includes(fakeSsh), "C-03 masks protected secret dir");
  assert.ok(bwrapFilesOnly.args.includes(home), "C-03 masks Home dir");
  assert.ok(bwrapFilesOnly.args.includes("--ro-bind") && bwrapFilesOnly.args.includes(allowed), "re-exposes plugin code root read-only");

  const bwrapFilesAndNet = linuxIsolatedLaunch(
    "/usr/bin/node",
    nodeArgs,
    "/app",
    { tool: "bwrap", command: "/usr/bin/bwrap" },
    { files: true, network: true },
    { roots: [allowed], protectedPaths: [fakeSsh, home] },
  );
  assert.equal(bwrapFilesAndNet.command, "/usr/bin/bwrap");
  assert.equal(bwrapFilesAndNet.args.includes("--unshare-net"), false, "network=true omits --unshare-net while keeping C-03 bwrap masking");
  assert.ok(bwrapFilesAndNet.args.includes("--tmpfs") && bwrapFilesAndNet.args.includes(fakeSsh));
});

test("P1-07: ExtensionHost rejects load promptly on early child exit and preserves live route control across >520 short routed calls", { timeout: 60_000 }, async t => {
  // 1. Early process exit rejects load() promptly instead of hanging indefinitely.
  const dyingHost = new ExtensionHost({
    launch: { command: process.execPath, args: ["-e", "process.exit(1)"], cwd: EXTENSION_HOST_DIRECTORY },
    silenceMs: 2_000,
  });
  t.after(() => dyingHost.stop());
  const started = Date.now();
  await assert.rejects(
    dyingHost.load("00000000-0000-4000-8000-000000000901", "/nonexistent/index.mjs", { plugin_uuid: "00000000-0000-4000-8000-000000000901", name: "EarlyExit" }),
    (error: unknown) => error instanceof Error && /The ExtensionHost process ended/.test(error.message),
  );
  assert.ok(Date.now() - started < 5_000, "early exit rejected promptly without hanging");

  // 2. Live routed control survives >520 short-lived routed calls without FIFO eviction.
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-1131-routes-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "plugin-packages/p1"), { recursive: true });
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  const launch: ExtensionHostLaunch = process.platform === "darwin" || process.platform === "linux"
    ? await extensionHostLaunch(roots)
    : { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY };
  const host = new ExtensionHost({ launch, silenceMs: 5_000 });
  t.after(() => host.stop());

  const entryFile = join(home, "plugin-packages/p1/index.mjs");
  await writeFile(entryFile, `export default {
    async hold(control, wait, check) {
      await wait();
      return check(control);
    },
    short(control, check) {
      return check(control);
    },
  };`);
  const mod = await host.load("p1", entryFile, { plugin_uuid: "00000000-0000-4000-8000-000000000902", name: "Routes" }) as unknown as {
    hold: (c: PluginExecutionControl, wait: () => Promise<void>, check: (v: unknown) => boolean) => Promise<boolean>;
    short: (c: PluginExecutionControl, check: (v: unknown) => boolean) => boolean;
  };
  const stubClient = { discover: async () => [], invoke: async () => undefined } as unknown as ActionClient;
  const stubCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [],
    project_id: "p1",
    user_action: { source: "web", conversation_ref: "r1", message_ref: "m1" },
  };
  const makeControl = (id: string) => projectRouteControl(
    { signal: new AbortController().signal, beforeEffect: async () => undefined },
    "p1",
    stubClient,
    async () => undefined,
    stubCaller,
    { id },
  );
  const longRoute = makeControl("long");
  const gate = Promise.withResolvers<void>();
  const longTask = mod.hold(longRoute.control, () => gate.promise, value => isRoutedControl(value) && value === longRoute.control);

  for (let i = 0; i < 530; i++) {
    const shortRoute = makeControl(`short-${i}`);
    try {
      assert.equal(mod.short(shortRoute.control, value => isRoutedControl(value) && value === shortRoute.control), true);
    } finally {
      shortRoute.end();
    }
  }
  gate.resolve();
  assert.equal(await longTask, true, "long-lived route control stayed intact after 530 short routed calls");
  longRoute.end();
});

test("P1-09 P1-10: cached manifest is frozen, in-flight merges isolate caller cancel/revocation & release_quarantine, and nested SAVEPOINT avoids SQLITE_BUSY", async t => {
  // 1. Cached installed manifest is deeply frozen.
  const repoDb = new DatabaseSync(":memory:");
  t.after(() => repoDb.close());
  repoDb.exec(PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL);
  const repo = new SqlitePluginRuntimeRepository(repoDb);
  const sampleManifest: PluginManifest = {
    plugin_uuid: "11111111-1111-4111-8111-111111111111",
    name: "Frozen Sample",
    kind: "app",
    publisher: { publisher_id: "local" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  const now = new Date().toISOString();
  const sampleRecord = {
    install_id: "inst-frozen",
    installation_generation: "g1",
    plugin_id: sampleManifest.plugin_uuid,
    publisher_id: "local",
    manifest_digest: pluginManifestDigest(sampleManifest),
    deployment: "local" as const,
    selected_entrypoint: "./index.mjs",
    grants: [] as string[],
    execution: "sandbox" as const,
    state: "installed" as const,
    recovery_count: 0,
    last_error_code: null,
    installed_at: now,
    updated_at: now,
    uninstalled_at: null,
    retain_private_data: false,
  };
  repo.save(sampleRecord, sampleManifest);
  const loaded = readInstalledManifest(repoDb, sampleRecord);
  assert.ok(loaded);
  assert.equal(Object.isFrozen(loaded), true);
  assert.equal(Object.isFrozen(loaded.publisher), true);
  assert.throws(() => { (loaded as { name: string }).name = "mutated"; }, TypeError);

  // 2. runRefreshAction: caller A aborting does NOT cancel caller B; revoked caller A fails without joining B.
  const lifetime = new AbortController();
  const firstGate = Promise.withResolvers<string>();
  const followGate = Promise.withResolvers<string>();
  let invokes = 0;
  let followSignal: AbortSignal | undefined;
  const invoke = async (req: { signal: AbortSignal }) => {
    invokes += 1;
    if (invokes === 1) return firstGate.promise;
    followSignal = req.signal;
    return followGate.promise;
  };
  const baseReq = {
    reference: { capability_id: "demo.refresh", provider_id: "demo" },
    project_id: "p1",
    input: { trigger: "manual" as const, topics: ["home"] },
    beforeEffect: async () => undefined,
    assertCurrent: () => undefined,
    beforeBackgroundEffect: async () => undefined,
  };
  // First call occupies the slot so subsequent calls queue into a merged follow-up batch.
  const lead = runRefreshAction(lifetime.signal, { ...baseReq, signal: new AbortController().signal }, invoke);
  const abortA = new AbortController(), abortB = new AbortController();
  const callA = runRefreshAction(lifetime.signal, { ...baseReq, signal: abortA.signal }, invoke);
  const callB = runRefreshAction(lifetime.signal, { ...baseReq, signal: abortB.signal }, invoke);
  const revokedCall = runRefreshAction(lifetime.signal, {
    ...baseReq,
    signal: new AbortController().signal,
    beforeEffect: async () => { throw new ActionError("actions.forbidden", "revoked"); },
  }, invoke);
  firstGate.resolve("lead-data");
  assert.equal(await lead, "lead-data");
  await assert.rejects(revokedCall, { code: "actions.forbidden" });
  abortA.abort(new Error("caller A left"));
  await assert.rejects(callA, /caller A left/);
  assert.equal(followSignal?.aborted, false, "aborting caller A must not abort shared in-flight call while caller B waits");
  followGate.resolve("fresh-data");
  assert.equal(await callB, "fresh-data");
  assert.equal(invokes, 2, "callers A and B shared one merged follow-up invoke");

  // 3. PluginRuntime.start: caller A failing beforeEffect does NOT cancel caller B's start.
  const startGate = Promise.withResolvers<void>();
  let starts = 0;
  const def: PluginDefinition = {
    manifest: sampleManifest,
    async start() {
      starts += 1;
      await startGate.promise;
      return { kind: "app", actions: [] };
    },
  };
  const noOwners: PluginOwners = {
    ids: new Set(),
    owns: () => false,
    ruleKeyOwners: () => new Map(),
    textPrefixOwners: () => new Map(),
  };
  const runtime = new PluginRuntime(undefined, undefined, { owners: noOwners });
  const { install } = runtime.install({ definition: def, deployment: "local", grants: [] });
  let aRevoked = false;
  const startA = runtime.start(install.install_id, { beforeEffect: async () => { if (aRevoked) throw new ActionError("actions.cancelled", "A cancelled"); } });
  const startB = runtime.start(install.install_id, { beforeEffect: async () => undefined });
  aRevoked = true;
  startGate.resolve();
  await assert.rejects(startA, { code: "actions.cancelled" });
  await startB;
  assert.equal(runtime.get(install.install_id).state, "running");
  assert.equal(starts, 1);
  await runtime.stop(install.install_id);

  // 4. PluginSupervisor.restart: explicit release_quarantine: true is honored even when an ordinary restart is in flight.
  let shouldFail = true;
  const flakyGate = Promise.withResolvers<void>();
  const flakyDef: PluginDefinition = {
    manifest: { ...sampleManifest, plugin_uuid: "22222222-2222-4222-8222-222222222222" },
    async start() {
      await flakyGate.promise;
      if (shouldFail) throw new Error("boom");
      return { kind: "app", actions: [] };
    },
  };
  const supRuntime = new PluginRuntime(undefined, undefined, { owners: noOwners, maxRecoveryAttempts: 1 });
  const supervisor = new PluginSupervisor(supRuntime);
  flakyGate.resolve();
  await supervisor.start([{ definition: flakyDef, grants: [] }]);
  await supervisor.restart(flakyDef.manifest.plugin_uuid);
  assert.equal(supervisor.state(flakyDef.manifest.plugin_uuid)?.code, "plugin.quarantined");
  shouldFail = false;
  const [plain, released] = await Promise.all([
    supervisor.restart(flakyDef.manifest.plugin_uuid),
    supervisor.restart(flakyDef.manifest.plugin_uuid, { release_quarantine: true }),
  ]);
  assert.equal(plain.status, "failed");
  assert.equal(released.status, "running", "explicit release_quarantine: true was not swallowed by concurrent plain restart");

  // 5. withHeldHomeSqlite nested SAVEPOINT transaction avoids SQLITE_BUSY and isolates inner rollback.
  const home = await mkdtemp(join(tmpdir(), "molis-1131-savepoint-"));
  t.after(() => { releaseHeldHomeSqlite(home); return rm(home, { recursive: true, force: true }); });
  ensureStorageSpace(home);
  const baseline: SqliteBaseline = {
    version: 1,
    schema: "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, val TEXT NOT NULL);",
  };
  const t0 = Date.now();
  withHeldHomeSqlite(home, "nested-test", baseline, db => {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO items (id, val) VALUES (?, ?)").run("outer", "kept");
      // Inner successful nested transaction commits via RELEASE SAVEPOINT.
      withHeldHomeSqlite(home, "nested-test", baseline, innerDb => {
        innerDb.prepare("INSERT INTO items (id, val) VALUES (?, ?)").run("inner-ok", "yes");
      }, {});
      // Inner failing nested transaction rolls back ONLY its savepoint.
      assert.throws(() => withHeldHomeSqlite(home, "nested-test", baseline, innerDb => {
        innerDb.prepare("INSERT INTO items (id, val) VALUES (?, ?)").run("inner-bad", "no");
        throw new Error("inner fail");
      }, {}), /inner fail/);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }, {});
  assert.ok(Date.now() - t0 < 2_000, "nested SAVEPOINT completed immediately without 5s SQLITE_BUSY self-deadlock");
  const rows = withHeldHomeSqlite(home, "nested-test", baseline, db =>
    (db.prepare("SELECT id, val FROM items ORDER BY id").all() as Array<{ id: string; val: string }>).map(row => ({ id: row.id, val: row.val })), {});
  assert.deepEqual(rows, [{ id: "inner-ok", val: "yes" }, { id: "outer", val: "kept" }]);
});

test("P1-12 P1-15 P1-18 P1-19 P2-*: MCP annotations, Postel JSON Schema, refresh interval validation, availability text_key, thinking, Office files, pagination, and permission words", () => {
  // P1-12: mcpToolEffect honors readOnlyHint, destructiveHint, and openWorldHint (defaulting omitted destructiveHint to destructive per MCP spec).
  assert.equal(mcpToolEffect({ readOnlyHint: true }), "read");
  assert.equal(mcpToolEffect({ destructiveHint: true }), "destructive");
  assert.equal(mcpToolEffect({ destructiveHint: false, openWorldHint: false }), "local_write");
  assert.equal(mcpToolEffect({ destructiveHint: false }), "external_send");
  assert.equal(mcpToolEffect(undefined), "destructive");

  // P1-15: assertJsonMatches tolerates unknown keys by default, and rejects only when additionalProperties: false is explicit.
  const openSchema = { type: "object" as const, required: ["id"], properties: { id: { type: "string" as const } } };
  const closedSchema = { ...openSchema, additionalProperties: false as const };
  const failSchema = (_kind: "invalid_json" | "invalid_schema" | "schema_mismatch", reason: string): never => { throw new Error(reason); };
  assert.doesNotThrow(() => assertJsonMatches(openSchema, { id: "1", future_field: 42 }, failSchema));
  assert.throws(() => assertJsonMatches(closedSchema, { id: "1", future_field: 42 }, failSchema), /unexpected property future_field/);

  // P1-19: refresh policy drops interval_ms <= 0 / NaN / ±Infinity and clamps overflow to 2^31 - 1.
  const baseManifest = {
    plugin_uuid: "33333333-3333-4333-8333-333333333333",
    name: "Refresh Check",
    kind: "app",
    publisher: { publisher_id: "local" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  for (const badInterval of [0, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const parsed = parsePluginManifest({
      ...baseManifest,
      home: { refresh: { interval_ms: badInterval } },
    });
    assert.equal(parsed.home?.refresh?.interval_ms, undefined);
  }
  const clamped = parsePluginManifest({ ...baseManifest, home: { refresh: { interval_ms: 9_999_999_999 } } });
  assert.equal(clamped.home?.refresh?.interval_ms, 2 ** 31 - 1);

  // P2-04: actionErrorFromAvailability preserves text_key and text_args.
  const unavailable: ActionAvailability = {
    available: false,
    code: "demo.not_ready",
    reason: "Demo not ready",
    text_key: "demo.error.not-ready",
    text_args: { count: 3 },
  };
  const err = actionErrorFromAvailability(unavailable);
  assert.equal(err.code, "demo.not_ready");
  assert.equal(err.text_key, "demo.error.not-ready");
  assert.deepEqual(err.text_args, { count: 3 });

  // P1-18: non-Anthropic text formats allow thinking; image formats still rejected; .xlsx/.pptx readable.
  assert.equal(inspectThinkingChoice({ api_format: "openai-chat-completions", thinking: "adaptive" }), null);
  assert.equal(inspectThinkingChoice({ api_format: "anthropic-messages", thinking: "adaptive" }), null);
  assert.notEqual(inspectThinkingChoice({ api_format: "openai-images", thinking: "adaptive" }), null);
  assert.equal(contextFileSkip("report.xlsx"), null);
  assert.equal(contextFileSkip("slides.pptx"), null);
  assert.equal(contextFileSkip("legacy.xls"), "unreadable");

  // P1-19: pagination anchor deletion & finishCursorPage / collectPagesSync with page_size <= 0 and cycle guard.
  const all = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  const p1 = pageByKey(all, { page_size: 2 }, 20, item => item.id, "reader", ["demo"]);
  assert.deepEqual(p1.items.map(item => item.id), ["a", "b"]);
  assert.ok(p1.next_cursor);
  // Delete anchor "b" before requesting page 2: "c" and "d" must still be returned without dropping/duplicating!
  const remaining = all.filter(item => item.id !== "b");
  const p2 = pageByKey(remaining, { page_size: 2, cursor: p1.next_cursor! }, 20, item => item.id, "reader", ["demo"]);
  assert.deepEqual(p2.items.map(item => item.id), ["c", "d"]);
  assert.equal(p2.next_cursor, null);
  assert.throws(() => pageByKey(all, { page_size: 0 }, 20, item => item.id, "reader", ["demo"]), { code: "actions.input_invalid" });

  assert.equal(finishCursorPage([1, 2, 3], 2, x => String(x)).items.length, 2);
  assert.equal(finishCursorPage([1, 2], 2, x => String(x)).next_cursor, null);
  assert.throws(() => collectPagesSync(cursor => ({ items: [1], next_cursor: cursor ?? "same" })), /cursor|loop|repeat|循环/i);

  // P2-15: permissionWords maps common platform permissions to dedicated plain-language keys (never raw generic fallback).
  for (const perm of ["artifact:read", "artifact:write", "ui:register", "workspace:read", "workspace:write", "memory:read"]) {
    const words = permissionWords(PERMISSION_WORDS, perm);
    assert.notEqual(words.name, PERMISSION_WORDS.platform.name, `${perm} should have a dedicated plain-language key`);
    assert.notEqual(words.name, PERMISSION_WORDS.own.name, `${perm} should not fall back to plugin-own key`);
  }

  // Non-agent manifest evolution advisories use generic `common.plugin-manifest.unknown-field` (not agent-specific text).
  const evoNotes = manifestAdvisories({
    ...baseManifest,
    ui: { contributions: [], locales: { default: "en", available: ["en"], future_flag: true } },
  });
  const evo = evoNotes.find(note => note.code === "unknown-evolution-field" && note.path === "ui.locales.future_flag");
  assert.ok(evo, "unknown evolution field advisory emitted");
  assert.equal(evo.message.key, "common.plugin-manifest.unknown-field");
});

test("P1-07 macOS Seatbelt: real sandbox-exec runs local_access.network cleanly and local_access.files canonicalizes symlinked roots while enforcing C-03 Home floor", { ...(process.platform !== "darwin" ? { skip: "macOS Seatbelt only" } : {}), timeout: 60_000 }, async t => {
  // Keep raw non-canonical tmpdir path (on macOS `/var/folders/...` symlinks to `/private/var/folders/...`) to test canonicalization.
  const base = await mkdtemp(join(tmpdir(), "molis-1131-seatbelt-"));
  const external = await mkdtemp(join(tmpdir(), "molis-1131-ext-"));
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
    await rm(external, { recursive: true, force: true });
  });
  const home = join(base, "home");
  const pkgDir = join(home, "plugin-packages");
  await mkdir(pkgDir, { recursive: true });
  await writeFile(join(pkgDir, "ok.txt"), "pkg-ok");
  await writeFile(join(home, "secret.db"), "top-secret");
  const extFile = join(external, "user-note.txt");
  await writeFile(extFile, "before");

  // 1. local_access: { network: true } must compile and execute under real macOS /usr/bin/sandbox-exec without SBPL syntax error.
  const netLaunch = await extensionHostLaunch([pkgDir], EXTENSION_HOST_DIRECTORY, { localAccess: { network: true }, home });
  assert.equal(netLaunch.command, "/usr/bin/sandbox-exec");
  const netProfile = netLaunch.args[1]!;
  const netNode = netLaunch.args[2]!;
  const netRun = await execFileAsync("/usr/bin/sandbox-exec", ["-p", netProfile, netNode, "-e", "console.log('net-ok')"], { env: {} });
  assert.equal(netRun.stdout.trim(), "net-ok");

  // 2. local_access: { files: true } with non-canonical `/var/...` root: reads pkgDir, reads/writes external file, denies Home read & write (C-03).
  const filesLaunch = await extensionHostLaunch([pkgDir], EXTENSION_HOST_DIRECTORY, { localAccess: { files: true }, home });
  assert.equal(filesLaunch.command, "/usr/bin/sandbox-exec");
  const filesProfile = filesLaunch.args[1]!;
  const filesNode = filesLaunch.args[2]!;
  const probeScript = `
    const fs = require("node:fs");
    const out = {};
    out.pkg = fs.readFileSync(${JSON.stringify(join(pkgDir, "ok.txt"))}, "utf8");
    out.extRead = fs.readFileSync(${JSON.stringify(extFile)}, "utf8");
    fs.writeFileSync(${JSON.stringify(extFile)}, "after-write");
    out.extAfter = fs.readFileSync(${JSON.stringify(extFile)}, "utf8");
    try { fs.readFileSync(${JSON.stringify(join(home, "secret.db"))}, "utf8"); out.secretRead = "ALLOWED"; }
    catch (e) { out.secretRead = e.code; }
    try { fs.writeFileSync(${JSON.stringify(join(home, "secret-write.db"))}, "nope"); out.secretWrite = "ALLOWED"; }
    catch (e) { out.secretWrite = e.code; }
    console.log(JSON.stringify(out));
  `;
  const filesRun = await execFileAsync("/usr/bin/sandbox-exec", ["-p", filesProfile, filesNode, "-e", probeScript], { env: {} });
  const parsed = JSON.parse(filesRun.stdout.trim()) as Record<string, string>;
  assert.equal(parsed.pkg, "pkg-ok", "canonicalized plugin-packages root stays readable");
  assert.equal(parsed.extRead, "before");
  assert.equal(parsed.extAfter, "after-write");
  assert.equal(parsed.secretRead, "EPERM", "C-03: Home directory read denied under local_access.files");
  assert.equal(parsed.secretWrite, "EPERM", "C-03: Home directory write denied under local_access.files");
});

test("P1-07 C-09: project-scoped external plugin receives granted local_access.files via recordInstallConsent and reloads to confined ExtensionHost on UPS revocation", { timeout: 120_000 }, async t => {
  const work = await mkdtemp(join(tmpdir(), "molis-1131-local-access-e2e-"));
  const external = await mkdtemp(join(tmpdir(), "molis-1131-local-access-ext-"));
  t.after(async () => {
    await rm(work, { recursive: true, force: true });
    await rm(external, { recursive: true, force: true });
  });
  const extFile = join(external, "plugin-out.txt");
  const pluginDir = join(work, "local-files-app");
  const pluginId = "6d36c7a4-4f10-4b22-9f4e-7c54e5d19b02";
  await mkdir(join(pluginDir, "locales"), { recursive: true });
  const manifest = parsePluginManifest({
    plugin_uuid: pluginId,
    name: "Local Files Probe",
    kind: "app",
    publisher: { publisher_id: "local" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [],
    local_access: { files: true, reason_text: { literal: "Write exported reports to local files" } },
    actions: [{
      capability_id: `${pluginId}.probe`,
      operation: "command",
      action: {
        title: "Probe file access",
        description: "Test writing an external file and reading a Home file.",
        kind: "operation",
        effect: "local_write",
        scope: "project",
        audiences: ["user"],
        permissions: [],
        subject_kinds: [],
        input_schema: {
          type: "object",
          properties: { external_path: { type: "string" }, home_secret_path: { type: "string" } },
          required: ["external_path", "home_secret_path"],
        },
        output_schema: {
          type: "object",
          properties: {
            wrote_external: { type: "boolean" },
            external_error: { type: "string" },
            home_secret_error: { type: "string" },
          },
          required: ["wrote_external"],
        },
      },
    }],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  });
  await writeFile(join(pluginDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  await writeFile(join(pluginDir, "index.mjs"), `import { readFileSync, writeFileSync } from "node:fs";
import { definePlugin, bindActionHandler } from "@molis-ai/molis-work-plugin-sdk";
import manifest from "./manifest.json" with { type: "json" };

export default definePlugin({
  manifest,
  async start() {
    const probe = manifest.actions[0];
    return {
      kind: "app",
      actions: [
        bindActionHandler(probe, input => {
          let wrote_external = false;
          let external_error = "";
          try {
            writeFileSync(input.external_path, "written-by-plugin");
            wrote_external = readFileSync(input.external_path, "utf8") === "written-by-plugin";
          } catch (error) {
            external_error = error?.code ?? String(error);
          }
          let home_secret_error = "";
          try {
            readFileSync(input.home_secret_path, "utf8");
            home_secret_error = "ALLOWED";
          } catch (error) {
            home_secret_error = error?.code ?? String(error);
          }
          return { wrote_external, ...(external_error ? { external_error } : {}), ...(home_secret_error ? { home_secret_error } : {}) };
        }),
      ],
    };
  },
});
`);

  const bundle = await packPluginProject(pluginDir, join(work, "local-files-app.bundle.json"));
  const home = await openTestHome(t);
  const homeSecret = join(home.home, "secret-check.txt");
  await writeFile(homeSecret, "home-secret");
  const project = await home.createProject("Local Access Space");
  const person: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: project.project_id,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [...PLUGIN_INSTALL_PERMISSIONS],
    user_action: { source: "management", conversation_ref: "e2e", message_ref: "install-local-files" },
  };
  const client = home.host.actionClient(project.reference);
  const preview = await client.invoke(person, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(person, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });

  const probeRef = { capability_id: `${pluginId}.probe`, provider_id: pluginId };
  const granted = await client.invoke(person, probeRef, { external_path: extFile, home_secret_path: homeSecret }) as {
    wrote_external: boolean;
    external_error?: string;
    home_secret_error?: string;
  };
  assert.equal(granted.wrote_external, true, `expected granted local:files to write external file, got: ${JSON.stringify(granted)}`);
  assert.equal(await readFile(extFile, "utf8"), "written-by-plugin");
  if (process.platform === "darwin") {
    assert.equal(granted.home_secret_error, "EPERM", "C-03: Home files remain EPERM-denied even with granted local:files");
  }

  // Revoke `local:files` via UPS: installed-plugin-host must reload the plugin onto the confined ExtensionHost.
  const perms = home.host.permissions!.service;
  const grants = (await perms.listGrants(person, {
    scopeKey: permissionScopeKey({ kind: "home" }),
    subjectKey: subjectKeyOf({ kind: "plugin", pluginUuid: pluginId }),
    capabilityPrefix: capability.localFiles,
  })).items;
  assert.ok(grants.length >= 1, "recordInstallConsent stored a lasting local:files grant in UPS");
  for (const grant of grants) {
    await perms.revoke({ principal: { kind: "human", entry: "workbench" }, project_id: null }, grant.grantId);
  }

  // Wait briefly for the async reload triggered by `onRevoked` to settle back onto the confined ExtensionHost.
  const deadline = Date.now() + 15_000;
  let afterRevoke: { wrote_external: boolean; external_error?: string } | undefined;
  while (Date.now() < deadline) {
    try {
      afterRevoke = await client.invoke(person, probeRef, { external_path: join(external, "after-revoke.txt"), home_secret_path: homeSecret }) as {
        wrote_external: boolean;
        external_error?: string;
      };
      if (afterRevoke.wrote_external === false) break;
    } catch {
      // Transiently unavailable while stopping elevated worker and starting confined worker.
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(afterRevoke, "plugin returned online on confined ExtensionHost after local:files revocation");
  assert.equal(afterRevoke.wrote_external, false, `expected revoked plugin to lose external write access, got: ${JSON.stringify(afterRevoke)}`);
  assert.ok(afterRevoke.external_error === "ERR_ACCESS_DENIED" || afterRevoke.external_error === "EPERM", afterRevoke.external_error);
});
