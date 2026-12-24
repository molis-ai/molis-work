import assert from "node:assert/strict";
import test from "node:test";
import { bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { molisWorkHostProjectReference, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createActionDefinition, objectSchema as object, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { WORKFLOWS_PLUGIN_ID, type RunView, type Workflow } from "@molis-ai/molis-work-plugin-workflows";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { deskAction, DESK_PROVIDER } from "./fixtures/workflows-home.js";

const text = { type: "string" } as const, EACH = "step-each1", row = (id: string) => `document.querySelector('[data-wf-item="${id}"]')`;

test("on its page a step is done for each thing: the old ones are asked about, each has its line, what waits opens in turn with its own send, and the next run takes only what is left and new", { timeout: 170_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, async () => JSON.stringify({ title: "回信", text: "可以带孩子来" }), undefined, undefined, { projectPlugins: ["workflows", "pages"] });
  if (!browser) return;
  const { origin, projectId, web, navigate, command, sessionId } = browser, path = `/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}/workflows`;
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  let people = [["1", "林夏", "可以吗"], ["2", "周原", "到时见"], ["3", "陈嘉", "能晚到吗"], ["2", "重号的", "好"]].map(([id, name, note]) => ({ id, name, note }));
  const letter = deskAction("letter", [], { effect: "external_send" }), answers = withResultItems(createActionDefinition("fixture.desk.answers", "query", { title: "查报名", description: "Answers", scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: [],
    input_schema: object({}, []) as never, output_schema: object({ items: { type: "array", title: "报名", items: object({ id: text, name: { ...text, title: "姓名" }, note: { ...text, title: "备注" } }) } }) as never }), { list: "items", id: "id", title: "name" });
  const host = (browser as unknown as { localHost: MolisWorkLocalHost }).localHost;
  t.after(host.actionRegistry(molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath })).registerProvider({ provider: { provider_id: DESK_PROVIDER, title: "报名表", kind: "system" }, definitions: [letter, answers],
    handlers: [bindActionHandler(letter as never, async () => ({ note: "发了" }) as never), bindActionHandler(answers as never, async () => ({ items: people }) as never)] }));
  const { workflow } = await web.post<{ workflow: Workflow }>(path, { title: "理报名", steps: [
    { step_id: "step-read1", type: "ability", title: "查报名", group: "报名表", action: { capability_id: "fixture.desk.answers", provider_id: DESK_PROVIDER }, input: {} },
    { step_id: EACH, type: "each", uses: [{ step: "step-read1", path: "items" }], steps: [{ step_id: "step-judge", type: "judge", uses: [{ step: EACH, path: "item.note" }], test: { operator: "contains", than: "吗" }, paths: [
      { path_id: "path-asks1", when: ["yes"], steps: [{ step_id: "step-write", type: "ai", how: "write", instructions: "写一封回信", uses: [{ step: EACH, path: "item.note" }] }, { step_id: "step-look1", type: "review", uses: [{ step: "step-write", path: "text" }] },
        { step_id: "step-letter", type: "ability", title: "发信", group: "报名表", action: { capability_id: letter.capability_id, provider_id: DESK_PROVIDER }, input: { title: { text: ["给", { step: EACH, path: "item.name" }, "的回信"] } } }] },
      { path_id: "path-other", when: ["no"], steps: [{ step_id: "step-page1", type: "ability", title: "新建", group: "Pages", action: { capability_id: "pages.create", provider_id: PAGES_PLUGIN_ID }, input: { title: { step: EACH, path: "item.name" } } }] }] }] }] });
  const { click, waitFor, evaluate } = await pluginFrameBrowser(t, browser, WORKFLOWS_PLUGIN_ID);
  await browser.setViewport(390, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${WORKFLOWS_PLUGIN_ID}&openItem=${workflow.workflow_id}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS_PLUGIN_ID);
  await waitFor("document.querySelector('[data-wf=start]')", 20_000);
  await click("[data-wf=start]");
  await waitFor("document.querySelector('[data-wf=each-answer][data-answer=none]')", 20_000);
  await click("[data-wf=each-answer][data-answer=all]");
  // The first that waits is open; read, it goes on to its own letter and stays open while it does.
  await waitFor(`${row("1")}?.querySelector('[data-wf-read]')`, 20_000);
  const words = pageTextForPacks("zh", [shippedPagePack("workflows", "zh")]);
  assert.ok((await evaluate<string>("document.body.textContent")).includes(words("workflows.each.left-out", { count: 1 })), "one that shares its number with another is said to be left out");
  assert.equal(await evaluate(`${row("1")}.querySelector('[data-wf=fold]').ariaExpanded`), "false");
  await click(`[data-wf-item="1"] [data-wf=fold]`);
  assert.equal(await evaluate(`${row("1")}.querySelector('[data-wf=fold]').ariaExpanded`), "true", "what was written for this one opens");
  // What the person writes for one stays with that one.
  await evaluate(`(() => { const box = ${row("1")}.querySelector('[data-wf-read]'); box.value = "只给林夏的话"; box.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await click("[data-wf=read]");
  await browser.waitFor("document.querySelector('[data-send-area] [data-send-field=\"0\"]')?.value === '给林夏的回信'", 20_000);
  assert.ok(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "nothing slides sideways at a phone's width");
  await waitFor(`${row("2")}?.querySelector('[data-mark=done]')`, 20_000);
  // Not sent: that one is left out, and the next that waits opens by itself.
  await browser.waitFor("!document.querySelector('[data-send-area] [data-framed-control=\"send\"]')?.disabled && !document.querySelector('[data-send-area]').hasAttribute('data-unready')", 30_000);
  await browser.click("[data-send-area] [data-framed-control=\"later\"]");
  await waitFor(`${row("3")}?.querySelector('[data-wf-read]')`, 20_000);
  assert.equal(await evaluate(`${row("3")}.querySelector('[data-wf-read]').value`), "可以带孩子来");
  await click("[data-wf=stop]");
  await waitFor("document.querySelector('[data-wf=start]')", 20_000);
  people = [...people, { id: "4", name: "新来的", note: "好" }];
  await click("[data-wf=start]");
  await waitFor(`${row("4")}?.querySelector('[data-mark=done]') && ${row("3")}?.querySelector('[data-wf-read]')`, 20_000);
  const { items: [last] } = await web.get<{ items: { run_id: string }[] }>(`${path}/${workflow.workflow_id}/runs`), { items } = await web.get<RunView>(`${path}/runs/${last!.run_id}`);
  assert.deepEqual(items[EACH]!.map(one => [one.id, one.state]), [["3", "waiting"], ["4", "done"]], "what was done or left out is not taken again");
});
