import { agentPrompt, declarationsOf } from "./fixtures/agent-prompts.js";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { caller, installedPackageHost } from "./fixtures/installed-package-host.js";
import { packageMethod } from "./fixtures/code-package.js";
import { extensionHostCodeRoots, extensionHostLaunch, homeAgentDefinitions, readCodePackage } from "@molis-ai/molis-work-app-local-host/testing";
type PluginInstallPreviewResult = Awaited<ReturnType<PluginInstallService["preview"]>>;
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { capability, permissionScopeKey, permissionSubjectOf, type CallPrincipal, type PermissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { PROMPT_COMMANDS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { completeContentPackagePayload, contentPackageDraft, skillFromFolder } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTextOwnerOfPrefix } from "@molis-ai/molis-work-ui-host";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { parsePluginPackage, PluginRuntime, pluginManifestDigest, pluginPackageDigest, SqlitePluginRuntimeRepository, type PluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { MolisWorkLocalHost, runLocalPluginDevelopment } from "@molis-ai/molis-work-app-local-host";
import {
  createHostPermissions, ensurePreinstalled, recordInstallConsent, recordProjectEnabledConsentAtHome, DEMO_PROJECT_ID, HOST_PLUGIN_IDS,
  PREINSTALLED_PACKAGES, openHomePluginStore, PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, PluginPackageStore,
  molisWorkHostProjectReference, pluginConsentProvider, pluginInstallActions, pluginInstallProvider, seedDemoBoard,
} from "@molis-ai/molis-work-app-local-host/testing";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { PACKAGE_PLUGIN_ID, packageAuthor, codeBundle, withOwnerFiles, type PackageFiles } from "./fixtures/code-package.js";
import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { SECOND_PLUGIN_ID } from "./fixtures/home-sandbox.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// S-84: one person-owned preview and confirmation installs the bytes checked by the Host. Malformed packages, stale
// confirmations and attempts to use someone else's preview are refused before any installation change.

const AT = "2026-10-25T00:00:00.000Z";
const who = { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID };
const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

/** The record of a package as the Home's one install table keeps it (batch 109-3: there is no other). */
const installRecord = (manifest: PluginManifest): PluginInstanceRecord => ({ install_id: manifest.plugin_uuid, installation_generation: "1",
  plugin_id: manifest.plugin_uuid, publisher_id: manifest.publisher!.publisher_id, manifest_digest: "digest",
  deployment: "local", selected_entrypoint: "plugin.mjs", grants: [], execution: "sandbox", state: "running", recovery_count: 0,
  last_error_code: null, installed_at: AT, updated_at: AT, uninstalled_at: null, retain_private_data: false });

/**
 * `recordInstalls`: an install also writes its record where the confirmation reads installations (`projectRecords`, the Home's one install
 * table, batch 109-3), over the earlier record with that plugin UUID; without it, a test writes those records itself.
 */
async function harness(ledger: PluginConsentLedger = new MemoryPluginConsentLedger(), recordInstalls = false, beforeInstalled?: () => Promise<void>, activate?: () => void) {
  const home = await mkdtemp(join(tmpdir(), "molis-work-install-"));
  const installed: Array<{ project: string; plugin: string }> = [];
  const projectRecords: PluginInstanceRecord[] = [];
  const service = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger, packages: new PluginPackageStore(home), now: () => AT,
    installInProject: async (project, release) => {
      activate?.();
      installed.push({ project, plugin: release.pluginId });
      if (!recordInstalls) return;
      const record = { ...installRecord(release.packaged.manifest), package_digest: release.digest };
      const earlier = projectRecords.findIndex(item => item.plugin_id === record.plugin_id);
      if (earlier >= 0) projectRecords[earlier] = { ...record, state: projectRecords[earlier]!.state }; else projectRecords.push(record);
    },
    installed: async () => { await beforeInstalled?.(); return projectRecords.map(record => ({ record, manifest: undefined })); }, control: async () => ({ state: "disabled" }) });
  /** Nothing the install path writes exists: no kept package, no installation. */
  const nothingWritten = () => {
    assert.equal(existsSync(join(home, "plugin-packages")), false, "no package was kept");
    assert.deepEqual(installed, [], "nothing was installed");
  };
  return { home, ledger, service, installed, projectRecords, nothingWritten, done: () => rm(home, { recursive: true, force: true }) };
}

const localContentId = "993e477b-1bdb-4ab7-a403-f0a221162406";
const localDraft = (scope: "home" | "project" = "project") => contentPackageDraft({
  plugin_uuid: localContentId, name: "Signed Skills", scope,
  skills: [skillFromFolder(new Map([
    ["SKILL.md", Buffer.from("---\nname: notes\ndescription: Organize notes.\napplies_to: both\n---\n\nSort the notes.\n")],
    ["assets/byte.txt", Buffer.from("M")],
  ]))],
});
const draftBundle = (scope: "project" | "home" = "project"): PluginPackageBundle =>
  ({ payload: completeContentPackagePayload(localDraft(scope), { publisher_id: "Example" }) });

test("SPC-15 S-84 an ordinary held preview is readable only by its owner, stays single-use, and does not expire on wall-clock delay (Decision 70)", async t => {
  const h = await harness(undefined, true);
  t.after(h.done);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const personal = (await h.service.preview({ bundle: draftBundle("home") }, who)).preview_id;
  assert.equal(h.service.readPreview(personal, who).runtime_scope, "home");
  const preview = async () => (await h.service.preview({ bundle: draftBundle() }, who)).preview_id;
  const previewId = await preview();
  for (const different of [{ ...who, actor_id: "other" }, { ...who, project_id: "elsewhere" }]) {
    assert.throws(() => h.service.readPreview(previewId, different), refused("plugin.preview_unknown"));
  }
  const view = h.service.readPreview(previewId, who);
  assert.equal(view.runtime_scope, "project");
  assert.deepEqual(h.service.readPreview(previewId, who), view);
  await h.service.confirm({ preview_id: previewId, consent: true }, who);
  assert.throws(() => h.service.readPreview(previewId, who), refused("plugin.preview_unknown"));
  await assert.rejects(h.service.confirm({ preview_id: previewId, consent: true }, who), refused("plugin.preview_unknown"));

  // Decision 70: no artificial 15m wall-clock TTL; preview remains valid for its owner until confirmed once (or evicted by MAX_PREVIEWS).
  const lasting = await preview();
  now += 2 * 60 * 60_000;
  assert.equal(h.service.readPreview(lasting, who).preview_id, lasting);
  await h.service.confirm({ preview_id: lasting, consent: true }, who);
  assert.throws(() => h.service.readPreview(lasting, who), refused("plugin.preview_unknown"));
  await assert.rejects(h.service.confirm({ preview_id: lasting, consent: true }, who), refused("plugin.preview_unknown"));
  assert.equal(h.installed.length, 1);
});

for (const denial of ["cancelled", "forbidden"] as const) {
  test(`S-84 a preview interrupted by ${denial} leaves every held review and installation unchanged`, async t => {
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const h = await harness();
    t.after(h.done);
    const bundle = codeBundle(), oldest = await h.service.preview({ bundle }, who);
    for (let i = 1; i < 16; i++) await h.service.preview({ bundle }, who);
    const controller = new AbortController();
    let revoked = false;
    const pending = h.service.preview({ bundle }, who, { signal: controller.signal,
      beforeEffect: async () => { entered.resolve(); await resume.promise; },
      assert_authority_current: () => { if (revoked) throw new ActionError("actions.forbidden", "Authority revoked", { text_key: "common.error.forbidden" }); } });
    const rejected = assert.rejects(pending, refused(`actions.${denial}`));
    await entered.promise;
    if (denial === "cancelled") controller.abort(new ActionError("actions.cancelled", "Call cancelled", { text_key: "common.error.cancelled" })); else revoked = true;
    resume.resolve();
    await rejected;
    assert.deepEqual(h.service.readPreview(oldest.preview_id, who), oldest);
    h.nothingWritten();
  });
}

test("UUID-01 S-84 an ordinary unsigned package previews before any durable write", async t => {
  const h = await harness();
  t.after(h.done);
  assert.equal((await h.service.preview({ bundle: codeBundle() }, who)).preview.plugin_id, PACKAGE_PLUGIN_ID);
  h.nothingWritten();
});

test("UUID-06 S-64 a pending owner folder in the Home table blocks confirmation even if the project does not list it", async t => {
  const h = await harness();
  t.after(h.done);
  const { db } = openHomePluginStore(h.home);
  try {
    const rows = new SqlitePluginRuntimeRepository(db), bundle = codeBundle(packageAuthor(), withOwnerFiles);
    const manifest = readCodePackage(bundle.payload).manifest;
    const pending: PluginInstanceRecord = { ...installRecord(manifest), state: "uninstalled", uninstalled_at: AT,
      holds_owner_files: true, retain_private_data: false, manifest_digest: pluginManifestDigest(manifest), package_digest: pluginPackageDigest(bundle.payload) };
    const { preview_id } = await h.service.preview({ bundle }, who);
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const confirming = h.service.confirm({ preview_id, consent: true }, who, { ...caller, ...who,
      beforeEffect: async () => { entered.resolve(); await resume.promise; } });
    const rejected = assert.rejects(confirming, refused("plugin.uninstall_cleanup_pending"));
    await entered.promise;
    try { rows.save(pending); } finally { resume.resolve(); }
    await rejected;
    const next = await h.service.preview({ bundle }, who);
    await assert.rejects(h.service.confirm({ preview_id: next.preview_id, consent: true }, who), refused("plugin.uninstall_cleanup_pending"));
    assert.deepEqual(rows.list(), [pending]);
    h.nothingWritten();
  } finally { db.close(); }
});

const NOT_IN_THE_FORMAT: Array<[string, (files: PackageFiles, manifest: PluginManifest) => void | PluginManifest]> = [
  ["a file the format does not have", files => { files["extra.txt"] = "hello"; }],
  ["an empty index.mjs", files => { files[PLUGIN_PACKAGE_FILES.entry] = ""; }],
  ["an empty client.mjs", files => { files[PLUGIN_PACKAGE_FILES.client] = ""; }],
  ["a method whose body the package does not ship", (_files, manifest) => ({ ...manifest, methods: [packageMethod("proofread", "校对", "逐项核对事实")] })],
];

