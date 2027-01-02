import { oauthSettingValueFault } from "@molis-ai/molis-work-plugin-sdk/oauth";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_RETAINED_KINDS } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PERMISSION_WORDS, permissionTarget, permissionWords, settingsClientAsset } from "@molis-ai/molis-work-app-workbench";
import { packageInstallHeight, packageInstallHtml, type PackageInstallSheet } from "../apps/workbench/dist/package-install-card.js";
import { PLUGIN_RETAINED_ICONS } from "../apps/workbench/dist/settings-plugins.js";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { escapeHtml, format, listArg, t as uiText, pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTextOwnerOfPrefix } from "@molis-ai/molis-work-ui-host";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, PluginPackageStore, installedPluginViews, pluginInstallActions, pluginInstallProvider } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { PACKAGE_PLUGIN_ID, packageAuthor, packageManifest, codeBundle } from "./fixtures/code-package.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

import { catalogBoardText, renderMolisWorkPrimitiveCatalog } from "@molis-ai/molis-work-app-workbench/board";

// ac-trust T7: what the install preview and the plugin's detail page tell the person. RAC-405 the platform says what a permission is
// (BL-353); RAC-406 the detail page lists what each installed plugin asked for and why, the jobs it keeps (BL-362), its listed author and the
// agreements given, as a read only the person's own surfaces make.

const AT = "2026-10-25T00:00:00.000Z";
const record = (patch: Partial<PluginInstanceRecord>): PluginInstanceRecord => ({
  install_id: "install-1", installation_generation: "g1", plugin_id: PACKAGE_PLUGIN_ID, publisher_id: "example", manifest_digest: "digest", deployment: "local", selected_entrypoint: "./plugin.mjs", grants: [], execution: "sandbox", state: "running",
  recovery_count: 0, last_error_code: null, installed_at: AT, updated_at: AT, uninstalled_at: null, retain_private_data: false, ...patch });

// Load the same on-demand dictionary as the component board HTTP route.
const installSheetBoard = (lang: "zh" | "en" | "ja") => runWithLocale(lang, () => runWithRegisteredText(catalogBoardText,
  () => renderMolisWorkPrimitiveCatalog(undefined, lang, "", undefined, undefined, { section: "install-sheet" })));

test("UUID-10 a replacement sheet shows the named author change, inherited access and uninstall option", () => {
  installHostUiText();
  for (const [lang, change, access] of [
    ["zh", "安装包声明的作者由 Calendar Studio 变为 molis-samples", "包括已登录的外部账号"],
    ["en", "from Calendar Studio to molis-samples", "data, permissions and connections, including signed-in external accounts"],
    ["ja", "作者が Calendar Studio から molis-samples に変わります", "サインイン済みの外部アカウントも含まれます"],
  ] as const) {
    const words = workbenchText(lang);
    const uninstall = words["workbench.settings-plugins.uninstall-first"]!;
    assert.ok(uninstall.includes(words["workbench.settings-plugins.uninstall-delete-data"]!), lang + " points to the actual destructive action");
    const board = installSheetBoard(lang);
    const reviews = board.split(/(?=<div class="mw-platform-area install-sheet" data-install-sheet-specimen=)/u)
      .filter(card => card.startsWith('<div class="mw-platform-area install-sheet" data-install-sheet-specimen="review"'));
    assert.ok(reviews.some(card => !card.includes('class="install-sheet__replacement"')), lang + " first install");
    const replacements = reviews.flatMap(card => card.match(/<div class="install-sheet__replacement">([\s\S]*?)<\/div>/u)?.[1] ?? []);
    assert.ok(replacements.length > 0, lang + " replacement review");
    const upgrades = replacements.filter(text => text.includes(access));
    assert.ok(upgrades.length > 0, lang + " replacement of an installed plugin");
    for (const text of upgrades) assert.ok(text.includes(uninstall), uninstall);
    assert.ok(upgrades.some(text => text.includes(change)), change);
  }
});

test("UUID-10 other content for an uninstalled UUID says it takes over the kept data and agreements; the same bytes elsewhere join without asking", () => {
  installHostUiText();
  for (const [lang, data, joined] of [
    ["zh", "将接管原有数据", "此插件已安装，可直接加入本项目"],
    ["en", "this package takes over that data", "Already installed, so it can be added to this project right away"],
    ["ja", "そのデータを引き継ぎます", "インストール済みのため、そのままこのプロジェクトに追加できます"],
  ] as const) {
    const words = workbenchText(lang);
    const agreements = words["workbench.settings-plugins.takes-over-agreements"]!;
    const inherit = words["workbench.settings-plugins.inherit-predecessor-permissions"]!;
    assert.notEqual(inherit, agreements, lang + " opting into inherited permissions differs from a reinstall notice");
    const board = installSheetBoard(lang);
    const reviews = board.split(/(?=<div class="mw-platform-area install-sheet" data-install-sheet-specimen=)/u)
      .filter(card => card.startsWith('<div class="mw-platform-area install-sheet" data-install-sheet-specimen="review"'));
    const left = reviews.flatMap(card => card.match(/<div class="install-sheet__replacement">([\s\S]*?)<\/div>/u)?.[1] ?? []).filter(text => text.includes(data));
    assert.ok(left.length > 0, lang + " uninstalled takeover");
    for (const text of left) {
      assert.ok(text.includes(agreements) && text.includes("Calendar Studio"), lang + " agreements and author");
      assert.ok(!text.includes(inherit), lang + " no permission transfer requested on reinstall");
    }
    const elsewhere = reviews.filter(card => card.includes(joined));
    assert.ok(elsewhere.length > 0, lang + " installed elsewhere");
    for (const card of elsewhere) assert.ok(!card.includes("install-tile"), lang + " nothing asked again");
  }
});

