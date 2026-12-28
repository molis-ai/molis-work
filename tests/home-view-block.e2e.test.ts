import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { molisWorkHostProjectReference, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import type { HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { packPluginProject } from "@molis-ai/molis-work-plugin-cli";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

// What a plugin draws itself on the person's home (`ui.views[].slot: "home"`, decision 132). The sample is installed from its package as
// anybody's plugin is: nothing in the workbench knows it.

test("an installed plugin's own block is offered, put on the home, drawn in its own frame at the height it asked for, and keeps running while the page is arranged", { timeout: 180_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] }); if (!b) return;
  const work = await mkdtemp(join(tmpdir(), "molis-home-view-")); t.after(() => rm(work, { recursive: true, force: true }));
  const bundle = await packPluginProject(fileURLToPath(new URL("../examples/plugin-sample", import.meta.url)), join(work, "sample.bundle.json"));
  const project = b.projectId!, reference = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project }), client = b.localHost!.actionClient(reference), caller = person(project), id = bundle.payload.manifest.plugin_uuid;
  const { preview_id } = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id, consent: true });
  for (let made = 0; made < 2; made++) await client.invoke({ ...caller, permissions: [...caller.permissions, "storage:private"] }, { capability_id: "com.example.notes.notes.create", provider_id: id }, {});

  // An empty home has nothing to arrange yet.
  await typedActionClient(client).invoke(await b.localHost!.localPersonContext(reference), todoActions.create, { title: "问露台能借到几点" });
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await b.waitFor(`document.querySelector('[data-home-row]') && !document.querySelector('[data-home-control="adjust"]').hidden`, 25_000);
  await b.click('[data-home-control="adjust"]');
  const tile = `[data-home-control="add:view:${id}:glance"]`;
  await b.waitFor(`document.querySelector('${tile}')`, 20_000);
  await b.click(tile);
  const frame = "[data-home-cell] iframe.home-view";
  await b.waitFor(`document.querySelector('${frame}')`);
  const drawn = `(() => { const outer = document.querySelector('${frame}'); return outer?.contentDocument?.querySelector("iframe") && !outer.contentDocument.querySelector("[aria-busy=true]") ? outer.getBoundingClientRect().height : 0; })()`;
  await b.waitFor(drawn, 30_000);
  assert.equal(await b.evaluate(drawn), 140, "as tall as its Manifest says");
  assert.equal(await b.evaluate(`document.querySelector('${frame}').title`), "便笺一瞥", "by its own words in the page's language");
  await b.evaluate(`document.querySelector('${frame}').contentWindow.stays = true`);
  await b.click('[data-home-control="layout:done"]');
  const { layout } = await b.evaluate(`molisWorkRequest("/projects/${project}/api/host/surface-home", { method: "POST", body: { layout: { change: "read" } } })`) as HomeLayoutState;
  const { kind, width } = layout!.blocks.at(-1)!;
  assert.deepEqual([kind, width], ["view", 3]);
  assert.equal(await b.evaluate(`document.querySelector('${frame}').contentWindow.stays === true`), true, "arranging the page does not load it again");
  // A press inside the block opens the plugin's own item in the workbench. It goes to where the block was last drawn, so the scroll is drawn first.
  const at = await b.evaluate(`(async () => { const block = document.querySelector('${frame}'); block.scrollIntoView({ block: "center" }); for (let left = 5; left; left--) await new Promise(requestAnimationFrame); const { left, bottom } = block.getBoundingClientRect(); return { x: left + 30, y: bottom - 24 }; })()`) as { x: number; y: number };
  for (const type of ["mousePressed", "mouseReleased"]) await b.command("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }, b.sessionId);
  await b.waitFor(`[...document.querySelectorAll('[role="tab"]')].some(tab => tab.textContent.includes("Sample note 1"))`, 15_000);
});
