import { installedPackageHost } from "./fixtures/signed-package-host.js";
import { packageMethod } from "./fixtures/code-package.js";
import { extensionHostCodeRoots, extensionHostLaunch, homeAgentDefinitions, readCodePackage } from "@molis-ai/molis-work-app-local-host";
type PluginInstallPreviewResult = Awaited<ReturnType<PluginInstallService["preview"]>>;
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { capability, permissionScopeKey, permissionSubjectOf, type CallPrincipal, type PermissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { localPackageSignAction, type LocalPackageSignResult } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { ActionService, assertActionInput, compileActionSchema } from "@molis-ai/molis-work-kernel";
import { contentPackageDraft, skillFromFolder } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTextOwnerOfPrefix } from "@molis-ai/molis-work-ui-host";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { MemoryPluginConsentLedger, SqlitePluginRuntimeRepository, pluginPackageSigningBytes, type PluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { createHostPermissions, recordInstallConsent, DEMO_PROJECT_ID, HOST_PLUGIN_IDS, MolisWorkLocalHost, openHomePluginStore, PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, PluginPackageStore, molisWorkHostProjectReference,
  pluginConsentProvider, pluginInstallActions, pluginInstallProvider, runLocalPluginDevelopment, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { PACKAGE_PLUGIN_ID, newPublisher, packageFiles, payloadOf, signedPackage, type PackageFiles } from "./fixtures/code-package.js";
import { SECOND_PLUGIN_ID } from "./fixtures/home-sandbox.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// S-84 (ac-trust T2): a plugin is installed from a signed package only through one path the person walks, and the Host checks the package
// before it writes anything. Unsigned, altered, wrongly signed, or not in the sandbox package format: refused at the preview; the
// confirmation takes only a preview the Host made for this person here, with their consent, and every one of these actions is the person's own (audience `user`, a protected entry's `user_action`).

const AT = "2026-10-25T00:00:00.000Z";
const who = { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID };
const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

/** The record of a signed package as the Home's one install table keeps it (batch 109-3: there is no other). */
const installRecord = (manifest: PluginManifest): PluginInstanceRecord => ({ install_id: `install-${manifest.plugin_uuid}-${manifest.version}`, installation_generation: "1",
  plugin_id: manifest.plugin_uuid, version: manifest.version, publisher_id: "publisher", publisher_signature: manifest.publisher.signature, manifest_digest: "digest",
  deployment: "local", selected_entrypoint: "plugin.mjs", grants: [], execution: "sandbox", publisher_trust: "pinned", state: "running", recovery_count: 0,
  last_error_code: null, installed_at: AT, updated_at: AT, uninstalled_at: null, retain_private_data: false });

/**
 * `recordInstalls`: an install also writes its record where the confirmation reads installations (`projectRecords`, the Home's one install
 * table, batch 109-3), over that plugin's earlier record of the same publisher; without it, a test writes those records itself.
 */
async function harness(ledger: PluginConsentLedger = new MemoryPluginConsentLedger(), recordInstalls = false, beforeInstalled?: () => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "molis-work-install-"));
  const installed: Array<{ project: string; plugin: string }> = [];
  const projectRecords: PluginInstanceRecord[] = [];
  const service = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger, packages: new PluginPackageStore(home), now: () => AT,
    installInProject: async (project, release) => {
      installed.push({ project, plugin: release.pluginId });
      if (!recordInstalls) return;
      const record = installRecord(release.packaged!.manifest);
      const earlier = projectRecords.findIndex(item => item.plugin_id === record.plugin_id && item.publisher_signature === record.publisher_signature);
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

const signRef = { capability_id: localPackageSignAction.capability_id, version: localPackageSignAction.version, provider_id: "plugin-install" };
const signPerson: ActionCallContext = { ...who, audience: "user", principal: { kind: "human", entry: "cli" }, permissions: PLUGIN_INSTALL_PERMISSIONS,
  user_action: { source: "management", conversation_ref: "local-package", message_ref: "publish" } };
const localContentId = "993e477b-1bdb-4ab7-a403-f0a221162406";
const localDraft = (scope: "home" | "project" = "project", version = "1.0.0") => contentPackageDraft({
  plugin_uuid: localContentId, version, name: "Signed Skills", scope,
  skills: [skillFromFolder(new Map([
    ["SKILL.md", Buffer.from("---\nname: notes\ndescription: Organize notes.\napplies_to: both\n---\n\nSort the notes.\n")],
    ["assets/byte.txt", Buffer.from("M")],
  ]))],
});
const identityPath = (home: string) => join(home, "config", "plugin-publisher.json");

test("SPC-15 S-84 the public signing action keeps only its declared input and returns only a preview ID", () => {
  assert.equal(localPackageSignAction.operation, "command");
  assert.deepEqual(localPackageSignAction.action.audiences, ["user"]);
  assert.deepEqual(localPackageSignAction.action.permissions, ["plugin-install:write"]);
  const input = compileActionSchema(localPackageSignAction.action.input_schema), output = compileActionSchema(localPackageSignAction.action.output_schema!);
  const draft = localDraft();
  assert.equal(input(draft), true);
  assert.equal(input({ manifest: draft.manifest }), false);
  // W1-b: an identity or a field a file does not declare is dropped before the handler (who signs comes from the call), never signed.
  assert.deepEqual(assertActionInput(localPackageSignAction.action.input_schema, { ...draft, actor_id: "somebody" }), draft);
  assert.deepEqual(assertActionInput(localPackageSignAction.action.input_schema, { ...draft, files: [{ ...draft.files[0], bytes: 1 }, ...draft.files.slice(1)] }), draft);
  assert.equal(output({ preview_id: "preview" }), true);
  // That the real Host returns nothing but the preview ID is asserted on its answer (SPC-15 S-84 below), not by a schema.
});

test("SPC-15 S-84 local signing refuses invalid content and unauthorized calls before creating an identity or an installation", async t => {
  const h = await harness();
  t.after(h.done);
  const actions = new ActionService();
  actions.registerProvider(pluginInstallProvider(h.service, undefined, h.home));
  const draft = localDraft(), { files, manifest: sandbox } = packageFiles("fixture-publisher");
  const { publisher: _publisher, ...sandboxManifest } = sandbox;
  const sandboxFiles = Object.entries(files).map(([path, content]) => ({ path, content_base64: Buffer.from(content!).toString("base64") }));
  for (const [candidate, code] of [
    [{ ...draft, manifest: { ...draft.manifest, publisher: sandbox.publisher } }, "plugin.declaration_invalid"],
    [{ ...draft, files: [...draft.files, { path: "manifest.json", content_base64: "e30=" }] }, "plugin.declaration_invalid"],
    [{ manifest: sandboxManifest, files: sandboxFiles }, "plugin.declaration_invalid"],
    [{ ...draft, files: [{ ...draft.files[0]!, path: "../SKILL.md" }, draft.files[1]!] }, "plugin.declaration_invalid"],
    [{ ...draft, files: draft.files.slice(0, 1) }, "plugin.declaration_invalid"],
    [{ ...draft, files: [{ ...draft.files[0]!, content_base64: Buffer.alloc(SKILL_LIMITS.fileBytes + 1).toString("base64") }, draft.files[1]!] }, "plugin.declaration_invalid"],
    [{ ...draft, files: draft.files.map(file => file.path.endsWith("/byte.txt") ? { ...file, content_base64: "TR==" } : file) }, "plugin.package_invalid"],
  ] as const) await assert.rejects(actions.invoke(signPerson, signRef, candidate), refused(code));
  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    const caller = { ...signPerson, audience };
    assert.equal((await actions.discover(caller)).some(view => view.capability_id === signRef.capability_id), false);
    await assert.rejects(actions.invoke(caller, signRef, draft), refused("actions.forbidden"));
  }
  await assert.rejects(actions.invoke({ ...signPerson, user_action: undefined }, signRef, draft), refused("actions.forbidden"));
  await assert.rejects(actions.invoke({ ...signPerson, permissions: ["plugin-install:read"] }, signRef, draft), refused("actions.forbidden"));
  await assert.rejects(actions.invoke({ ...signPerson, project_id: null }, signRef, localDraft("home")), refused("actions.project_required"));
  assert.equal(existsSync(identityPath(h.home)), false);
  assert.equal(existsSync(join(h.home, "security", "secrets.json")), false);
  assert.equal(existsSync(join(h.home, "security", "secrets.key")), false);
  h.nothingWritten();
});

test("SPC-15 S-84 the manifest budget includes the final publisher before opening the signing identity", async t => {
  const h = await harness();
  t.after(h.done);
  const actions = new ActionService();
  actions.registerProvider(pluginInstallProvider(h.service, undefined, h.home));
  const draft = localDraft();
  const publisher = { publisher_id: "molis-home", signature: "ed25519:sha256:" + "a".repeat(64) };
  const wireBytes = Buffer.byteLength(JSON.stringify({ ...draft.manifest, publisher }));
  const name = String(draft.manifest.name) + "x".repeat(SKILL_LIMITS.fileBytes - wireBytes + 1);
  await assert.rejects(actions.invoke(signPerson, signRef, { ...draft, manifest: { ...draft.manifest, name } }), refused("plugin.declaration_invalid"));
  assert.equal(existsSync(identityPath(h.home)), false, "an oversized final manifest never opens the signing identity");
  assert.equal(existsSync(join(h.home, "security", "secrets.json")), false);
  assert.equal(existsSync(join(h.home, "security", "secrets.key")), false);
  h.nothingWritten();
});

test("SPC-15 S-84 a real Host signs for preview, and ordinary confirmation installs once", async t => {
  const h = await installedPackageHost();
  t.after(h.close);
  const { preview_id, ...rest } = await h.client.invoke(h.person, signRef, localDraft()) as LocalPackageSignResult;
  assert.deepEqual(rest, {});
  assert.match(preview_id, /^[0-9a-f-]{36}$/u);
  assert.equal(existsSync(identityPath(h.home)), true);
  assert.equal(existsSync(join(h.home, "plugin-packages")), false);
  const installed = async () => (await h.client.invoke(h.person, pluginInstallActions.installed, {}) as { plugins: Array<{ plugin_id: string; version: string }> })
    .plugins.filter(plugin => plugin.plugin_id === localContentId);
  assert.deepEqual(await installed(), []);
  const confirmed = await h.client.invoke(h.person, pluginInstallActions.confirm, { preview_id, consent: true }) as
    { plugin_id: string; version: string; publisher_key_id: string };
  assert.deepEqual([confirmed.plugin_id, confirmed.version], [localContentId, "1.0.0"]);
  assert.deepEqual((await installed()).map(plugin => plugin.version), ["1.0.0"]);
  const store = new PluginPackageStore(h.home);
  assert.equal(store.load(localContentId, confirmed.publisher_key_id, "1.0.0").packaged?.manifest.publisher.signature, confirmed.publisher_key_id);
  await assert.rejects(h.client.invoke(h.person, pluginInstallActions.confirm, { preview_id, consent: true }), refused("plugin.preview_unknown"));
  assert.deepEqual(store.releases(localContentId, confirmed.publisher_key_id).map(pkg => pkg.manifest.version), ["1.0.0"]);
});

test("SPC-15 S-84 an ordinary held preview is readable only by its owner, stays single-use, and reading does not extend expiry", async t => {
  const h = await harness(undefined, true);
  t.after(h.done);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const actions = new ActionService();
  actions.registerProvider(pluginInstallProvider(h.service, undefined, h.home));
  // A Skill-only content pack may be the person's own (user decision 2026-11-28): one that asks for the Home is held as the Home's, a member of
  // every partition once confirmed. A package with code never is: this action signs content drafts only (a sandbox Manifest is
  // `plugin.declaration_invalid`), the sandbox shapes write no scope, and the Runtime refuses one that asks for the Home (RAC-961).
  const personal = (await actions.invoke(signPerson, signRef, localDraft("home")) as LocalPackageSignResult).preview_id;
  assert.equal(h.service.readPreview(personal, who).runtime_scope, "home");
  const sign = async () => (await actions.invoke(signPerson, signRef, localDraft()) as LocalPackageSignResult).preview_id;
  const previewId = await sign();
  for (const different of [{ ...who, actor_id: "other" }, { ...who, project_id: "elsewhere" }]) {
    assert.throws(() => h.service.readPreview(previewId, different), refused("plugin.preview_unknown"));
  }
  const view = h.service.readPreview(previewId, who);
  assert.equal(view.runtime_scope, "project");
  const homeKey = h.service.readPreview(personal, who).publisher.key_id;
  assert.equal(view.publisher.key_id, homeKey, "the Home's one signing identity signs both drafts");
  assert.deepEqual(h.service.readPreview(previewId, who), view);
  await h.service.confirm({ preview_id: previewId, consent: true }, who);
  assert.throws(() => h.service.readPreview(previewId, who), refused("plugin.preview_unknown"));
  await assert.rejects(h.service.confirm({ preview_id: previewId, consent: true }, who), refused("plugin.preview_unknown"));

  const expiring = await sign();
  now += 14 * 60_000;
  assert.equal(h.service.readPreview(expiring, who).publisher.key_id, homeKey);
  now += 60_000;
  assert.throws(() => h.service.readPreview(expiring, who), refused("plugin.preview_unknown"));
  await assert.rejects(h.service.confirm({ preview_id: expiring, consent: true }, who), refused("plugin.preview_unknown"));
  assert.equal(h.installed.length, 1);
});

for (const stage of ["identity", "preview"] as const) for (const denial of ["cancelled", "forbidden"] as const) {
  test(`SPC-15 S-84 ${denial} at the ${stage} wait leaves no newly held preview or installation`, async t => {
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    let signing = false, revoked = false;
    const wait = async () => { entered.resolve(); await resume.promise; };
    const h = await harness(undefined, false, stage === "preview" ? async () => { if (signing) await wait(); } : undefined);
    t.after(async () => { resume.resolve(); await h.done(); });
    const actions = new ActionService(undefined, { beforeEffect: async () => { if (stage === "identity") await wait(); } });
    actions.registerProvider(pluginInstallProvider(h.service, undefined, h.home));
    const bundle = signedPackage(newPublisher());
    const oldest = await h.service.preview({ bundle }, who);
    for (let index = 1; index < 16; index++) await h.service.preview({ bundle }, who);
    const controller = new AbortController();
    signing = true;
    const pending = actions.invoke({ ...signPerson, signal: controller.signal, assert_authority_current: () => {
      if (revoked) throw new ActionError("actions.forbidden", "signing grant revoked");
    } }, signRef, localDraft());
    const rejected = assert.rejects(pending, refused(`actions.${denial}`));
    await entered.promise;
    assert.equal(existsSync(identityPath(h.home)), stage === "preview");
    if (denial === "cancelled") controller.abort(new ActionError("actions.cancelled", "signing cancelled")); else revoked = true;
    resume.resolve();
    await rejected;
    assert.deepEqual(h.service.readPreview(oldest.preview_id, who), oldest, "a refused call did not evict a held preview");
    assert.equal(existsSync(identityPath(h.home)), stage === "preview");
    h.nothingWritten();
  });
}

test("RAC-387 S-84 a package with no signature is refused at the preview with plugin.signature_invalid, and nothing is written", async () => {
  const h = await harness();
  try {
    const { files, manifest } = packageFiles(newPublisher().identity);
    const unsigned: PluginPackageBundle = { payload: payloadOf(manifest, files), signature: null, publisher_key: null };
    await assert.rejects(h.service.preview({ bundle: unsigned }, who), refused("plugin.signature_invalid"));
    h.nothingWritten();
  } finally { await h.done(); }
});

test("RAC-382 S-84 a package altered after it was signed is refused with plugin.signature_invalid; a key its Manifest does not name with plugin.signer_mismatch", async () => {
  const h = await harness();
  try {
    const publisher = newPublisher(), bundle = signedPackage(publisher);
    const altered = structuredClone(bundle);
    altered.payload.files = altered.payload.files.map(file => file.path === PLUGIN_PACKAGE_FILES.entry ? { ...file, content_base64: Buffer.from("export const operations = {};\n").toString("base64") } : file);
    await assert.rejects(h.service.preview({ bundle: altered }, who), refused("plugin.signature_invalid"));
    const other = newPublisher();
    await assert.rejects(h.service.preview({ bundle: { ...bundle, publisher_key: { algorithm: "ed25519", spki_base64: other.signer.public_key_spki_base64 } } }, who), refused("plugin.signer_mismatch"));
    h.nothingWritten();
    assert.equal((await h.service.preview({ bundle }, who)).preview.plugin_id, PACKAGE_PLUGIN_ID, "the unaltered package previews");
  } finally { await h.done(); }
});

const NOT_IN_THE_FORMAT: Array<[string, (files: PackageFiles, manifest: PluginManifest) => void | PluginManifest]> = [
  ["a file the format does not have", files => { files["extra.txt"] = "hello"; }],
  ["an empty index.mjs", files => { files[PLUGIN_PACKAGE_FILES.entry] = ""; }],
  ["an empty client.mjs", files => { files[PLUGIN_PACKAGE_FILES.client] = ""; }],
  ["a method whose body the package does not ship", (_files, manifest) => ({ ...manifest, methods: [packageMethod("proofread", "校对", "逐项核对事实")] })],
];

test("RAC-383 S-84 a package that verifies but is not in the sandbox package format is refused with plugin.declaration_invalid, before anything is written", async () => {
  for (const [name, change] of NOT_IN_THE_FORMAT) {
    const h = await harness();
    try {
      const bundle = signedPackage(newPublisher(), change);
      await assert.rejects(h.service.preview({ bundle }, who), refused("plugin.declaration_invalid"), name);
      h.nothingWritten();
    } finally { await h.done(); }
  }
  // A content package that carries code does not read as a Manifest at all: signing it (and verifying it) refuses it.
  assert.throws(() => signedPackage(newPublisher(), (_files, manifest) => { Object.assign(manifest, { kind: "content" }); }), refused("plugin.declaration_invalid"),
    "a content package that carries code");
  // A package without its entry is not a package at all: reading it (to sign, and again to verify) refuses it.
  assert.throws(() => signedPackage(newPublisher(), files => { files[PLUGIN_PACKAGE_FILES.entry] = undefined; }), refused("plugin.package_invalid"), "no index.mjs");
});

const terminalPermission = () => ({ permission: "terminal:run", reason: "Open a terminal" });
function replaceSignedFile(bundle: PluginPackageBundle, path: string, contents: string): void {
  const file = bundle.payload.files.find(item => item.path === path);
  assert.ok(file, path);
  file.content_base64 = Buffer.from(contents).toString("base64");
}

test("XD-03 a code package can declare restricted version control on the installation sheet", async t => {
  const h = await harness(undefined, true);
  t.after(h.done);
  const vcs = { permission: "vcs:run", reason: "Read repository status" };
  const bundle = signedPackage(newPublisher(), (_files, manifest) => ({
    ...manifest, vcs: { programs: ["git"] }, permissions: [...manifest.permissions, vcs],
  }));
  const { preview_id, preview } = await h.service.preview({ bundle }, who);
  assert.deepEqual(preview.permissions.find(row => row.permission === vcs.permission), vcs);
  h.nothingWritten();
  await h.service.confirm({ preview_id, consent: true }, who);
  assert.deepEqual(h.installed, [{ project: who.project_id, plugin: PACKAGE_PLUGIN_ID }]);
});

test("BL910-01 S-103 an installed package that declares terminal:run previews with it on the sheet, writes nothing until the person agrees, and installs on agreement", async t => {
  const h = await harness(undefined, true), publisher = newPublisher();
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
  const bundle = signedPackage(publisher, (_files, manifest) => { manifest.permissions = [...manifest.permissions, terminalPermission()]; });
  await assert.rejects(h.service.confirm({ preview_id: await listed(bundle), consent: false }, who), refused("plugin.consent_required"));
  h.nothingWritten();
  await h.service.confirm({ preview_id: await listed(bundle), consent: true }, who);
  assert.deepEqual(h.installed, [{ project: who.project_id, plugin: PACKAGE_PLUGIN_ID }]);
});

test("X-3 S-84 a package's own use of this computer's files and network, and a platform service it may use only on a stored allow, are agreed on the sheet and recorded once as lasting allows; a turned-off item stays off", async t => {
  const h = await harness(undefined, true), publisher = newPublisher();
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
  const person = { ...signPerson, beforeEffect: async () => undefined };
  const subjectKey = pluginSubjectKey(PACKAGE_PLUGIN_ID), home = { kind: "home" } as const, space = { kind: "partition", partitionId: who.project_id } as const;
  const held = async (scopeKey: PermissionScopeKey) => (await permissions.service.listGrants({ scopeKey, subjectKey }, { page_size: 10 })).items
    .map(row => `${row.capability}:${row.effect}:${row.source ?? ""}`).sort();
  const bundle = signedPackage(publisher, (_files, manifest) => ({ ...manifest, permissions: [...manifest.permissions, terminalPermission()],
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
  const plain = signedPackage(publisher);
  assert.equal((await service.preview({ bundle: plain }, who)).local_access, undefined);
});

test("RAC-383 S-84 an unknown runtime scope is refused before signing with plugin.manifest_invalid, before anything is written", async () => {
  const h = await harness();
  try {
    assert.throws(() => signedPackage(newPublisher(), (_files, manifest) => {
      Object.assign(manifest, { runtime: { scope: "unknown" } });
    }), refused("plugin.manifest_invalid"));
    h.nothingWritten();
  } finally { await h.done(); }
});

test("RAC-382 S-84 a preview needs the person's consent, belongs to its project, and confirms once", async () => {
  const h = await harness();
  try {
    const publisher = newPublisher(), bundle = signedPackage(publisher);
    const preview = await h.service.preview({ bundle }, who);
    assert.equal(preview.publisher.key_id, publisher.identity);
    await assert.rejects(h.service.confirm({ preview_id: preview.preview_id, consent: false }, who), refused("plugin.consent_required"));
    h.nothingWritten();
    const other = await h.service.preview({ bundle }, who);
    await assert.rejects(h.service.confirm({ preview_id: other.preview_id, consent: true }, { ...who, project_id: "another-project" }), refused("plugin.preview_unknown"), "a preview belongs to its project");
    h.nothingWritten();

    const confirmed = await h.service.preview({ bundle }, who);
    assert.deepEqual(await h.service.confirm({ preview_id: confirmed.preview_id, consent: true }, who), { plugin_id: PACKAGE_PLUGIN_ID, version: "1.0.0", publisher_key_id: publisher.identity });
    assert.deepEqual(h.installed, [{ project: who.project_id, plugin: PACKAGE_PLUGIN_ID }]);
    await assert.rejects(h.service.confirm({ preview_id: confirmed.preview_id, consent: true }, who), refused("plugin.preview_unknown"), "the preview was used up");

    const next = await h.service.preview({ bundle: signedPackage(publisher, undefined, { version: "1.1.0" }) }, who);
    await h.service.confirm({ preview_id: next.preview_id, consent: true }, who);
    assert.equal(h.installed.length, 2);
  } finally { await h.done(); }
});

test("RAC-393 S-84 only the person's own action installs: no other audience reaches it, and a user call without the protected entry's user_action is refused", async () => {
  const h = await harness();
  try {
    const actions = new ActionService();
    actions.registerProvider(pluginConsentProvider(h.ledger)); actions.registerProvider(pluginInstallProvider(h.service));
    const caller = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: who.project_id, permissions: PLUGIN_INSTALL_PERMISSIONS, ...extra });
    const bundle = signedPackage(newPublisher());
    const preview = (context: ActionCallContext) => actions.invoke(context, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle });
    for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
      const seen = (await actions.discover(caller({ audience }))).filter(view => view.capability_id.startsWith("plugins.install."));
      assert.deepEqual(seen, [], `${audience} does not see them`);
      await assert.rejects(preview(caller({ audience })), error => error instanceof ActionError, `${audience} cannot call them`);
    }
    await assert.rejects(preview(caller()), refused("actions.forbidden"), "the entry gave no user action");
    h.nothingWritten();
    const person = caller({ user_action: { source: "management", conversation_ref: "cli:plugin-install", message_ref: "call-one" } });
    const shown = await preview(person) as { preview_id: string; preview: { plugin_id: string } };
    assert.equal(shown.preview.plugin_id, PACKAGE_PLUGIN_ID);
    await assert.rejects(actions.invoke(caller(), { capability_id: pluginInstallActions.confirm.capability_id, version: 1 }, { preview_id: shown.preview_id, consent: true }), refused("actions.forbidden"));
    h.nothingWritten();
    const confirmed = await actions.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id, version: 1 }, { preview_id: shown.preview_id, consent: true });
    assert.equal((confirmed as { plugin_id: string }).plugin_id, PACKAGE_PLUGIN_ID);
  } finally { await h.done(); }
});

