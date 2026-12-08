import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  ActionError,
  actionErrorFromAvailability,
  LOCAL_PERSON_ACTOR_ID,
  type ActionCallContext,
  type ActionClient,
  type ActionAvailability,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { inspectThinkingChoice } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { contextFileSkip } from "@molis-ai/molis-work-contracts/services/materials";
import type { PluginDefinition, PluginExecutionControl, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  assertJsonMatches,
  collectPagesSync,
  finishCursorPage,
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
import { mac, ref } from "./fixtures/home-sandbox.js";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test("P0-07 P2-10: create --kind app escapes --name markup, packs bundled index.mjs + prompts + skills, installs in ExtensionHost and fires onDue", { ...mac, timeout: 120_000 }, async t => {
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
});
