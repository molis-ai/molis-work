import assert from "node:assert/strict";
import test from "node:test";
import { bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { createActionDefinition, objectSchema as object, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { WORKFLOWS_PLUGIN_ID, type AutoView, type RunSummary, type Workflow } from "@molis-ai/molis-work-plugin-workflows";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { until } from "./fixtures/workbench-audit-browser.js";
import { deskAction, DESK_PROVIDER } from "./fixtures/workflows-home.js";

// S-unattended-work, the shell's half and the page's: when a workflow starts is set in its first line, and only the person's own press on the
// platform's card lets it do so by itself. The Host's own refusals are tests/security-invariants-unattended.test.ts.
const chrome = sharedGoalChrome(), CARD = "[data-send-area]", OPEN = `${CARD} [data-framed-control="send"]`, SWITCH = "[data-wf=auto]", EACH = "step-each1", text = { type: "string" } as const;

test("S-unattended-work on its page the person sets a time, says what becomes of what is there, and turns it on with their own press on the platform's card; at that time it runs, and the switch turns it off", { timeout: 170_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["workflows"], requireChrome: true });
  assert.ok(browser, "Chrome is required for this card's security test");
  const { projectId, origin, command, sessionId, web } = browser, host = (browser as unknown as { localHost: MolisWorkLocalHost }).localHost, noted: string[] = [];
  const note = deskAction("note", []), answers = withResultItems(createActionDefinition("fixture.desk.answers", "query", { title: "查报名", description: "Answers", scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: ["row"],
    input_schema: object({}, []) as never, output_schema: object({ items: { type: "array", title: "报名", items: object({ id: text, name: { ...text, title: "姓名" } }) } }) as never }), { list: "items", id: "id", title: "name" });
  let people = [{ id: "1", name: "林夏" }, { id: "2", name: "周原" }];
  t.after(host.actionRegistry(molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath })).registerProvider({ provider: { provider_id: DESK_PROVIDER, title: "报名表", kind: "system" }, definitions: [note, answers],
    handlers: [bindActionHandler(note as never, async (input: { title: string }) => { noted.push(input.title); return { note: "记好了" } as never; }), bindActionHandler(answers as never, async () => ({ items: people }) as never)] }));
  const path = `/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}/workflows`, { workflow: { workflow_id } } = await web.post<{ workflow: Workflow }>(path, { title: "每天理报名", steps: [
    { step_id: "step-read1", type: "ability", title: "查报名", group: "报名表", action: { capability_id: answers.capability_id, provider_id: DESK_PROVIDER }, input: {} },
    { step_id: EACH, type: "each", uses: [{ step: "step-read1", path: "items" }], steps: [{ step_id: "step-note1", type: "ability", title: "记一笔", group: "报名表", action: { capability_id: note.capability_id, provider_id: DESK_PROVIDER }, input: { title: { step: EACH, path: "item.name" } } }] }, { step_id: "step-look1", type: "review", uses: [{ step: EACH, path: "done" }] }] });
  const auto = async () => (await web.get<{ auto: AutoView | null }>(`${path}/${workflow_id}`)).auto, runs = async () => (await web.get<{ items: RunSummary[] }>(`${path}/${workflow_id}/runs`)).items;
  await browser.setViewport(1440, 960);
  const page = await pluginFrameBrowser(t, browser, WORKFLOWS_PLUGIN_ID);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${WORKFLOWS_PLUGIN_ID}&openItem=${workflow_id}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS_PLUGIN_ID);

  // The time is set where it is said.
  await page.click('[data-wf=word][data-about="start"]');
  await page.click("[data-wf=start-time]");
  await page.waitFor("document.querySelector('[data-wf-recurrence] [data-rec=time]')", 20_000);
  assert.equal(await page.evaluate(`document.querySelector('${SWITCH}')`), null, "there is nothing to turn on before there is a time");
  await page.click("[data-wf=when-done]");
  await page.waitFor(`document.querySelector('${SWITCH}')`, 20_000);
  assert.equal(await page.evaluate(`document.querySelector('${SWITCH}').checked`), false, "a time alone turns nothing on");
  await until(auto, now => now !== null, "the start is saved");

  // What is there already is the person's to say; another answer asks for another card.
  const ready = () => browser.waitFor(`document.querySelector('${OPEN}') && !document.querySelector('${OPEN}').matches(":disabled, [aria-disabled=true]") && !document.querySelector('${CARD}').hasAttribute("data-unready")`, 30_000);
  await page.click(SWITCH);
  await page.waitFor("document.querySelector('[data-wf-grant]')", 20_000);
  await ready();
  assert.equal(await page.evaluate(`document.querySelector('${SWITCH}').checked`), false, "the switch shows what stands, not what was pressed");
  await page.click('[data-wf=auto-choice][data-about=old][data-answer="do"]');
  await page.waitFor(`document.querySelector('[data-wf-grant]').dataset.wfGrant.endsWith(":do:do")`);
  await ready();
  assert.match(await browser.evaluate<string>(`document.querySelector('${CARD}').innerText`), /查报名[\s\S]*台面 note/u);
  await browser.evaluate(`document.querySelector('${OPEN}').click()`);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal((await auto())?.on, false, "a script's press turns nothing on");
  await ready();
  await browser.click(OPEN);
  await page.waitFor(`document.querySelector('${SWITCH}')?.checked === true`, 20_000);
  assert.equal((await auto())?.on, true);
  assert.equal(await page.evaluate("document.querySelector('[data-wf-grant]')"), null);

  // Its time comes, with a new one on the list by then.
  people = [...people, { id: "3", name: "陈嘉" }];
  const services = runningPartitionPlatformServices(host.shelf!.homeDirectory)!, [next] = services.due.entries({ partition_id: projectId! }).items.filter(entry => entry.plugin_id === WORKFLOWS_PLUGIN_ID && entry.entry_key.startsWith("start:"));
  // The person is elsewhere by then: they are told which one waits, and how much, and one press leads there.
  await browser.click("[data-tab-home] .tab-item-trigger");
  await browser.waitFor("document.querySelector('[data-tab-home] [aria-selected=true], [data-tab-home][aria-selected=true], [data-tab-home] [aria-current]')", 20_000);
  await services.timer.fire(new Date(Date.parse(next!.due_at) + 1000));
  await browser.waitFor("document.querySelector('[data-bar-you]')?.dataset.dot", 20_000);
  await browser.click("[data-bar-you]"); await browser.click("[data-bar-notices]");
  await browser.waitFor("document.querySelector('[data-notice-open] .notice-row__text')?.textContent", 20_000);
  const words = pageTextForPacks("zh", [shippedPagePack("workflows", "zh")]), row = await browser.evaluate<string>("document.querySelector('[data-notice-open]').textContent");
  for (const said of [words("workflows.auto.notice.waits", { title: "每天理报名" }), words("workflows.auto.notice.count", { count: 1 })]) assert.ok(row.includes(said), `${said} is not in ${row}`);
  await browser.click("[data-notice-open]");
  await page.waitFor(`document.querySelector('[data-wf-read]') && document.querySelector('${SWITCH}')?.checked === true`, 20_000);
  assert.equal(await page.evaluate("document.querySelectorAll('[data-wf-item] [data-mark=done]').length"), 3);
  assert.deepEqual([noted, (await runs()).map(run => [run.state, run.by?.kind])], [["林夏", "周原", "陈嘉"], [["waiting", "time"]]]);

  await page.click(SWITCH);
  await page.waitFor(`document.querySelector('${SWITCH}')?.checked === false`, 20_000);
  assert.deepEqual([(await auto())?.on, services.due.entries({ partition_id: projectId! }).items.filter(entry => entry.entry_key.startsWith("start:"))], [false, []]);
});