// Batch 109-3: a signed package is installed once into the Home's one install table and runs in the projects it is added to. S-80 (user
// 2026-11-28): a package that carries code does not open the personal space, so one whose Manifest asks for the Home is refused at the preview
// with plugin.home_scope_unavailable; only a content package of Skills may.
test("RAC-961 RAC-962 S-80 S-84 a package that asks for the Home is refused at the preview, whoever asks, before anything is written", async () => {
  const h = await harness();
  try {
    const home = () => signedPackage(newPublisher(), (_files, manifest) => { manifest.runtime = { scope: "home" }; });
    await assert.rejects(h.service.preview({ bundle: home() }, who), refused("plugin.home_scope_unavailable"), "the person's own preview");
    assert.equal((await h.service.preview({ bundle: signedPackage(newPublisher()) }, who)).runtime_scope, "project", "a package that says nothing runs where it is added");

    // The audiences refused for any package are refused for this one too.
    const actions = new ActionService();
    actions.registerProvider(pluginConsentProvider(h.ledger)); actions.registerProvider(pluginInstallProvider(h.service));
    const call = (context: ActionCallContext) => actions.invoke(context, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle: home() });
    const caller = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: who.project_id, permissions: PLUGIN_INSTALL_PERMISSIONS, ...extra });
    for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) await assert.rejects(call(caller({ audience })), error => error instanceof ActionError, `${audience} cannot preview a Home package`);
    await assert.rejects(call(caller()), refused("actions.forbidden"), "a user call without the entry's user action");
    h.nothingWritten();
  } finally { await h.done(); }
});

