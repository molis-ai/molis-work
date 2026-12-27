import assert from "node:assert/strict";
import test from "node:test";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { WORKFLOWS_PLUGIN_ID, type AutoView, type RunSummary, type Workflow } from "@molis-ai/molis-work-plugin-workflows";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// 124-8 ④ on the page: which object it starts for is picked in the first line, by its name; what it does with a change is tests/security-invariants-workflow-watch.test.ts.
const TODO = builtinPluginUuid("todo"), CARD = "[data-send-area]", OPEN = `${CARD} [data-framed-control="send"]`, SWITCH = "[data-wf=auto]";

test("a thing to watch is picked by its name, beside a time or alone; turned on, it runs once that thing was changed, and says so when it is deleted", { timeout: 170_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["workflows", "todo"] });
  if (!browser) return;
  const { projectId, origin, command, sessionId, web } = browser, host = (browser as unknown as { localHost: MolisWorkLocalHost }).localHost;
  const at = (plugin: string) => `/projects/${projectId}/api/plugins/${plugin}`, path = at(WORKFLOWS_PLUGIN_ID) + "/workflows";
  const reference = molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath });
  const todo = async <T>(action: string, input: object) => await host.actionClient(reference).invoke(await host.localPersonContext(reference), { capability_id: `todo.items.${action}`, provider_id: TODO }, input) as T;
  const { item } = await todo<{ item: { id: string } }>("create", { title: "周六的报名" });
  const { workflow: { workflow_id } } = await web.post<{ workflow: Workflow }>(path, { title: "变了就记", steps: [{ step_id: "step-note1", type: "ability", title: "改备注", group: "Todo", action: { capability_id: "todo.items.update", provider_id: TODO }, input: { id: { value: item.id, label: "周六的报名" }, notes: { value: "看过了" } } }] });
  const read = async () => await web.get<{ workflow: Workflow; auto: AutoView | null }>(`${path}/${workflow_id}`), runs = async () => (await web.get<{ items: RunSummary[] }>(`${path}/${workflow_id}/runs`)).items;
  await browser.setViewport(1440, 960);
  const page = await pluginFrameBrowser(t, browser, WORKFLOWS_PLUGIN_ID);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${WORKFLOWS_PLUGIN_ID}&openItem=${workflow_id}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS_PLUGIN_ID);
  await page.waitFor(`document.querySelector('[data-wf=word][data-about="start"]')`, 20_000);
  await page.click('[data-wf=word][data-about="start"]');
  await page.click("[data-wf=start-watch]");
  const thing = `[data-wf=watch-thing][data-object="${item.id}"]`;
  await page.waitFor(`document.querySelector('${thing}')`, 20_000);
  await page.click(thing);
  await page.waitFor(`document.querySelector('[data-wf=word][data-about="thing"]')?.textContent.includes("周六的报名")`, 20_000);
  for (const end = Date.now() + 10_000; !(await read()).workflow.start?.watch; await new Promise(resolve => setTimeout(resolve, 50))) assert.ok(Date.now() < end, "the choice is saved");
  assert.deepEqual((await read()).workflow.start, { watch: { owner: TODO, kind: "todo_item", id: item.id, title: "周六的报名" } });

  await page.click(SWITCH);
  await browser.waitFor(`document.querySelector('${OPEN}') && !document.querySelector('${OPEN}').disabled && !document.querySelector('${CARD}').hasAttribute("data-unready")`, 30_000);
  await browser.click(OPEN);
  await page.waitFor(`document.querySelector('${SWITCH}')?.checked === true`, 20_000);

  const services = runningPartitionPlatformServices(host.shelf!.homeDirectory)!, quiet = async () => {
    const [next] = services.due.entries({ partition_id: projectId! }).items.filter(entry => entry.plugin_id === WORKFLOWS_PLUGIN_ID && entry.entry_key.startsWith("watch:"));
    assert.ok(next, "nothing waits");
    await services.timer.fire(new Date(Date.parse(next.due_at) + 1000));
  };
  await todo("update", { id: item.id, title: "周六的报名（改）" });
  await quiet();
  await page.waitFor("document.querySelector('[data-wf-step][data-done]')", 20_000);
  assert.deepEqual((await runs()).map(run => [run.state, run.by?.kind]), [["done", "change"]]);
  await todo("delete", { id: item.id });
  await quiet();
  await page.waitFor(`document.querySelector('${SWITCH}')?.checked === false && document.querySelector('.wf-step--start .wf-problem [data-about="thing"]')`, 20_000);
  assert.equal((await read()).auto?.note?.kind, "gone");
});
