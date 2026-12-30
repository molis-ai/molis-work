import assert from "node:assert/strict";
import test from "node:test";
import { pluginStudioCatalog } from "../apps/local-host/dist/plugin-studio/catalog.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";

// 114-2: what the Studio's list says of the rest of the workbench is read from the real directory, as the person: whether something can be
// used now by what they may do, and where an installed plugin can be used by what its actions declare. No assistant is asked for either.

test("114-2 the Studio looks things up as the person: what they may use is there, and where a plugin can be used comes from what it declares", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), todo = builtinPluginUuid("todo"), project = await home.createProject("查能力", [todo, builtinPluginUuid("pages")]);
  const catalog = pluginStudioCatalog({ home: home.home, host: home.host, permissions: () => home.host.permissions?.service,
    personalSpace: async () => project.reference, person: (space, signal) => home.host.localPersonContext(space, signal) });
  const actions = await catalog.actions({ locale: "zh" }), create = actions.find(({ capability_id }) => capability_id === "todo.items.create");
  assert.deepEqual([create?.available, create?.settings], [true, undefined], "an action that asks for a permission of its owner's is not said to be missing");
  assert.ok(actions.every(({ available, settings }) => !available || settings === undefined), "a way back is given only for what cannot be used");

  const offers = await catalog.offers(todo, { locale: "zh" }), at = new Map(offers.map(one => [one.at, one.names]));
  for (const place of ["assistant", "file", "words", "search", "workflow"] as const) assert.ok(at.has(place), `Todo declares something for: ${place}`);
  assert.equal(at.get("assistant")![0], "新建待办", "what it makes comes first, by the name the person sees");
  assert.ok(!at.get("assistant")!.includes("撤销待办修改"), "taking something back is no use of its own");
  assert.deepEqual(await catalog.offers(crypto.randomUUID(), { locale: "zh" }), [], "nothing is said of a plugin that is not here");
});
