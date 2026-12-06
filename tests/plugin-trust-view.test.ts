import { oauthSettingValueFault } from "@molis-ai/molis-work-plugin-sdk/oauth";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { platformPermissionMeaning } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTextOwnerOfPrefix } from "@molis-ai/molis-work-ui-host";
import { PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, PluginPackageStore, installHostUiText, runWithLocale, installedPluginViews, pluginInstallActions, pluginInstallProvider } from "@molis-ai/molis-work-app-local-host";
import { PACKAGE_PLUGIN_ID, packageAuthor, packageManifest, codeBundle } from "./fixtures/code-package.js";

import { renderMolisWorkPrimitiveCatalog } from "@molis-ai/molis-work-app-workbench";

// ac-trust T7: what the install preview and the plugin's detail page tell the person. RAC-405 the platform says what a permission is
// (BL-353); RAC-406 the detail page lists what each installed plugin asked for and why, the jobs it keeps (BL-362), its listed author and the
// agreements given, as a read only the person's own surfaces make.

const AT = "2026-10-25T00:00:00.000Z";
const record = (patch: Partial<PluginInstanceRecord>): PluginInstanceRecord => ({
  install_id: "install-1", installation_generation: "g1", plugin_id: PACKAGE_PLUGIN_ID, version: "1.0.0", publisher_id: "example", manifest_digest: "digest", deployment: "local", selected_entrypoint: "./plugin.mjs", grants: [], execution: "sandbox", state: "running",
  recovery_count: 0, last_error_code: null, installed_at: AT, updated_at: AT, uninstalled_at: null, retain_private_data: false, ...patch });

test("UUID-10 a replacement sheet shows the named author change, inherited access and uninstall option", () => {
  installHostUiText();
  for (const [lang, change, access, uninstall] of [
    ["zh", "包里写的作者由Calendar Studio变为molis-samples", "包括已登录的外部账号", "撤回原插件的同意，再选「卸载并删除数据」"],
    ["en", "from Calendar Studio to molis-samples", "data, permissions and connections, including signed-in external accounts", "revoke the current plugin’s agreements in plugin settings, then choose “Uninstall and delete data”"],
    ["ja", "作者がCalendar Studioからmolis-samplesに変わります", "ログイン済みの外部アカウントも含まれます", "同意を取り消し、「アンインストールしてデータ削除」を選んで"],
  ] as const) {
    const board = runWithLocale(lang, () => renderMolisWorkPrimitiveCatalog(undefined, lang, "", undefined, undefined, { section: "install-sheet" }));
    const reviews = board.split(/(?=<div class="mw-platform-area install-sheet" data-install-sheet-specimen=)/u)
      .filter(card => card.startsWith('<div class="mw-platform-area install-sheet" data-install-sheet-specimen="review"'));
    assert.ok(reviews.some(card => !card.includes('class="install-sheet__replacement"')), lang + " first install");
    const replacements = reviews.flatMap(card => card.match(/<div class="install-sheet__replacement">([\s\S]*?)<\/div>/u)?.[1] ?? []);
    assert.ok(replacements.length > 0, lang + " replacement review");
    const upgrades = replacements.filter(text => text.includes(access));
    assert.ok(upgrades.length > 0, lang + " replacement of an installed plugin");
    for (const text of upgrades) for (const expected of [change, uninstall]) assert.ok(text.includes(expected), expected);
  }
});

test("UUID-10 other content for an uninstalled UUID says it takes over the kept data and agreements; the same bytes elsewhere join without asking", () => {
  installHostUiText();
  for (const [lang, data, agreements, joined] of [
    ["zh", "它会接手这些数据", "同意仍然有效，也会交给它", "已装过，直接加入本项目"],
    ["en", "this package takes over that data", "still in force and pass to it", "joins this project as is"],
    ["ja", "そのデータを引き継ぎます", "このパッケージにも引き継がれます", "そのままこのプロジェクトに追加します"],
  ] as const) {
    const board = runWithLocale(lang, () => renderMolisWorkPrimitiveCatalog(undefined, lang, "", undefined, undefined, { section: "install-sheet" }));
    const reviews = board.split(/(?=<div class="mw-platform-area install-sheet" data-install-sheet-specimen=)/u)
      .filter(card => card.startsWith('<div class="mw-platform-area install-sheet" data-install-sheet-specimen="review"'));
    const left = reviews.flatMap(card => card.match(/<div class="install-sheet__replacement">([\s\S]*?)<\/div>/u)?.[1] ?? []).filter(text => text.includes(data));
    assert.ok(left.length > 0, lang + " uninstalled takeover");
    for (const text of left) assert.ok(text.includes(agreements) && text.includes("Calendar Studio"), lang + " agreements and author");
    const elsewhere = reviews.filter(card => card.includes(joined));
    assert.ok(elsewhere.length > 0, lang + " installed elsewhere");
    for (const card of elsewhere) assert.ok(!card.includes("install-tile"), lang + " nothing asked again");
  }
});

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
  const service = new PluginInstallService({ ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore("/nonexistent"), now: () => AT, installInProject: async () => undefined, installed: async () => [], control: async () => ({ state: "disabled" }) });
  const shown = await service.preview({ bundle: codeBundle(packageAuthor()) }, { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID });
  assert.deepEqual(shown.preview.permissions, [{ permission: "storage:private", reason: "Keep the notes", meaning: platformPermissionMeaning("storage:private") }]);
  assert.deepEqual(shown.preview.jobs, [], "a package that declares no background job keeps none");
});