test("RAC-383 S-84 a package that passes structural parsing but is not in the executable package format is refused with plugin.declaration_invalid, before anything is written", async t => {
  const h = await harness();
  t.after(h.done);
  for (const [name, change] of NOT_IN_THE_FORMAT) {
    const h = await harness();
    try {
      const bundle = codeBundle(packageAuthor(), change);
      await assert.rejects(h.service.preview({ bundle }, who), refused("plugin.declaration_invalid"), name);
      h.nothingWritten();
    } finally { await h.done(); }
  }
  // A content package that carries code does not read as a Manifest at all: signing it (and verifying it) refuses it.
  await assert.rejects(h.service.preview({ bundle: codeBundle(packageAuthor(), (_files, manifest) => { manifest.entrypoints = []; }) }, who), refused("plugin.declaration_invalid"),
    "a content package that carries code");
  // A package without its entry is not a package at all: reading it (to sign, and again to verify) refuses it.
  await assert.rejects(h.service.preview({ bundle: codeBundle(packageAuthor(), files => { files[PLUGIN_PACKAGE_FILES.entry] = undefined; }) }, who), refused("plugin.package_invalid"), "no index.mjs");
});

const terminalPermission = () => ({ permission: "terminal:run", reason: "Open a terminal" });
function replacePackageFile(bundle: PluginPackageBundle, path: string, contents: string): void {
  const file = bundle.payload.files.find(item => item.path === path);
  assert.ok(file, path);
  file.content_base64 = Buffer.from(contents).toString("base64");
}

test("BL910-01 S-103 an installed package that declares terminal:run previews with it on the sheet, writes nothing until the person agrees, and installs on agreement", async t => {
  const h = await harness(undefined, true), publisher = packageAuthor();
  t.after(h.done);
  // A code package installs into a project (a Home-scope one is refused at the preview for that reason alone, RAC-961), so the project
  // app is the one that reaches the sheet here; the sheet's row is the same code for every package.
  // The same rule as a plugin of the Host's build (总规范 §5.9 item 69): one declaration, one row on the sheet, one consent; no list of
  // packages that may not ask.
  const listed = async (bundle: PluginPackageBundle) => {
    const { preview, preview_id } = await h.service.preview({ bundle }, who);
    const row = preview.permissions.find(item => item.permission === "terminal:run");
    assert.ok(row, "the terminal is its own row");
    assert.equal(row.reason, "Open a terminal");
    // What the platform says the terminal is (终端…运行程序) is the workbench's words beside this reason, in the person's language (RAC-405
    // in plugin-trust-view.test.ts); the preview carries the permission and the package's reason only (batch 113 X-3).
    assert.deepEqual(Object.keys(row).sort(), ["permission", "reason"]);
    h.nothingWritten();
    return preview_id;
  };
  const bundle = codeBundle(publisher, (_files, manifest) => { manifest.permissions = [...manifest.permissions, terminalPermission()]; });
  await assert.rejects(h.service.confirm({ preview_id: await listed(bundle), consent: false }, who), refused("plugin.consent_required"));
  h.nothingWritten();
  await h.service.confirm({ preview_id: await listed(bundle), consent: true }, who);
  assert.deepEqual(h.installed, [{ project: who.project_id, plugin: PACKAGE_PLUGIN_ID }]);
});

test("X-3 S-84 a package's own use of this computer's files and network, and a platform service it may use only on a stored allow, are agreed on the sheet and recorded once as lasting allows; a turned-off item stays off", async t => {
  const h = await harness(undefined, true), publisher = packageAuthor();
  t.after(h.done);
  // Spec §3.4: the install sheet asks once; agreeing records `local:files` / `local:network` for the plugin's UUID in the Home scope, and each
  // declared service of the install-consent list (`terminal:run`, `local-tools:read`) as `service:<permission>` in the space it is installed in,
  // only where the item has no record yet, so a reinstall neither asks again nor turns back on what the person switched off.
  // Both plugins run in the space (enabled), so a refusal below is the missing stored allow, not a disabled plugin (C-09/C-11).
  const running = { enabledPluginIds: () => [PACKAGE_PLUGIN_ID, SECOND_PLUGIN_ID], manifest: () => undefined, grantsOf: () => undefined };
  const permissions = createHostPermissions(h.home, { partition: id => id === who.project_id ? [running] : [], home: () => undefined });
  t.after(() => permissions.close());
  const terminal = (pluginUuid: string) => {
    const principal = { kind: "plugin", plugin_uuid: pluginUuid } as CallPrincipal;
    return permissions.service.check({ scope: { kind: "partition", partitionId: who.project_id }, subject: permissionSubjectOf(principal),
      caller: { principal, project_id: who.project_id }, capability: capability.service("terminal:run"), effect: "exec" }).verdict;
  };
  const service = new PluginInstallService({ ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore(h.home), now: () => AT,
    installInProject: async () => undefined, installed: async () => [], control: async () => ({ state: "disabled" }),
    recordInstallConsent: (manifest, projectId, caller) => recordInstallConsent(permissions.service, manifest, projectId, caller) });
  const person = { ...who, audience: "user", principal: { kind: "human", entry: "cli" }, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: "management", conversation_ref: "cli:plugin-install", message_ref: "x-3" }, beforeEffect: async () => undefined } as ActionExecutionContext;
  const subjectKey = pluginSubjectKey(PACKAGE_PLUGIN_ID), home = { kind: "home" } as const, space = { kind: "partition", partitionId: who.project_id } as const;
  const held = async (scopeKey: PermissionScopeKey) => (await permissions.service.listGrants(person, { scopeKey, subjectKey }, { page_size: 10 })).items
    .map(row => `${row.capability}:${row.effect}:${row.source ?? ""}`).sort();
  const bundle = codeBundle(publisher, (_files, manifest) => ({ ...manifest, permissions: [...manifest.permissions, terminalPermission()],
    local_access: { files: true, network: true, reason_text: { literal: "Sync notes with a folder" } } }));
  const listed = async () => {
    const shown = await service.preview({ bundle }, who);
    assert.deepEqual(shown.local_access, { files: true, network: true, reason: "Sync notes with a folder" });
    return shown.preview_id;
  };
  await assert.rejects(service.confirm({ preview_id: await listed(), consent: false }, who, person), refused("plugin.consent_required"));
  assert.deepEqual([...await held("home"), ...await held(permissionScopeKey(space))], [], "nothing is recorded without the person's agreement");
  await service.confirm({ preview_id: await listed(), consent: true }, who, person);
  assert.deepEqual(await held("home"), ["local:files:allow:install_consent", "local:network:allow:install_consent"]);
  assert.deepEqual(await held(permissionScopeKey(space)), ["service:terminal:run:allow:install_consent"], "the service is agreed in the space it is installed in");
  // What the terminal and local tools ask at every call (C-11): the agreed plugin passes; a running plugin in the same space that never had
  // the agreement is refused, not let through by the space's default.
  assert.equal(terminal(PACKAGE_PLUGIN_ID), "allow");
  assert.equal(terminal(SECOND_PLUGIN_ID), "deny", "a same-space plugin without the agreement gets no terminal");
  // The person turns network and the terminal off; installing the same package again keeps them off and adds no second allow.
  await permissions.service.patchToggle(person, { scope: home, subjectKey, capability: "local:network", enabled: false });
  await permissions.service.patchToggle(person, { scope: space, subjectKey, capability: "service:terminal:run", enabled: false });
  assert.equal(terminal(PACKAGE_PLUGIN_ID), "deny", "turned off, the next check refuses (C-09)");
  await service.confirm({ preview_id: await listed(), consent: true }, who, person);
  const after = await held("home");
  assert.equal(after.filter(row => row.startsWith("local:files:allow")).length, 1);
  assert.ok(after.includes("local:network:deny:ui_toggle"), "the turned-off item keeps its deny");
  assert.deepEqual(await held(permissionScopeKey(space)), ["service:terminal:run:deny:ui_toggle"], "the turned-off service keeps its deny");
  // A package that declares neither shows no row and records nothing.
  const plain = codeBundle(publisher);
  assert.equal((await service.preview({ bundle: plain }, who)).local_access, undefined);
});

test("A3 S-84 a replacement installation receives only its own confirmed subset on enable", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-a3-install-"));
  const { db } = openHomePluginStore(home);
  const permissions = createHostPermissions(home, { partition: () => [], home: () => undefined });
  t.after(async () => { permissions.close(); db.close(); await rm(home, { recursive: true, force: true }); });
  const runtime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), undefined, { owners: ISOLATED_OWNERS });
  const manifest = codeBundle(packageAuthor(), (_files, manifest) => ({
    ...manifest, permissions: [...manifest.permissions, terminalPermission(), { permission: "vcs:run", reason: "Run Git" }],
  })).payload.manifest;
  const definition = { manifest, execution: "sandbox" as const, async start() { throw new Error("Unexpected plugin start"); } };
  const install = (grants: string[]) => runtime.install({ definition, deployment: "local", grants }).install;
  const enable = async (partitionId: string) => {
    await recordProjectEnabledConsentAtHome(home, partitionId, [manifest.plugin_uuid]);
    return permissions.service.listGrantsSync({ scopeKey: permissionScopeKey({ kind: "partition", partitionId }),
      subjectKey: pluginSubjectKey(manifest.plugin_uuid) }).map(row => [row.capability, row.effect]);
  };
  const first = install(["terminal:run"]);
  assert.deepEqual(await enable("first-project"), [[capability.service("terminal:run"), "allow"]]);
  await runtime.uninstall(first.install_id);
  assert.deepEqual(await enable("second-project"), []);
  const next = install(["vcs:run"]);
  assert.notEqual(next.installation_generation, first.installation_generation);
  assert.deepEqual(await enable("second-project"), [[capability.service("vcs:run"), "allow"]]);
});

