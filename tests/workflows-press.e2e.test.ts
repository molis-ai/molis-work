import assert from "node:assert/strict";
import test from "node:test";
import { bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { molisWorkHostProjectReference, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createActionDefinition, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { WORKFLOWS_PLUGIN_ID, type RunView, type Workflow } from "@molis-ai/molis-work-plugin-workflows";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { DESK_PROVIDER } from "./fixtures/workflows-home.js";

const SWITCH = "[data-wf=auto]", LOCKED = "document.querySelector('.wf-steps')?.hasAttribute('data-locked')", ASKS = "document.querySelector('[data-wf-grant]')";
const title = (text: string) => `document.querySelector('[data-wf-title]')?.textContent === ${JSON.stringify(text)}`;

test("a press that is under way as a run begins or ends by itself still counts: on the switch, and on a row of the list", { timeout: 170_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["workflows"] });
  if (!browser) return;
  const { origin, projectId, web, navigate, command, sessionId } = browser, path = `/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}/workflows`, host = (browser as unknown as { localHost: MolisWorkLocalHost }).localHost;
  // The step reads until the test lets it go, and the run stands with it.
  let end = () => {}, over = false;
  const look = createActionDefinition("fixture.desk.look", "query", { title: "看一眼", description: "Looks", scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: [],
    input_schema: object({}, []) as never, output_schema: object({ note: { type: "string" } }) as never });
  t.after(host.actionRegistry(molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath })).registerProvider({ provider: { provider_id: DESK_PROVIDER, title: "台面", kind: "system" }, definitions: [look],
    handlers: [bindActionHandler(look as never, () => new Promise(resolve => { end = () => resolve({ note: "看了" } as never); if (over) end(); }))] }));
  const make = async (name: string) => (await web.post<{ workflow: Workflow }>(path, { title: name, start: { time: { rule: { unit: "day", every: 1 }, start: "2026-01-01", time: "09:00", time_zone: null } },
    steps: [{ step_id: "step-look1", type: "ability", title: "看一眼", group: "台面", action: { capability_id: look.capability_id, provider_id: DESK_PROVIDER }, input: {} }] })).workflow.workflow_id;
  const other = await make("另一个"), first = await make("第一个"), start = (id: string) => web.post<RunView>(`${path}/${id}/runs`, {});
  const page = await pluginFrameBrowser(t, browser, WORKFLOWS_PLUGIN_ID), row = (id: string) => `[data-wf-open="${id}"]`;
  await browser.setViewport(1440, 960);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${WORKFLOWS_PLUGIN_ID}&openItem=${first}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS_PLUGIN_ID);
  await page.waitFor(`${title("第一个")} && document.querySelector('${SWITCH}')`, 20_000);

  /** Presses the button down on `target`, and lets it up once the page has drawn what came meanwhile. */
  const pressed = async (target: string, meanwhile: () => unknown, drawn: string) => {
    const at = { ...await page.point(target), button: "left", clickCount: 1 };
    await command("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, sessionId);
    await meanwhile(); await page.waitFor(drawn, 20_000);
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, sessionId);
  };
  try {
    await pressed(SWITCH, () => start(first), LOCKED);
    await page.waitFor(ASKS, 20_000);
    // The platform's card stands in the same part of the page, and stays the one it was when the run ends.
    await page.evaluate(`void (${ASKS}.id = "the-same", window.standing = document.querySelector('${row(first)}').textContent)`);
    await pressed(row(other), () => end(), `!${LOCKED} && ${ASKS}?.id === "the-same" && document.querySelector('${row(first)}').textContent !== window.standing`);
    await page.waitFor(title("另一个"), 20_000);

    await start(other); await page.waitFor(LOCKED, 20_000);
    await pressed(SWITCH, () => end(), `!${LOCKED}`);
    await page.waitFor(ASKS, 20_000);
    assert.equal(await page.evaluate(`document.querySelector('${SWITCH}').checked`), false, "the switch shows what stands, not what was pressed");
  } finally { over = true; end(); }
});