test("S-84 a kept package is read back with the checks it was installed with: its signature, its code, the installation it belongs to", async () => {
  const h = await harness();
  try {
    const publisher = newPublisher(), preview = await h.service.preview({ bundle: signedPackage(publisher) }, who);
    await h.service.confirm({ preview_id: preview.preview_id, consent: true }, who);
    const store = new PluginPackageStore(h.home), key = [PACKAGE_PLUGIN_ID, publisher.identity, "1.0.0"] as const;
    assert.deepEqual([store.load(...key).pluginId, store.load(...key).packaged?.manifest.publisher.signature], [PACKAGE_PLUGIN_ID, publisher.identity]);
    assert.throws(() => store.load(PACKAGE_PLUGIN_ID, publisher.identity, "9.9.9"), /找不到已安装的插件包/);
    assert.throws(() => store.load(PACKAGE_PLUGIN_ID, newPublisher().identity, "1.0.0"), /找不到已安装的插件包/, "another publisher's key does not read it");
    const [directory] = await readdir(join(h.home, "plugin-packages"));
    const code = join(h.home, "plugin-packages", directory!, PLUGIN_PACKAGE_FILES.entry);
    await chmod(code, 0o600); await writeFile(code, "export const operations = {};\n");
    assert.throws(() => store.load(...key), /被改过/, "code that differs from the signed package is not run");
  } finally { await h.done(); }
});

