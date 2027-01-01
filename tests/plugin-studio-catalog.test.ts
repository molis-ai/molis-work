import assert from "node:assert/strict";
import test from "node:test";
import { pluginStudioCatalog } from "../apps/local-host/dist/plugin-studio/catalog.js";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";

// 114-2: what the Studio's list says of the rest of the workbench is read from the real directory, as the person: whether something can be
// used now by what they may do, and where an installed plugin can be used by what its actions declare. No assistant is asked for either.

test("114-2 the Studio looks things up as the person: what they may use is there, and where a plugin can be used comes from what it declares", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), todo = builtinPluginUuid("todo"), project = await home.createProject("查能力", [todo, builtinPluginUuid("pages")]);
  const catalog = pluginStudioCatalog({ home: home.home, host: home.host, permissions: () => home.host.permissions?.service,
    personalSpace: async () => project.reference, person: (space, signal) => home.host.localPersonContext(space, signal) });
  const actions = await catalog.actions({ locale: "zh" }), create = actions.find(({ capability_id }) => capability_id === "todo.items.create");
  assert.deepEqual([create?.provider_id, create?.title], [todo, "新建待办"], "what somebody called of it is named by its plugin and its own id");
  assert.deepEqual([create?.available, create?.settings], [true, undefined], "an action that asks for a permission of its owner's is not said to be missing");
  assert.ok(actions.every(({ available, settings }) => !available || settings === undefined), "a way back is given only for what cannot be used");

  const offers = await catalog.offers(todo, { locale: "zh" }), at = new Map(offers.map(one => [one.at, one.names]));
  for (const place of ["assistant", "file", "words", "search", "workflow"] as const) assert.ok(at.has(place), `Todo declares something for: ${place}`);
  assert.equal(at.get("assistant")![0], "新建待办", "what it makes comes first, by the name the person sees");
  assert.ok(!at.get("assistant")!.includes("撤销待办修改"), "taking something back is no use of its own");
  assert.deepEqual(await catalog.offers(crypto.randomUUID(), { locale: "zh" }), [], "nothing is said of a plugin that is not here");
  // One this computer has and this space has not is named all the same, as something that cannot be called here.
  assert.partialDeepStrictEqual(catalog.elsewhere(["schedule.tasks.list", "nobody.offers"], { locale: "zh" }), [{ capability_id: "schedule.tasks.list", provider: "自动", title: "查看定时任务列表", available: false, elsewhere: true }]);
});

test("114-2 what a build is comes from its package: its pages and what it does by the names in its own language files, and where it could be used", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), unused = async () => null, catalog = pluginStudioCatalog({ home: home.home, host: home.host, permissions: () => undefined, personalSpace: unused, person: () => assert.fail("nothing is looked up as the person") });
  const owner = crypto.randomUUID(), action = (id: string, more: object = {}) => ({ capability_id: `units.${id}`, operation: "query", action: { title: `Do ${id}`, title_text: { key: `units.${id}` }, description: `Do ${id}.`, kind: "query", effect: "read", scope: "project",
    audiences: ["user", "agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: {}, ...more } });
  const manifest = parsePluginManifest({ plugin_uuid: owner, name: "Units", entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], permissions: [{ permission: "storage:private", reason: "Keep the usual ones", reason_text: { key: "units.keep" } }], artifacts: { produces: [], consumes: [] },
    actions: [action("list"), { ...action("save", { kind: "operation", effect: "local_write", undo: { capability_id: "units.back", input: { id: "id" } }, output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } }), operation: "command" }, { ...action("back", { kind: "operation", effect: "local_write", input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } }), operation: "command" }, action("check", { audiences: ["plugin"] })],
    ui: { contributions: ["units.page"], locales: { default: "en", available: ["en", "zh"], text_prefix: "units" }, views: [{ view_id: "tool", slot: "stage", contribution_id: "units.page", icon: "wand", title: "Units", title_text: { key: "units.name" } }] } });
  const words: Record<string, Record<string, string>> = { "zh": { "units.name": "单位换算", "units.list": "列出单位", "units.save": "记住常用的", "units.back": "撤销", "units.check": "核对", "units.keep": "记住你常用的" }, en: { "units.name": "Units", "units.list": "List units", "units.save": "Save units", "units.back": "Undo", "units.check": "Check", "units.keep": "Keep the usual ones" } };
  const read = (path: string) => { const locale = /^locales\/(.+)\.json$/u.exec(path)?.[1]; return locale && words[locale] ? JSON.stringify({ format_version: 1, owner, locale, messages: words[locale] }) : null; };
  const made = catalog.made(manifest, read, { locale: "zh" });
  assert.deepEqual([made.pages, made.does], [["单位换算"], ["记住常用的", "列出单位"]], "taking back and answering other plugins is nothing the person would ask it for");
  assert.deepEqual([made.titles["units.save"], made.titles["units.back"]], ["记住常用的", "撤销"], "each action has its name, whoever it is for");
  assert.deepEqual(made.reasons, { "storage:private": "记住你常用的" }, "why it uses something is said to the person, not in the developer's words");
  assert.deepEqual(made.offers, [{ at: "assistant", names: ["记住常用的", "列出单位"] }, { at: "plugin", names: ["核对"] }], "what was made for other plugins is said, not what they could call anyway");
  assert.deepEqual(catalog.made(manifest, read, { locale: "en" }).does, ["Save units", "List units"]);
});
