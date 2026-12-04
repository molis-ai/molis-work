// @requires-platform darwin
import assert from "node:assert/strict";
import test from "node:test";
import { molisWorkHostProjectReference, pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { presentingPackage } from "./fixtures/surface-home-sandbox.js";

test("SCS-11: an ordinary signed plugin opens its exact original record from the real homepage", { skip: process.platform !== "darwin", timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null);
  if (!b) return;
  const project = await createProject(b.web, "Signed home form"), path = "/projects/" + project.project_id + "/";
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const host = b.localHost!, caller = person(project.project_id), client = host.actionClient(reference);
  const go = () => b.navigate(() => b.command("Page.navigate", { url: b.origin + path }, b.sessionId));
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle: presentingPackage("project", { editorDialog: true }) }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  // The notes are kept through the package's own action; the page code only lists them.
  const call = async (id: string, input: Record<string, unknown>) => {
    const reader = { ...caller, permissions: ["storage:private"] };
    const view = (await client.discover(reader)).find(entry => entry.provider.plugin_id === PACKAGE_PLUGIN_ID && entry.capability_id === id);
    assert.ok(view?.availability.available, id + " is offered in the project");
    return client.invoke(reader, { capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id }, input);
  };
  assert.equal(await call(PACKAGE_ACTIONS.add, { text: "one original signed submission" }), true);
  assert.equal(await call(PACKAGE_ACTIONS.add, { text: "a distinct second record" }), true);
  const kept = await call(PACKAGE_ACTIONS.list, {});
  await go();
  const row = '[data-home-subject-kind="sandbox-home-note"][data-home-subject-id="2"]';
  // A row of the first page has no button of its own: its name opens it, through its peek when it has one.
  const openRecord = row + ' .mw-presentation__row-title', peekOpen = '[data-home-peek] [data-presentation-action$=":peek-open"]';
  await b.waitFor(`document.querySelector(${JSON.stringify(row)})?.textContent.includes("a distinct second record")`);
  await b.click(openRecord);
  await b.waitFor(`!!document.querySelector(${JSON.stringify(peekOpen)})?.checkVisibility() || !document.querySelector(${JSON.stringify(row)})?.checkVisibility()`);
  if (await b.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(peekOpen)})?.checkVisibility()`)) await b.click(peekOpen);
  const stage = '[data-work-surface][data-installed-plugin=' + JSON.stringify(PACKAGE_PLUGIN_ID) + ']';
  await b.waitFor(`!!document.querySelector(${JSON.stringify(stage)})?.checkVisibility()`);
  // The installed stage mounts the package's opaque frame itself, named by the stage's surface; its own page code marks the record.
  const child = await pluginFrameBrowser(t, b, await b.evaluate<string>(`document.querySelector(${JSON.stringify(stage)}).dataset.workSurface`));
  await child.waitFor(`document.activeElement.matches('[data-record-id="2"][aria-current=true]') && document.activeElement.textContent.includes("a distinct second record")`, 15_000);
  await child.evaluate(`parent.postMessage({type:"workbench-view",selection:{surface:"workbench",id:"app",itemId:"1",intent:"open"}},"*");
    new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  assert.equal(await child.evaluate<boolean>(`document.activeElement.matches('[data-record-id="2"][aria-current=true]')`), true,
    "an opaque child cannot act as the carrier's owning workbench and select another record");
  assert.deepEqual(await call(PACKAGE_ACTIONS.list, {}), kept, "opening the exact signed record does not write");
});
