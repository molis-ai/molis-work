import { NO_JUDGE } from "./fixtures/judgment-provider.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { JUDGMENT_RESULT_TYPE } from "@molis-ai/molis-work-contracts/platform/actions";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, projectActionAvailability, recordProjectEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host/testing";
import { INBOX_ACTION_PERMISSIONS, inboxActions } from "@molis-ai/molis-work-plugin-inbox";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { createFunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

test("system capability pages derive unknown capabilities, bindings, lifecycle and scoped history from the real Host", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "capability-page-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const created = await catalog.createProject({ display_name: "能力范围", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("feed"), actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("inbox"), actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  // The project's plugins (Inbox among them) come from the Catalog, so the Host reads it the way the desktop does.
  const policy = projectActionAvailability((options, run) => withCatalog(options, run), home);
  catalog.close();
  // The person turned Feed and Inbox on (batch 113 P3): what they use of the person's accounts (Inbox's connections:use) is agreed as that
  // enable records it, which writing the catalog directly does not, or the plugin does not start.
  await recordProjectEnabledConsentAtHome(home, created.project_id, ["feed", "inbox"].map(builtinPluginUuid));
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: {}, actionAvailability: policy });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: "capabilities-ui-test-control-token" });
  let enabled = true, calls = 0;
  const definition: ActionDefinition = { capability_id: "unknown.fixture.judge", operation: "command", action: {
    title: '自定义判断 <script>untrusted()</script>', description: "根据真实材料判断下一步", kind: "judgment", effect: "local_write", scope: "home",
    audiences: ["user"], permissions: [], subject_kinds: ["inbox_entry"], input_schema: { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] },
    output_schema: { type: "object", properties: { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: { enum: ["inbox.done"] } } }, required: ["status", "suggested_behavior_ids"] },
    output_type: JUDGMENT_RESULT_TYPE,
  } };
  const stop = host.actionRegistry().registerProvider({ provider: { provider_id: "24f0bbe3-43dd-4308-9a25-cd1040e01b82", title: "测试服务", kind: "plugin" },
    definitions: [definition], handlers: [{ ...definition, handle: () => { calls++; return { status: "ok", suggested_behavior_ids: ["inbox.done"] }; } }],
    availability: () => enabled ? { available: true } : { available: false, code: "test.disconnected", reason: "测试服务已断开" },
  });
  const caller = { actor_id: "web-user", project_id: reference.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...INBOX_ACTION_PERMISSIONS] };
  try {
    // Inbox is a plugin of the project: its slot is there once the plugin has started, which an action of its own waits for.
    await host.actionClient(reference).invoke(caller, inboxActions.readJudgment, {});
    await host.actionClient(reference).invoke(caller, inboxActions.changeJudgmentSlot, { use_id: "inbox.next", slot_id: "inbox.next", enabled: true, rule: { capability_id: definition.capability_id, provider_id: "24f0bbe3-43dd-4308-9a25-cd1040e01b82" } });
    const functions = createFunctionsService({ home, provider: NO_JUDGE });
    try {
      for (const [key, board] of [["global-record", undefined], ["selected-record", project.project_id], ["other-record", "other-project"]] as const) {
        functions.recordUseJudgment({ function_key: key, subject: { kind: "mcp_invoke", id: key, ...(board ? { project_id: board } : {}) },
          use_id: null, outcome: "ok", suggested_behavior_ids: [], error_code: null });
      }
    } finally { functions.close(); }
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const read = async (path: string) => { const response = await fetch(base + path); assert.equal(response.status, 200, path); return response.text(); };
    const selected = `/settings/library?action=${definition.capability_id}&version=7`;
    const workbench = await read(`/projects/${project.project_id}/`);
    assert.doesNotMatch(workbench, /data-work-surface="functions"|data-directory-panel="functions"/);
    // Ruling A8 / Pre-1.0 zero-shim: legacy `functions` short-name query params no longer 302-redirect.
    for (const query of ["openPlugin=functions&openItem=stable-rule", "panePlugin=functions&paneItem=stable-rule&workbenchPane=old-pane"]) {
      const legacy = await fetch(`${base}/projects/${project.project_id}/?${query}`, { redirect: "manual" });
      assert.equal(legacy.status, 200);
      assert.equal(legacy.headers.get("location"), null);
    }
    assert.match(await read(`/settings/judgment-rules?project=${project.project_id}`), /capabilities-system-editor/);
    assert.match(workbench, new RegExp(`href="/settings/kit\\?project=${project.project_id}"`));
    assert.doesNotMatch(workbench, /__SYSTEM_CAPABILITIES__/);
    const global = await read(selected);
    assert.match(global, /自定义判断 &lt;script&gt;untrusted\(\)&lt;\/script&gt;/);
    assert.doesNotMatch(global, /<script>untrusted\(\)<\/script>/);
    assert.match(global, /当前范围暂未使用此能力/);
    assert.doesNotMatch(global, /交互预览/);
    const scoped = await read(`${selected}&project=${project.project_id}`);
    assert.match(scoped, /inbox\.list/);
    assert.match(scoped, /已启用/);
    assert.match(scoped, new RegExp(`project=${project.project_id}`));
    assert.equal(calls, 0, "browsing must not execute a judgment or probe its provider");
    assert.match(await read(`/settings/library?q=no-matches&project=${project.project_id}`), /没有符合条件的能力/);
    assert.equal((await fetch(`${base}/settings/library?project=missing`)).status, 404, "unknown scope must not silently show Home");
    enabled = false;
    const unavailableWords = (JSON.parse(await readFile(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8")) as { messages: Record<string, string> }).messages["common.error.unavailable"]!;
    const disconnected = await read(selected);
    assert.ok(disconnected.includes(unavailableWords));
    assert.doesNotMatch(disconnected, /测试服务已断开/, "Decision 97: an unkeyed developer reason is never rendered");
    // A call turned away because the service is disconnected is in the call history, marked as not run (not as failed), with its error code and not the reason.
    await assert.rejects(host.actionClient(reference).invoke(caller, definition, {}), { code: "test.disconnected" });
    const turnedAway = await read(`/settings/history?project=${project.project_id}`);
    assert.match(turnedAway, /<span class="is-unavailable">未执行<\/span>/);
    assert.match(turnedAway, /<p>错误码：test\.disconnected<\/p>/);
    assert.doesNotMatch(turnedAway, /测试服务已断开|未执行的原因/, "the reason the provider gave is not stored, so it is not shown");
    assert.doesNotMatch(turnedAway, /<span class="is-unavailable">失败<\/span>/);
    enabled = true;
    const reconnected = await read(selected);
    assert.ok(!reconnected.includes(unavailableWords));
    assert.doesNotMatch(reconnected, /capability-unavailable/);
    stop();
    assert.match(await read(selected), /能力不可用/);
    // The same judgment back with subject kinds the use does not cover: the saved place says why in the shared words, never the internal code.
    const narrowed: ActionDefinition = { ...definition, action: { ...definition.action, subject_kinds: ["feed_item"] } };
    const stopNarrowed = host.actionRegistry().registerProvider({ provider: { provider_id: "24f0bbe3-43dd-4308-9a25-cd1040e01b82", title: "测试服务", kind: "plugin" },
      definitions: [narrowed], handlers: [{ ...narrowed, handle: () => { calls++; return { status: "ok", suggested_behavior_ids: [] }; } }] });
    try {
      const words = (JSON.parse(await readFile(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8")) as { messages: Record<string, string> }).messages["common.judgment-mismatch.subject_kinds"]!;
      const mismatched = await read(`${selected}&project=${project.project_id}`);
      assert.doesNotMatch(mismatched, /judgment mismatch/);
      assert.match(mismatched, new RegExp(`收件箱下一步建议(</a>)?</strong><span>[^<]*(<[^>]*>[^<]*)*? · ${words}</span>`), "the saved use reads the shared words");
    } finally { stopNarrowed(); }
    const globalHistory = await read("/settings/history");
    assert.match(globalHistory, /global-record/);
    assert.doesNotMatch(globalHistory, /selected-record|other-record/);
    const projectHistory = await read(`/settings/history?project=${project.project_id}`);
    assert.match(projectHistory, /selected-record/);
    assert.doesNotMatch(projectHistory, /global-record|other-record/);
    assert.match(await read("/settings/connections"), /<h1 id="settings-title">外部连接<\/h1>/);
    const connectionsPage = await read(`/settings/connections?project=${project.project_id}`);
    assert.doesNotMatch(connectionsPage, /data-judgment-settings/, "what judges is picked with the other models");
    assert.doesNotMatch(connectionsPage, /TypeSafe 账号|data-functions-settings/);
    for (const address of ["functions?", "connections?connector=model-api&", "connectors?connector=model-api&"]) {
      const response = await fetch(`${base}/settings/${address}project=${project.project_id}`, { redirect: "manual" });
      assert.equal(response.headers.get("location"), `/settings/models?project=${project.project_id}`);
    }
    // 外部 AI 工具 holds what each client may use of Molis Work (the former 对外接入) as its second part.
    const runtimes = await read("/settings/runtimes");
    assert.match(runtimes, /<h1 id="settings-title">外部 AI 工具<\/h1>/);
    assert.match(runtimes, /data-mcp-settings[\s\S]*data-mcp-access/);
    assert.match(await read(`/settings/runtimes?project=${project.project_id}`), /<form class="mcp-access-scope" method="get" action="\/settings\/runtimes">/);
    assert.equal((await fetch(`${base}/settings/connectors?project=${project.project_id}`, { redirect: "manual" })).headers.get("location"), `/settings/connections?project=${project.project_id}`);
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});

test("capabilities library renders localized action title_text, description_text and provider title_text with search and fallback", async () => {
  // Real Host HTTP projection resolves ActionMetadata.title_text, description_text, and provider.title_text and falls back cleanly when omitted.
  const home = await mkdtemp(join(tmpdir(), "capability-i18n-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: {} });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: "capabilities-i18n-test-control-token-0123456789" });
  const localizedDef: ActionDefinition = {
    capability_id: "sample.localized.read",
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
      provider_id: "sdk.artifacts.test-todo",
      title: `${todoManifest.name} · 成果`,
      title_text: { owner: "workbench", key: "workbench.provider.artifacts-plugin-sdk" },
      title_args: { plugin: { owner: todoManifest.plugin_uuid, key: "todo.directory.name", fallback: todoManifest.name } },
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

    const readLocale = async (path: string) =>
      (JSON.parse(await readFile(new URL(path, import.meta.url), "utf8")) as { messages: Record<string, string> }).messages;
    const wordsFor = (locale: string) => readLocale(`../apps/workbench/resources/locales/${locale}.json`);
    const pageFor = async (action: string, locale: string) =>
      (await fetch(`${base}/settings/library?action=${action}&version=1`, { headers: { cookie: `molis_work_locale=${locale}` } })).text();
    const zh = await wordsFor("zh");
    const providerKey = "workbench.provider.artifacts-plugin-sdk";
    const nameKey = "todo.directory.name";
    const pluginWords = (locale: string) => readLocale(`../plugins/native/todo/locales/${locale}.json`);
    const zhProvider = zh[providerKey]!.replace("{plugin}", (await pluginWords("zh"))[nameKey]!);

    for (const locale of ["zh", "en", "ja"]) {
      const words = await wordsFor(locale);
      for (const [action, keys] of [
        ["agent-definitions.kit.report", ["workbench.kit-report.agent-definitions.title", "workbench.provider.agent-definitions", "common.kit-report.description"]],
        ["kit.catalog.list", ["workbench.kit-catalog.list.title", "workbench.provider.kit"]],
      ] as const) {
        const html = await pageFor(action, locale);
        for (const key of keys) {
          assert.ok(html.includes(words[key]!), `${action} renders ${locale} ${key}`);
          if (words[key] !== zh[key]) assert.ok(!html.includes(zh[key]!), `${key} leaked Chinese into ${locale}`);
        }
      }
      const sdk = await pageFor("sample.plugin-sdk.read", locale);
      const expected = words[providerKey]!.replace("{plugin}", (await pluginWords(locale))[nameKey]!);
      assert.ok(sdk.includes(expected), `provider renders the plugin's own ${locale} name`);
      if (expected !== zhProvider) assert.ok(!sdk.includes(zhProvider), `provider leaked Chinese into ${locale}`);
    }
  } finally {
    stopPluginSdk();
    stopLocalized();
    stopFallback();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});
