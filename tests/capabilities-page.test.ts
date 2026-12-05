import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference, projectActionAvailability } from "@molis-ai/molis-work-app-local-host";
import { INBOX_ACTION_PERMISSIONS, inboxActions, inboxNextScene, inboxSceneBindingId } from "@molis-ai/molis-work-plugin-inbox";
import { createFunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

test("system capability pages derive unknown capabilities, bindings, lifecycle and scoped history from the real Host", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "capability-page-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const created = await catalog.createProject({ display_name: "能力范围", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: "feed", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: "inbox", actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  // The project's plugins (Inbox among them) come from the Catalog, so the Host reads it the way the desktop does.
  const policy = projectActionAvailability((options, run) => withCatalog(options, run), home);
  catalog.close();
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: { env: {} }, actionAvailability: policy, sceneAvailability: policy });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: "capabilities-ui-test-control-token" });
  let enabled = true, calls = 0;
  const definition: ActionDefinition = { capability_id: "unknown.fixture.judge", version: 7, operation: "command", action: {
    title: '自定义判断 <script>untrusted()</script>', description: "根据真实材料判断下一步", kind: "judgment", effect: "local_write", scope: "home",
    audiences: ["user"], permissions: [], subject_kinds: ["inbox_entry"], input_schema: inboxNextScene.input_schema,
    output_schema: { type: "object", properties: { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: { enum: ["inbox.done"] } } }, required: ["status", "suggested_behavior_ids"] },
    output_type: inboxNextScene.result_type,
  } };
  const stop = host.actionRegistry().registerProvider({ provider: { provider_id: "24f0bbe3-43dd-4308-9a25-cd1040e01b82", title: "测试服务", kind: "plugin" },
    definitions: [definition], handlers: [{ ...definition, handle: () => { calls++; return { status: "ok", suggested_behavior_ids: ["inbox.done"] }; } }],
    availability: () => enabled ? { available: true } : { available: false, code: "test.disconnected", reason: "测试服务已断开" },
  });
  const caller = { actor_id: "web-user", project_id: reference.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...INBOX_ACTION_PERMISSIONS] };
  try {
    // Inbox is a plugin of the project: its scene is there once the plugin has started, which an action of its own waits for.
    await host.actionClient(reference).invoke(caller, inboxActions.readJudgment, {});
    await host.sceneClient(reference).bind(caller, { binding_id: inboxSceneBindingId(project.project_id), scene_id: inboxNextScene.scene_id,
      scene_version: inboxNextScene.version, project_id: project.project_id, function: definition, enabled: true, title: "实际入箱绑定" });
    const functions = createFunctionsService({ home, credential: () => null });
    try {
      for (const [key, board] of [["global-record", undefined], ["selected-record", project.project_id], ["other-record", "other-project"]] as const) {
        functions.recordSceneJudgment({ function_key: key, subject: { kind: "mcp_invoke", id: key, ...(board ? { project_id: board } : {}) },
          scene_id: null, outcome: "ok", suggested_behavior_ids: [], error_code: null });
      }
    } finally { functions.close(); }
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const read = async (path: string) => { const response = await fetch(base + path); assert.equal(response.status, 200, path); return response.text(); };
    const selected = `/settings/library?action=${definition.capability_id}&version=7`;
    const workbench = await read(`/projects/${project.project_id}/`);
    assert.doesNotMatch(workbench, /data-work-surface="functions"|data-directory-panel="functions"/);
    for (const query of ["openPlugin=functions&openItem=stable-rule", "panePlugin=functions&paneItem=stable-rule&workbenchPane=old-pane"]) {
      const redirected = await fetch(`${base}/projects/${project.project_id}/?${query}&desktop=1`, { redirect: "manual" });
      assert.equal(redirected.status, 302);
      assert.equal(redirected.headers.get("location"), `/settings/judgment-rules?project=${project.project_id}&rule=stable-rule&desktop=1`);
    }
    assert.match(await read(`/settings/judgment-rules?project=${project.project_id}`), /functions-system-editor/);
    assert.match(workbench, new RegExp(`href="/settings/kit\\?project=${project.project_id}"`));
    assert.doesNotMatch(workbench, /__SYSTEM_CAPABILITIES__/);
    const global = await read(selected);
    assert.match(global, /自定义判断 &lt;script&gt;untrusted\(\)&lt;\/script&gt;/);
    assert.doesNotMatch(global, /<script>untrusted\(\)<\/script>/);
    assert.match(global, /当前范围还没有保存的使用位置/);
    assert.doesNotMatch(global, /交互预览/);
    const scoped = await read(`${selected}&project=${project.project_id}&desktop=1`);
    assert.match(scoped, /合同兼容/);
    assert.match(scoped, /inbox\.list/);
    assert.match(scoped, /已启用/);
    assert.match(scoped, /project=.*desktop=1/);
    assert.equal(calls, 0, "browsing must not execute a judgment or probe its provider");
    assert.match(await read(`/settings/library?q=no-matches&project=${project.project_id}`), /没有符合条件的能力/);
    assert.equal((await fetch(`${base}/settings/library?project=missing`)).status, 404, "unknown scope must not silently show Home");
    enabled = false;
    assert.match(await read(selected), /测试服务已断开/);
    // A call turned away because the service is disconnected is in the call history, marked as not run (not as failed), with its error code and not the reason.
    await assert.rejects(host.actionClient(reference).invoke(caller, definition, {}));
    const turnedAway = await read(`/settings/history?project=${project.project_id}`);
    assert.match(turnedAway, /<span class="is-unavailable">未执行<\/span>/);
    assert.match(turnedAway, /<p>错误码：test\.disconnected<\/p>/);
    assert.doesNotMatch(turnedAway, /测试服务已断开|未执行的原因/, "the reason the provider gave is not stored, so it is not shown");
    assert.doesNotMatch(turnedAway, /<span class="is-unavailable">失败<\/span>/);
    enabled = true;
    assert.doesNotMatch(await read(selected), /测试服务已断开/);
    stop();
    assert.match(await read(selected), /能力已不可访问/);
    // The same judgment back with subject kinds the scene does not cover: the saved use and the scene say why in the shared words, never the internal code.
    const narrowed: ActionDefinition = { ...definition, action: { ...definition.action, subject_kinds: ["feed_item"] } };
    const stopNarrowed = host.actionRegistry().registerProvider({ provider: { provider_id: "24f0bbe3-43dd-4308-9a25-cd1040e01b82", title: "测试服务", kind: "plugin" },
      definitions: [narrowed], handlers: [{ ...narrowed, handle: () => { calls++; return { status: "ok", suggested_behavior_ids: [] }; } }] });
    try {
      const words = (JSON.parse(await readFile(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8")) as { messages: Record<string, string> }).messages["common.scene-mismatch.subject_kinds"]!;
      const mismatched = await read(`${selected}&project=${project.project_id}`);
      assert.doesNotMatch(mismatched, /scene mismatch:/);
      assert.match(mismatched, new RegExp(`实际入箱绑定</strong><span>[^<]*(<[^>]*>[^<]*)*? · ${words}</span>`), "the saved use reads the shared words");
    } finally { stopNarrowed(); }
    const globalHistory = await read("/settings/history");
    assert.match(globalHistory, /global-record/);
    assert.doesNotMatch(globalHistory, /selected-record|other-record/);
    const projectHistory = await read(`/settings/history?project=${project.project_id}`);
    assert.match(projectHistory, /selected-record/);
    assert.doesNotMatch(projectHistory, /global-record|other-record/);
    assert.match(await read("/settings/connections"), /<h1 id="settings-title">服务连接<\/h1>/);
    const connectionsPage = await read(`/settings/connections?project=${project.project_id}&desktop=1`);
    assert.match(connectionsPage, /data-connector-detail="typesafe"[\s\S]*data-functions-settings/);
    assert.match(connectionsPage, /<h3 id="functions-settings-title">/);
    assert.doesNotMatch(connectionsPage, /<h1 id="functions-settings-title">/);
    assert.equal((await fetch(`${base}/settings/functions?project=${project.project_id}&desktop=1`, { redirect: "manual" })).headers.get("location"), `/settings/connections?project=${project.project_id}&desktop=1&connector=typesafe`);
    // 外部 AI 工具 holds what each client may use of Molis Work (the former 对外接入) as its second part.
    const runtimes = await read("/settings/runtimes");
    assert.match(runtimes, /<h1 id="settings-title">外部 AI 工具<\/h1>/);
    assert.match(runtimes, /data-mcp-settings[\s\S]*data-mcp-access/);
    assert.match(await read(`/settings/runtimes?project=${project.project_id}&desktop=1`), /<form class="mcp-access-scope" method="get" action="\/settings\/runtimes"><input type="hidden" name="desktop" value="1">/);
    assert.equal((await fetch(`${base}/settings/connectors?desktop=1&project=${project.project_id}`, { redirect: "manual" })).headers.get("location"), `/settings/connections?desktop=1&project=${project.project_id}`);
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});

test("capabilities library renders localized action title_text, description_text and provider title_text with search and fallback", async () => {
  // Real Host HTTP projection resolves ActionMetadata.title_text, description_text, and provider.title_text and falls back cleanly when omitted.
  const home = await mkdtemp(join(tmpdir(), "capability-i18n-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: { env: {} } });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: "capabilities-i18n-test-control-token-0123456789" });
  const localizedDef: ActionDefinition = {
    capability_id: "sample.localized.read",
    version: 1,
    operation: "query",
    action: {
      title: "原始标题",
      title_text: { literal: "Localized Action Title" },
      description: "原始描述",
      description_text: { literal: "Localized Action Description" },
      kind: "query", effect: "read",
      scope: "home",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object" },
    },
  };
  const fallbackDef: ActionDefinition = {
    capability_id: "sample.fallback.read",
    version: 1,
    operation: "query",
    action: {
      title: "回退能力标题",
      description: "回退能力说明",
      kind: "query", effect: "read",
      scope: "home",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object" },
    },
  };
  const stopLocalized = host.actionRegistry().registerProvider({
    provider: { provider_id: "1dfe1dc3-9109-40a1-8fe2-11111ee3879e", title: "原始提供方", title_text: { literal: "Localized Provider Name" }, kind: "plugin", plugin_id: "1dfe1dc3-9109-40a1-8fe2-11111ee3879e" },
    definitions: [localizedDef],
    handlers: [{ ...localizedDef, handle: () => ({}) }],
  });
  const stopFallback = host.actionRegistry().registerProvider({
    provider: { provider_id: "91919436-0df6-417c-8fb7-2fd964e715b9", title: "回退提供方", kind: "plugin", plugin_id: "91919436-0df6-417c-8fb7-2fd964e715b9" },
    definitions: [fallbackDef],
    handlers: [{ ...fallbackDef, handle: () => ({}) }],
  });
  const pluginSdkDef: ActionDefinition = {
    capability_id: "sample.plugin-sdk.read",
    version: 1,
    operation: "query",
    action: {
      title: "读取成果",
      description: "测试插件成果提供方名称参数",
      kind: "query", effect: "read",
      scope: "home",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object" },
    },
  };
  const stopPluginSdk = host.actionRegistry().registerProvider({
    provider: {
      provider_id: "sdk.artifacts.test-shelf",
      title: "Shelf · 成果",
      title_text: { owner: "workbench", key: "workbench.provider.artifacts-plugin-sdk" },
      title_args: { plugin: { owner: "system.shelf", key: "shelf.directory.name", fallback: "Shelf" } },
      kind: "system",
    },
    definitions: [pluginSdkDef],
    handlers: [{ ...pluginSdkDef, handle: () => ({}) }],
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const detail = await (await fetch(`${base}/settings/library?action=sample.localized.read&version=1`, { headers: { cookie: "molis_work_locale=en" } })).text();
    assert.match(detail, /Localized Action Title/);
    assert.match(detail, /Localized Action Description/);
    assert.match(detail, /Localized Provider Name/);

    // Search filters against localized description and provider words as well as raw declarations.
    const searched = await (await fetch(`${base}/settings/library?q=Localized+Provider`, { headers: { cookie: "molis_work_locale=en" } })).text();
    assert.match(searched, /Localized Action Title/);
    assert.doesNotMatch(searched, /回退能力标题/);

    // Omitting *_text falls back cleanly to raw title, description, and provider title.
    const fallback = await (await fetch(`${base}/settings/library?action=sample.fallback.read&version=1`, { headers: { cookie: "molis_work_locale=en" } })).text();
    assert.match(fallback, /回退能力标题/);
    assert.match(fallback, /回退能力说明/);
    assert.match(fallback, /回退提供方/);

    // Real system provider & kit report actions resolve their title_text, description_text, and provider title_text from each locale's pack instead of showing Chinese raw text.
    const readLocale = async (locale: "zh" | "en" | "ja") =>
      (JSON.parse(await readFile(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8")) as { messages: Record<string, string> }).messages;
    const [zhWords, enWords, jaWords] = await Promise.all([readLocale("zh"), readLocale("en"), readLocale("ja")]);

    const kitReportEn = await (await fetch(`${base}/settings/library?action=agent-definitions.kit.report&version=1`, { headers: { cookie: "molis_work_locale=en" } })).text();
    for (const key of ["workbench.kit-report.agent-definitions.title", "workbench.provider.agent-definitions", "common.kit-report.description"] as const) {
      assert.ok(kitReportEn.includes(enWords[key]!), `expected en locale value for ${key}`);
      assert.ok(!kitReportEn.includes(zhWords[key]!), `expected zh raw value for ${key} not to leak into en`);
    }

    const kitReportJa = await (await fetch(`${base}/settings/library?action=agent-definitions.kit.report&version=1`, { headers: { cookie: "molis_work_locale=ja" } })).text();
    for (const key of ["workbench.kit-report.agent-definitions.title", "workbench.provider.agent-definitions", "common.kit-report.description"] as const) {
      assert.ok(kitReportJa.includes(jaWords[key]!), `expected ja locale value for ${key}`);
      assert.ok(!kitReportJa.includes(zhWords[key]!), `expected zh raw value for ${key} not to leak into ja`);
    }

    const kitListEn = await (await fetch(`${base}/settings/library?action=kit.catalog.list&version=1`, { headers: { cookie: "molis_work_locale=en" } })).text();
    for (const key of ["workbench.kit-catalog.list.title", "workbench.provider.kit"] as const) {
      assert.ok(kitListEn.includes(enWords[key]!), `expected en locale value for ${key}`);
      assert.ok(!kitListEn.includes(zhWords[key]!), `expected zh raw value for ${key} not to leak into en`);
    }

    // Per-plugin system providers (such as `sdk.artifacts.*`) resolve `{plugin}` from the plugin's own `name_text` in each language.
    const readShelfLocale = async (locale: "zh" | "en") =>
      (JSON.parse(await readFile(new URL(`../modules/shelf/locales/${locale}.json`, import.meta.url), "utf8")) as { messages: Record<string, string> }).messages;
    const [shelfZh, shelfEn] = await Promise.all([readShelfLocale("zh"), readShelfLocale("en")]);
    const sdkZh = await (await fetch(`${base}/settings/library?action=sample.plugin-sdk.read&version=1`, { headers: { cookie: "molis_work_locale=zh" } })).text();
    const expectedSdkZh = zhWords["workbench.provider.artifacts-plugin-sdk"]!.replace("{plugin}", shelfZh["shelf.directory.name"]!);
    assert.ok(sdkZh.includes(expectedSdkZh), `expected zh plugin name arg in provider title: ${expectedSdkZh}`);
    const sdkEn = await (await fetch(`${base}/settings/library?action=sample.plugin-sdk.read&version=1`, { headers: { cookie: "molis_work_locale=en" } })).text();
    const expectedSdkEn = enWords["workbench.provider.artifacts-plugin-sdk"]!.replace("{plugin}", shelfEn["shelf.directory.name"]!);
    assert.ok(sdkEn.includes(expectedSdkEn), `expected en plugin name arg in provider title: ${expectedSdkEn}`);
    assert.ok(!sdkEn.includes(expectedSdkZh), "expected zh provider title not to leak into en");
  } finally {
    stopPluginSdk();
    stopLocalized();
    stopFallback();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});
