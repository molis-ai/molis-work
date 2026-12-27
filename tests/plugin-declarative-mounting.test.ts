import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { HOST_FRAMED_SURFACES } from "@molis-ai/molis-work-app-workbench";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import type {
  PluginContribution,
  PluginDefinition,
  PluginManifest,
  PluginRouteResponse,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  PLUGIN_ROUTE_PREFIX,
  PluginRouteRouter,
  PluginRuntime,
  PluginSupervisor,
  type PluginHostLifecycle,
} from "@molis-ai/molis-work-plugin-runtime";
import { UiViewRegistry } from "@molis-ai/molis-work-ui-host";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

installHostUiText();

const GOALS = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";

function view(pluginId: string, viewId: string): UiPageContribution {
  return {
    descriptor: {
      contribution_id: `${pluginId}.${viewId}`,
      kind: "primary-page",
      label: viewId,
      slots: [],
    },
  };
}

function manifestFor(input: {
  id: string;
  name: string;
  views: Array<{ view_id: string; slot: "navigator" | "stage" | "settings" | "island"; title: string; icon?: string; order?: number }>;
  routes?: Array<{ route_id: string; method: "GET" | "POST"; path: string; permission?: string }>;
  permissions?: string[];
}): PluginManifest {
  return {
    plugin_uuid: input.id,
    name: input.name,
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: (input.permissions ?? []).map((permission) => ({
      permission,
      reason: "测试权限",
    })),
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: {
      contributions: input.views.map((item) => `${input.id}.${item.view_id}`),
      views: input.views,
    },
    ...(input.routes ? { routes: input.routes } : {}),
  };
}

function definitionFor(
  manifest: PluginManifest,
  handlers: Record<string, () => PluginRouteResponse> = {},
): PluginDefinition {
  return {
    manifest,
    async start() {
      const contribution: PluginContribution = {
        views: (manifest.ui.views ?? []).map((item) => view(manifest.plugin_uuid, item.view_id)),
        ...(manifest.routes
          ? {
            routes: manifest.routes.map((route) => ({
              route_id: route.route_id,
              handle: () => handlers[route.route_id]?.() ?? { status: 200, body: { ok: route.route_id } },
            })),
          }
          : {}),
      };
      return contribution;
    },
    async stop() {},
  };
}

const goalsManifest = manifestFor({
  id: GOALS,
  name: "Goals",
  views: [
    { view_id: "tree", slot: "navigator", title: "Goals", icon: "target", order: 10 },
    { view_id: "board", slot: "stage", title: "Goal board" },
  ],
});

const codingManifest = manifestFor({
  id: CODING,
  name: "Coding",
  permissions: ["agent:run"],
  views: [
    { view_id: "directory", slot: "navigator", title: "Coding", icon: "terminal", order: 20 },
    { view_id: "session", slot: "stage", title: "Coding" },
    { view_id: "prefs", slot: "settings", title: "Coding 设置" },
  ],
  routes: [
    { route_id: "coding.sessions", method: "GET", path: "/sessions" },
    { route_id: "coding.submit", method: "POST", path: "/sessions/:session_id/submit", permission: "agent:run" },
  ],
});

/** The registry reads a directory entry: the plugin's identity under the platform's `plugin_id`, beside its Manifest's views. */
const registryEntry = (manifest: PluginManifest) => ({ ...manifest, plugin_id: manifest.plugin_uuid });

test("the shell's regions are derived from Manifests, in declared order", () => {
  const registry = new UiViewRegistry([
    { manifest: registryEntry(codingManifest), enabled: true },
    { manifest: registryEntry(goalsManifest), enabled: true },
  ]);

  assert.deepEqual(
    registry.slot("navigator").map((entry) => [entry.plugin_id, entry.title, entry.icon]),
    [[GOALS, "Goals", "target"], [CODING, "Coding", "terminal"]],
  );
  assert.deepEqual(
    registry.slot("stage").map((entry) => entry.contribution_id),
    // The two stage views declare the same order, so their titles break the tie ("Coding" before "Goal board"), never the plugins' UUIDs.
    [`${CODING}.session`, `${GOALS}.board`],
  );
  assert.deepEqual(registry.slot("settings").map((entry) => entry.plugin_id), [CODING]);
});