/** Previews and confirms a package as the person; answers "installed" or the code it was refused with. */
const confirmIn = (service: PluginInstallService) => async (bundle: PluginPackageBundle) => {
  const preview = await service.preview({ bundle }, who);
  return service.confirm({ preview_id: preview.preview_id, consent: true }, who)
    .then(() => "installed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
};

test("RAC-1500 RAC-1501 RAC-1502 S-84 another publisher's package of a plugin the Home already holds is refused at the confirmation, before the package is kept, whether that installation runs or is switched off", async () => {
  const h = await harness(undefined, true);
  try {
    const a = newPublisher(), b = newPublisher(), c = newPublisher();
    const confirm = confirmIn(h.service);
    const snapshot = async () => ({ dirs: (await readdir(join(h.home, "plugin-packages"))).sort(), installs: h.installed.length });
    assert.equal(await confirm(signedPackage(a)), "installed", "a's plugin is in the Home's one install table");

    // Each step is compared with what was written just before it, and all of them in one assertion, so a failure shows every step.
    const step = async (bundle: PluginPackageBundle) => { const before = await snapshot(); return { code: await confirm(bundle), unchanged: isDeepStrictEqual(await snapshot(), before) }; };
    const results: Record<string, { code: string; unchanged: boolean }> = {};
    results["RAC-1500 b, a new publisher"] = await step(signedPackage(b, undefined, { version: "2.0.0" }));
    assert.equal(await confirm(signedPackage(c, undefined, { pluginId: SECOND_PLUGIN_ID })), "installed", "c has a plugin of its own");
    results["RAC-1501 c, a publisher the Home knows"] = await step(signedPackage(c, undefined, { version: "2.0.0" }));
    h.projectRecords.find(record => record.plugin_id === PACKAGE_PLUGIN_ID)!.state = "disabled";
    results["RAC-1502 b, installation switched off"] = await step(signedPackage(b, undefined, { version: "2.1.0" }));
    const refusedUntouched = { code: "plugin.definition_conflict", unchanged: true };
    assert.deepEqual(results, { "RAC-1500 b, a new publisher": refusedUntouched, "RAC-1501 c, a publisher the Home knows": refusedUntouched, "RAC-1502 b, installation switched off": refusedUntouched },
      "refused, with no package kept and nothing installed");
  } finally { await h.done(); }
});

test("RAC-1680 S-84 S-reserved-host-prefix a package with a UUID the Host's build ships is refused at the preview with plugin.id_namespace_conflict, before anything is written", async () => {
  const h = await harness(undefined, true);
  try {
    // The plugin studio left the plugin catalog for a platform package (47-1 C); its UUID stays the Host's, so no package takes its page grants.
    const todo = "e09bb1cc-e709-492a-a1f8-b27ed89514c8", git = "920e5488-c8d1-41dc-a336-5bcfd3581a69", studio = "0ccdd6ec-f0b0-4a1b-b7b6-f0755d8a81ca";
    // A built-in integration (its drivers declare it) and a Skill pack that comes with the system are the Host's build too.
    const github = "07f1ab23-3499-4e60-b804-8c6150d9c277", planning = "475194e3-663f-4855-87af-a64ff4b4b3d0";
    for (const id of [todo, git, studio, github, planning]) assert.ok(HOST_PLUGIN_IDS.has(id), `${id} is one of the Host's`);
    const publisher = newPublisher();
    const cases: Array<[string, PluginPackageBundle]> = [
      ["RAC-1680 a package with the Todo plugin's UUID", signedPackage(publisher, undefined, { pluginId: todo })],
      ["RAC-1680 a project package with a project plugin's UUID", signedPackage(publisher, undefined, { pluginId: git })],
      ["RAC-1680 a project package with the platform studio's UUID", signedPackage(publisher, undefined, { pluginId: studio })],
      ["RAC-1680 a package with the GitHub integration's UUID", signedPackage(publisher, undefined, { pluginId: github })],
      ["RAC-1680 a package with the system planning-methods Skill pack's UUID", signedPackage(publisher, undefined, { pluginId: planning })],
    ];
    const results: Record<string, string> = {};
    for (const [name, bundle] of cases) results[name] = await h.service.preview({ bundle }, who).then(() => "previewed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
    assert.deepEqual(results, Object.fromEntries(cases.map(([name]) => [name, "plugin.id_namespace_conflict"])), "every one is refused at the preview");
    h.nothingWritten();
  } finally { await h.done(); }
});

test("PSD-04 PSD-04a S-reserved-host-prefix a signed package from outside the release folder is refused the release's own pack UUID and any system. id at the preview, before anything is written", async () => {
  const h = await harness(undefined, true);
  try {
    const publisher = newPublisher();
    const ids = ["ab5074d0-0b24-4126-88f0-451866f53709", "system.example", "system.shelf", "system.artifacts", "system.characters"];
    const results: Record<string, string> = {};
    for (const id of ids) results[id] = await h.service.preview({ bundle: signedPackage(publisher, undefined, { pluginId: id }) }, who)
      .then(() => "previewed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
    assert.deepEqual(results, Object.fromEntries(Object.keys(results).map(name => [name, "plugin.id_namespace_conflict"])), "every one is refused at the preview");
    h.nothingWritten();
    assert.equal(await confirmIn(h.service)(signedPackage(publisher, undefined, { pluginId: "294ae82b-b3fe-4dd6-8e65-28613de2a18e" })), "installed", "a UUID of its own installs");
  } finally { await h.done(); }
});

// Batch 113 W1-c: a plugin keys its words with ui.locales.text_prefix. The platform's words are found by their prefixes, so a package may not
// key its words with one of them; the refusal is the same as for the Host's own UUIDs and comes before anything is written.
test("S-reserved-host-prefix a signed package whose text_prefix is one of the platform's is refused at the preview, before anything is written; its own prefix installs", async () => {
  const h = await harness(undefined, true);
  try {
    const publisher = newPublisher();
    const keyed = (prefix: string, pluginId: string) => signedPackage(publisher, (files, manifest) => {
      const locales = { default: "en", available: ["en"], text_prefix: prefix };
      files["locales/en.json"] = JSON.stringify({ format_version: 1, owner: pluginId, locale: "en", messages: { [`${prefix}.page.title`]: "Notes" } });
      manifest.ui = { ...manifest.ui, locales };
    }, { pluginId });
    const results: Record<string, string> = {};
    for (const prefix of ["workbench", "im-ui", "shelf", "plugin-builder"]) {
      results[prefix] = await h.service.preview({ bundle: keyed(prefix, PACKAGE_PLUGIN_ID) }, who).then(() => "previewed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
    }
    assert.deepEqual(results, { workbench: "plugin.id_namespace_conflict", "im-ui": "plugin.id_namespace_conflict",
      shelf: "plugin.id_namespace_conflict", "plugin-builder": "plugin.id_namespace_conflict" }, "a platform prefix is the platform's");
    // `common` is no prefix at all: the SDK refuses the Manifest before a package can even be signed.
    assert.throws(() => keyed("common", PACKAGE_PLUGIN_ID), { message: /ui\.locales\.text_prefix 不能是 common/u });
    h.nothingWritten();
    assert.equal(await confirmIn(h.service)(keyed("notes", PACKAGE_PLUGIN_ID)), "installed", "a prefix of its own installs");
  } finally { await h.done(); }
});

// Batch 113 W1-c review: a package's Manifest is read before its identity is checked, so reading it may not change whose words are whose. A
// package that claims a plugin's UUID with another text_prefix is refused (a Host UUID) or not installed (another publisher's), and the
// prefix the platform knows for that UUID, and the words found by it, are the same afterwards.
const keyedPackage = (publisher: ReturnType<typeof newPublisher>, prefix: string, pluginId: string) => signedPackage(publisher, (files, manifest) => {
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
    const result = await h.service.preview({ bundle: keyedPackage(newPublisher(), "taken-over", todo) }, who).then(() => "previewed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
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
    assert.equal(await confirmIn(h.service)(keyedPackage(newPublisher(), "notes", PACKAGE_PLUGIN_ID)), "installed");
    const record = h.projectRecords[0]!;
    const installedWords = () => pluginTextOwner(new PluginPackageStore(h.home).load(PACKAGE_PLUGIN_ID, record.publisher_signature, record.version).packaged!.manifest);
    const before = installedWords();
    assert.equal(before.prefix, "notes");
    await h.service.preview({ bundle: keyedPackage(newPublisher(), "borrowed", PACKAGE_PLUGIN_ID) }, who).catch(() => undefined);
    assert.deepEqual(installedWords(), before, "a preview names no one's words");
    assert.equal(pluginTextOwnerOfPrefix("borrowed"), null, "the other package's prefix is indexed for no one");
    assert.equal(tryOwnedTextRef({ key: "borrowed.page.title" }, installedWords()), null, "the other package's prefix never became the installed plugin's");
  } finally { await h.done(); }
});

test("RAC-1682 S-84 a compatible upgrade is saved and sent to the install port for running and disabled installations", async () => {
  const h = await harness(undefined, true);
  try {
    const publisher = newPublisher(), confirm = confirmIn(h.service);
    assert.equal(await confirm(signedPackage(publisher)), "installed");
    for (const [state, version, from] of [["running", "1.1.0", "1.0.0"], ["disabled", "1.2.0", "1.1.0"]] as const) {
      h.projectRecords[0]!.state = state;
      const bundle = signedPackage(publisher, (_files, manifest) => { manifest.upgrade_compatibility = { compatible_from_versions: [from] }; }, { version });
      const count = h.installed.length;
      assert.equal(await confirm(bundle), "installed");
      assert.equal(h.installed.length, count + 1);
      assert.equal(h.installed.at(-1)!.project, who.project_id);
      assert.equal((await readdir(join(h.home, "plugin-packages"))).length, count + 1);
    }
  } finally { await h.done(); }
});

type Harness = Awaited<ReturnType<typeof harness>>;

/** What the install path has written so far: the kept packages, the installations. */
const writtenBy = async (h: Harness) => ({ installs: h.installed.length,
  dirs: existsSync(join(h.home, "plugin-packages")) ? (await readdir(join(h.home, "plugin-packages"))).sort() : [] });

/** Confirms a package as the person; answers the code it was refused with, and whether anything the install path writes changed. */
const confirmStep = (h: Harness) => async (bundle: PluginPackageBundle) => {
  const before = await writtenBy(h);
  const code = await confirmIn(h.service)(bundle);
  return { code, unchanged: isDeepStrictEqual(await writtenBy(h), before) };
};

/** The record the Runtime keeps of a signed package of `publisher` that is installed. */
const installedBy = (publisher: ReturnType<typeof newPublisher>, pluginId: string, version = "1.0.0"): PluginInstanceRecord =>
  installRecord(packageFiles(publisher.identity, undefined, { pluginId, version }).manifest);

/** A package that says it can be upgraded to from these versions. */
const declares = (...versions: string[]) => (_files: PackageFiles, manifest: PluginManifest) => { manifest.upgrade_compatibility = { compatible_from_versions: versions }; };

test("RAC-1837 S-84 BL-623 in a project, its own publisher's package of an installed plugin that is not an upgrade is refused at the confirmation with plugin.upgrade_required, before the package is kept, and its upgrade goes on", async () => {
  const h = await harness();
  try {
    const a = newPublisher();
    h.projectRecords.push(installedBy(a, PACKAGE_PLUGIN_ID));
    const prior = signedPackage(a);
    new PluginPackageStore(h.home).save(prior, readCodePackage(prior.payload));
    const step = confirmStep(h);
    const results: Record<string, { code: string; unchanged: boolean }> = {};
    results["the same version"] = await step(signedPackage(a));
    results["the same version, declaring it can be upgraded to from itself"] = await step(signedPackage(a, declares("1.0.0")));
    results["an earlier version"] = await step(signedPackage(a, undefined, { version: "0.9.0" }));
    results["a later version that declares nothing"] = await step(signedPackage(a, undefined, { version: "1.1.0" }));
    results["a later version that declares another source"] = await step(signedPackage(a, declares("0.5.0"), { version: "1.1.0" }));
    const refusedUntouched = { code: "plugin.upgrade_required", unchanged: true };
    assert.deepEqual(results, Object.fromEntries(Object.keys(results).map(name => [name, refusedUntouched])), "refused, with no package kept and nothing installed");
    assert.equal(await confirmIn(h.service)(signedPackage(a, declares("1.0.0"), { version: "1.1.0" })), "installed", "its upgrade is not in the way");
    assert.equal(h.installed.length, 1, "and it went on to the install");
  } finally { await h.done(); }
});

const mac = { skip: process.platform !== "darwin", timeout: 60_000 };

test("RAC-382 S-84 confirming in a real Host installs the package and starts it in the sandbox", mac, async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-install-host-"));
  const databasePath = join(home, "project.sqlite");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  seedDemoBoard(databasePath);
  const ref = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    const publisher = newPublisher(), client = host.actionClient(ref);
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: DEMO_PROJECT_ID, permissions: PLUGIN_INSTALL_PERMISSIONS,
      user_action: { source: "management", conversation_ref: "cli:plugin-install", message_ref: "call-host" } };
    const preview = await client.invoke(person, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle: signedPackage(publisher) }) as { preview_id: string };
    await client.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id, version: 1 }, { preview_id: preview.preview_id, consent: true });

    // Batch 109-3: the record is in the Home's one install table, which keeps installs only (the project library keeps none); what runs is
    // the project's own instance of it, in the sandbox.
    const { db } = openHomePluginStore(home);
    try {
      const record = new SqlitePluginRuntimeRepository(db).list().find((item: PluginInstanceRecord) => item.plugin_id === PACKAGE_PLUGIN_ID);
      assert.deepEqual([record?.publisher_trust, record?.publisher_signature, record?.state, record?.version, record?.execution], ["unsigned", publisher.identity, "installed", "1.0.0", "sandbox"]);
    } finally { db.close(); }
    const rows = (await client.invoke(person, { capability_id: pluginInstallActions.installed.capability_id, version: pluginInstallActions.installed.version }, {}) as
      { plugins: Array<{ plugin_id: string; state: string; trust: string }> }).plugins.filter(row => row.plugin_id === PACKAGE_PLUGIN_ID);
    assert.deepEqual(rows.map(row => [row.state, row.trust]), [["running", "pinned"]], "it runs in the project it was installed from");
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

/**
 * A code package with these methods (Skills), each body at `skills/<skill_id>/SKILL.md`, and these roles (role id → its name and body), each
 * with its own prompt at `prompts/<role_id>.md` (X-3); `compatibleFrom` declares its upgrade.
 */
const methodPackage = (publisher: ReturnType<typeof newPublisher>, options: { version: string; methods: ReturnType<typeof packageMethod>[]; bodies?: Record<string, string>;
  roles?: Record<string, { name: string; body: string }>; compatibleFrom?: string[]; broken?: boolean }) => signedPackage(publisher, (files, manifest) => {
  for (const entry of options.methods) files[entry.body!] = options.bodies?.[entry.body!] ?? "逐条核对可验证的事实。";
  const roles = Object.entries(options.roles ?? {});
  for (const [role_id, { body }] of roles) files[`prompts/${role_id}.md`] = body;
  if (options.broken) files[PLUGIN_PACKAGE_FILES.entry] = "throw new Error('signed-method startup failed');\n";
  return { ...manifest, methods: options.methods, ...(options.compatibleFrom ? { upgrade_compatibility: { compatible_from_versions: options.compatibleFrom } } : {}),
    ...(roles.length ? { agent: { roles: roles.map(([role_id, { name }]) => ({ role_id, version: 1, name, prompts: [role_id] })), prompts: roles.map(([prompt_id]) => ({ prompt_id, version: 1 })) } } : {}) };
}, { version: options.version });

// A code package's signed bodies are its methods' (Skills) and its roles' prompts (X-3): the preview shows each, and the installed ones stay
// registered until the person confirms.
test("RAC-2640/2643 S-84 S-105 preview exposes each signed body and compares the complete installed text before confirmation", { skip: process.platform !== "darwin", timeout: 90_000 }, async () => {
  const h = await installedPackageHost(), publisher = newPublisher(), prefix = "😀".repeat(200);
  const shared = (version: number) => packageMethod("shared", "共享名称", "审阅", { version });
  const base = { version: "1.1.0", methods: [shared(1), packageMethod("removed-method", "将被移除", "核对")], bodies: { "skills/shared/SKILL.md": prefix + "旧尾部" },
    roles: { reviewer: { name: "审阅角色", body: prefix + "旧尾部" }, leaving: { name: "将移除角色", body: "将移除的角色正文" } } };
  try {
    const first = methodPackage(publisher, base);
    const peek = await h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle: first }) as PluginInstallPreviewResult;
    // SKP-01: a method is a Skill and is listed in `skills`, off until the person turns it on.
    assert.deepEqual(peek.skills?.map(item => [item.skill_id, item.name, item.change, item.state]), [["shared", "共享名称", undefined, "off"], ["removed-method", "将被移除", undefined, "off"]]);
    assert.equal(peek.skills![0]!.excerpt, prefix, "200 code points, without splitting surrogate pairs");
    assert.deepEqual(peek.agent_prompts?.map(item => [item.prompt_id, item.title, item.change, item.excerpt]),
      [["reviewer", "审阅角色", undefined, prefix], ["leaving", "将移除角色", undefined, "将移除的角色正文"]], "a role's prompt is listed by the role's name, its opening cut as a Skill's");
    assert.equal(peek.preview.publisher_signature, publisher.identity); assert.equal(peek.preview.version, "1.1.0");
    assert.deepEqual(await h.plugins(), []);
    await assert.rejects(h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id, version: 3 }, { bundle: first }));
    await assert.rejects(h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id, version: 4 }, { bundle: first }));
    await h.install(first);
    const next = methodPackage(publisher, { version: "1.2.0", compatibleFrom: ["1.1.0"], methods: [shared(2), packageMethod("new-method", "新增方法", "整理")],
      bodies: { "skills/shared/SKILL.md": prefix + "新尾部", "skills/new-method/SKILL.md": "<script>仅为文本</script>" },
      roles: { reviewer: { name: "审阅角色", body: prefix + "新尾部" }, joining: { name: "新增角色", body: "<b>仅为文本</b>" } } });
    const preview = await h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle: next }) as PluginInstallPreviewResult;
    // RAC-2643: a changed tail beyond the displayed 200 code points still changes the upgrade preview.
    assert.deepEqual(preview.skills?.map(item => [item.skill_id, item.name, item.change, item.excerpt]), [["shared", "共享名称", "body_changed", prefix],
      ["new-method", "新增方法", "added", "<script>仅为文本</script>"], ["removed-method", "将被移除", "removed", "逐条核对可验证的事实。"]]);
    assert.deepEqual(preview.agent_prompts?.map(item => [item.prompt_id, item.title, item.change, item.excerpt]), [["reviewer", "审阅角色", "body_changed", prefix],
      ["joining", "新增角色", "added", "<b>仅为文本</b>"], ["leaving", "将移除角色", "removed", "将移除的角色正文"]]);
    assert.equal((await h.plugins())[0]!.version, "1.1.0", "preview keeps the installed version");
    const offered = () => homeAgentDefinitions(h.home).methods().filter(item => item.owner_id === PACKAGE_PLUGIN_ID).map(item => [item.skill_id, item.version, item.source.kind === "plugin" && item.source.plugin_version]);
    assert.deepEqual(offered(), [["shared", 1, "1.1.0"], ["removed-method", 1, "1.1.0"]]);
    const roles = () => homeAgentDefinitions(h.home).signedRoles().filter(role => role.owner_id === PACKAGE_PLUGIN_ID);
    const roleBodies = () => roles().map(role => [role.role_id, role.name, role.default_ref.source.plugin_version,
      homeAgentDefinitions(h.home).signedMaterial(role.install_id, role.default_ref, undefined, "package").body]);
    assert.deepEqual(roleBodies(), [["reviewer", "审阅角色", "1.1.0", prefix + "旧尾部"], ["leaving", "将移除角色", "1.1.0", "将移除的角色正文"]], "the preview keeps the installed roles");
    await h.client.invoke(h.person, { capability_id: pluginInstallActions.confirm.capability_id, version: 1 }, { preview_id: preview.preview_id, consent: true });
    assert.equal((await h.plugins())[0]!.version, "1.2.0");
    assert.deepEqual(offered(), [["shared", 2, "1.2.0"], ["new-method", 1, "1.2.0"]]);
    const upgraded = [["reviewer", "审阅角色", "1.2.0", prefix + "新尾部"], ["joining", "新增角色", "1.2.0", "<b>仅为文本</b>"]];
    assert.deepEqual(roleBodies(), upgraded);
    await assert.rejects(h.install(methodPackage(publisher, { version: "1.3.0", compatibleFrom: ["1.2.0"], broken: true, methods: [shared(3)], bodies: { "skills/shared/SKILL.md": "未成功的新正文" } })));
    assert.deepEqual(offered(), [["shared", 2, "1.2.0"], ["new-method", 1, "1.2.0"]], "a failed upgrade leaves the installed version's bodies");
    assert.deepEqual(roleBodies(), upgraded, "a failed upgrade leaves the installed version's roles");
  } finally { await h.close(); }
});

