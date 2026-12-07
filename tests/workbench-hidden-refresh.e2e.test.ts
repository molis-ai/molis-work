import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// W4-10: no pane reads Goals on a beat. A Goals pane hears of a change through the Host's change notice; while it is hidden the notice
// waits, and showing the pane again reads once.
test("hidden Workbench pane reads nothing and catches up once on return", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const { command, sessionId, navigate, evaluate, waitFor, origin, projectId } = browser;
  const paneGoals = await pluginFrameBrowser(t, browser, "goals", "#refresh-pane");
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.boardReads=0;const originalFetch=window.fetch;
    window.fetch=(url,init)=>{if(String(url?.url||url).includes('/api/board/'))window.boardReads++;return originalFetch(url,init);};
  ` }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + '/projects/' + projectId + '/' }, sessionId));
  await waitFor("!!document.querySelector('[data-tab-workspace]')", 15_000);
  const pane = (id: string) => `document.getElementById(${JSON.stringify(id)})`;
  const reads = (id: string) => evaluate<number>(`${pane(id)}.contentWindow.boardReads`);
  const create = (title: string) => browser.web.post(`/projects/${projectId}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`, { title, idempotency_key: title });
  await evaluate(`(()=>{const f=document.createElement('iframe');f.id='refresh-pane';f.src=${JSON.stringify(origin + '/projects/' + projectId + '/?workbenchPane=regression&panePlugin=goals')};document.body.append(f);})()`);
  await waitFor(`${pane("refresh-pane")}?.contentDocument?.body?.dataset.desktopSurface === 'goals'`, 20_000);
  await paneGoals.clientReady(20_000);
  await paneGoals.waitFor("Boolean(document.querySelector('#molis-work-data'))", 20_000);
  // Shown, the pane reads its collection when a Goal is created elsewhere.
  await paneGoals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded === 'true'", 10_000);
  const shown = await reads("refresh-pane");
  await create("Created while the pane is shown");
  await waitFor(`${pane("refresh-pane")}.contentWindow.boardReads > ${shown}`, 10_000);
  await paneGoals.waitFor("JSON.parse(document.querySelector('#molis-work-data').textContent).goals.some(row => row.goal.title === 'Created while the pane is shown')", 10_000);
  await paneGoals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded === 'true' && document.querySelector('[data-goal-momentum]')?.getAttribute('aria-busy') !== 'true'", 10_000);
  // Hidden, it reads nothing for the next change; shown again, it reads once to catch up.
  await evaluate(`${pane("refresh-pane")}.hidden=true`);
  const hidden = await reads("refresh-pane");
  await create("Created while the pane is hidden");
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await reads("refresh-pane"), hidden, "a hidden pane does not read");
  await evaluate(`${pane("refresh-pane")}.hidden=false`);
  await waitFor(`${pane("refresh-pane")}.contentWindow.boardReads > ${hidden}`, 10_000);
  await paneGoals.waitFor("document.querySelector('[data-select-goal]') && JSON.parse(document.querySelector('#molis-work-data').textContent).goals.some(row => row.goal.title === 'Created while the pane is hidden')", 10_000);
});
