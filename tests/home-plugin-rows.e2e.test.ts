import assert from "node:assert/strict";
import test from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

test("a plugin's section on the home draws as many rows as the person set, fills up what they took off, and says how many more there are", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] }); if (!b) return;
  const project = b.projectId!, todo = builtinPluginUuid("todo"), endpoint = `/projects/${project}/api/host/surface-home`;
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project }), client = typedActionClient(b.localHost!.actionClient(ref)), me = await b.localHost!.localPersonContext(ref);
  const ids: string[] = [];
  for (let at = 0; at < 30; at++) ids.push((await client.invoke(me, todoActions.create, { title: `Thing ${at}` })).item.id);
  const section = `[data-home-group="plugin:${todo}"]`, rows = `[...document.querySelectorAll('${section} [data-home-row]')].filter(row => row.checkVisibility()).length`;
  const links = `[...document.querySelectorAll('${section} .mw-first-page__quiet button')].map(button => button.textContent.trim())`;
  const open = async (expected: number) => {
    await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
    await b.waitFor(`${rows} === ${expected}`, 25_000);
  };
  const arrange = (layout: object) => b.evaluate(`molisWorkRequest(${JSON.stringify(endpoint)}, { method: "POST", body: { layout: { change: "save", layout: ${JSON.stringify(layout)} } } }).then(() => true)`);

  await open(5);
  const resume = await b.evaluate<{ label: string; titles: string[] }>(`({
    label: document.querySelector('[data-home-group=next] h2')?.textContent,
    titles: [...document.querySelectorAll('[data-home-next]')].filter(item => item.checkVisibility()).map(item => item.querySelector('b').textContent),
  })`);
  assert.equal(resume.label, pageText("zh")("workbench.home.resume"), "recent work without an attention request is for resuming");
  assert.equal(resume.titles.length, 3);
  for (const title of resume.titles) assert.ok(ids.some((_, index) => title === "Thing " + index), title);
  assert.deepEqual(await b.evaluate(links), ["另有 25 件"]);
  await b.click(`${section} [data-home-control="more:plugin:${todo}"]`);
  await b.waitFor(`${rows} === 20`);
  assert.deepEqual(await b.evaluate(links), ["收起", "另有 10 件"], "what was read opens in place, and the rest is on the plugin's page");

  const block = { kind: "plugin", plugin_id: todo, count: 24 };
  await arrange({ blocks: [block] });
  await open(24);
  assert.deepEqual(await b.evaluate(links), ["另有 6 件"]);
  await arrange({ blocks: [block], row_overrides: ids.slice(0, 3).map(id => ({ subject: { kind: "todo_item", id }, hidden: true })) });
  await open(24);
  assert.deepEqual(await b.evaluate(links), ["另有 3 件"], "a row taken off makes room for the next");
  await b.click(`${section} .mw-first-page__quiet button`);
  await b.waitFor(`document.querySelector('iframe[data-plugin-frame="${todo}"]')?.checkVisibility()`, 20_000);
});