test("A3 S-84 enabling before the Home is reconciled grants nothing, then only the current installation's permissions", async t => {
  const home = await mkdtemp(join(tmpdir(), "a3-previous-build-"));
  const { db } = openHomePluginStore(home), records = new SqlitePluginRuntimeRepository(db);
  const permissions = createHostPermissions(home, { partition: () => [], home: () => undefined });
  t.after(async () => { permissions.close(); db.close(); await rm(home, { recursive: true, force: true }); });
  const retired = "terminal:run", current = PROMPT_COMMANDS_READ_PERMISSION;
  const previous = { ...codingManifest, permissions: [{ permission: retired, reason: "Run a program" }] };
  const old = { ...installRecord(previous), package_source: "release" as const, package_digest: "a".repeat(64),
    manifest_digest: pluginManifestDigest(previous), grants: [retired] };
  records.save(old, previous);
  const allowed = () => permissions.service.listGrantsSync({ scopeKey: permissionScopeKey({ kind: "partition", partitionId: who.project_id }),
    subjectKey: pluginSubjectKey(codingManifest.plugin_uuid), effect: "allow" });
  await recordProjectEnabledConsentAtHome(home, who.project_id, [codingManifest.plugin_uuid]);
  assert.deepEqual(allowed(), [], "neither an obsolete record nor the release list can authorize an action");
  assert.deepEqual(records.get(old.install_id), old);
  ensurePreinstalled({ key: db, db, home });
  const installed = records.get(old.install_id)!;
  assert.ok(PREINSTALLED_PACKAGES.matches(installed.plugin_id, installed.package_digest!, installed.manifest_digest));
  assert.deepEqual(allowed(), [], "reconciling the package grants nothing to this project");
  await recordProjectEnabledConsentAtHome(home, who.project_id, [codingManifest.plugin_uuid]);
  const rows = allowed();
  assert.ok(rows.some(row => row.capability === capability.service(current)));
  assert.equal(rows.some(row => row.capability === capability.service(retired)), false);
  assert.ok(rows.every(row => installed.grants.some(permission => row.capability === capability.service(permission))));
  assert.deepEqual(records.get(old.install_id), installed);
});

test("G9 S-84 an unknown top-level Manifest field refuses install before any writes", async t => {
  const h = await harness();
  t.after(h.done);
  const author = packageAuthor();
  const bundle = codeBundle(author, (_files, manifest) => ({ ...manifest, extra_field: 1 }));
  await assert.rejects(h.service.preview({ bundle }, who), error => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "plugin.manifest_invalid");
    assert.deepEqual(error.details, { reason: "unknown_field", field: "extra_field" });
    const messages = ["en", "zh", "ja"].map(locale => localizeActionErrorResponse(error, locale).body.error);
    for (const message of messages) assert.match(message, /"extra_field"/u);
    assert.equal(new Set(messages).size, 3, "each language names the offending field in its own words");
    return true;
  });
  h.nothingWritten();
  const preview = await h.service.preview({ bundle: codeBundle(author) }, who);
  await h.service.confirm({ preview_id: preview.preview_id, consent: true }, who);
  assert.deepEqual(h.installed, [{ project: who.project_id, plugin: PACKAGE_PLUGIN_ID }]);
});

test("RAC-383 S-84 an unknown runtime scope is refused before installation with plugin.manifest_invalid, before anything is written", async () => {
  const h = await harness();
  try {
    await assert.rejects(h.service.preview({ bundle: codeBundle(packageAuthor(), (_files, manifest) => {
      Object.assign(manifest, { runtime: { scope: "unknown" } });
    }) }, who), refused("plugin.manifest_invalid"));
    h.nothingWritten();
  } finally { await h.done(); }
});

test("RAC-382 S-84 a preview needs the person's consent, belongs to its project, and confirms once", async () => {
  const h = await harness();
  try {
    const publisher = packageAuthor(), bundle = codeBundle(publisher);
    const preview = await h.service.preview({ bundle }, who);
    assert.equal(preview.publisher.publisher_id, publisher.label);
    await assert.rejects(h.service.confirm({ preview_id: preview.preview_id, consent: false }, who), refused("plugin.consent_required"));
    h.nothingWritten();
    // B-13: the refusal leaves the preview to its owner: another project still cannot use it.
    await assert.rejects(h.service.confirm({ preview_id: preview.preview_id, consent: true }, { ...who, project_id: "another-project" }), refused("plugin.preview_unknown"));
    h.nothingWritten();
    const other = await h.service.preview({ bundle }, who);
    await assert.rejects(h.service.confirm({ preview_id: other.preview_id, consent: true }, { ...who, project_id: "another-project" }), refused("plugin.preview_unknown"), "a preview belongs to its project");
    h.nothingWritten();

    const confirmed = await h.service.preview({ bundle }, who);
    assert.deepEqual(await h.service.confirm({ preview_id: confirmed.preview_id, consent: true }, who), { plugin_id: PACKAGE_PLUGIN_ID });
    assert.deepEqual(h.installed, [{ project: who.project_id, plugin: PACKAGE_PLUGIN_ID }]);
    await assert.rejects(h.service.confirm({ preview_id: confirmed.preview_id, consent: true }, who), refused("plugin.preview_unknown"), "the preview was used up");

    const next = await h.service.preview({ bundle: codeBundle(publisher, undefined, { name: "Other content" }) }, who);
    await h.service.confirm({ preview_id: next.preview_id, consent: true }, who);
    assert.equal(h.installed.length, 2);
  } finally { await h.done(); }
});

// User 2026-12-06 §5.4 (decision 70): kept_data_incompatible / discard_kept_data chain deleted; kept data belongs to the UUID.

test("RAC-393 S-84 only the person's own action installs: no other audience reaches it, and a user call without the protected entry's user_action is refused", async () => {
  const h = await harness();
  try {
    const actions = new ActionService();
    actions.registerProvider(pluginConsentProvider(h.ledger)); actions.registerProvider(pluginInstallProvider(h.service));
    const caller = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: who.project_id, permissions: PLUGIN_INSTALL_PERMISSIONS, ...extra });
    const bundle = codeBundle(packageAuthor());
    const preview = (context: ActionCallContext) => actions.invoke(context, { capability_id: pluginInstallActions.preview.capability_id }, { bundle });
    for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
      const seen = (await actions.discover(caller({ audience }))).filter(view => view.capability_id.startsWith("plugins.install."));
      assert.deepEqual(seen, [], `${audience} does not see them`);
      await assert.rejects(preview(caller({ audience })), refused("actions.forbidden"), `${audience} cannot call them`);
    }
    await assert.rejects(preview(caller()), refused("actions.forbidden"), "the entry gave no user action");
    h.nothingWritten();
    const person = caller({ user_action: { source: "management", conversation_ref: "cli:plugin-install", message_ref: "call-one" } });
    const shown = await preview(person) as { preview_id: string; preview: { plugin_id: string } };
    assert.equal(shown.preview.plugin_id, PACKAGE_PLUGIN_ID);
    await assert.rejects(actions.invoke(caller(), { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: shown.preview_id, consent: true }), refused("actions.forbidden"));
    h.nothingWritten();
    const confirmed = await actions.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: shown.preview_id, consent: true });
    assert.equal((confirmed as { plugin_id: string }).plugin_id, PACKAGE_PLUGIN_ID);
  } finally { await h.done(); }
});

// User A5-1 (#74): external sandboxed code packages declaring personal-space scope (`runtime.scope: "home"`) may be previewed
// and installed by the person; non-human audiences and unverified callers remain refused before anything is written (S-80, S-84).
test("RAC-961 RAC-962 S-80 S-84 a package that asks for the Home is refused at the preview for non-human/unverified callers while personal-space preview opens for the person (A5-1)", async () => {
  const h = await harness();
  try {
    const home = () => codeBundle(packageAuthor(), (_files, manifest) => { manifest.runtime = { scope: "home" }; });
    assert.equal((await h.service.preview({ bundle: home() }, who)).runtime_scope, "home", "the person's own preview opens personal space (A5-1)");
    assert.equal((await h.service.preview({ bundle: codeBundle(packageAuthor()) }, who)).runtime_scope, "project", "a package that says nothing runs where it is added");

    // The audiences refused for any package are refused for this one too.
    const actions = new ActionService();
    actions.registerProvider(pluginConsentProvider(h.ledger)); actions.registerProvider(pluginInstallProvider(h.service));
    const call = (context: ActionCallContext) => actions.invoke(context, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: home() });
    const caller = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: who.project_id, permissions: PLUGIN_INSTALL_PERMISSIONS, ...extra });
    for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) await assert.rejects(call(caller({ audience })), refused("actions.forbidden"), `${audience} cannot preview a Home package`);
    await assert.rejects(call(caller()), refused("actions.forbidden"), "a user call without the entry's user action");
    h.nothingWritten();
  } finally { await h.done(); }
});

test("S-84 a kept package is read back with the checks it was installed with: its content digest, its code and its installation UUID", async () => {
  const h = await harness();
  try {
    const bundle = codeBundle(), preview = await h.service.preview({ bundle }, who);
    await h.service.confirm({ preview_id: preview.preview_id, consent: true }, who);
    const store = new PluginPackageStore(h.home), digest = pluginPackageDigest(parsePluginPackage(bundle).payload);
    const kept = store.load(PACKAGE_PLUGIN_ID, digest);
    assert.equal(kept.pluginId, PACKAGE_PLUGIN_ID);
    assert.throws(() => store.load(PACKAGE_PLUGIN_ID, "0".repeat(64)), { code: "plugin.package_missing" });
    assert.throws(() => store.load(SECOND_PLUGIN_ID, digest), { code: "plugin.package_missing" });
    const code = join(kept.directory, PLUGIN_PACKAGE_FILES.entry);
    await chmod(code, 0o600); await writeFile(code, "export default {};\n");
    assert.throws(() => store.load(PACKAGE_PLUGIN_ID, digest), { code: "plugin.package_invalid" });
  } finally { await h.done(); }
});

test("B-03 S-84 a kept package changed or removed on disk is read again at the next use and a removed one is refused", async () => {
  const h = await harness();
  try {
    const bundle = codeBundle(), preview = await h.service.preview({ bundle }, who);
    await h.service.confirm({ preview_id: preview.preview_id, consent: true }, who);
    const store = new PluginPackageStore(h.home), digest = pluginPackageDigest(parsePluginPackage(bundle).payload);
    const record = { plugin_id: PACKAGE_PLUGIN_ID, package_digest: digest, manifest_digest: pluginManifestDigest(parsePluginPackage(bundle).payload.manifest) };
    const kept = store.load(PACKAGE_PLUGIN_ID, digest);
    assert.equal(store.installedManifest(record)?.plugin_uuid, PACKAGE_PLUGIN_ID, "read once and checked");
    const file = join(kept.directory, "bundle.json"), original = readFileSync(file, "utf8");
    // Rewritten in place with other content under the same address: the next read sees it and refuses it.
    const other = parsePluginPackage(codeBundle(packageAuthor("Different author")));
    await chmod(file, 0o600); await writeFile(file, JSON.stringify(other));
    assert.throws(() => store.load(PACKAGE_PLUGIN_ID, digest), { code: "plugin.package_invalid" });
    assert.equal(store.installedManifest(record), undefined, "a changed package names no manifest");
    // Put back, it is read and checked again, and holds.
    await writeFile(file, original);
    assert.equal(store.load(PACKAGE_PLUGIN_ID, digest).digest, digest);
    // Removed: refused at once, by every reader.
    await rm(kept.directory, { recursive: true, force: true });
    assert.throws(() => store.load(PACKAGE_PLUGIN_ID, digest), { code: "plugin.package_missing" });
    assert.throws(() => new PluginPackageStore(h.home).load(PACKAGE_PLUGIN_ID, digest), { code: "plugin.package_missing" });
    assert.throws(() => store.keptText(PACKAGE_PLUGIN_ID, digest), { code: "plugin.package_missing" });
    assert.equal(store.installedManifest(record), undefined, "a removed package names no manifest");
  } finally { await h.done(); }
});

