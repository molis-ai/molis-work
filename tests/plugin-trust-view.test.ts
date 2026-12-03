import { sandboxPluginManifest } from '@molis-ai/molis-work-plugin-sdk';
import { oauthSettingValueFault } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { pageText } from "./fixtures/page-text.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { SANDBOX_PACKAGE_FILES, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SandboxPluginContract } from "@molis-ai/molis-work-contracts/platform/plugin-sandbox";
import { platformPermissionMeaning } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTextOwnerOfPrefix } from "@molis-ai/molis-work-ui-host";
import { PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, SandboxPackageStore, installHostUiText, installedPluginViews, pluginInstallActions, pluginInstallProvider } from "@molis-ai/molis-work-app-local-host";
import { PACKAGE_PLUGIN_ID, newPublisher, signedPackage } from "./fixtures/sandbox-package.js";

// ac-trust T7: what the install preview and the plugin's detail page tell the person. RAC-405 the platform says what a permission is
// (BL-353); RAC-406 the detail page lists what each installed plugin asked for and why, the jobs it keeps (BL-362), who signed it and the
// agreements given, as a read only the person's own surfaces make.

const AT = "2026-10-25T00:00:00.000Z";
const record = (patch: Partial<PluginInstanceRecord>): PluginInstanceRecord => ({
  install_id: "install-1", installation_generation: "g1", plugin_id: PACKAGE_PLUGIN_ID, version: "1.0.0", publisher_id: "example", publisher_signature: "ed25519:sha256:aa",
  manifest_digest: "digest", deployment: "local", selected_entrypoint: "./plugin.mjs", grants: [], execution: "sandbox", publisher_trust: "pinned", state: "running",
  recovery_count: 0, last_error_code: null, installed_at: AT, updated_at: AT, uninstalled_at: null, retain_private_data: false, ...patch });

test("RAC-405 the platform names what a platform permission lets a plugin do, a site or a secret by its name, and says nothing of a permission it does not define", () => {
  assert.match(platformPermissionMeaning("storage:private")!, /私有空间/);
  assert.match(platformPermissionMeaning("actions:delegate")!, /你能做的事/);
  assert.equal(platformPermissionMeaning("network:api.example.com"), "连接到这个网站：api.example.com");
  assert.equal(platformPermissionMeaning("secret:weather-key"), "读取你存放的这项密钥：weather-key");
  assert.equal(platformPermissionMeaning("issues:write"), null, "a permission a plugin defines for itself has no platform meaning");
  assert.equal(platformPermissionMeaning("network"), null);
  // F-cf-05: prototype keys and empty prefix targets return null; en/ja locales are supported without Chinese fallback.
  for (const invalid of ["toString", "constructor", "__proto__", "valueOf", "network:", "secret:", "network:   ", "secret:\t"]) {
    assert.equal(platformPermissionMeaning(invalid), null, invalid);
    assert.equal(platformPermissionMeaning(invalid, "en"), null, `${invalid} (en)`);
    assert.equal(platformPermissionMeaning(invalid, "ja"), null, `${invalid} (ja)`);
  }
  assert.doesNotMatch(platformPermissionMeaning("storage:private", "en")!, /[\u4e00-\u9fff]/u);
  assert.equal(platformPermissionMeaning("network:api.example.com", "en-US"), "Connect to this site: api.example.com");
  assert.equal(platformPermissionMeaning("secret:weather-key", "ja-JP"), "保存したシークレットを使用：weather-key");
  // Q-cf2-04: catastrophic backtracking OAuth setting patterns fail fast as invalid patterns.
  assert.equal(oauthSettingValueFault({ use: "path", pattern: "(a+)+$" }, `${"a".repeat(40)}!`, undefined), "pattern");
  assert.equal(oauthSettingValueFault({ use: "path", pattern: "(a|aa)+" }, `${"a".repeat(40)}!`, undefined), "pattern");
  assert.equal(oauthSettingValueFault({ use: "path", pattern: "[a-z0-9][a-z0-9-]{0,100}" }, "valid-slug", undefined), undefined);
});