test("RAC-406 an installed plugin's detail has where it runs, each permission with reason and meaning, its background jobs, and every agreement given including a revoked one", () => {
  const ledger = new MemoryPluginConsentLedger();
  const [given] = ledger.record({ plugin_id: PACKAGE_PLUGIN_ID, manifest_digest: "digest", granted_by: "user", grants: [{ kind: "default_group", subject: "group" }], at: AT });
  ledger.revoke(given!.consent_id, AT);
  const manifest = packageManifest("ed25519:sha256:aa");
  manifest.permissions = [...manifest.permissions, { permission: "network:api.example.com", reason: "查询天气" }, { permission: "issues:write", reason: "记录问题" }];
  manifest.background = { jobs: [{ job_id: "refresh", reason: "每天更新一次天气", permissions: ["network:api.example.com"] }] } as typeof manifest.background;
  const [view, unreadable] = installedPluginViews([{ record: record({}), manifest }, { record: record({ install_id: "install-2", plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" }), manifest: undefined }], ledger);
  assert.deepEqual([view!.name, view!.manifest_available], ["Example notes", true]);
  assert.deepEqual(view!.permissions.map(item => [item.permission, item.reason, item.meaning === null]), [
    ["storage:private", "Keep the notes", false], ["network:api.example.com", "查询天气", false], ["issues:write", "记录问题", true]]);
  assert.deepEqual(view!.jobs, [{ job_id: "refresh", reason: "每天更新一次天气", permissions: ["network:api.example.com"] }]);
  assert.deepEqual(view!.consents.map(item => [item.kind, item.revoked_at]), [["default_group", AT]]);
  assert.deepEqual([unreadable!.name, unreadable!.manifest_available, unreadable!.permissions], ["0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb", false, []],
    "a Manifest that cannot be read is said so, not shown as asking for nothing");
});

test("RAC-406 plugins.installed.list is the person's read of one project: other audiences do not see it, and it needs a project", async () => {
  const entries = [{ record: record({}), manifest: undefined }];
  let asked: string | undefined;
  const service = new PluginInstallService({ ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore("/nonexistent"), now: () => AT, installInProject: async () => undefined,
    installed: async projectId => { asked = projectId; return entries; }, control: async () => ({ state: "disabled" }) });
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
  const manifest = packageManifest("ed25519:sha256:aa");
  const [broken, fine] = installedPluginViews([{ record: record({}), manifest, recoveryCode: "plugin.package_missing" }, { record: record({ install_id: "install-2", plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" }), manifest }], new MemoryPluginConsentLedger());
  assert.equal(broken!.recovery_error, "plugin.package_missing", "BL-915: a missing package is said apart from an invalid one");
  const [unread] = installedPluginViews([{ record: record({ last_error_code: "plugin.process_crashed" }), manifest, recoveryCode: "plugin.package_invalid" }], new MemoryPluginConsentLedger());
  assert.equal(unread!.recovery_error, "plugin.process_crashed", "a reason without a code of its own gives way to the record's");
  assert.equal(broken!.state, "running", "the state is the record's own; the reason is said beside it");
  assert.equal(fine!.recovery_error, null);
  assert.deepEqual([fine!.name, fine!.manifest_available, fine!.permissions.length], ["Example notes", true, 1], "the other fields are what they were");
});


/** The notes Manifest named 示例笔记, its name and storage reason given as keys of its own words (`notes.*`). */
function notesWithWords(): PluginManifest {
  const manifest = packageManifest("ed25519:sha256:aa", { name: "示例笔记" });
  manifest.name_text = { key: "notes.name" };
  manifest.permissions = manifest.permissions.map(row => row.permission === "storage:private" ? { ...row, reason_text: { key: "notes.perm.storage" } } : row);
  return manifest;
}

test("W1-c2 a plugin that is not running shows its English name and permission reason in the English UI, keyed by its own Manifest", () => {
  // Nothing of it runs or is registered: its words are found by the owner its Manifest names (`pluginTextOwner`), not by a table a running
  // plugin filled (batch 113 W1-c2; before, a stopped plugin's name fell back to the Manifest's original wording).
  const manifest = notesWithWords();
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
  const manifest = notesWithWords();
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

  const publisher = packageAuthor();
  const locales = { default: "en", available: ["en", "zh"], text_prefix: "notes" } as const;
  // S-93: the site it connects to is a permission the Manifest declares for the plugin, with a reason in its own words like any other.
  const bundle = codeBundle(publisher, (files, baseManifest) => {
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
      permissions: [
        ...baseManifest.permissions.map(row => row.permission === "storage:private" ? { ...row, reason_text: { key: "notes.perm.storage" } } : row),
        { permission: "network:api.example.com", reason: "Connect to the site", reason_text: { key: "notes.perm.network" } },
      ],
      ui: { ...baseManifest.ui, locales },
    };
  });
  const service = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages: new PluginPackageStore("/nonexistent"),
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
    ["network:api.example.com", "Connect to api.example.com"],
  ]);
  assert.deepEqual(previewZh.preview.permissions.map(item => [item.permission, item.reason]), [
    ["storage:private", "私密保存笔记"],
    ["network:api.example.com", "连接到 api.example.com"],
  ]);
});