test("UUID-10 S-84 other content for an uninstalled UUID says what it takes over: kept data, agreements in force and the author change", async t => {
  const ledger = new MemoryPluginConsentLedger(), h = await harness(ledger);
  t.after(h.done);
  const { db } = openHomePluginStore(h.home);
  try {
    const rows = new SqlitePluginRuntimeRepository(db), first = codeBundle(), manifest = readCodePackage(first.payload).manifest;
    const left = (retain: boolean): PluginInstanceRecord => ({ ...installRecord(manifest), state: "uninstalled", uninstalled_at: AT, retain_private_data: retain,
      manifest_digest: pluginManifestDigest(manifest), package_digest: pluginPackageDigest(first.payload) });
    rows.save(left(true));
    const [given] = ledger.record({ plugin_id: PACKAGE_PLUGIN_ID, manifest_digest: "digest", granted_by: "user", grants: [{ kind: "local_directory", subject: "/Users/a/Notes" }], at: AT });
    // Another author's package under the same UUID: a first install to look at, but it would take the kept data and the agreement.
    const other = await h.service.preview({ bundle: codeBundle(packageAuthor("Different author")) }, who);
    assert.deepEqual([other.replacing, other.replacing_author, other.takes_over_uninstalled, other.already_installed],
      [false, manifest.publisher!.publisher_id, { data_kept: true, agreements_kept: true }, false]);
    // The same bytes coming back are that plugin itself: nothing to explain.
    assert.equal((await h.service.preview({ bundle: first }, who)).takes_over_uninstalled, undefined);
    // Data deleted at uninstall, the agreement still in force: only the agreement is said.
    rows.save(left(false));
    assert.deepEqual((await h.service.preview({ bundle: codeBundle(packageAuthor("Different author")) }, who)).takes_over_uninstalled, { data_kept: false, agreements_kept: true });
    // Nothing left: data deleted and the agreement revoked; an ordinary first install.
    ledger.revoke(given!.consent_id, AT);
    const clean = await h.service.preview({ bundle: codeBundle(packageAuthor("Different author")) }, who);
    assert.deepEqual([clean.takes_over_uninstalled, clean.replacing_author], [undefined, undefined]);
  } finally { db.close(); }
});

test("UUID-01 UUID-02 a package can be installed, repaired from the reviewed bytes and replaced", async t => {
  const h = await harness(undefined, true);
  t.after(h.done);
  const first = codeBundle();
  const checked = await h.service.preview({ bundle: first }, who);
  const installed = await h.service.confirm({ preview_id: checked.preview_id, consent: true }, who);
  assert.equal(installed.plugin_id, PACKAGE_PLUGIN_ID);
  const row = h.projectRecords[0]!, store = new PluginPackageStore(h.home);
  const before = store.load(row.plugin_id, row.package_digest);
  const entry = join(before.directory, PLUGIN_PACKAGE_FILES.entry);
  await chmod(entry, 0o600);
  await writeFile(entry, "damaged");
  const changed = codeBundle(packageAuthor("Different author"));
  assert.throws(() => store.repair(row, changed), { code: "plugin.package_invalid" });
  assert.throws(() => store.load(row.plugin_id, row.package_digest), { code: "plugin.package_invalid" });
  store.repair(row, first);
  assert.equal(store.load(row.plugin_id, row.package_digest).digest, before.digest);
  const next = await h.service.preview({ bundle: changed }, who);
  // UUID-10. The previous and current author labels come from the installed and incoming packages.
  assert.equal(checked.replacing_author, undefined);
  assert.deepEqual([next.replacing, next.replacing_author, next.publisher.publisher_id], [true, first.payload.manifest.publisher!.publisher_id, "Different author"]);
  const sameAuthor = await h.service.preview({ bundle: codeBundle() }, who);
  assert.equal(sameAuthor.replacing_author, undefined);
  await h.service.confirm({ preview_id: next.preview_id, consent: true }, who);
  assert.notEqual(h.projectRecords[0]!.package_digest, before.digest);
});

test("UUID-02 failed activation keeps the previous bytes and competing replacements cannot reuse the same approval", async t => {
  let fail = false;
  const h = await harness(undefined, true, undefined, () => { if (fail) throw new Error("activation failed"); });
  t.after(h.done);
  const install = async (bundle: PluginPackageBundle) => {
    const preview = await h.service.preview({ bundle }, who);
    return h.service.confirm({ preview_id: preview.preview_id, consent: true }, who);
  };
  const first = codeBundle(), left = codeBundle(packageAuthor("Left")), right = codeBundle(packageAuthor("Right"));
  await install(first);
  const held = h.projectRecords[0]!.package_digest!;
  const store = new PluginPackageStore(h.home), path = join(h.home, "plugin-packages", PACKAGE_PLUGIN_ID);
  fail = true;
  await assert.rejects(install(left), /activation failed/);
  assert.equal(h.projectRecords[0]!.package_digest, held);
  assert.deepEqual(await readdir(path), [held]);
  assert.equal(store.load(PACKAGE_PLUGIN_ID, held).digest, held);
  fail = false;
  const candidates = await Promise.all([left, right].map(bundle => h.service.preview({ bundle }, who)));
  const results = await Promise.allSettled(candidates.map(preview => h.service.confirm({ preview_id: preview.preview_id, consent: true }, who)));
  const conflicts = results.filter(outcome => outcome.status === "rejected");
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0]!.reason.code, "plugin.preview_unknown");
  const selected = h.projectRecords[0]!.package_digest!;
  assert.notEqual(selected, held);
  // The one it took the place of is kept for the person to go back to (S-plugin-earlier-version).
  assert.deepEqual((await readdir(path)).sort(), [held, selected].sort());
  assert.equal(store.load(PACKAGE_PLUGIN_ID, selected).digest, selected);
});