test("a disabled Plugin contributes nothing to the shell", () => {
  const registry = new UiViewRegistry([
    { manifest: registryEntry(goalsManifest), enabled: true },
    { manifest: registryEntry(codingManifest), enabled: false },
  ]);
  assert.deepEqual(registry.slot("navigator").map((entry) => entry.plugin_id), [GOALS]);
  assert.deepEqual(registry.slot("settings"), []);
  assert.equal(registry.view(CODING, "session"), null);
});

test("declared routes are mounted under the Host prefix and undeclared paths fall through", async () => {
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition: definitionFor(codingManifest) }]);
  const router = new PluginRouteRouter(supervisor, [codingManifest]);

  const listed = await router.dispatch({
    method: "GET",
    pathname: `${PLUGIN_ROUTE_PREFIX}/${CODING}/sessions`,
    actor_id: "actor",
  });
  assert.deepEqual(listed, { status: 200, body: { ok: "coding.sessions" } });

  const submitted = await router.dispatch({
    method: "POST",
    pathname: `${PLUGIN_ROUTE_PREFIX}/${CODING}/sessions/abc/submit`,
    actor_id: "actor",
    holds: permission => permission === "agent:run",
    body: { task: "修一个 bug" },
  });
  assert.equal(submitted?.status, 200);

  assert.equal(
    await router.dispatch({
      method: "GET",
      pathname: `${PLUGIN_ROUTE_PREFIX}/${CODING}/not-declared`,
      actor_id: "actor",
    }),
    null,
    "未声明的路径应交还给宿主，而不是被插件吞掉",
  );
  assert.equal(
    await router.dispatch({ method: "GET", pathname: "/api/shelf", actor_id: "actor" }),
    null,
  );
});

function routeRefusal(response: Awaited<ReturnType<PluginRouteRouter["dispatch"]>>) {
  assert.ok(response);
  const { body, ...rest } = response;
  const { error, ...refusal } = body as Record<string, unknown>;
  assert.ok(typeof error === "string" && error.length > 0);
  return { ...rest, body: refusal };
}

test("a route refuses a caller without the permission it declared", async () => {
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition: definitionFor(codingManifest) }]);
  const router = new PluginRouteRouter(supervisor, [codingManifest]);

  const response = await router.dispatch({
    method: "POST",
    pathname: `${PLUGIN_ROUTE_PREFIX}/${CODING}/sessions/abc/submit`,
    actor_id: "actor",
    holds: () => false,
  });
  // W3-02-C: the router answers with the platform's codes and the sentences the action layer already uses for the same facts.
  assert.deepEqual(routeRefusal(response), { status: 403, body: { code: "actions.forbidden", text_key: "workbench.plugin-runtime.error.permission-required" } });
});

test("a route on a Plugin that cannot start reports unavailable rather than crashing", async () => {
  const failing: PluginDefinition = {
    ...definitionFor(codingManifest),
    async start() {
      throw new Error("Coding 启动失败");
    },
  };
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition: failing }]);
  const router = new PluginRouteRouter(supervisor, [codingManifest]);

  const response = await router.dispatch({
    method: "GET",
    pathname: `${PLUGIN_ROUTE_PREFIX}/${CODING}/sessions`,
    actor_id: "actor",
  });
  assert.deepEqual(routeRefusal(response), { status: 503, body: { code: "actions.plugin_unavailable", text_key: "common.error.plugin-unavailable" } });
});

