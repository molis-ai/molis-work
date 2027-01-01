import { sendBarrier } from "./fixtures/assistant-send-journey.js";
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

test("a change that could not be saved stays and says so, over what is read again; nothing runs without it, and a refused one can be given up", { timeout: 170_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["workflows"] });
  if (!browser) return;
  const { origin, projectId, web, navigate, command, sessionId } = browser, path = `/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}/workflows`, host = (browser as unknown as { localHost: MolisWorkLocalHost }).localHost;
  const look = createActionDefinition("fixture.desk.look", "query", { title: "看一眼", description: "Looks", scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: [],
    input_schema: object({}, []) as never, output_schema: object({ note: { type: "string" } }) as never });
  t.after(host.actionRegistry(molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath })).registerProvider({ provider: { provider_id: DESK_PROVIDER, title: "台面", kind: "system" }, definitions: [look],
    handlers: [bindActionHandler(look as never, () => ({ note: "看了" }) as never)] }));
  const steps = [{ step_id: "step-look1", type: "ability", title: "看一眼", group: "台面", action: { capability_id: look.capability_id, provider_id: DESK_PROVIDER }, input: {} }];
  const { workflow: { workflow_id } } = await web.post<{ workflow: Workflow }>(path, { title: "原来的标题", steps });
  const stored = async () => (await web.get<{ workflow: Workflow }>(`${path}/${workflow_id}`)).workflow, runs = async () => (await web.get<{ items: unknown[] }>(`${path}/${workflow_id}/runs?page_size=5`)).items.length;
  // The page's own requests go through the shell. "off": the service does not answer a save; "no": it refuses one.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `if (window.top === window) { const real = window.fetch; window.saves = "on"; window.tried = 0;
    window.fetch = async (input, init) => {
      if (window.saves === "on" || init?.method !== "POST" || !new RegExp("/workflows/${workflow_id}$").test(String(input?.url ?? input))) return real(input, init);
      window.tried++;
      if (window.saves === "off") throw new TypeError("Failed to fetch");
      return Response.json({ error: "这个名称不能用", code: "workflows.invalid" }, { status: 400 });
    }; }` }, sessionId);
  const page = await pluginFrameBrowser(t, browser, WORKFLOWS_PLUGIN_ID), words = pageTextForPacks("zh", [shippedPagePack("workflows", "zh")]);
  const ROW = `[data-wf-open="${workflow_id}"]`, NOTE = "document.querySelector('[data-wf-unsaved]')", TITLE = "document.querySelector('[data-wf-title]').textContent", says = (text: string) => `${NOTE}?.textContent.includes(${JSON.stringify(text)})`;
  const name = (title: string) => page.evaluate(`(() => { const node = document.querySelector('[data-wf-title]'); node.focus(); node.textContent = ${JSON.stringify(title)}; node.dispatchEvent(new Event('input', { bubbles: true })); node.blur(); })()`);
  const saves = (how: "on" | "off" | "no") => browser.evaluate(`window.saves = "${how}"; window.tried = 0`), tried = () => until(() => browser.evaluate<number>("window.tried"), count => count > 0, "the save is tried");
  await browser.setViewport(1440, 960);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${WORKFLOWS_PLUGIN_ID}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS_PLUGIN_ID);
  await page.waitFor(`document.querySelector('${ROW}')?.checkVisibility()`, 20_000);
  await page.click(ROW);
  await page.waitFor("document.querySelector('[data-wf=start]')?.checkVisibility()", 20_000);

  await saves("off"); await name("改过的标题");
  await page.waitFor(`${says(words("workflows.page.unsaved"))} && ${NOTE}.checkVisibility()`, 20_000);
  assert.equal(await page.evaluate("JSON.parse(document.querySelector('[data-assistant-context]').getAttribute('data-assistant-context')).unsaved"), true, "the platform asks before the page is left");

  // Saved from elsewhere, which the page is told of; and opened again by hand.
  const told = pageRead(t, browser, WORKFLOWS_PLUGIN_ID);
  await web.post(`${path}/${workflow_id}`, { steps: [{ ...steps[0], title: "再看一眼" }] }); await told();
  assert.equal(await page.evaluate(TITLE), "改过的标题");
  await page.click("[data-wf=list]"); await page.waitFor(`document.querySelector('${ROW}')?.checkVisibility()`, 20_000);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${ROW} > span')].map(node => node.textContent)`), ["改过的标题", words("workflows.list.unsaved")]);
  await page.click(ROW); await page.waitFor(`document.querySelector('[data-wf-title]')?.textContent === "改过的标题" && !!${NOTE}`, 20_000);

  // It would run as it was before the change.
  await saves("off"); await page.click("[data-wf=start]"); await tried();
  await page.waitFor("!document.querySelector('[data-wf=save-again]').hasAttribute('aria-disabled')", 20_000);
  assert.equal(await runs(), 0);
  assert.equal((await stored()).title, "原来的标题");

  await saves("on"); await page.click("[data-wf=save-again]");
  await page.waitFor(`!${NOTE}`, 20_000);
  assert.equal((await stored()).title, "改过的标题");

  await saves("no"); await name("不行的标题");
  await page.waitFor(says("这个名称不能用"), 20_000);
  await saves("on"); await page.click("[data-wf=use-stored]");
  await page.waitFor(`!${NOTE} && ${TITLE} === "改过的标题"`, 20_000);
  assert.equal((await stored()).title, "改过的标题");
});