/** Previews and confirms a package as the person; answers "installed" or the code it was refused with. */
const confirmIn = (service: PluginInstallService) => async (bundle: PluginPackageBundle) => {
  const preview = await service.preview({ bundle }, who);
  return service.confirm({ preview_id: preview.preview_id, consent: true }, who)
    .then(() => "installed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
};

test("UUID-02 UUID-03 S-84 identical bytes keep one install and changed code needs fresh personal confirmation", async t => {
  const h = await harness(undefined, true);
  t.after(h.done);
  const a = codeBundle(), b = codeBundle(packageAuthor(), files => { files["index.mjs"] += "\n// replacement"; });
  await h.service.confirm({ preview_id: (await h.service.preview({ bundle: a }, who)).preview_id, consent: true }, who);
  const original = h.projectRecords[0]!.package_digest;
  const same = await h.service.preview({ bundle: structuredClone(a) }, who);
  assert.equal(same.already_installed, true);
  assert.equal(same.already_installed_here, true);
  await h.service.confirm({ preview_id: same.preview_id, consent: false }, who);
  assert.equal(h.installed.length, 1);
  const candidate = await h.service.preview({ bundle: b }, who);
  assert.equal(candidate.already_installed, false);
  assert.equal(candidate.already_installed_here, false);
  await assert.rejects(h.service.confirm({ preview_id: candidate.preview_id, consent: false }, who), refused("plugin.consent_required"));
  assert.equal(h.projectRecords[0]!.package_digest, original);
  assert.equal(await confirmIn(h.service)(b), "installed");
  assert.equal(h.projectRecords.length, 1);
  assert.equal(h.projectRecords[0]!.install_id, PACKAGE_PLUGIN_ID);
  assert.notEqual(h.projectRecords[0]!.package_digest, original);
  // The one it took the place of is kept for the person to go back to (S-plugin-earlier-version).
  assert.deepEqual((await readdir(join(h.home, "plugin-packages", PACKAGE_PLUGIN_ID))).sort(), [original!, h.projectRecords[0]!.package_digest!].sort());
});
test("RAC-1680 S-84 S-reserved-host-prefix a package with a UUID the Host's build ships is refused at the preview with plugin.id_namespace_conflict, before anything is written", async () => {
  const h = await harness(undefined, true);
  try {
    // The plugin studio left the plugin catalog for a platform package (47-1 C); its UUID stays the Host's, so no package takes its page grants.
    const todo = "e09bb1cc-e709-492a-a1f8-b27ed89514c8", git = "920e5488-c8d1-41dc-a336-5bcfd3581a69", studio = "0ccdd6ec-f0b0-4a1b-b7b6-f0755d8a81ca";
    // A built-in integration (its drivers declare it) and a Skill pack that comes with the system are the Host's build too.
    const github = "07f1ab23-3499-4e60-b804-8c6150d9c277", planning = "475194e3-663f-4855-87af-a64ff4b4b3d0";
    // 129-6 ②: Todo, Git and GitHub are packages the release preinstalls; the studio and the Skill pack are the platform's own parts.
    for (const id of [todo, git, github]) assert.ok(PREINSTALLED_PACKAGES.has(id), `${id} is preinstalled`);
    for (const id of [studio, planning]) assert.ok(HOST_PLUGIN_IDS.has(id), `${id} is one of the platform's`);
    const publisher = packageAuthor();
    const cases: Array<[string, PluginPackageBundle]> = [
      ["RAC-1680 a package with the Todo plugin's UUID", codeBundle(publisher, undefined, { pluginId: todo })],
      ["RAC-1680 a project package with a project plugin's UUID", codeBundle(publisher, undefined, { pluginId: git })],
      ["RAC-1680 a project package with the platform studio's UUID", codeBundle(publisher, undefined, { pluginId: studio })],
      ["RAC-1680 a package with the GitHub integration's UUID", codeBundle(publisher, undefined, { pluginId: github })],
      ["RAC-1680 a package with the system planning-methods Skill pack's UUID", codeBundle(publisher, undefined, { pluginId: planning })],
    ];
    const results: Record<string, string> = {};
    for (const [name, bundle] of cases) results[name] = await h.service.preview({ bundle }, who).then(() => "previewed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
    assert.deepEqual(results, Object.fromEntries(cases.map(([name]) => [name, "plugin.id_namespace_conflict"])), "every one is refused at the preview");
    h.nothingWritten();
  } finally { await h.done(); }
});

test("PSD-04 PSD-04a S-reserved-host-prefix a different package claiming a bundled UUID or a system. id is refused at the preview, before anything is written", async () => {
  const h = await harness(undefined, true);
  try {
    const publisher = packageAuthor();
    const ids = ["ab5074d0-0b24-4126-88f0-451866f53709", "system.example", "system.shelf", "system.artifacts", "system.characters"];
    const results: Record<string, string> = {};
    for (const id of ids) results[id] = await h.service.preview({ bundle: codeBundle(publisher, undefined, { pluginId: id }) }, who)
      .then(() => "previewed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
    assert.deepEqual(results, Object.fromEntries(Object.keys(results).map(name => [name, "plugin.id_namespace_conflict"])), "every one is refused at the preview");
    h.nothingWritten();
    assert.equal(await confirmIn(h.service)(codeBundle(publisher, undefined, { pluginId: "294ae82b-b3fe-4dd6-8e65-28613de2a18e" })), "installed", "a UUID of its own installs");
  } finally { await h.done(); }
});

// Batch 113 W1-c: a plugin keys its words with ui.locales.text_prefix. The platform's words are found by their prefixes, so a package may not
// key its words with one of them; the refusal is the same as for the Host's own UUIDs and comes before anything is written.
test("S-reserved-host-prefix a package whose text_prefix is one of the platform's is refused at the preview, before anything is written; its own prefix installs", async () => {
  const h = await harness(undefined, true);
  try {
    const publisher = packageAuthor();
    const keyed = (prefix: string, pluginId: string) => codeBundle(publisher, (files, manifest) => {
      const locales = { default: "en", available: ["en"], text_prefix: prefix };
      files["locales/en.json"] = JSON.stringify({ format_version: 1, owner: pluginId, locale: "en", messages: { [`${prefix}.page.title`]: "Notes" } });
      manifest.ui = { ...manifest.ui, locales };
    }, { pluginId });
    const results: Record<string, string> = {};
    for (const prefix of ["workbench", "shelf", "plugin-builder"]) {
      results[prefix] = await h.service.preview({ bundle: keyed(prefix, PACKAGE_PLUGIN_ID) }, who).then(() => "previewed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
    }
    assert.deepEqual(results, { workbench: "plugin.id_namespace_conflict",
      shelf: "plugin.id_namespace_conflict", "plugin-builder": "plugin.id_namespace_conflict" }, "a platform prefix is the platform's");
    // `common` is no prefix at all: the SDK refuses the Manifest before a package can even be signed.
    await assert.rejects(h.service.preview({ bundle: keyed("common", PACKAGE_PLUGIN_ID) }, who), declarationRefusal(/text_prefix cannot be common/u));
    h.nothingWritten();
    assert.equal(await confirmIn(h.service)(keyed("notes", PACKAGE_PLUGIN_ID)), "installed", "a prefix of its own installs");
  } finally { await h.done(); }
});

// Batch 113 W1-c review: a package's Manifest is read before its identity is checked, so reading it may not change whose words are whose. A
// package that claims a plugin's UUID with another text_prefix is refused (a Host UUID) or not installed (another publisher's), and the
// prefix the platform knows for that UUID, and the words found by it, are the same afterwards.
const keyedPackage = (publisher: ReturnType<typeof packageAuthor>, prefix: string, pluginId: string) => codeBundle(publisher, (files, manifest) => {
  const locales = { default: "en", available: ["en"], text_prefix: prefix };
  files["locales/en.json"] = JSON.stringify({ format_version: 1, owner: pluginId, locale: "en", messages: { [`${prefix}.page.title`]: "Notes" } });
  manifest.ui = { ...manifest.ui, locales };
}, { pluginId });

test("S-84 S-reserved-host-prefix previewing a package that claims a Host plugin's UUID with another text_prefix is refused, and that plugin's prefix and words are unchanged", async () => {
  const h = await harness(undefined, true);
  try {
    // Whose words a key names is read from the Manifest in hand (batch 113 W1-c2): the Host keys Todo's words by Todo's own Manifest, and a
    // preview has no table to write a prefix into.
    const todo = todoManifest.plugin_uuid, before = pluginTextOwner(todoManifest);
    assert.notEqual(before.prefix, todo, "the Host's Todo plugin has a prefix of its own");
    const result = await h.service.preview({ bundle: keyedPackage(packageAuthor(), "taken-over", todo) }, who).then(() => "previewed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
    assert.equal(result, "plugin.id_namespace_conflict");
    assert.equal(pluginTextOwnerOfPrefix("taken-over"), null, "reading the refused package indexed none of its words");
    assert.deepEqual(tryOwnedTextRef({ key: `${before.prefix}.page.title` }, pluginTextOwner(todoManifest)), { key: `${before.prefix}.page.title`, owner: todo }, "its words are still its own");
    assert.equal(tryOwnedTextRef({ key: "taken-over.page.title" }, pluginTextOwner(todoManifest)), null, "the package's prefix never became the Host plugin's");
    h.nothingWritten();
  } finally { await h.done(); }
});

test("S-84 previewing another publisher's package that claims an installed plugin's UUID with another text_prefix leaves that plugin's prefix and words as they were", async () => {
  const h = await harness(undefined, true);
  try {
    assert.equal(await confirmIn(h.service)(keyedPackage(packageAuthor(), "notes", PACKAGE_PLUGIN_ID)), "installed");
    const record = h.projectRecords[0]!;
    const installedWords = () => pluginTextOwner(new PluginPackageStore(h.home).load(PACKAGE_PLUGIN_ID, record.package_digest).packaged!.manifest);
    const before = installedWords();
    assert.equal(before.prefix, "notes");
    const preview = await h.service.preview({ bundle: keyedPackage(packageAuthor("Different author"), "borrowed", PACKAGE_PLUGIN_ID) }, who);
    assert.equal(preview.replacing, true);
    assert.equal(preview.publisher.publisher_id, "Different author");
    assert.notEqual(preview.replacing_author, preview.publisher.publisher_id);
    assert.deepEqual(installedWords(), before, "a preview names no one's words");
    assert.equal(pluginTextOwnerOfPrefix("borrowed"), null, "the other package's prefix is indexed for no one");
    assert.equal(tryOwnedTextRef({ key: "borrowed.page.title" }, installedWords()), null, "the other package's prefix never became the installed plugin's");
  } finally { await h.done(); }
});

test("RAC-1682 S-84 a compatible upgrade is saved and sent to the install port for running and disabled installations", async () => {
  const h = await harness(undefined, true);
  try {
    const publisher = packageAuthor(), confirm = confirmIn(h.service);
    assert.equal(await confirm(codeBundle(publisher)), "installed");
    for (const [state, version] of [["running", "1.1.0"], ["disabled", "1.2.0"]] as const) {
      h.projectRecords[0]!.state = state;
      const bundle = codeBundle(publisher, undefined, { version });
      const count = h.installed.length;
      assert.equal(await confirm(bundle), "installed");
      assert.equal(h.installed.length, count + 1);
      assert.equal(h.installed.at(-1)!.project, who.project_id);
      assert.deepEqual(await readdir(join(h.home, "plugin-packages")), [PACKAGE_PLUGIN_ID]);
      // What is kept of the versions before it is the Home record's to say (S-plugin-earlier-version), which this port does not write.
      assert.ok((await readdir(join(h.home, "plugin-packages", PACKAGE_PLUGIN_ID))).includes(h.projectRecords[0]!.package_digest!));
    }
  } finally { await h.done(); }
});

test("UUID-02 S-84 the review can replace the same UUID with a different author label", async t => {
  const h = await harness(undefined, true);
  t.after(h.done);
  const confirm = confirmIn(h.service);
  assert.equal(await confirm(codeBundle(packageAuthor("First"))), "installed");
  const changed = codeBundle(packageAuthor("Second"));
  assert.equal(await confirm(changed), "installed");
  assert.equal(h.projectRecords.length, 1);
  assert.equal(h.projectRecords[0]!.install_id, PACKAGE_PLUGIN_ID);
  assert.equal(h.projectRecords[0]!.publisher_id, "Second");
});

const sandboxTimeout = { timeout: 60_000 };

test("RAC-382 S-84 confirming in a real Host installs the package and starts it in the sandbox", sandboxTimeout, async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-install-host-"));
  const databasePath = join(home, "project.sqlite");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  seedDemoBoard(databasePath);
  const ref = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    const publisher = packageAuthor(), client = host.actionClient(ref);
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: DEMO_PROJECT_ID, permissions: PLUGIN_INSTALL_PERMISSIONS,
      user_action: { source: "management", conversation_ref: "cli:plugin-install", message_ref: "call-host" } };
    const preview = await client.invoke(person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: codeBundle(publisher) }) as { preview_id: string };
    await client.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: preview.preview_id, consent: true });

    // Batch 109-3: the record is in the Home's one install table, which keeps installs only (the project library keeps none); what runs is
    // the project's own instance of it, in the sandbox.
    const { db } = openHomePluginStore(home);
    try {
      const record = new SqlitePluginRuntimeRepository(db).list().find((item: PluginInstanceRecord) => item.plugin_id === PACKAGE_PLUGIN_ID);
      assert.deepEqual([record?.install_id, record?.state, record?.execution], [PACKAGE_PLUGIN_ID, "installed", "sandbox"]);
    } finally { db.close(); }
    const rows = (await client.invoke(person, { capability_id: pluginInstallActions.installed.capability_id }, {}) as
      { plugins: Array<{ plugin_id: string; state: string }> }).plugins.filter(row => row.plugin_id === PACKAGE_PLUGIN_ID);
    // Decision 70: the row carries no trust tier any more; what matters is that it runs.
    assert.deepEqual(rows.map(row => row.state), ["running"], "it runs in the project it was installed from");
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

/**
 * A code package with these methods (Skills), each body at `skills/<skill_id>/SKILL.md`, and these roles (role id → its name and body), each
 * with its own prompt at `prompts/<role_id>.md` (X-3).
 */
const methodPackage = (publisher: ReturnType<typeof packageAuthor>, options: { version: string; methods: ReturnType<typeof packageMethod>[]; bodies?: Record<string, string>;
  roles?: Record<string, { name: string; body: string }>; broken?: boolean }) => codeBundle(publisher, (files, manifest) => {
  for (const entry of options.methods) files[entry.body!] = options.bodies?.[entry.body!] ?? "逐条核对可验证的事实。";
  const roles = Object.entries(options.roles ?? {});
  for (const [role_id, { body }] of roles) files[`prompts/${role_id}.md`] = body;
  if (options.broken) files[PLUGIN_PACKAGE_FILES.entry] = "throw new Error('signed-method startup failed');\n";
  return { ...manifest, methods: options.methods,
    ...(roles.length ? { agent: { roles: roles.map(([role_id, { name }]) => ({ role_id, name, prompts: [role_id] })) }, prompts: declarationsOf(roles.map(([role_id, { name, body }]) => agentPrompt(role_id, body, { title: { literal: name } }))) } : {}) };
}, { version: options.version });

// A code package's signed bodies are its methods' (Skills) and its roles' prompts (X-3): the preview shows each, and the installed ones stay
// registered until the person confirms.
test("RAC-2640/2643 S-84 S-105 preview exposes each packaged body and compares the complete installed text before confirmation", { timeout: 90_000 }, async () => {
  const h = await installedPackageHost(), publisher = packageAuthor(), prefix = "😀".repeat(200);
  const shared = () => packageMethod("shared", "共享名称", "审阅");
  const base = { version: "1.1.0", methods: [shared(), packageMethod("removed-method", "将被移除", "核对")], bodies: { "skills/shared/SKILL.md": prefix + "旧尾部" },
    roles: { reviewer: { name: "审阅角色", body: prefix + "旧尾部" }, leaving: { name: "将移除角色", body: "将移除的角色正文" } } };
  try {
    const first = methodPackage(publisher, base);
    const peek = await h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: first }) as PluginInstallPreviewResult;
    // SKP-01: a method is a Skill and is listed in `skills`, ready for every AI once installed until the person turns it off (decision 118).
    assert.deepEqual(peek.skills?.map(item => [item.skill_id, item.name, item.change, item.state]), [["shared", "共享名称", undefined, "auto"], ["removed-method", "将被移除", undefined, "auto"]]);
    assert.equal(peek.skills![0]!.excerpt, prefix, "200 code points, without splitting surrogate pairs");
    assert.deepEqual(peek.agent_prompts?.map(item => [item.prompt_id, item.title, item.change, item.excerpt]),
      [["reviewer", "审阅角色", undefined, prefix], ["leaving", "将移除角色", undefined, "将移除的角色正文"]], "a role's prompt is listed by the role's name, its opening cut as a Skill's");
    assert.equal(peek.publisher.publisher_id, publisher.label); 
    assert.deepEqual(await h.plugins(), []);
    await h.install(first);
    const installedDigest = (await h.plugins())[0]!.manifest_digest;
    const next = methodPackage(publisher, { version: "1.2.0", methods: [shared(), packageMethod("new-method", "新增方法", "整理")],
      bodies: { "skills/shared/SKILL.md": prefix + "新尾部", "skills/new-method/SKILL.md": "<script>仅为文本</script>" },
      roles: { reviewer: { name: "审阅角色", body: prefix + "新尾部" }, joining: { name: "新增角色", body: "<b>仅为文本</b>" } } });
    const preview = await h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: next }) as PluginInstallPreviewResult;
    // RAC-2643: a changed tail beyond the displayed 200 code points still changes the upgrade preview.
    assert.deepEqual(preview.skills?.map(item => [item.skill_id, item.name, item.change, item.excerpt]), [["shared", "共享名称", "body_changed", prefix],
      ["new-method", "新增方法", "added", "<script>仅为文本</script>"], ["removed-method", "将被移除", "removed", "逐条核对可验证的事实。"]]);
    assert.deepEqual(preview.agent_prompts?.map(item => [item.prompt_id, item.title, item.change, item.excerpt]), [["reviewer", "审阅角色", "body_changed", prefix],
      ["joining", "新增角色", "added", "<b>仅为文本</b>"], ["leaving", "将移除角色", "removed", "将移除的角色正文"]]);
    assert.equal((await h.plugins())[0]!.manifest_digest, installedDigest, "preview keeps the installed content");
    const offered = () => homeAgentDefinitions(h.home).methods().filter(item => item.owner_id === PACKAGE_PLUGIN_ID).map(item => [item.skill_id, item.source.kind === "plugin" && item.source.plugin_id]);
    assert.deepEqual(offered(), [["shared", PACKAGE_PLUGIN_ID], ["removed-method", PACKAGE_PLUGIN_ID]]);
    const roles = () => homeAgentDefinitions(h.home).offeredRoles().filter(role => role.owner_id === PACKAGE_PLUGIN_ID);
    const roleBodies = () => roles().map(role => [role.role_id, role.name, role.source.kind === "plugin" && role.source.plugin_id,
      homeAgentDefinitions(h.home).roleMaterial(role.install_id, role.owner_id, role.role_id, "package").body]);
    assert.deepEqual(roleBodies(), [["reviewer", "审阅角色", PACKAGE_PLUGIN_ID, prefix + "旧尾部"], ["leaving", "将移除角色", PACKAGE_PLUGIN_ID, "将移除的角色正文"]], "the preview keeps the installed roles");
    await h.client.invoke(h.person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: preview.preview_id, consent: true });
    assert.notEqual((await h.plugins())[0]!.manifest_digest, installedDigest, "the confirmed replacement is what is installed");
    assert.deepEqual(offered(), [["shared", PACKAGE_PLUGIN_ID], ["new-method", PACKAGE_PLUGIN_ID]]);
    const upgraded = [["reviewer", "审阅角色", PACKAGE_PLUGIN_ID, prefix + "新尾部"], ["joining", "新增角色", PACKAGE_PLUGIN_ID, "<b>仅为文本</b>"]];
    assert.deepEqual(roleBodies(), upgraded);
    await assert.rejects(h.install(methodPackage(publisher, { version: "1.3.0", broken: true, methods: [shared()], bodies: { "skills/shared/SKILL.md": "未成功的新正文" } })), { code: "actions.execution_failed" });
    // SLIM-14 (Decision 70): no automatic rollback engine; a failed broken replacement exposes none of the failed package's methods or roles.
    assert.deepEqual(offered(), [], "a failed replacement exposes no broken methods");
    assert.deepEqual(roleBodies(), [], "a failed replacement exposes no broken roles");
  } finally { await h.close(); }
});