test("a route on a Plugin that is not enabled answers 403 actions.plugin_disabled, and a declared route with no handler is the Plugin's fault (500)", async () => {
  // The router asks its lifecycle only for the enablement epoch and the running instance.
  const router = (lifecycle: Pick<PluginHostLifecycle, "generation"> & Partial<Pick<PluginHostLifecycle, "ensureStarted">>) =>
    new PluginRouteRouter({ ensureStarted: async () => undefined, ...lifecycle } as PluginHostLifecycle, [codingManifest]);
  const input = { method: "GET", pathname: `${PLUGIN_ROUTE_PREFIX}/${CODING}/sessions`, actor_id: "actor" };
  assert.deepEqual(routeRefusal(await router({ generation: () => undefined }).dispatch(input)),
    { status: 403, body: { code: "actions.plugin_disabled", text_key: "common.error.plugin-disabled" } });
  const unbound = { install_id: "install", active: () => true, contribution: { routes: [] },
    watch: () => assert.fail("an unbound route must not start watching the instance") };
  assert.deepEqual(routeRefusal(await router({ generation: () => 1, ensureStarted: async () => unbound }).dispatch(input)),
    { status: 500, body: { code: "actions.execution_failed", text_key: "common.error.internal" } });
});

test("route parameters reach the handler as declared", async () => {
  let seen: Record<string, string> | null = null;
  const definition: PluginDefinition = {
    manifest: codingManifest,
    async start() {
      return {
        views: (codingManifest.ui.views ?? []).map((item) => view(CODING, item.view_id)),
        routes: (codingManifest.routes ?? []).map((route) => ({
          route_id: route.route_id,
          handle: (request) => {
            seen = { ...request.params };
            return { status: 200, body: { params: request.params } };
          },
        })),
      } satisfies PluginContribution;
    },
    async stop() {},
  };
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition }]);
  const router = new PluginRouteRouter(supervisor, [codingManifest]);

  await router.dispatch({
    method: "POST",
    pathname: `${PLUGIN_ROUTE_PREFIX}/${CODING}/sessions/session-42/submit`,
    actor_id: "actor",
    holds: permission => permission === "agent:run",
  });
  assert.deepEqual(seen, { session_id: "session-42" });
});