test("Workflow start gives an immediate receipt and unlocks before history is available", { timeout: 170_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["workflows"] });
  if (!browser) return;
  const { origin, projectId, web, navigate, command, sessionId } = browser, path = `/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}/workflows`, host = (browser as unknown as { localHost: MolisWorkLocalHost }).localHost;
  const look = createActionDefinition("fixture.desk.look", "query", { title: "看一眼", description: "Looks", scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: [],
    input_schema: object({}, []) as never, output_schema: object({ note: { type: "string" } }) as never });
  t.after(host.actionRegistry(molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath })).registerProvider({ provider: { provider_id: DESK_PROVIDER, title: "台面", kind: "system" }, definitions: [look],
    handlers: [bindActionHandler(look as never, () => ({ note: "看了" }) as never)] }));
  const steps = [{ step_id: "step-look1", type: "ability", title: "看一眼", group: "台面", action: { capability_id: look.capability_id, provider_id: DESK_PROVIDER }, input: {} }];
  const { workflow: { workflow_id } } = await web.post<{ workflow: Workflow }>(path, { title: "原来的标题", steps });
  const { workflow: other } = await web.post<{ workflow: Workflow }>(path, { title: "另一条工作流", steps });
  const page = await pluginFrameBrowser(t, browser, WORKFLOWS_PLUGIN_ID);
  await browser.setViewport(1440, 960);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${WORKFLOWS_PLUGIN_ID}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS_PLUGIN_ID);
  const row = `[data-wf-open="${workflow_id}"]`, start = "[data-wf=start]";
  await page.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  await page.click(row);
  await page.waitFor(`document.querySelector('${start}')?.checkVisibility()`);
  const gate = await sendBarrier(browser, [{ urlPattern: `*${path}/${workflow_id}/runs*`, requestStage: "Request" }]);
  try {
    await page.click(start);
    const run = await gate.next();
    assert.equal(run.request.method, "POST");
    assert.ok(await page.evaluate("!!document.querySelector('[data-wf=start]:disabled[aria-busy=true]')"));
    for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter" }, sessionId);
    await gate.release(run);
    const list = await gate.next();
    assert.equal(list.request.method, "GET");
    await page.waitFor("document.querySelector('[data-wf=stop], .wf-node[data-mark]')?.checkVisibility()");
    assert.ok(await page.evaluate("!document.querySelector('[data-wf=start][aria-busy=true]')"));
    assert.equal((await web.get<{ items: unknown[] }>(`${path}/${workflow_id}/runs?page_size=5`)).items.length, 1);
    await page.click("[data-wf=list]");
    const secondRow = `[data-wf-open="${other.workflow_id}"]`;
    await page.waitFor(`document.querySelector('${secondRow}')?.checkVisibility()`);
    await page.click(secondRow);
    const next = "document.querySelector('[data-wf-title]')?.textContent === '另一条工作流' && document.querySelector('[data-wf=start]:enabled')?.checkVisibility()";
    await page.waitFor(next);
    await gate.release(list);
    await page.waitFor(next);
    assert.equal((await web.get<{ items: unknown[] }>(`${path}/${other.workflow_id}/runs?page_size=5`)).items.length, 0);
  } finally { await gate.close(); }
});