// X-3 (security review 12-05 item 1): an empty prompt body is the author's unfinished draft (decision 70), so it is neither refused when the
// package is read (RAC-2636 in security-invariants-sandbox-agent-bodies) nor when the installed plugin starts and registers its roles.
test("RAC-2636 X-3 S-105 a package whose role prompt is empty installs and starts: the role is registered with its body as written", { timeout: 90_000 }, async () => {
  const h = await installedPackageHost(), publisher = packageAuthor();
  try {
    await h.install(methodPackage(publisher, { version: "1.0.0", methods: [packageMethod("shared", "共享名称", "审阅")],
      roles: { reviewer: { name: "审阅角色", body: "" }, checker: { name: "核对角色", body: "逐项核对。" } } }));
    assert.deepEqual((await h.plugins()).map(row => row.state), ["running"], "it installs and runs");
    const roles = homeAgentDefinitions(h.home).offeredRoles().filter(role => role.owner_id === PACKAGE_PLUGIN_ID);
    assert.deepEqual(roles.map(role => [role.role_id, homeAgentDefinitions(h.home).roleMaterial(role.install_id, role.owner_id, role.role_id, "package").body]),
      [["reviewer", ""], ["checker", "逐项核对。"]], "both roles are registered, the empty one as written");
  } finally { await h.close(); }
});

// D0246/D0247: signed text comparison is independent of OS process isolation.
test("D0246 D0247 S-84 complete signed bodies and changed tails are reviewed on every platform", async () => {
  const h = await harness(), publisher = packageAuthor(), prefix = "😀".repeat(200);
  const shared = () => packageMethod("shared", "共享名称", "审阅");
  try {
    const first = methodPackage(publisher, { version: "1.1.0", methods: [shared()], bodies: { "skills/shared/SKILL.md": prefix + "旧尾部" }, roles: { reviewer: { name: "审阅角色", body: prefix + "旧尾部" } } });
    const initial = await h.service.preview({ bundle: first }, who);
    assert.equal(initial.skills![0]!.excerpt, prefix);
    assert.equal(initial.agent_prompts![0]!.excerpt, prefix);
    assert.equal(await confirmIn(h.service)(first), "installed");
    h.projectRecords.push({ ...installRecord(readCodePackage(first.payload).manifest), package_digest: pluginPackageDigest(parsePluginPackage(first).payload) });
    const installedDigest = h.projectRecords[0]!.package_digest;
    const next = methodPackage(publisher, { version: "1.2.0", methods: [shared()], bodies: { "skills/shared/SKILL.md": prefix + "新尾部" },
      roles: { reviewer: { name: "审阅角色", body: prefix + "新尾部" } } });
    const preview = await h.service.preview({ bundle: next }, who);
    assert.equal(preview.skills![0]!.excerpt, prefix);
    assert.equal(preview.skills![0]!.change, "body_changed", "the whole body is compared, not the excerpt");
    assert.deepEqual([preview.agent_prompts![0]!.excerpt, preview.agent_prompts![0]!.change], [prefix, "body_changed"], "a role's whole prompt is compared, not the excerpt");
    // Decision 70 / P1-16: Skills are versionless; changing a Skill body without bumping version previews cleanly as `body_changed` without installing.
    const sameVersion = methodPackage(publisher, { version: "1.2.0", methods: [shared()], bodies: { "skills/shared/SKILL.md": prefix + "新尾部" } });
    const versionlessPreview = await h.service.preview({ bundle: sameVersion }, who);
    assert.equal(versionlessPreview.skills![0]!.change, "body_changed");
    assert.equal(h.projectRecords[0]!.package_digest, installedDigest, "preview does not install");
  } finally { await h.done(); }
});