test("the bundled catalog reproduces the shell's navigation exactly", async () => {
  const { railEntries, islandEntries, settingsEntries } = await import("@molis-ai/molis-work-app-workbench/testing");
  const { BUILTIN_PLUGIN_IDS } = await import("@molis-ai/molis-work-app-local-host");
  const { BUILTIN_PLUGIN_REGISTRY, PREINSTALLED_LIST } = await import("@molis-ai/molis-work-app-local-host/testing");

  const everything = ["jelly", "goals", "todo", "inbox", "feed", "lingguang", "pages", "form", "dataset", "ppt"].map(builtinPluginUuid);
  assert.deepEqual(
    railEntries(everything, pagePluginDirectory()).map((entry) => [entry.surface, entry.label, entry.glyph]),
    [
      [builtinPluginUuid("goals"), "目标", "target"],
      [builtinPluginUuid("todo"), "待办", "list"],
      [builtinPluginUuid("inbox"), "收件箱", "inbox"],
      [builtinPluginUuid("jelly"), "Jelly", "calendar"],
      [builtinPluginUuid("feed"), "订阅", "rss"],
      [builtinPluginUuid("pages"), "文档", "note"],
      [builtinPluginUuid("form"), "问卷", "clipboard"],
      [builtinPluginUuid("dataset"), "数据表", "database"],
      [builtinPluginUuid("ppt"), "演示稿", "presentation"], // its own glyph; "image" belongs to 图片 (spec → 第三轮 · 图标)
      ["artifacts", "成果", "package"],
      ["sessions", "外部 AI 会话", "history"],
      ["memory", "记忆", "note"],
    ],
    "侧栏轨只挂 Manifest 声明了 navigator 的插件；灵光在岛上，Shelf 是侧栏的格",
  );
  assert.deepEqual(
    islandEntries(everything, pagePluginDirectory()).map((entry) => [entry.surface, entry.label, entry.glyph]),
    [[builtinPluginUuid("lingguang"), "灵光", "idea"]],
    "岛槽从 Manifest 推导，不手写 id 特例",
  );

  assert.deepEqual(
    railEntries(["goals", "pages"].map(builtinPluginUuid), pagePluginDirectory()).map((entry) => entry.surface),
    [builtinPluginUuid("goals"), builtinPluginUuid("pages"), "artifacts", "sessions", "memory"],
    "平台成果、外部会话和记忆的入口始终存在，插件保持已启用集合和声明顺序",
  );
  assert.deepEqual(railEntries([], pagePluginDirectory()).map(entry => [entry.id, entry.platform]), [["artifacts", true], ["sessions", true], ["memory", true]]);

  assert.deepEqual(
    settingsEntries(everything, pagePluginDirectory()).map((entry) => entry.plugin_id),
    [SHELF_PLUGIN_ID],
    "设置目录同样由 Manifest 决定（Goals 的规划设置页第 41 批随方法库删了）",
  );

  // A plugin can be enabled without offering anything a person can open.
  const pages = PREINSTALLED_LIST.filter(entry => entry.manifest.ui.views?.length).map(entry => entry.manifest.plugin_uuid);
  assert.ok(BUILTIN_PLUGIN_IDS.some(id => !pages.includes(id)));
  assert.deepEqual(railEntries(BUILTIN_PLUGIN_IDS, pagePluginDirectory()), railEntries(pages, pagePluginDirectory()));
  assert.deepEqual(islandEntries(BUILTIN_PLUGIN_IDS, pagePluginDirectory()), islandEntries(pages, pagePluginDirectory()));
  assert.deepEqual(settingsEntries(BUILTIN_PLUGIN_IDS, pagePluginDirectory()), settingsEntries(pages, pagePluginDirectory()));
  assert.deepEqual(
    railEntries([builtinPluginUuid("coding")], pagePluginDirectory()).map((entry) => [entry.surface, entry.label, entry.glyph]),
    [[builtinPluginUuid("coding"), "Coding", "code"], ["artifacts", "成果", "package"], ["sessions", "外部 AI 会话", "history"], ["memory", "记忆", "note"]],
    "新插件的导航同样只由它自己的 Manifest 推导",
  );
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has(SHELF_PLUGIN_ID), false, "平台部件不是项目可启用项");
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has("functions"), false, "已退役的入口不是项目可启用项");
  // Batch 107: the partition-library plugins are project plugins a project adds.
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has(builtinPluginUuid("pages")), true, "分区资料库插件是项目可启用项");
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has(builtinPluginUuid("form")), true, "分区资料库插件是项目可启用项");
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has(builtinPluginUuid("dataset")), true, "分区资料库插件是项目可启用项");
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has(builtinPluginUuid("ppt")), true, "分区资料库插件是项目可启用项");
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has(builtinPluginUuid("lingguang")), true, "分区资料库插件是项目可启用项");
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has(builtinPluginUuid("workflows")), true, "分区资料库插件是项目可启用项");
  // Batch 108: Todo, Cognia, Issues, Images and Jelly too.
  for (const id of ["todo", "cognia", "issues", "images", "jelly"]) assert.equal(BUILTIN_PLUGIN_REGISTRY.has(builtinPluginUuid(id)), true, `${id}：分区资料库插件是项目可启用项`);
  assert.deepEqual(BUILTIN_PLUGIN_REGISTRY.companions(builtinPluginUuid("feed")), [builtinPluginUuid("inbox")]);
});

test("Shelf is a platform part, not a project plugin: no project lists it and nobody adds it", async () => {
  const { pluginMarketCards } = await import("@molis-ai/molis-work-app-workbench/testing");
  const { BUILTIN_PLUGIN_IDS } = await import("@molis-ai/molis-work-app-local-host");
  assert.equal(BUILTIN_PLUGIN_IDS.includes(SHELF_PLUGIN_ID), false);
  assert.equal(pluginMarketCards(pagePluginDirectory()).some((card) => card.id === SHELF_PLUGIN_ID), false, "nobody adds a platform part");
});