// X-3 (security review 12-05 item 1): an empty prompt body is the author's unfinished draft (decision 70), so it is neither refused when the
// package is read (RAC-2636 in security-invariants-sandbox-agent-bodies) nor when the installed plugin starts and registers its roles.
test("RAC-2636 X-3 S-105 a package whose role prompt is empty installs and starts: the role is registered with its body as written", { skip: process.platform !== "darwin", timeout: 90_000 }, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(methodPackage(publisher, { version: "1.0.0", methods: [packageMethod("shared", "共享名称", "审阅")],
      roles: { reviewer: { name: "审阅角色", body: "" }, checker: { name: "核对角色", body: "逐项核对。" } } }));
    assert.deepEqual((await h.plugins()).map(row => row.state), ["running"], "it installs and runs");
    const roles = homeAgentDefinitions(h.home).signedRoles().filter(role => role.owner_id === PACKAGE_PLUGIN_ID);
    assert.deepEqual(roles.map(role => [role.role_id, homeAgentDefinitions(h.home).signedMaterial(role.install_id, role.default_ref, undefined, "package").body]),
      [["reviewer", ""], ["checker", "逐项核对。"]], "both roles are registered, the empty one as written");
  } finally { await h.close(); }
});

// D0246/D0247: signed text comparison is independent of OS process isolation.
test("D0246 D0247 S-84 complete signed bodies and changed tails are reviewed on every platform", async () => {
  const h = await harness(), publisher = newPublisher(), prefix = "😀".repeat(200);
  const shared = (version: number) => packageMethod("shared", "共享名称", "审阅", { version });
  try {
    const first = methodPackage(publisher, { version: "1.1.0", methods: [shared(1)], bodies: { "skills/shared/SKILL.md": prefix + "旧尾部" }, roles: { reviewer: { name: "审阅角色", body: prefix + "旧尾部" } } });
    const initial = await h.service.preview({ bundle: first }, who);
    assert.equal(initial.skills![0]!.excerpt, prefix);
    assert.equal(initial.agent_prompts![0]!.excerpt, prefix);
    assert.equal(await confirmIn(h.service)(first), "installed");
    h.projectRecords.push(installRecord(readCodePackage(first.payload).manifest));
    const next = methodPackage(publisher, { version: "1.2.0", compatibleFrom: ["1.1.0"], methods: [shared(2)], bodies: { "skills/shared/SKILL.md": prefix + "新尾部" },
      roles: { reviewer: { name: "审阅角色", body: prefix + "新尾部" } } });
    const preview = await h.service.preview({ bundle: next }, who);
    assert.equal(preview.skills![0]!.excerpt, prefix);
    assert.equal(preview.skills![0]!.change, "body_changed", "the whole body is compared, not the excerpt");
    assert.deepEqual([preview.agent_prompts![0]!.excerpt, preview.agent_prompts![0]!.change], [prefix, "body_changed"], "a role's whole prompt is compared, not the excerpt");
    // SKC-04: a changed body keeps no version the running rounds froze.
    const sameVersion = methodPackage(publisher, { version: "1.2.0", compatibleFrom: ["1.1.0"], methods: [shared(1)], bodies: { "skills/shared/SKILL.md": prefix + "新尾部" } });
    await assert.rejects(h.service.preview({ bundle: sameVersion }, who), refused("plugin.declaration_invalid"));
    assert.equal(h.projectRecords[0]!.version, "1.1.0", "preview does not install");
    const actions = new ActionService(); actions.registerProvider(pluginInstallProvider(h.service));
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: who.project_id, permissions: PLUGIN_INSTALL_PERMISSIONS, user_action: { source: "management", conversation_ref: "cli:review", message_ref: "review" } };
    for (const version of [3, 4]) await assert.rejects(actions.invoke(person, { capability_id: pluginInstallActions.preview.capability_id, version }, { bundle: next }));
  } finally { await h.done(); }
});