test("Q-cf2-04 preview refuses ReDoS OAuth regex patterns before evaluating default values or writing anything", async () => {
  const h = await harness(undefined, true);
  try {
    const publisher = packageAuthor();
    const base = integrationPackage(publisher);
    const evilManifest = structuredClone(base.payload.manifest) as PluginManifest;
    const service = evilManifest.connection_services![0]!;
    (service.auth as { methods: unknown[] }).methods = [
      ...service.auth.methods,
      {
        kind: "oauth",
        grant: "authorization_code",
        authorize_url: "https://api.example-feed.com/oauth/authorize",
        token_url: "https://api.example-feed.com/oauth/token",
        settings: [{
          key: "site",
          label: "Site",
          use: "path",
          pattern: "(a+)+$",
          default: `${"a".repeat(40)}!`,
        }],
      },
    ];
    const evilPayload = structuredClone(base.payload);
    evilPayload.manifest = evilManifest;
    replacePackageFile({ ...base, payload: evilPayload }, "manifest.json", JSON.stringify(evilManifest));
    const bundle: PluginPackageBundle = {
      payload: evilPayload,
    };
    const startedAt = Date.now();
    await assert.rejects(h.service.preview({ bundle }, who), refused("plugin.declaration_invalid"));
    assert.ok(Date.now() - startedAt < 500, "ReDoS pattern is rejected linearly without blocking the event loop");
    h.nothingWritten();
  } finally { await h.done(); }
});

// Batch 113 W1-c2 S-reserved-host-prefix: plugin dev installs straight into the Runtime, past the signed preview, so the Runtime itself
// refuses a platform text_prefix; a development plugin learns here what its real install would refuse, and nothing is kept.
test("W1-c2 S-reserved-host-prefix a development plugin whose text_prefix is the platform's is refused and stores nothing", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-dev-platform-prefix-"));
  try {
    const sample = join(directory, "sample");
    mkdirSync(join(sample, "locales"), { recursive: true });
    for (const file of ["index.mjs", "package.json", "prompts"]) cpSync(join(REPO_ROOT, "examples/plugin-sample", file), join(sample, file), { recursive: true });
    const rekey = (text: string) => text.replaceAll('"notes.', '"workbench.');
    for (const locale of ["en", "ja", "zh"]) {
      writeFileSync(join(sample, `locales/${locale}.json`), rekey(readFileSync(join(REPO_ROOT, `examples/plugin-sample/locales/${locale}.json`), "utf8")));
    }
    const manifest = JSON.parse(rekey(readFileSync(join(REPO_ROOT, "examples/plugin-sample/manifest.json"), "utf8"))) as {
      permissions: Array<{ permission: string }>; ui: { locales: { text_prefix: string } } };
    manifest.ui.locales.text_prefix = "workbench";
    writeFileSync(join(sample, "manifest.json"), JSON.stringify(manifest));
    mkdirSync(join(sample, "node_modules/@molis-ai"), { recursive: true });
    symlinkSync(join(REPO_ROOT, "packages/plugin-sdk"), join(sample, "node_modules/@molis-ai/molis-work-plugin-sdk"), "dir");
    const state = join(directory, "state");
    await assert.rejects(runLocalPluginDevelopment({ directory: sample, state_directory: state,
      grants: manifest.permissions.map(value => value.permission) }), { code: "plugin.id_namespace_conflict" });
    const database = homeSqlitePath(join(state, "home"), "home");
    if (existsSync(database)) {
      const db = openTestSqlite(database);
      // The Home's own preinstalled plugins are installed as it opens (129-6 ②); the refused development plugin left nothing.
      try { assert.deepEqual(new SqlitePluginRuntimeRepository(db).list().filter(row => !PREINSTALLED_PACKAGES.has(row.plugin_id)), [], "no installation is kept"); } finally { db.close(); }
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// S-extension-host-isolation: macOS confines the ExtensionHost with Seatbelt + Node `--permission`, and Linux (User 2026-12-08 approval,
// superseding 2026-12-06 #19) fails closed (`extension_host.runtime_unavailable`) without `bwrap`/`unshare` isolation; every other platform
// (e.g. `win32`) fails closed with `extension_host.unsupported_platform` so no code package is installed or started.
test("SEC: on unsupported platforms a code package is refused with extension_host.unsupported_platform, while linux requires OS isolation and confined Node args", async t => {
  const h = await installedPackageHost();
  t.after(h.close);
  const actualPlatform = process.platform;
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  try {
    if (actualPlatform === "linux") {
      const linuxLaunch = await extensionHostLaunch(extensionHostCodeRoots(h.home));
      assert.ok(linuxLaunch.command.endsWith("/bwrap") || linuxLaunch.command.endsWith("/unshare"), `linux launch must use OS sandbox, got ${linuxLaunch.command}`);
      assert.ok(linuxLaunch.args.includes("--unshare-net") || linuxLaunch.args.includes("-rn"), "linux launch isolates network namespace");
      assert.ok(linuxLaunch.args.includes("--permission"), "linux launch enables Node --permission");
      assert.ok(linuxLaunch.args.includes("--no-addons"), "linux launch disables native addons");
      assert.ok(linuxLaunch.args.some(arg => arg.startsWith("--allow-fs-read=")), "linux launch restricts reads to code roots");
    } else {
      // Off Linux, neither bwrap nor unshare exists: default tier fails closed instead of downgrading to unconfined network.
      await assert.rejects(extensionHostLaunch(extensionHostCodeRoots(h.home)), refused("extension_host.runtime_unavailable"));
      await assert.rejects(extensionHostLaunch(extensionHostCodeRoots(h.home), undefined, { localAccess: { files: true }, home: h.home }), refused("extension_host.runtime_unavailable"));
    }
  } finally { Object.defineProperty(process, "platform", platform); }
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    await assert.rejects(extensionHostLaunch(extensionHostCodeRoots(h.home)), refused("extension_host.unsupported_platform"));
    await assert.rejects(h.install(codeBundle(packageAuthor())), refused("actions.execution_failed"));
  } finally { Object.defineProperty(process, "platform", platform); }
  assert.deepEqual(await h.plugins(), [], "no installation is kept");
  assert.equal(await h.operation("notes.list"), undefined, "no action of the package is offered");
});

test("P1-13 confirm requires consent when installed only in another project and aborts consent recording if predecessor inheritance fails", async t => {
  const h = await harness();
  t.after(h.done);
  const bundle = codeBundle(packageAuthor());
  const pkg = parsePluginPackage(bundle);
  const kept = readCodePackage(pkg.payload);
  const digest = pluginPackageDigest(pkg.payload);
  const projectARecord = { ...installRecord(kept.manifest), package_digest: digest };

  // 1. Installed in another project (`already_installed: true`), absent from this project (`already_installed_here: false`).
  let installInProjectCalled = 0;
  let consentRecorded = 0;
  const crossStore = new PluginPackageStore(h.home);
  const savedRelease = crossStore.save(bundle, kept);
  crossStore.record = () => ({ ...projectARecord, package_digest: savedRelease.digest });
  const previewService = new PluginInstallService({
    ledger: h.ledger,
    packages: crossStore,
    now: () => AT,
    recordInstallConsent: async () => { consentRecorded += 1; },
    installInProject: async () => { installInProjectCalled += 1; },
    installed: async projectId => projectId === "project-a" ? [{ record: projectARecord, manifest: undefined }] : [],
    control: async () => ({ state: "disabled" }),
  });
  const preview = await previewService.preview({ bundle }, { project_id: "project-b", actor_id: LOCAL_PERSON_ACTOR_ID });
  assert.equal(preview.already_installed, true);
  assert.equal(preview.already_installed_here, false);
  await assert.rejects(
    previewService.confirm({ preview_id: preview.preview_id, consent: false }, { project_id: "project-b", actor_id: LOCAL_PERSON_ACTOR_ID }),
    { code: "plugin.consent_required" },
  );
  assert.equal(installInProjectCalled, 0, "consent: false must not install into another project");
  assert.equal(consentRecorded, 0);

  // 2. Failing inheritPredecessorGrants must reject and never proceed to recordInstallConsent.
  const inheritHome = await mkdtemp(join(tmpdir(), "molis-work-inherit-"));
  t.after(() => rm(inheritHome, { recursive: true, force: true }));
  const predId = "11111111-2222-4333-8444-555555555555";
  const succBundle = codeBundle(packageAuthor(), (_files, manifest) => ({
    ...manifest,
    plugin_uuid: "22222222-3333-4444-8555-666666666666",
    supersedes: predId,
  }));
  const succStore = new PluginPackageStore(inheritHome);
  let inheritConsents = 0;
  const inheritService = new PluginInstallService({
    ledger: h.ledger,
    packages: succStore,
    now: () => AT,
    recordInstallConsent: async () => { inheritConsents += 1; },
    inheritPredecessorGrants: async () => { throw new ActionError("actions.execution_failed", "inherit failed", { text_key: "common.error.internal" }); },
    installInProject: async () => {},
    installed: async () => [],
    control: async () => ({ state: "disabled" }),
  });
  const succPreview = await inheritService.preview({ bundle: succBundle }, who);
  const fakeCaller = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: who.project_id,
    audience: "user",
    permissions: [],
    beforeEffect: async () => {},
    assert_authority_current: () => {},
  } as unknown as ActionExecutionContext;
  await assert.rejects(
    inheritService.confirm({ preview_id: succPreview.preview_id, consent: true, inherit_predecessor_grants: true }, who, fakeCaller),
    { code: "actions.execution_failed", message: "inherit failed" },
  );
  assert.equal(inheritConsents, 0, "recordInstallConsent must not run when predecessor inheritance fails");
});

test("P2-8b control and repair serialize under withInstallation per plugin_id without blocking unrelated plugins", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-lock-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const packages = new PluginPackageStore(home);
  const events: string[] = [];
  const enteredInstall = Promise.withResolvers<void>();
  const releaseInstall = Promise.withResolvers<void>();
  const fakeCaller = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: who.project_id,
    audience: "user",
    permissions: [],
    beforeEffect: async () => {},
    assert_authority_current: () => {},
  } as unknown as ActionExecutionContext;

  const service = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages,
    now: () => AT,
    installInProject: async (_project, release) => {
      events.push(`confirm:install:${release.pluginId}`);
      enteredInstall.resolve();
      await releaseInstall.promise;
    },
    recordInstallConsent: async (manifest) => {
      events.push(`confirm:consent:${manifest.plugin_uuid}`);
    },
    installed: async () => [],
    control: async (_projectId, input) => {
      events.push(`control:${input.action}:${input.plugin_id}`);
      return { state: "disabled" };
    },
    repair: async (input) => {
      events.push(`repair:${input.plugin_id}`);
      return { plugin_id: input.plugin_id };
    },
  });

  const bundle = codeBundle(packageAuthor());
  const preview = await service.preview({ bundle }, who);
  const confirming = service.confirm({ preview_id: preview.preview_id, consent: true }, who, fakeCaller);
  await enteredInstall.promise;

  // Queue control and repair for the same plugin_id while confirm holds the per-plugin lock.
  const sameControl = service.control({ action: "disable", plugin_id: PACKAGE_PLUGIN_ID, keep_data: false }, who, fakeCaller);
  const sameRepair = service.repair({
    plugin_id: PACKAGE_PLUGIN_ID,
    expected_installation: { scope: "project", install_id: PACKAGE_PLUGIN_ID, installation_generation: "1", manifest_digest: "digest" },
  }, fakeCaller);

  // An unrelated plugin_id must NOT be blocked by PACKAGE_PLUGIN_ID's lock.
  await service.control({ action: "disable", plugin_id: SECOND_PLUGIN_ID, keep_data: false }, who, fakeCaller);
  assert.deepEqual(events, [
    `confirm:install:${PACKAGE_PLUGIN_ID}`,
    `control:disable:${SECOND_PLUGIN_ID}`,
  ], "control and repair for the locked plugin_id wait until confirm releases withInstallation");

  releaseInstall.resolve();
  await Promise.all([confirming, sameControl, sameRepair]);
  assert.deepEqual(events, [
    `confirm:install:${PACKAGE_PLUGIN_ID}`,
    `control:disable:${SECOND_PLUGIN_ID}`,
    `confirm:consent:${PACKAGE_PLUGIN_ID}`,
    `control:disable:${PACKAGE_PLUGIN_ID}`,
    `repair:${PACKAGE_PLUGIN_ID}`,
  ]);

  // Partition-local switches (enable/disable) in independent projects do not deadlock each other (S-84),
  // while same-project control and Home-wide uninstall still serialize cleanly.
  const partitionEvents: string[] = [];
  const enteredEnableA = Promise.withResolvers<void>();
  const releaseEnableA = Promise.withResolvers<void>();
  const partitionService = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages,
    now: () => AT,
    installInProject: async () => {},
    recordInstallConsent: async () => {},
    installed: async () => [],
    control: async (projectId, input) => {
      partitionEvents.push(`start:${projectId}:${input.action}`);
      if (projectId === "project-a" && input.action === "enable") {
        enteredEnableA.resolve();
        await releaseEnableA.promise;
      }
      partitionEvents.push(`end:${projectId}:${input.action}`);
      return { state: input.action === "enable" ? "running" : input.action === "disable" ? "disabled" : "uninstalled" };
    },
  });
  const enableA = partitionService.control({
    action: "enable",
    plugin_id: PACKAGE_PLUGIN_ID,
    expected_installation: { scope: "project", install_id: PACKAGE_PLUGIN_ID, installation_generation: "1", manifest_digest: "digest" },
    caller: fakeCaller,
  }, { project_id: "project-a" }, fakeCaller);
  await enteredEnableA.promise;

  // Cross-project disable in project-b completes without blocking on project-a's in-flight enable.
  await partitionService.control({ action: "disable", plugin_id: PACKAGE_PLUGIN_ID, keep_data: false }, { project_id: "project-b" }, fakeCaller);
  // Same-project disable in project-a and Home-wide uninstall must wait until project-a's enable finishes.
  const disableA = partitionService.control({ action: "disable", plugin_id: PACKAGE_PLUGIN_ID, keep_data: false }, { project_id: "project-a" }, fakeCaller);
  const uninstallB = partitionService.control({ action: "uninstall", plugin_id: PACKAGE_PLUGIN_ID, keep_data: false }, { project_id: "project-b" }, fakeCaller);
  await Promise.resolve();
  assert.deepEqual(partitionEvents, [
    "start:project-a:enable",
    "start:project-b:disable",
    "end:project-b:disable",
  ]);
  releaseEnableA.resolve();
  await Promise.all([enableA, disableA, uninstallB]);
  assert.deepEqual(partitionEvents, [
    "start:project-a:enable",
    "start:project-b:disable",
    "end:project-b:disable",
    "end:project-a:enable",
    "start:project-a:disable",
    "end:project-a:disable",
    "start:project-b:uninstall",
    "end:project-b:uninstall",
  ]);
});