test("OPEN-PLACE-01 a plugin opens where its declarations put it: the work area if it has a stage, else its side tab", async () => {
  const { sideOpenedPlugins } = await import("@molis-ai/molis-work-app-workbench/testing");
  const entry = (id: string, slots: string[], views: Array<{ view_id: string; slot: string }>) => ({
    manifest: { plugin_uuid: testPluginUuid(id), ui: { views } },
    workbench: { contributions: [{ descriptor: { surfaces: slots.map((target_slot_id) => ({ target_slot_id })) } }] },
  });
  // A side view and nothing else (not Shelf): its side tab. A stage and a side view: the stage, as before.
  assert.deepEqual(sideOpenedPlugins([
    entry("notes-sidecar", ["workbench.side"], [{ view_id: "pad", slot: "side" }]),
    entry("both", ["workbench.main", "workbench.side"], [{ view_id: "main", slot: "navigator" }, { view_id: "side", slot: "side" }]),
    entry("nowhere", [], []),
  ]), { [testPluginUuid("notes-sidecar")]: `plugin:${testPluginUuid("notes-sidecar")}/pad` });
  // The shipped plugins: Shelf is the only one with nothing but a side view.
  assert.deepEqual(sideOpenedPlugins([...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES]), { [SHELF_PLUGIN_ID]: `plugin:${SHELF_PLUGIN_ID}/side` });
});

test("OPEN-PLACE-01 RISK-04 a plugin installed at run time is placed by its Manifest as a built-in is: the page reads the places from the runtime directory", async () => {
  const { sanitizePluginDirectory } = await import("@molis-ai/molis-work-app-workbench");
  const { CLIENT_SCRIPT, clientPluginDirectory, sideOpenedItemPlugins, sideOpenedPlugins, sidePlaces } = await import("@molis-ai/molis-work-app-workbench/testing");
  const entry = (id: string, views: Array<{ view_id: string; slot: "side" | "stage" | "navigator"; opens_items?: boolean }>) => ({ plugin_id: testPluginUuid(`io.example.${id}`), name: id,
    ui: { views: views.map(view => ({ ...view, title: id })) } });
  const installed = sanitizePluginDirectory([
    entry("sidecar", [{ view_id: "pad", slot: "side" }]),
    entry("tracker", [{ view_id: "board", slot: "stage" }, { view_id: "one", slot: "side", opens_items: true }]),
    entry("plain", [{ view_id: "board", slot: "stage" }, { view_id: "aside", slot: "side" }]),
    entry("listed", [{ view_id: "directory", slot: "navigator" }, { view_id: "aside", slot: "side" }]),
  ]);
  const [sidecar, tracker, plain, listed] = installed.map(entry => entry.plugin_id);
  assert.equal(listed, testPluginUuid("io.example.listed"));
  const places = sidePlaces([...pagePluginDirectory(), ...installed]);
  // Only a side view: opening the plugin lands in it. A stage too: the work area, and an item first in the `opens_items` view.
  assert.equal(places.side[sidecar!], `plugin:${sidecar}/pad`);
  assert.equal([tracker, plain, listed].some(id => Object.hasOwn(places.side, id!)), false, "a stage or a navigator view is a work-area place");
  assert.equal(places.items[tracker!], `plugin:${tracker}/one`);
  assert.equal(Object.hasOwn(places.items, plain!), false);
  // The built-ins are placed as before.
  assert.deepEqual(sidePlaces(pagePluginDirectory()), { side: sideOpenedPlugins([...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES]), items: sideOpenedItemPlugins([...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES]) });
  // The page's directory data carries them; the tab workspace keeps no map of its own, so a plugin added in place is placed too.
  const client = clientPluginDirectory(installed, [], places);
  assert.deepEqual(client.filter(row => row.side || row.side_item).map(({ id, side, side_item }) => ({ id, side, side_item })),
    [{ id: sidecar, side: `plugin:${sidecar}/pad`, side_item: undefined }, { id: tracker, side: undefined, side_item: `plugin:${tracker}/one` }]);
  assert.doesNotMatch(CLIENT_SCRIPT, new RegExp(`plugin:${SHELF_PLUGIN_ID.replace(".", "\\.")}/side|plugin:${builtinPluginUuid("risk")}/record`, "u"), "no built-in side tab is written into the script");
  const opens: unknown[] = [];
  const { sideOpeners } = browserModule("shell/tab-workspace", { TextEncoder, TextDecoder });
  const actions = sideOpeners((id: string) => client.find(entry => entry.id === id),
    () => ({ open: (key: string, target: unknown) => opens.push([key, target]) }));
  assert.equal(actions.openInSide(sidecar), true);
  assert.equal(actions.openInSide(plain), false);
  assert.equal(actions.openItemInSide(tracker, "r", "Record"), true);
  assert.equal(actions.openItemInSide(tracker, "r", "Record", tracker), false);
  assert.deepEqual(structuredClone(opens), [[`plugin:${sidecar}/pad`, null], [`plugin:${tracker}/one`, { item: "r", title: "Record" }]]);
});