test("RAC-405 an install preview lists each permission with the plugin's reason and the platform's meaning", async () => {
  const service = new PluginInstallService({ ledger: new MemoryPluginConsentLedger(), packages: new SandboxPackageStore("/nonexistent"), now: () => AT, installInProject: async () => undefined, installed: async () => [], control: async () => ({ state: "disabled" }) });
  const shown = await service.preview({ bundle: signedPackage(newPublisher()) }, { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID });
  assert.deepEqual(shown.preview.permissions, [{ permission: "storage:private", reason: "保存这个插件自己的数据", meaning: platformPermissionMeaning("storage:private") }]);
  assert.deepEqual(shown.preview.jobs, [], "a sandbox package keeps no background job");
});

test("RAC-406 an installed plugin's detail has its trust, the publisher's name, each permission with reason and meaning, its background jobs, and every agreement given including a revoked one", () => {
  const ledger = new MemoryPluginConsentLedger();
  ledger.pinPublisher({ key_id: "ed25519:sha256:aa", public_key_spki_base64: "spki", label: "Example", pinned_at: AT, pinned_by: LOCAL_PERSON_ACTOR_ID });
  const [given] = ledger.record({ plugin_id: PACKAGE_PLUGIN_ID, publisher_signature: "ed25519:sha256:aa", manifest_digest: "digest", granted_by: "user", grants: [{ kind: "default_group", subject: "group" }], at: AT });
  ledger.revoke(given!.consent_id, AT);
  const manifest = { ...sandboxPluginManifest({ pluginId: PACKAGE_PLUGIN_ID, version: "1.0.0", name: "Example notes", publisher: { publisher_id: "example", signature: "ed25519:sha256:aa" }, presentation: false }) };
  manifest.permissions = [...manifest.permissions, { permission: "network:api.example.com", reason: "查询天气" }, { permission: "issues:write", reason: "记录问题" }];
  manifest.background = { jobs: [{ job_id: "refresh", reason: "每天更新一次天气", permissions: ["network:api.example.com"] }] } as typeof manifest.background;
  const [view, unreadable] = installedPluginViews([{ record: record({}), manifest }, { record: record({ install_id: "install-2", plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb", publisher_trust: "host", publisher_signature: "host" }), manifest: undefined }], ledger);
  assert.deepEqual([view!.name, view!.trust, view!.publisher_label, view!.manifest_available], ["Example notes", "pinned", "Example", true]);
  assert.deepEqual(view!.permissions.map(item => [item.permission, item.reason, item.meaning === null]), [
    ["storage:private", "保存这个插件自己的数据", false], ["network:api.example.com", "查询天气", false], ["issues:write", "记录问题", true]]);
  assert.deepEqual(view!.jobs, [{ job_id: "refresh", reason: "每天更新一次天气", permissions: ["network:api.example.com"] }]);
  assert.deepEqual(view!.consents.map(item => [item.kind, item.revoked_at]), [["default_group", AT]]);
  assert.deepEqual([unreadable!.name, unreadable!.manifest_available, unreadable!.permissions, unreadable!.publisher_label], ["0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb", false, [], null],
    "a Manifest that cannot be read is said so, not shown as asking for nothing");
});

test("RAC-406 plugins.installed.list is the person's read of one project: other audiences do not see it, and it needs a project", async () => {
  const entries = [{ record: record({}), manifest: undefined }];
  let asked: string | undefined;
  const service = new PluginInstallService({ ledger: new MemoryPluginConsentLedger(), packages: new SandboxPackageStore("/nonexistent"), now: () => AT, installInProject: async () => undefined,
    installed: async projectId => { asked = projectId; return entries; } });
  const actions = new ActionService();
  actions.registerProvider(pluginInstallProvider(service));
  const caller = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "project-one", permissions: PLUGIN_INSTALL_PERMISSIONS, ...extra });
  const target = { capability_id: pluginInstallActions.installed.capability_id, version: pluginInstallActions.installed.version };
  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    assert.deepEqual((await actions.discover(caller({ audience }))).filter(view => view.capability_id === target.capability_id), [], `${audience} does not see it`);
    await assert.rejects(actions.invoke(caller({ audience }), target, {}), error => error instanceof ActionError, `${audience} cannot call it`);
  }
  await assert.rejects(actions.invoke(caller({ project_id: undefined }), target, {}), (error: unknown) => error instanceof ActionError && error.code === "actions.project_required");
  const listed = await actions.invoke(caller(), target, {}) as { plugins: Array<{ plugin_id: string; manifest_available: boolean }> };
  assert.deepEqual([asked, listed.plugins.map(item => [item.plugin_id, item.manifest_available])], ["project-one", [[PACKAGE_PLUGIN_ID, false]]]);
});

test("RAC-2600 the installed list says why an installation is not running when its plugin host knows, and null when nothing is wrong", () => {
  const manifest = sandboxPluginManifest({ pluginId: PACKAGE_PLUGIN_ID, version: "1.0.0", name: "Example notes", publisher: { publisher_id: "example", signature: "ed25519:sha256:aa" }, presentation: false });
  const [broken, fine] = installedPluginViews([{ record: record({}), manifest, recoveryCode: "plugin.package_missing" }, { record: record({ install_id: "install-2", plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" }), manifest }], new MemoryPluginConsentLedger());
  assert.equal(broken!.recovery_error, "plugin.package_missing", "BL-915: a missing package is said apart from an invalid one");
  const [unread] = installedPluginViews([{ record: record({ last_error_code: "plugin.process_crashed" }), manifest, recoveryCode: "plugin.package_invalid" }], new MemoryPluginConsentLedger());
  assert.equal(unread!.recovery_error, "plugin.process_crashed", "a reason without a code of its own gives way to the record's");
  assert.equal(broken!.state, "running", "the state is the record's own; the reason is said beside it");
  assert.equal(fine!.recovery_error, null);
  assert.deepEqual([fine!.name, fine!.trust, fine!.manifest_available, fine!.permissions.length], ["Example notes", "pinned", true, 1], "the other fields are what they were");
});


// View-only inputs exercise the existing client renderer with multiple services; signed source packages currently allow one service.
// The separate RAC-2619 e2e file uses real signed files and real preview/confirm responses throughout.
test("RAC-2619-VIEW service rows preserve multiple exact origins as text and omit an empty group", { skip: process.platform !== "darwin", timeout: 60_000 }, async t => {
  const executable = requiredHeadlessTestBrowser();
  const directory = await mkdtemp(join(tmpdir(), "t141-preview-view-"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  const home = await serveHomeRuntime(t, { completeText: null }), project = await home.project("Preview view");
  browser = await ChromeHarness.start(directory, { executable });
  const page = await browser.page();
  await page.command("Page.navigate", { url: home.origin + `/projects/${project.project_id}/settings/plugins` });
  await page.wait("!!document.querySelector('[data-plugin-trust-pick]')");
  const service = new PluginInstallService({ ledger: new MemoryPluginConsentLedger(), packages: new SandboxPackageStore("/nonexistent"),
    installInProject: async () => undefined, installed: async () => [] });
  const preview = await service.preview({ bundle: signedPackage(newPublisher()) }, { project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID });
  const origins = [
    { title: "One <img src=x onerror=alert(1)>", service_id: "one", origins: ["https://one.example.com", "https://second.example.com:8443"] },
    { title: "Two & three", service_id: "two", origins: ["https://two.example.com"] },
  ];
  await page.evaluate(`(() => { const original = globalThis.molisWorkRequest; globalThis.molisWorkRequest = Object.assign((url, ...args) => url.endsWith('/install/preview') ? Promise.resolve(globalThis.previewViewFixture) : original(url, ...args), original); })()`);
  for (const rows of [origins, []]) {
    await page.evaluate(`globalThis.previewViewFixture = ${JSON.stringify({ ...preview, origins: rows })}`);
    const file = join(directory, "view-" + rows.length + ".json"); await writeFile(file, "{}");
    const doc = await page.command<{ root: { nodeId: number } }>("DOM.getDocument");
    const input = await page.command<{ nodeId: number }>("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "[data-plugin-trust-pick]" });
    await page.command("DOM.setFileInputFiles", { nodeId: input.nodeId, files: [file] });
    await page.wait("document.querySelector('[data-plugin-trust-preview]')?.hidden === false");
    const text = await page.evaluate<string>("document.querySelector('[data-plugin-trust-preview]').innerText");
    assert.equal(text.includes("可访问的服务地址"), rows.length > 0);
    for (const row of rows) for (const value of [row.title, row.service_id, ...row.origins]) assert.ok(text.includes(value), value);
    assert.equal(await page.evaluate("document.querySelectorAll('[data-plugin-trust-preview] img').length"), 0);
    await page.click("[data-plugin-trust-preview] .mw-btn--secondary");
    await page.wait("document.querySelector('[data-plugin-trust-preview]').hidden");
  }
  assert.equal(pageText("en")("workbench.settings-plugins.service-addresses-may-access"), "Service addresses it may access");
});

test("W1-c2 a plugin that is not running shows its English name and permission reason in the English UI, keyed by its own Manifest", () => {
  // Nothing of it runs or is registered: its words are found by the owner its Manifest names (`pluginTextOwner`), not by a table a running
  // plugin filled (batch 113 W1-c2; before, a stopped plugin's name fell back to the Manifest's original wording).
  const manifest = sandboxPluginManifest({
    pluginId: PACKAGE_PLUGIN_ID,
    version: "1.0.0",
    name: "示例笔记",
    publisher: { publisher_id: "example", signature: "ed25519:sha256:aa" },
    presentation: false,
    textDeclarations: { plugin_uuid: PACKAGE_PLUGIN_ID, name_text: { key: "notes.name" } },
    permissionReasons: { "storage:private": { key: "notes.perm.storage" } },
  });
  manifest.ui = { ...manifest.ui, locales: { default: "zh", available: ["zh", "en"], text_prefix: "notes" } };
  const files: Record<string, string> = {
    "locales/zh.json": JSON.stringify({ format_version: 1, owner: PACKAGE_PLUGIN_ID, locale: "zh", messages: { "notes.name": "示例笔记", "notes.perm.storage": "私密保存笔记" } }),
    "locales/en.json": JSON.stringify({ format_version: 1, owner: PACKAGE_PLUGIN_ID, locale: "en", messages: { "notes.name": "Example Notes", "notes.perm.storage": "Save notes privately" } }),
  };
  const reader = pluginLocaleReader(manifest, path => files[path] ?? null);
  assert.ok(reader);
  assert.equal(pluginTextOwnerOfPrefix("notes"), null, "no running plugin registered its words");
  const english = (ref: { owner: string; key: string }, original: string) => {
    assert.equal(ref.owner, PACKAGE_PLUGIN_ID, "the key is bound to the plugin that declares it");
    const word = reader.pack("en")?.messages[ref.key];
    return typeof word === "string" ? word : original;
  };
  for (const state of ["disabled", "crashed", "installed"] as const) {
    const [view] = installedPluginViews([{ record: record({ state }), manifest }], new MemoryPluginConsentLedger(), () => english);
    assert.equal(view!.name, "Example Notes", state);
    assert.equal(view!.permissions.find(item => item.permission === "storage:private")?.reason, "Save notes privately", state);
  }
});

test("install preview and installedPluginViews localize manifest name_text and permissions[].reason_text with fallback", async () => {
  installHostUiText();
  const manifest = sandboxPluginManifest({
    pluginId: PACKAGE_PLUGIN_ID,
    version: "1.0.0",
    name: "示例笔记",
    publisher: { publisher_id: "example", signature: "ed25519:sha256:aa" },
    presentation: false,
    textDeclarations: { plugin_uuid: PACKAGE_PLUGIN_ID, name_text: { key: "notes.name" } },
    permissionReasons: { "storage:private": { key: "notes.perm.storage" } },
  });
  manifest.ui = { ...manifest.ui, locales: { default: "zh", available: ["zh"], text_prefix: "notes" } };
  manifest.permissions = [
    ...manifest.permissions,
    { permission: "issues:write", reason: "记录问题", reason_text: { literal: "Record issues" } },
    { permission: "issues:read", reason: "读取问题" },
  ];
  const dictionary: Record<string, string> = { "notes.name": "Example Notes", "notes.perm.storage": "Save this plugin’s own data" };
  const [localized] = installedPluginViews(
    [{ record: record({}), manifest }],
    new MemoryPluginConsentLedger(),
    () => (ref, original) => dictionary[ref.key] ?? original,
  );
  assert.equal(localized!.name, "Example Notes");
  assert.deepEqual(localized!.permissions.map(item => [item.permission, item.reason]), [
    ["storage:private", "Save this plugin’s own data"],
    ["issues:write", "Record issues"],
    ["issues:read", "读取问题"],
  ]);

  const publisher = newPublisher();
  const locales = { default: "en", available: ["en", "zh"], text_prefix: "notes" } as const;
  const bundle = signedPackage(publisher, (files, baseManifest) => {
    const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
    const nextContract: SandboxPluginContract = {
      ...contract,
      ui: { locales },
      permission_reasons: {
        "storage:private": { key: "notes.perm.storage" },
        "network:request": { key: "notes.perm.network" },
      },
      operations: contract.operations.map(op => op.id === "notes.list"
        ? { ...op, effects: { storage: ["read"], networkDomains: ["api.example.com"] } }
        : op),
    };
    files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(nextContract);
    files["locales/en.json"] = JSON.stringify({ format_version: 1, owner: PACKAGE_PLUGIN_ID, locale: "en", messages: {
      "notes.perm.storage": "Save notes privately",
      "notes.perm.network": "Connect to api.example.com",
    } });
    files["locales/zh.json"] = JSON.stringify({ format_version: 1, owner: PACKAGE_PLUGIN_ID, locale: "zh", messages: {
      "notes.perm.storage": "私密保存笔记",
      "notes.perm.network": "连接到 api.example.com",
    } });
    return {
      ...baseManifest,
      permissions: baseManifest.permissions.map(row => row.permission === "storage:private"
        ? { ...row, reason_text: { key: "notes.perm.storage" } }
        : row),
      ui: { ...baseManifest.ui, locales },
    };
  });
  const service = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages: new SandboxPackageStore("/nonexistent"),
    now: () => AT,
    installInProject: async () => undefined,
    installed: async () => [],
    control: async () => ({ state: "disabled" }),
  });
  const authority = (locale: "en" | "zh") => ({
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
    project_id: "project-one",
    permissions: PLUGIN_INSTALL_PERMISSIONS,
    locale,
    beforeEffect: async () => {},
  });
  const previewEn = await service.preview({ bundle }, { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID }, authority("en"));
  const previewZh = await service.preview({ bundle }, { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID }, authority("zh"));
  assert.deepEqual(previewEn.preview.permissions.map(item => [item.permission, item.reason]), [
    ["storage:private", "Save notes privately"],
    ["network:request", "Connect to api.example.com"],
  ]);
  assert.deepEqual(previewZh.preview.permissions.map(item => [item.permission, item.reason]), [
    ["storage:private", "私密保存笔记"],
    ["network:request", "连接到 api.example.com"],
  ]);
});
