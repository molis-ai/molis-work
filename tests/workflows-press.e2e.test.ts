import assert from "node:assert/strict";
import test from "node:test";
import { bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { createActionDefinition, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { WORKFLOWS_PLUGIN_ID, type RunView, type Workflow } from "@molis-ai/molis-work-plugin-workflows";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { hold, pageRead } from "./fixtures/plugin-press.js";
import { until } from "./fixtures/workbench-audit-browser.js";
import { DESK_PROVIDER } from "./fixtures/workflows-home.js";

const SWITCH = "[data-wf=auto]", RUN = "[data-wf=run]", LOCKED = "document.querySelector('.wf-steps')?.hasAttribute('data-locked')", ASKS = "document.querySelector('[data-wf-grant]')";

test("a press that is under way as a run begins or ends by itself still counts, on a row of the list, on an earlier run and on the switch, and the card that asks stays", { timeout: 170_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["workflows"] });
  if (!browser) return;
  const { origin, projectId, web, navigate, command, sessionId } = browser, path = `/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}/workflows`, host = (browser as unknown as { localHost: MolisWorkLocalHost }).localHost;
  // The step reads until the test lets it go, and the run stands with it.
  let go: (() => void) | undefined, over = false;
  const end = async () => { await until(() => go, step => step !== undefined, "the step is reached"); go!(); go = undefined; };
  const look = createActionDefinition("fixture.desk.look", "query", { title: "看一眼", description: "Looks", scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: [],
    input_schema: object({}, []) as never, output_schema: object({ note: { type: "string" } }) as never });
  t.after(host.actionRegistry(molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath })).registerProvider({ provider: { provider_id: DESK_PROVIDER, title: "台面", kind: "system" }, definitions: [look],
    handlers: [bindActionHandler(look as never, () => new Promise(resolve => { go = () => resolve({ note: "看了" } as never); if (over) go(); }))] }));
  const { workflow: { workflow_id } } = await web.post<{ workflow: Workflow }>(path, { title: "看一看", start: { time: { rule: { unit: "day", every: 1 }, start: "2026-01-01", time: "09:00", time_zone: null } },
    steps: [{ step_id: "step-look1", type: "ability", title: "看一眼", group: "台面", action: { capability_id: look.capability_id, provider_id: DESK_PROVIDER }, input: {} }] });
  const begin = () => web.post<RunView>(`${path}/${workflow_id}/runs`, {}), ROW = `[data-wf-open="${workflow_id}"]`, NOTE = `document.querySelector('${ROW} .wf-row__note')`;
  const page = await pluginFrameBrowser(t, browser, WORKFLOWS_PLUGIN_ID), words = pageTextForPacks("zh", [shippedPagePack("workflows", "zh")]), running = JSON.stringify(words("workflows.run.running"));
  await browser.setViewport(1440, 960);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${WORKFLOWS_PLUGIN_ID}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS_PLUGIN_ID);
  await page.waitFor(`document.querySelector('${ROW}')?.checkVisibility()`, 20_000);

  /** Presses the button down on `target`, and lets it up once the page has read what came meanwhile: that is drawn after the press, not under it. */
  const pressed = async (target: string, meanwhile: () => unknown, drawn: string) => {
    const release = await hold(browser, page, target), read = pageRead(t, browser, WORKFLOWS_PLUGIN_ID);
    await meanwhile(); await read();
    assert.equal(await page.evaluate(drawn), false, "nothing is drawn again under the press");
    await release(); await page.waitFor(drawn, 20_000);
  };
  try {
    await begin(); await page.waitFor(`${NOTE}?.textContent === ${running}`, 20_000);
    await pressed(ROW, end, `${NOTE}.textContent !== ${running}`);
    await page.waitFor(`document.querySelector('${SWITCH}')?.checkVisibility()`, 20_000);

    // The earlier runs leave the page while one is under way: the pressed one still opens.
    await page.waitFor(`document.querySelector('${RUN}')?.checkVisibility()`, 20_000);
    await pressed(RUN, begin, `!document.querySelector('${RUN}')`);
    await page.waitFor("document.querySelector('.wf-past')?.checkVisibility()", 20_000);
    await end(); await page.click("[data-wf=back]");
    await page.waitFor(`!${LOCKED} && !document.querySelector('.wf-past')`, 20_000);

    await begin(); await page.waitFor(LOCKED, 20_000);
    await pressed(SWITCH, end, `!${LOCKED}`);
    await page.waitFor(ASKS, 20_000);
    assert.equal(await page.evaluate(`document.querySelector('${SWITCH}').checked`), false, "the switch shows what stands, not what was pressed");

    // The platform's card stands in the same part of the page, and stays the one it was through another run.
    await page.evaluate(`void (${ASKS}.id = "the-same")`);
    await begin(); await page.waitFor(LOCKED, 20_000);
    await end(); await page.waitFor(`!${LOCKED}`, 20_000);
    assert.equal(await page.evaluate(`${ASKS}?.id`), "the-same", "the card that asks is not drawn anew");
  } finally { over = true; go?.(); }
});