test("RAC-84 PG-060 a plugin's tab opens one object when a Manifest view of it accepts objects, and is named by its views", async () => {
  const { pluginTabTitles } = await import("@molis-ai/molis-work-app-workbench");
  const { clientPluginDirectory } = await import("@molis-ai/molis-work-app-workbench/testing");
  // What the page's scripts read is the directory's `accepts_objects` per plugin; the same projection serves a plugin installed at run time.
  const objectTabs = (directory: Parameters<typeof clientPluginDirectory>[0]) => clientPluginDirectory(directory).filter(entry => entry.accepts_objects).map(entry => entry.id);
  const entry = (id: string, views: Array<{ accepts_objects?: boolean }>) => ({ plugin_id: id, name: id,
    ui: { views: views.map((view, at) => ({ view_id: `v${at}`, slot: "stage" as const, title: id, ...view })) } });
  assert.deepEqual(objectTabs([entry("notes", [{}, { accepts_objects: true }]), entry("plain", [{}]), entry("bare", [])]), ["artifacts", "sessions", "notes"]);
  // The shipped plugins: search, placement and side files open these as an object's tab (Artifacts and Sessions are the platform's own).
  // Git and Diff take no object by id (no `molis-work:select-item`, no row to click), so they declare none.
  assert.deepEqual(new Set(objectTabs(pagePluginDirectory())), new Set(["artifacts", "sessions", ...["goals", "inbox", "feed", "pages", "lingguang", "workflows", "coding", "risk", "work-brief", "todo", "issues", "form", "dataset", "ppt", "images", "jelly", "cognia"].map(builtinPluginUuid)]));
  // UXP-17: exercise the declarations the frame receives, not a second list of plugins.
  // A direct open-record route (for instance a brief) needs no clickable directory row.
  const { pluginFrameDeclarations } = await import("../apps/workbench/dist/client-directory.js");
  const pages = pagePluginDirectory();
  const entries = clientPluginDirectory(pages);
  for (const page of pages) {
    const entry = entries.find(candidate => candidate.id === page.plugin_id);
    assert.ok(entry, page.plugin_id);
    if (!entry.accepts_objects) continue;
    const { recordRow, searchRow } = pluginFrameDeclarations(entry);
    const manifest = PAGE_REGISTRATIONS.find(p => p.manifest.plugin_uuid === page.plugin_id)?.manifest.ui;
    for (const [declared, delivered] of [[manifest?.record_row, recordRow], [manifest?.search_row, searchRow]] as const) {
      if (declared) assert.deepEqual(delivered, { selector: declared.selector, idDataset: declared.id_dataset }, page.name);
    }
    const row = recordRow ?? searchRow;
    if (row) {
      assert.ok(row.selector && row.idDataset, entry.id);
    } else {
      assert.ok(page.ui.views.some(view => view.accepts_objects && view.record_kinds?.some(kind =>
        entry.record_views?.[kind] === view.view_id)), `${page.name} must locate a row or accept the record directly`);
    }
  }
  // The workbench writes no plugin's tab title: each is its navigator or island view's, in the page's language.
  const zh = runWithLocale("zh", () => pluginTabTitles(pagePluginDirectory())), en = runWithLocale("en", () => pluginTabTitles(pagePluginDirectory()));
  assert.deepEqual([zh[builtinPluginUuid("feed")], zh[builtinPluginUuid("lingguang")], zh[builtinPluginUuid("ppt")], zh[builtinPluginUuid("workflows")]], ["订阅", "灵光", "演示稿", "工作流"]);
  assert.deepEqual([en[builtinPluginUuid("lingguang")], en[builtinPluginUuid("workflows")]], ["Lingguang", "Workflows"]);
});