// Batch 113 X-3: the platform's words for a permission live in the workbench (its one table, read by the install sheet and the 插件
// settings page in the person's language); the Host's views carry only the permission and the plugin's reason.
const workbenchText = (locale: string): Record<string, string> =>
  (JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8")) as { messages: Record<string, string> }).messages;

test("RAC-405 the platform names a platform permission and what it lets a plugin do, a site or a secret by its name, and a permission it does not define is the plugin's own", () => {
  const zh = workbenchText("zh"), en = workbenchText("en"), ja = workbenchText("ja");
  const say = (text: Record<string, string>, permission: string) => {
    const words = permissionWords(PERMISSION_WORDS, permission);
    return { name: text[words.name], meaning: words.meaning ? text[words.meaning]!.replace("{target}", permissionTarget(permission)).replace("{permission}", permission) : null, own: words.own === true };
  };
  assert.match(say(zh, "storage:private").meaning!, /私有空间/);
  assert.equal(say(zh, "actions:delegate").meaning, zh["workbench.permission-words.meaning-actions-delegate"]);
  assert.equal(say(zh, "actions:delegate").own, false);
  assert.match(say(zh, "terminal:run").meaning!, /终端.*运行程序/u);
  assert.equal(say(zh, "network:api.example.com").meaning, "连接到这个网站：api.example.com");
  assert.equal(say(zh, "secret:weather-key").meaning, "使用你存放的这项密钥：weather-key");
  assert.deepEqual(say(zh, "issues:write"), { name: "插件自己的权限", meaning: null, own: true }, "a permission a plugin defines for itself has no platform meaning");
  // Batch 113 X-3 review item 3: a platform permission with no plain name of its own reads as the platform's, with its id; never as the plugin's.
  // (`sessions:` and `local:` are reserved prefixes no Manifest declares, so the table does not list them: security review 12-05 item 4.)
  assert.deepEqual(say(zh, "workspace:read"), { name: "查看项目工作区文件夹", meaning: null, own: false }, "workspace:read");
  for (const platform of ["mcp:external", "memory:export", "acceptance:decide", "knowledge:manage"]) {
    assert.deepEqual(say(zh, platform), { name: "使用平台能力", meaning: `平台权限：${platform}`, own: false }, platform);
  }
  // Any package may use Git (user decision 130): it is its own line on the install sheet, in plain words.
  assert.deepEqual(say(zh, "vcs:run"), { name: "在项目文件夹中使用 Git", meaning: "在项目文件夹中运行 git。你在 Git 页面点击的暂存和提交到本机会立即执行；推送、合并和 AI 发起的操作都会先征求你的同意。", own: false });
  for (const permission of ["schedule:read", "schedule:write"]) {
    assert.deepEqual(say(zh, permission), { name: "插件自己的权限", meaning: null, own: true }, permission);
  }
  // F-cf-05: prototype keys are not entries; they read as the plugin's own.
  for (const invalid of ["toString", "constructor", "__proto__", "valueOf", "hasOwnProperty:x"]) assert.equal(say(zh, invalid).own, true, invalid);
  // Every entry has its name, and its meaning if any, in all three languages; English carries no Chinese.
  const entries = [...Object.values(PERMISSION_WORDS.exact), ...Object.values(PERMISSION_WORDS.kinds), PERMISSION_WORDS.platform, PERMISSION_WORDS.own];
  for (const text of [zh, en, ja]) for (const words of entries) for (const key of [words.name, words.meaning]) if (key) assert.ok(text[key], key);
  for (const words of entries) for (const key of [words.name, words.meaning]) if (key) assert.doesNotMatch(en[key]!, /[\u4e00-\u9fff]/u, key);
  assert.equal(say(en, "network:api.example.com").meaning, "Connect to this site: api.example.com");
  assert.equal(say(ja, "secret:weather-key").meaning, ja["workbench.permission-words.meaning-secret"]!.replace("{target}", "weather-key"));
  // Q-cf2-04: catastrophic backtracking OAuth setting patterns fail fast as invalid patterns.
  assert.equal(oauthSettingValueFault({ use: "path", pattern: "(a+)+$" }, `${"a".repeat(40)}!`, undefined), "pattern");
  assert.equal(oauthSettingValueFault({ use: "path", pattern: "(a|aa)+" }, `${"a".repeat(40)}!`, undefined), "pattern");
  assert.equal(oauthSettingValueFault({ use: "path", pattern: "[a-z0-9][a-z0-9-]{0,100}" }, "valid-slug", undefined), undefined);
});

test("RAC-405 an install preview lists each permission with the plugin's reason", async () => {
  const service = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore("/nonexistent"), now: () => AT, installInProject: async () => undefined, installed: async () => [], control: async () => ({ state: "disabled" }) });
  const shown = await service.preview({ bundle: codeBundle(packageAuthor()) }, { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID });
  assert.deepEqual(shown.preview.permissions, [{ permission: "storage:private", reason: "Keep the notes" }]);
  assert.deepEqual(shown.preview.jobs, [], "a package that declares no background job keeps none");
});