test("P2-8c throwing inheritPredecessorGrants preserves obsolete package, rolls back committed install, and skips consent and reload", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-inherit-rollback-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { db } = openHomePluginStore(home);
  t.after(() => db.close());
  const rows = new SqlitePluginRuntimeRepository(db);
  const packages = new PluginPackageStore(home);
  const predId = "11111111-2222-4333-8444-555555555555";
  const fakeCaller = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: who.project_id,
    audience: "user",
    permissions: [],
    beforeEffect: async () => {},
    assert_authority_current: () => {},
  } as unknown as ActionExecutionContext;

  // Case 1: Upgrade where inheritPredecessorGrants throws must NOT discard v1 (obsolete), rolls back to v1, and discards v2.
  const upgId = "33333333-4444-4555-8666-777777777777";
  const v1Bundle = codeBundle(packageAuthor(), (_files, manifest) => ({ ...manifest, plugin_uuid: upgId, supersedes: predId }), { version: "1.0.0" });
  const v2Bundle = codeBundle(packageAuthor(), (_files, manifest) => ({ ...manifest, plugin_uuid: upgId, supersedes: predId }), { version: "2.0.0" });
  const v1Release = packages.save(v1Bundle, readCodePackage(parsePluginPackage(v1Bundle).payload));
  const v1Record: PluginInstanceRecord = {
    ...installRecord(v1Release.packaged.manifest),
    manifest_digest: pluginManifestDigest(v1Release.packaged.manifest),
    package_digest: v1Release.digest,
  };
  rows.save(v1Record);

  let consentCalls = 0;
  let reloadCalls = 0;
  const installedDigests: string[] = [];
  const upgradeService = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages,
    now: () => AT,
    installInProject: async (_projectId, release) => {
      installedDigests.push(release.digest);
      rows.save({
        ...installRecord(release.packaged.manifest),
        manifest_digest: pluginManifestDigest(release.packaged.manifest),
        package_digest: release.digest,
      });
    },
    inheritPredecessorGrants: async () => {
      throw new ActionError("actions.execution_failed", "inherit failed on upgrade", { text_key: "common.error.internal" });
    },
    recordInstallConsent: async () => { consentCalls += 1; },
    reloadInstalled: async () => { reloadCalls += 1; },
    installed: async () => rows.list().map(record => ({ record, manifest: undefined })),
    control: async () => ({ state: "disabled" }),
  });

  const v2Digest = pluginPackageDigest(parsePluginPackage(v2Bundle).payload);
  const upgPreview = await upgradeService.preview({ bundle: v2Bundle }, who);
  await assert.rejects(
    upgradeService.confirm({ preview_id: upgPreview.preview_id, consent: true, inherit_predecessor_grants: true }, who, fakeCaller),
    { code: "actions.execution_failed", message: "inherit failed on upgrade" },
  );
  assert.deepEqual(installedDigests, [v2Digest, v1Release.digest], "upgrade rolls back to prior v1 release");
  assert.equal(rows.get(upgId)?.package_digest, v1Release.digest, "Home install record restored to prior v1");
  assert.equal(packages.load(upgId, v1Release.digest).digest, v1Release.digest, "obsolete v1 package bytes remain intact on disk");
  assert.throws(() => packages.load(upgId, v2Digest), { code: "plugin.package_missing" }, "failed v2 candidate discarded from disk");
  assert.equal(consentCalls, 0);
  assert.equal(reloadCalls, 0);

  // Case 2: Fresh install where inheritPredecessorGrants throws uninstalls the uncommitted plugin and discards its package.
  const freshId = "44444444-5555-4666-8777-888888888888";
  const freshBundle = codeBundle(packageAuthor(), (_files, manifest) => ({ ...manifest, plugin_uuid: freshId, supersedes: predId }));
  const freshDigest = pluginPackageDigest(parsePluginPackage(freshBundle).payload);
  const controlCalls: Array<{ action: string; plugin_id: string }> = [];
  const freshService = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages,
    now: () => AT,
    installInProject: async (_projectId, release) => {
      rows.save({
        ...installRecord(release.packaged.manifest),
        manifest_digest: pluginManifestDigest(release.packaged.manifest),
        package_digest: release.digest,
      });
    },
    inheritPredecessorGrants: async () => {
      throw new ActionError("actions.execution_failed", "inherit failed on fresh install", { text_key: "common.error.internal" });
    },
    recordInstallConsent: async () => { consentCalls += 1; },
    reloadInstalled: async () => { reloadCalls += 1; },
    installed: async () => rows.list().map(record => ({ record, manifest: undefined })),
    control: async (_projectId, input) => {
      controlCalls.push({ action: input.action, plugin_id: input.plugin_id });
      const current = rows.get(input.plugin_id);
      if (current && input.action === "uninstall") {
        rows.save({ ...current, state: "uninstalled", uninstalled_at: AT });
      }
      return { state: "uninstalled" };
    },
  });

  const freshPreview = await freshService.preview({ bundle: freshBundle }, who);
  await assert.rejects(
    freshService.confirm({ preview_id: freshPreview.preview_id, consent: true, inherit_predecessor_grants: true }, who, fakeCaller),
    { code: "actions.execution_failed", message: "inherit failed on fresh install" },
  );
  assert.deepEqual(controlCalls, [{ action: "uninstall", plugin_id: freshId }], "half-committed fresh install is uninstalled on inherit failure");
  assert.equal(rows.get(freshId)?.state, "uninstalled");
  assert.throws(() => packages.load(freshId, freshDigest), { code: "plugin.package_missing" }, "failed fresh package discarded from disk");
  assert.equal(consentCalls, 0);
  assert.equal(reloadCalls, 0);
});