test("PG-060 RAC-606 the side panel's 打开 opens an object-tab plugin's item as its own tab, a plugin without object tabs at its record", async () => {
  const { CLIENT_SCRIPT, clientPluginDirectory } = await import("@molis-ai/molis-work-app-workbench/testing");
  // The side panel's file tab decides exactly as search does (specs/archive/side-panel P3): the initialization program reads the
  // object-tab list once from the page's plugin directory, so all three look at one list: Artifacts and every plugin declaring
  // accepts_objects. The script keeps no list by plugin.
  const { objectTabs: readObjectTabs, fileOpener } = browserModule("shell/initialization", { TextEncoder, TextDecoder });
  const directory = clientPluginDirectory(pagePluginDirectory());
  let reads = 0;
  const objectTabs = readObjectTabs({ querySelector(selector: string) {
    assert.equal(selector, "script[data-plugin-directory]");
    reads++;
    return { textContent: JSON.stringify(directory) };
  } });
  assert.equal(reads, 1);
  assert.deepEqual([...objectTabs], ["materials", ...directory.filter(entry => entry.accepts_objects).map(entry => entry.id)]);
  assert.doesNotMatch(CLIENT_SCRIPT, /\["artifacts",\s*"(?:goals|inbox|feed|pages|files)"/u, "no plugin's tab is written into the script as a list");
  // The platform's external Sessions page opens a session as its own tab (91B-1); SC-4 retired a different, older Sessions plugin.
  assert.equal(objectTabs.includes("sessions"), true, "the external Sessions page takes its sessions as objects");
  // Pages declares `accepts_objects`: its document opens as its own tab. (A project folder's file, which Files opened this way until
  // batch 06 retired it, opens in the side panel's own reader.) Git takes no object by id, so its records open at its page.
  assert.ok(objectTabs.includes(builtinPluginUuid("pages")));
  assert.ok(!objectTabs.includes(builtinPluginUuid("git")));
  // `openItem` for the object's tab, `openPluginRecord` for a record-only plugin; no tab workspace yet: optional chaining
  // keeps it a no-op instead of throwing.
  const calls: string[][] = [];
  const tabs = { openItem: (...args: string[]) => calls.push(["item", ...args]), openPluginRecord: (...args: string[]) => calls.push(["record", ...args]) };
  const open = fileOpener(objectTabs, () => tabs);
  open(builtinPluginUuid("pages"), "a", "Title");
  open(builtinPluginUuid("git"), "b", "Change");
  assert.deepEqual(calls, [["item", builtinPluginUuid("pages"), "a", "Title"], ["record", builtinPluginUuid("git"), "b"]]);
  assert.doesNotThrow(() => fileOpener(objectTabs, () => null)(builtinPluginUuid("pages"), "a", "Title"));
});

test("RISK-04 an item open lands in a plugin's opens_items side view; plugins without one, and side-only plugins, keep their place", async () => {
  const { sideOpenedItemPlugins } = await import("@molis-ai/molis-work-app-workbench/testing");
  const entry = (id: string, slots: string[], views: Array<{ view_id: string; slot: string; opens_items?: boolean }>) => ({
    manifest: { plugin_uuid: testPluginUuid(id), ui: { views } },
    workbench: { contributions: [{ descriptor: { surfaces: slots.map((target_slot_id) => ({ target_slot_id })) } }] },
  });
  assert.deepEqual(sideOpenedItemPlugins([
    entry("risk", ["workbench.main", "workbench.side"], [{ view_id: "overview", slot: "stage" }, { view_id: "detail", slot: "side", opens_items: true }]),
    entry("plain", ["workbench.main", "workbench.side"], [{ view_id: "side", slot: "side" }]),
    entry("side-only", ["workbench.side"], [{ view_id: "pad", slot: "side", opens_items: true }]),
  ]), { [testPluginUuid("risk")]: `plugin:${testPluginUuid("risk")}/detail` }, "a side-only plugin already opens everything in its side tab (sideOpenedPlugins)");
  assert.deepEqual(sideOpenedItemPlugins([...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES]), { [builtinPluginUuid("risk")]: `plugin:${builtinPluginUuid("risk")}/record` }, "the shipped Risk plugin opens one risk in its side view first");
});

test("UXP-17 selecting a Feed entry opens the entry even when a search toggle shares its id", async () => {
  const { pluginFrameDeclarations } = await import("@molis-ai/molis-work-app-workbench");
  const { clientPluginDirectory } = await import("@molis-ai/molis-work-app-workbench/testing");
  const feed = clientPluginDirectory(pagePluginDirectory()).find(page => page.id === builtinPluginUuid("feed"));
  assert.ok(feed);
  const { recordRow, searchRow } = pluginFrameDeclarations(feed);
  const clicks: string[] = [];
  const root = Object.assign(new EventTarget(), {
    ownerDocument: new EventTarget(), getAttribute: () => null,
    querySelectorAll(selector: string) {
      if (selector === "[data-feed-entry-id]") return [{ dataset: { feedEntryId: "id" }, click: () => clicks.push("entry") }];
      if (selector === "[data-feed-task-toggle]") return [{ dataset: { feedTaskToggle: "id" }, click: () => clicks.push("toggle") }];
      return [];
    },
  });
  const { pageSelection } = browserModule("plugin-frame/view", {
    MutationObserver: class { observe() {} disconnect() {} }, CustomEvent, queueMicrotask, setTimeout, clearTimeout,
  });
  const select = pageSelection(root, { alive: true, own() {}, listen() {}, signal: new AbortController().signal }, searchRow);
  assert.equal(await select({ itemId: "id" }, undefined, recordRow), true);
  assert.deepEqual(clicks, ["entry"]);
});

test("BLIND-27 component board and nested specimens are served only in development", async t => {
  const { serveHomeRuntime } = await import("./fixtures/home-runtime.js");
  const previous = process.env.MOLIS_WORK_DEVELOPER_MODE;
  t.after(() => {
    if (previous === undefined) delete process.env.MOLIS_WORK_DEVELOPER_MODE;
    else process.env.MOLIS_WORK_DEVELOPER_MODE = previous;
  });
  delete process.env.MOLIS_WORK_DEVELOPER_MODE;
  const host = await serveHomeRuntime(t);
  for (const suffix of ["", "/bar", "/conditions", "/assistant", "/work-line"]) {
    const response = await host.request("/__ui/catalog" + suffix);
    assert.equal(response.status, 404, suffix);
    await response.text();
  }
  process.env.MOLIS_WORK_DEVELOPER_MODE = "1";
  const response = await host.request("/__ui/catalog");
  assert.equal(response.status, 200);
  assert.ok((await response.text()).includes("mw-catalog"));
});