test("RAC-406 an installed plugin's detail has where it runs, each permission with its reason, its background jobs, and every agreement given including a revoked one", () => {
  const ledger = new MemoryPluginConsentLedger();
  const [given] = ledger.record({ plugin_id: PACKAGE_PLUGIN_ID, manifest_digest: "digest", granted_by: "user", grants: [{ kind: "default_group", subject: "group" }], at: AT });
  ledger.revoke(given!.consent_id, AT);
  const manifest = packageManifest("ed25519:sha256:aa");
  manifest.permissions = [...manifest.permissions, { permission: "network:api.example.com", reason: "查询天气" }, { permission: "issues:write", reason: "记录问题" }];
  manifest.background = { jobs: [{ job_id: "refresh", reason: "每天更新一次天气", permissions: ["network:api.example.com"] }] } as typeof manifest.background;
  const [view, unreadable] = installedPluginViews([{ record: record({}), manifest }, { record: record({ install_id: "install-2", plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" }), manifest: undefined }], ledger);
  assert.deepEqual([view!.name, view!.manifest_available], ["Example notes", true]);
  assert.deepEqual(view!.permissions, [
    { permission: "storage:private", reason: "Keep the notes" }, { permission: "network:api.example.com", reason: "查询天气" }, { permission: "issues:write", reason: "记录问题" }]);
  assert.deepEqual(view!.jobs, [{ job_id: "refresh", reason: "每天更新一次天气", permissions: ["network:api.example.com"] }]);
  assert.deepEqual(view!.consents.map(item => [item.kind, item.revoked_at]), [["default_group", AT]]);
  assert.deepEqual([unreadable!.name, unreadable!.manifest_available, unreadable!.permissions], ["0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb", false, []],
    "a Manifest that cannot be read is said so, not shown as asking for nothing");
});

test("RAC-406 plugins.installed.list is the person's read of one project: other audiences do not see it, and it needs a project", async () => {
  const entries = [{ record: record({}), manifest: undefined }];
  let asked: string | undefined;
  const service = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore("/nonexistent"), now: () => AT, installInProject: async () => undefined,
    installed: async projectId => { asked = projectId; return entries; }, control: async () => ({ state: "disabled" }) });
  const actions = new ActionService();
  actions.registerProvider(pluginInstallProvider(service));
  const caller = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "project-one", permissions: PLUGIN_INSTALL_PERMISSIONS, ...extra });
  const target = { capability_id: pluginInstallActions.installed.capability_id };
  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    assert.deepEqual((await actions.discover(caller({ audience }))).filter(view => view.capability_id === target.capability_id), [], `${audience} does not see it`);
    await assert.rejects(actions.invoke(caller({ audience }), target, {}), { code: "actions.forbidden" }, `${audience} cannot call it`);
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
  const service = new PluginInstallService({ recordInstallConsent: async () => undefined,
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

test("P1-08 & #449: home_library is retired, personal-space scope warning and supersedes predecessor consent render on install sheet", () => {
  const { retainedWords } = browserModule("settings/plugins/retained") as { retainedWords: (readText: (key: string) => string) => { kinds: Record<string, string> } };
  const retainedKinds = retainedWords(key => key).kinds;
  assert.equal((PLUGIN_RETAINED_KINDS as readonly string[]).includes("home_library"), false, "home_library removed from PLUGIN_RETAINED_KINDS");
  assert.equal("home_library" in PLUGIN_RETAINED_ICONS, false, "home_library removed from PLUGIN_RETAINED_ICONS");
  assert.equal("home_library" in retainedKinds, false, "home_library removed from retainedWords().kinds");
  assert.equal((PLUGIN_RETAINED_KINDS as readonly string[]).includes("installation_binding"), false, "installation_binding removed from PLUGIN_RETAINED_KINDS (SLIM-03)");
  assert.equal("installation_binding" in PLUGIN_RETAINED_ICONS, false, "installation_binding removed from PLUGIN_RETAINED_ICONS");
  assert.equal("installation_binding" in retainedKinds, false, "installation_binding removed from retainedWords().kinds");

  const say = (key: string, values?: Record<string, string | number>) =>
    values ? `${key}(${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(",")})` : key;
  const baseSheet: PackageInstallSheet = {
    preview_id: "prev-1",
    plugin_id: PACKAGE_PLUGIN_ID,
    name: "Next Notes",
    replacing: false,
    runtime_scope: "project",
    publisher: { label: "Studio" },
    already_installed: false,
    permissions: [{ permission: "storage:private", reason: "Store notes", fresh: true }],
    jobs: [],
  };

  const projectHtml = packageInstallHtml(say, "Studio", { stage: "review", sheet: baseSheet, step: 0, note: "", busy: false, answered: false });
  assert.equal(projectHtml.includes("data-personal-space-warning"), false, "project-scoped install omits personal-space warning");
  assert.equal(projectHtml.includes("data-predecessor-notice"), false, "non-supersedes install omits predecessor notice");

  const homeAndSupersedesHtml = packageInstallHtml(say, "Studio", {
    stage: "review",
    sheet: {
      ...baseSheet,
      runtime_scope: "home",
      predecessor: { plugin_id: "11111111-1111-4111-8111-111111111111", name: "Old Notes", can_inherit_grants: true },
    },
    step: 0, note: "", busy: false, answered: false,
  });
  assert.ok(homeAndSupersedesHtml.includes("data-personal-space-warning"), "home-scoped install shows personal-space scope warning");
  assert.ok(homeAndSupersedesHtml.includes("workbench.plugins.install.personal-space-scope-warning"));
  assert.ok(homeAndSupersedesHtml.includes("data-predecessor-notice"), "supersedes install shows predecessor read consent notice");
  assert.ok(homeAndSupersedesHtml.includes("Old Notes"));
  assert.ok(homeAndSupersedesHtml.includes("data-inherit-predecessor-grants"), "opt-in predecessor grant inheritance checkbox rendered");
  assert.ok(homeAndSupersedesHtml.includes("workbench.settings-plugins.inherit-predecessor-permissions"));
  assert.ok(!homeAndSupersedesHtml.includes("workbench.settings-plugins.takes-over-agreements"));
  assert.ok(!homeAndSupersedesHtml.includes(" checked"), "never assume the person opted in");
  const unnamed = packageInstallHtml(say, "Studio", {
    stage: "review",
    sheet: { ...baseSheet, predecessor: { plugin_id: "11111111-1111-4111-8111-111111111111", name: "", can_inherit_grants: false } },
    step: 0, note: "", busy: false, answered: false,
  });
  assert.ok(unnamed.includes("workbench.plugins.install.unnamed-predecessor"));
  assert.ok(!unnamed.includes("data-inherit-predecessor-grants"));
  assert.ok(!unnamed.includes("workbench.settings-plugins.inherit-predecessor-permissions"));
  assert.ok(!unnamed.includes("workbench.settings-plugins.takes-over-agreements"));
});

test("permissionWords maps common platform permissions to dedicated plain-language keys", () => {
  for (const perm of ["artifact:read", "artifact:write", "ui:register", "workspace:read", "workspace:write", "memory:read"]) {
    const words = permissionWords(PERMISSION_WORDS, perm);
    assert.notEqual(words.name, PERMISSION_WORDS.platform.name, `${perm} should have a dedicated plain-language key`);
    assert.notEqual(words.name, PERMISSION_WORDS.own.name, `${perm} should not fall back to plugin-own key`);
  }
});

// D-16 (12 assets): disabling, uninstalling while keeping data, revoking consent and the pending default source ask nothing first;
// uninstalling with its data deleted keeps its confirmation (C-08).
test("D-16 plugin settings: no confirm on disable, keep-data uninstall or consent revoke; the delete-data uninstall keeps its C-08 confirm", () => {
  const pluginScript = settingsClientAsset("/assets/molis-work-settings-plugins.js");
  assert.ok(pluginScript);
  assert.doesNotMatch(pluginScript, /switch-plugin-off/);
  assert.doesNotMatch(pluginScript, /plugin-uninstalled-its-data-kept-installing-same-plugin/);
  assert.doesNotMatch(pluginScript, /kind-agreement-plugin-subject-revoking-takes-effect-once/);
  assert.match(pluginScript, /plugin-uninstalled-its-data-deleted-cannot-be-undone/, "C-08 delete-data confirm retained");
});

test("D-16 plugin settings hand the undo action to the host toast", context => {
  const undo = context.mock.fn();
  const molisToast = context.mock.fn<(text: string, options: { undo: () => void }) => void>();
  const { pluginPage } = browserModule("settings/plugins/page", { window: { molisToast }, t: uiText });
  const page = pluginPage({ dataset: {}, querySelector: () => null });
  page.toast("Disabled", undo);
  assert.equal(molisToast.mock.callCount(), 1);
  const [message, options] = molisToast.mock.calls[0]!.arguments;
  assert.equal(message, "Disabled");
  assert.equal(undo.mock.callCount(), 0);
  options.undo();
  assert.equal(undo.mock.callCount(), 1);
});

test("the sheet that asks whether to keep a plugin names the projects it will not open in, in the same room with all of it, and is as it was where there are none", () => {
  installHostUiText();
  const asks = (shut_out?: string[]) => ({ stage: "keep" as const, sheet: null, step: 0, note: "", busy: false, answered: false, keep: PACKAGE_PLUGIN_ID, kept: { name: "Costs", ...(shut_out ? { shut_out } : {}) } });
  for (const lang of ["zh", "en", "ja"] as const) {
    const draw = (shut_out?: string[]) => runWithLocale(lang, () => packageInstallHtml(uiText.text, "Studio", asks(shut_out))), told = draw(["Osaka & <b>Kyoto</b>", "Camp"]);
    assert.ok(told.includes("Osaka &amp; &lt;b&gt;Kyoto&lt;/b&gt;") && told.includes("Camp") && !told.includes("<b>Kyoto"), lang);
    assert.equal(told.split('data-framed-control="keep"').length, 2, "theirs to keep all the same");
    assert.equal(draw([]), draw());
  }
  for (const width of [360, 720]) assert.ok(packageInstallHeight(asks(["Camp"]), width) > packageInstallHeight(asks(), width));
});

test("BL-566 installation explanation comes from consumed artifact/process types and escapes their text", () => {
  const manifest = packageManifest("ed25519:sha256:aa");
  manifest.artifacts.consumes = [{ artifact_type_id: "example.report<img>", schema_version: 2 }];
  manifest.process_items = { produces: [], consumes: [{ artifact_type_id: "example.step", schema_version: 1 }] };
  const [installed] = installedPluginViews([{ record: record({}), manifest }], new MemoryPluginConsentLedger());
  assert.deepEqual(installed!.artifact_reads, [{ kind: "artifact", artifact_type_id: "example.report<img>", schema_version: 2 },
    { kind: "process_item", artifact_type_id: "example.step", schema_version: 1 }]);
  const sheet: PackageInstallSheet = { preview_id: "preview", plugin_id: PACKAGE_PLUGIN_ID, name: "Reader", replacing: false,
    runtime_scope: "project", publisher: { label: "Studio" }, already_installed: false, permissions: [], jobs: [], artifact_reads: installed!.artifact_reads };
  installHostUiText();
  for (const lang of ["zh", "en", "ja"] as const) {
    const html = runWithLocale(lang, () => packageInstallHtml(uiText.text, "Studio", { stage: "review", sheet, step: 0, note: "", busy: false, answered: false }));
    const types = runWithLocale(lang, () => format.list.text(["example.report<img> @2", "example.step @1"]));
    assert.ok(html.includes(escapeHtml(types)));
    assert.ok(!html.includes("example.report<img>"));
  }
});

test("the sheet gives each Skill, each missing capability and the plugins turned on with it a line, and grows by exactly those", () => {
  const plain: PackageInstallSheet = { preview_id: "preview", plugin_id: PACKAGE_PLUGIN_ID, name: "Reader", replacing: false,
    runtime_scope: "project", publisher: { label: "Studio" }, already_installed: false, permissions: [], jobs: [] };
  const sheet: PackageInstallSheet = { ...plain, skills: [{ skill_id: "tidy", name: "Tidy<b>", description: "Sort files", runs_scripts: true }, { skill_id: "notes", name: "Notes", description: "Write minutes", runs_scripts: false }],
    requires: [{ capability_id: "a.read", reason: "Read the board", provider: "Board" }, { capability_id: "b.read", reason: "Read mail" }], turns_on: ["Git", "Pages"] };
  const view = (of: PackageInstallSheet) => ({ stage: "review" as const, sheet: of, step: 0, note: "", busy: false, answered: false });
  installHostUiText();
  for (const lang of ["zh", "en", "ja"] as const) runWithLocale(lang, () => {
    const html = packageInstallHtml(uiText.text, "Studio", view(sheet));
    for (const words of [uiText.text("workbench.package-install-card.skill-runs-code", { name: "Tidy<b>", description: "Sort files" }), uiText.text("workbench.package-install-card.skill", { name: "Notes", description: "Write minutes" }),
      uiText.text("workbench.package-install-card.needs-plugin", { plugin: "Board", reason: "Read the board" }), uiText.text("workbench.package-install-card.needs-missing", { reason: "Read mail" }),
      uiText.text("workbench.package-install-card.turns-on", { list: format.list.text(["Git", "Pages"]) })]) assert.ok(html.includes(`<span title="${escapeHtml(words)}">`), words);
  });
  for (const width of [420, 720]) {
    const lines = (of: PackageInstallSheet) => packageInstallHtml(uiText.text, "Studio", view(of)).split("install-sheet__strip").length;
    const strip = packageInstallHeight(view({ ...plain, jobs: [{ reason: "Sync" }] }), width) - packageInstallHeight(view(plain), width);
    assert.equal(packageInstallHeight(view(sheet), width) - packageInstallHeight(view(plain), width), (lines(sheet) - lines(plain)) * strip);
  }
});

test("every package from elsewhere says plugins are not fully separated, whatever it asks for; the person's own draft does not", () => {
  const plain: PackageInstallSheet = { preview_id: "preview", plugin_id: PACKAGE_PLUGIN_ID, name: "Reader", replacing: false,
    runtime_scope: "project", publisher: { label: "Studio" }, already_installed: false, permissions: [], jobs: [] };
  const sheets: Record<string, PackageInstallSheet> = {
    "asks for nothing": plain,
    "asks for much": { ...plain, permissions: [{ permission: "model:invoke", reason: "Sum up", fresh: false }], local_access: { files: true, network: true, reason: "Sync" } },
    replaces: { ...plain, replacing: true },
    "joins another space": { ...plain, already_installed: true, installed_elsewhere: true },
    "joins another space and asks there": { ...plain, permissions: [{ permission: "vcs:run", reason: "Show what changed", fresh: true }], already_installed: true, installed_elsewhere: true, asks_here: ["vcs:run"] },
    "a page's word that it is on trial": { ...plain, trial: { state: "starts", renews: false } },
  };
  const own: PackageInstallSheet = { ...plain, trial: { state: "starts", renews: false }, own_work: true };
  const view = (sheet: PackageInstallSheet) => ({ stage: "review" as const, sheet, step: 0, note: "", busy: false, answered: false });
  const key = "workbench.plugins.install.not-fully-separated";
  installHostUiText();
  const said = (["zh", "en", "ja"] as const).map(lang => runWithLocale(lang, () => {
    const words = escapeHtml(uiText.text(key));
    for (const [name, sheet] of Object.entries(sheets)) assert.equal(packageInstallHtml(uiText.text, "Studio", view(sheet)).split(words).length - 1, 1, `${lang}: ${name}`);
    assert.equal(packageInstallHtml(uiText.text, "Studio", view(own)).includes(words), false, `${lang}: the person's own draft`);
    return words;
  }));
  assert.equal(new Set(said).size, 3, "each language says it in its own words");
  for (const width of [420, 720]) assert.ok(packageInstallHeight(view(plain), width) > packageInstallHeight(view({ ...plain, own_work: true }), width), "the sheet makes room for it");
});

test("P1-19 & P2-4 install preview resolves companion/provider names by caller locale and matches optional requires by plugin_uuid", async () => {
  const gitId = "11111111-1111-4111-8111-111111111111";
  const otherId = "22222222-2222-4222-8222-222222222222";
  const seenLocales: Array<string | undefined> = [];
  const bundle = codeBundle(packageAuthor(), (_files, manifest) => ({
    ...manifest,
    dependencies: [{ plugin_uuid: gitId, enable_with: true, reason: "Keep versions" }],
    requires: [
      { capability_id: "git.read", optional: true, reason: "Read from git companion" },
      { capability_id: "other.read", optional: true, reason: "Read from same-named plugin" },
    ],
  }));
  const service = new PluginInstallService({
    recordInstallConsent: async () => undefined,
    ledger: new MemoryPluginConsentLedger(),
    packages: new PluginPackageStore("/nonexistent"),
    now: () => AT,
    installInProject: async () => undefined,
    installed: async () => [],
    control: async () => ({ state: "disabled" }),
    offers: () => false,
    turnsOn: async (_manifest, _projectId, locale) => {
      seenLocales.push(locale);
      return [{ plugin_id: gitId, name: locale === "zh" ? "版本库" : "Git Repo" }];
    },
    offeredWhenOn: (capabilityId, _excluding, locale) => {
      seenLocales.push(locale);
      if (capabilityId === "git.read") return { plugin_id: gitId, name: locale === "zh" ? "版本库（别名）" : "Git Repo Alias" };
      // Collides on display name with gitId, but has a different plugin_id so it must NOT be suppressed.
      if (capabilityId === "other.read") return { plugin_id: otherId, name: locale === "zh" ? "版本库" : "Git Repo" };
      return undefined;
    },
  });
  const authority = (locale: "en" | "zh") => ({
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
    project_id: "project-one",
    permissions: PLUGIN_INSTALL_PERMISSIONS,
    locale,
    beforeEffect: async () => {},
  });
  const en = await service.preview({ bundle }, { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID }, authority("en"));
  const zh = await service.preview({ bundle }, { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID }, authority("zh"));
  assert.deepEqual(en.turns_on, ["Git Repo"]);
  assert.deepEqual(en.turns_on_ids, [gitId]);
  assert.deepEqual(en.requires, [{ capability_id: "other.read", optional: true, reason: "Read from same-named plugin", satisfied: false, provider: "Git Repo" }]);
  assert.deepEqual(zh.turns_on, ["版本库"]);
  assert.deepEqual(zh.turns_on_ids, [gitId]);
  assert.deepEqual(zh.requires, [{ capability_id: "other.read", optional: true, reason: "Read from same-named plugin", satisfied: false, provider: "版本库" }]);
  assert.ok(seenLocales.includes("en") && seenLocales.includes("zh"));
});

test("P1-19 & P2-4 settings install review deduplicates companions on join and includes turns_on in cross-space toast", async t => {
  installHostUiText();
  class MockNode {
    tagName: string;
    className = "";
    textContent = "";
    hidden = false;
    disabled = false;
    inert = false;
    value = "";
    selectedIndex = 0;
    isConnected = true;
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    children: MockNode[] = [];
    parent: MockNode | null = null;
    listeners = new Map<string, Array<() => void>>();
    html = "";
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    append(...nodes: Array<MockNode | string>) {
      for (const node of nodes) {
        if (typeof node === "string") { this.textContent += node; continue; }
        if (node.tagName === "#FRAGMENT") { this.append(...node.children); continue; }
        node.parent = this;
        this.children.push(node);
      }
    }
    prepend(...nodes: Array<MockNode | string>) {
      const added: MockNode[] = [];
      for (const node of nodes) {
        if (typeof node === "string") { this.textContent = node + this.textContent; continue; }
        node.parent = this;
        added.push(node);
      }
      this.children.unshift(...added);
    }
    replaceChildren(...nodes: MockNode[]) { this.children = []; this.append(...nodes); }
    replaceWith(node: MockNode) {
      if (!this.parent) return;
      const idx = this.parent.children.indexOf(this);
      if (idx >= 0) { node.parent = this.parent; this.parent.children.splice(idx, 1, node); }
    }
    insertAdjacentHTML(_pos: string, html: string) { this.html += html; }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    addEventListener(name: string, fn: () => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]); }
    click() { for (const fn of this.listeners.get("click") ?? []) fn(); }
    focus() {}
    scrollIntoView() {}
    contains() { return false; }
    allText(): string { return [this.textContent, this.html, ...this.children.map(child => child.allText())].filter(Boolean).join("\n"); }
    walk(): MockNode[] { return [this, ...this.children.flatMap(child => child.walk())]; }
    querySelector(selector: string): MockNode | null { return this.querySelectorAll(selector)[0] ?? null; }
    querySelectorAll(selector: string): MockNode[] {
      const attr = selector.match(/^\[data-([a-z-]+)\]$/u);
      if (!attr) return [];
      const key = attr[1]!.replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
      return this.walk().filter(node => key in node.dataset);
    }
  }
  const elements = new Map<string, MockNode>();
  for (const name of ["error", "preview", "choose", "pick", "bundled"]) {
    const node = new MockNode(name === "pick" ? "input" : name === "choose" ? "button" : "div");
    node.dataset["pluginTrust" + name[0]!.toUpperCase() + name.slice(1)] = "";
    elements.set(name, node);
  }
  const root = new MockNode("div");
  root.dataset.project = "proj-origin";
  root.append(...elements.values());
  const toasts: string[] = [];
  const doc = {
    activeElement: null,
    body: root,
    createElement: (tag: string) => new MockNode(tag),
    createDocumentFragment: () => new MockNode("#fragment"),
    querySelector: () => null,
  };
  const molisWorkRequest = Object.assign(
    async (path: string) => {
      if (path.endsWith("/bundled/list")) return { plugins: [{ plugin_id: "shipped", package_digest: "digest", name: "Shipped" }], refused: [] };
      if (path === "/api/settings/project-plugins") {
        return { projects: [
          { project_id: "proj-origin", display_name: "Origin", canManagePlugins: true },
          { project_id: "proj-target", display_name: "Target Space", canManagePlugins: true },
        ] };
      }
      if (path.endsWith("/install/preview")) {
        return {
          already_installed: true,
          already_installed_here: false,
          replacing: false,
          preview_id: "prev-join",
          name: "Joined Notes",
          runtime_scope: "project",
          publisher: { publisher_id: "Studio" },
          turns_on: ["Alpha", "Beta"],
          turns_on_ids: ["id-alpha", "id-beta"],
          preview: {
            plugin_id: PACKAGE_PLUGIN_ID,
            permissions: [],
            declarations: [],
            jobs: [],
            dependencies: [{ plugin_id: "id-alpha", name: "Alpha", reason: "Needed", optional: false, status: "included" }],
          },
        };
      }
      if (path.endsWith("/install/confirm")) return { plugin_id: PACKAGE_PLUGIN_ID };
      return {};
    },
    { show: () => {}, toast: () => {}, text: (e: unknown) => String(e) },
  );
  let handed: string | null = JSON.stringify({ bundle: "handed" });
  const sessionStorage = {
    getItem: () => handed,
    removeItem: () => { handed = null; },
  };
  const realm = {
    window: { molisToast: (text: string) => toasts.push(text) },
    document: doc,
    sessionStorage,
    molisWorkRequest,
    t: uiText,
    listArg,
    Promise,
    JSON,
    Set,
    Map,
    Error,
    AbortController,
    encodeURIComponent,
  };
  const { pluginPage } = browserModule("settings/plugins/page", realm);
  const { bindInstall } = browserModule("settings/plugins/install", realm);
  await runWithLocale("en", async () => {
    const page = pluginPage(root);
    bindInstall(page, t.mock.fn());
    for (let i = 0; i < 10 && !elements.get("preview")!.querySelector("[data-install-confirm]"); i++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    const notes = () => elements.get("preview")!.querySelectorAll("[data-trust-note]").map(node => node.textContent);
    assert.deepEqual(notes(), [uiText.text("workbench.plugins.install.not-fully-separated")], "joining from another space says it too");
    const previewText = elements.get("preview")!.allText();
    assert.ok(previewText.includes(uiText.text("workbench.package-install-card.turns-on", { list: "Beta" })), previewText);
    assert.equal(previewText.includes(uiText.text("workbench.package-install-card.turns-on", { list: "Alpha" })), false, "direct dependency Alpha must not be duplicated");

    // Switch target space to proj-target and confirm to exercise cross-space finish() toast.
    const select = elements.get("preview")!.querySelector("[data-install-space]")!;
    select.value = "proj-target";
    for (const fn of select.listeners.get("change") ?? []) fn();
    for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
    elements.get("preview")!.querySelector("[data-install-confirm]")!.click();
    for (let i = 0; i < 10 && toasts.length === 0; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(toasts.length, 1);
    assert.ok(toasts[0]!.includes("Target Space"), toasts[0]);
    assert.ok(toasts[0]!.includes("Alpha") && toasts[0]!.includes("Beta"), toasts[0]);

    // What ships with Molis Work goes through the same review, without the sentence about packages from elsewhere.
    elements.get("bundled")!.walk().find(node => node.textContent === "Shipped")!.click();
    for (let i = 0; i < 10 && !elements.get("preview")!.querySelector("[data-install-confirm]"); i++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(elements.get("preview")!.querySelector("[data-install-confirm]"));
    assert.deepEqual(notes(), []);
  });
});

test("114-4 a version that is in place and does not start is not said to be refused: nothing to press again, and the way back where there is one", () => {
  installHostUiText();
  const sheet: PackageInstallSheet = { preview_id: "p", plugin_id: "money", name: "Money", replacing: true, runtime_scope: "project", publisher: { label: "" }, already_installed: false, permissions: [], jobs: [], own_work: true };
  const kept = (more: object) => ({ name: "Money", kept: { previous: { replaced_at: "2026-12-28T09:00:00.000Z" }, spaces: [], held: [], clears: false, ...more } });
  const drawn = (before?: ReturnType<typeof kept>) => packageInstallHtml(uiText.text, "Studio", { stage: "failed", stopped: true, sheet, step: 2, note: "", busy: false, answered: false, ...(before ? { before } : {}) });
  const controls = (html: string) => [...html.matchAll(/data-framed-control="([^"]+)"/gu)].map(([, name]) => name);
  for (const lang of ["zh", "en", "ja"] as const) runWithLocale(lang, () => {
    const back = drawn(kept({})), word = (key: "stopped-title" | "stopped-note" | "stopped-alone") => escapeHtml(uiText.text(`workbench.plugin-update.${key}` as const));
    assert.deepEqual([controls(back), back.includes(word("stopped-title")), back.includes(word("stopped-note"))], [["dismiss", "back"], true, true], lang);
    for (const alone of [drawn(), drawn(kept({ went_back: true }))]) assert.deepEqual([controls(alone), alone.includes(word("stopped-alone"))], [["dismiss"], true], lang);
    // The sheet was of the version that is there, so it replaces nothing: that going back came to nothing is no installation that failed.
    const unmoved = packageInstallHtml(uiText.text, "Studio", { stage: "failed", unmoved: true, sheet: { ...sheet, replacing: false, already_installed: true }, step: 1, note: "", busy: false, answered: false, before: kept({}) });
    assert.deepEqual([controls(unmoved), unmoved.includes(escapeHtml(uiText.text("workbench.package-install-card.not-upgraded"))), unmoved.includes(escapeHtml(uiText.text("workbench.package-install-card.not-installed")))], [["dismiss", "retry"], true, false], lang);
  });
});

test("the sheet that adds an installed plugin to one more space lists what it still asks there, and says there is nothing to confirm only where there is not", () => {
  installHostUiText();
  const sheet: PackageInstallSheet = { preview_id: "p", plugin_id: "notes", name: "Notes", replacing: false, runtime_scope: "project", publisher: { label: "" }, already_installed: false, installed_elsewhere: true, jobs: [],
    permissions: [{ permission: "storage:private", reason: "", fresh: false }, { permission: "vcs:run", reason: "Show what changed", fresh: true }], local_access: { files: false, network: true, reason: "Look up rates" } };
  const drawn = (asks_here?: string[]) => packageInstallHtml(uiText.text, "Studio", { stage: "review", sheet: { ...sheet, ...(asks_here ? { asks_here } : {}) }, step: 0, note: "", busy: false, answered: false });
  for (const lang of ["zh", "en", "ja"] as const) runWithLocale(lang, () => {
    const nothing = escapeHtml(uiText.text("workbench.package-install-card.already-installed-join")), asks = drawn(["vcs:run", "local:network"]), none = drawn();
    assert.deepEqual([asks.includes("Show what changed"), asks.includes("Look up rates"), asks.match(/class="install-tile"/gu)?.length, asks.includes(nothing)], [true, true, 2, false], lang);
    assert.deepEqual([none.includes("install-tile"), none.includes(nothing)], [false, true], lang);
  });
});