test("Q-cf2-04 preview refuses ReDoS OAuth regex patterns before evaluating default values or writing anything", async () => {
  const h = await harness(undefined, true);
  try {
    const publisher = newPublisher();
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
    replaceSignedFile({ ...base, payload: evilPayload }, "manifest.json", JSON.stringify(evilManifest));
    const bundle: PluginPackageBundle = {
      payload: evilPayload,
      signature: {
        algorithm: "ed25519",
        value_base64: Buffer.from(publisher.signer.sign(pluginPackageSigningBytes(evilPayload))).toString("base64"),
      },
      publisher_key: { algorithm: "ed25519", spki_base64: publisher.signer.public_key_spki_base64 },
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
    for (const file of ["index.mjs", "package.json"]) cpSync(join(REPO_ROOT, "examples/plugin-sample", file), join(sample, file));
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
      grants: manifest.permissions.map(value => value.permission), allow_unsigned_development: true }), { code: "plugin.id_namespace_conflict" });
    const database = homeSqlitePath(join(state, "home"), "plugin-runtime");
    if (existsSync(database)) {
      const db = openTestSqlite(database);
      try { assert.deepEqual(new SqlitePluginRuntimeRepository(db).list(), [], "no installation is kept"); } finally { db.close(); }
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// S-extension-host-isolation: only macOS confines the ExtensionHost (Seatbelt); elsewhere it does not start (`extensionHostLaunch`). Runs on
// every platform: the platform is set to one without Seatbelt for this test, so the refusal is checked on Linux CI as on a Mac. The start
// failure is recorded and the install taken back, as the retired sandbox's `sandbox.unsupported_platform` was.
test("SEC: off macOS a code package is refused with extension_host.unsupported_platform, and nothing of it is installed or started", async t => {
  const h = await installedPackageHost();
  t.after(h.close);
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  try {
    await assert.rejects(extensionHostLaunch(extensionHostCodeRoots(h.home)), refused("extension_host.unsupported_platform"));
    await assert.rejects(h.install(signedPackage(newPublisher())), refused("actions.execution_failed"));
  } finally { Object.defineProperty(process, "platform", platform); }
  assert.deepEqual(await h.plugins(), [], "no installation is kept");
  assert.equal(await h.operation("notes.list"), undefined, "no action of the package is offered");
});
