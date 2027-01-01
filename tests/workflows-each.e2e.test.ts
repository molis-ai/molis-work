import assert from "node:assert/strict";
import test from "node:test";
import { bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { createActionDefinition, objectSchema as object, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { FORM_PLUGIN_ID } from "@molis-ai/molis-work-plugin-form";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { WORKFLOWS_PLUGIN_ID, type RunView, type Workflow } from "@molis-ai/molis-work-plugin-workflows";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { deskAction, DESK_PROVIDER } from "./fixtures/workflows-home.js";

const text = { type: "string" } as const, EACH = "step-each1", row = (id: string) => `document.querySelector('[data-wf-item="${id}"]')`;

test("on its page a step is done for each thing: the old ones are asked about, each has its line, what waits opens in turn with its own send, and the next run takes only what is left and new", { timeout: 170_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, async () => JSON.stringify({ title: "回信", text: "可以带孩子来" }), undefined, undefined, { projectPlugins: ["workflows", "pages", "form"] });
  if (!browser) return;
  const { origin, projectId, web, navigate, command, sessionId } = browser, path = `/projects/${projectId}/api/plugins/${WORKFLOWS_PLUGIN_ID}/workflows`;
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  // This item's own identifier fits the list, but not the confirmation card's 240-character request ID.
  const first = "报名📨".repeat(100);
  let people = [[first, "林夏", "可以吗"], ["2", "周原", "到时见"], ["3", "陈嘉", "能晚到吗"], ["2", "重号的", "好"]].map(([id, name, note]) => ({ id, name, note }));
  const entries = { type: "array", title: "报名", items: object({ id: text, name: { ...text, title: "姓名" }, note: { ...text, title: "备注" } }) };
  const letter = deskAction("letter", [], { effect: "external_send" }), answers = withResultItems(createActionDefinition("fixture.desk.answers", "query", { title: "查报名", description: "Answers", scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: [],
    input_schema: object({}, []) as never, output_schema: object({ items: entries, other: { ...entries, title: "候补" } }) as never }), { list: "items", id: "id", title: "name" });
  const host = (browser as unknown as { localHost: MolisWorkLocalHost }).localHost, reference = molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath });
  t.after(host.actionRegistry(reference).registerProvider({ provider: { provider_id: DESK_PROVIDER, title: "报名表", kind: "system" }, definitions: [letter, answers],
    handlers: [bindActionHandler(letter as never, async () => ({ note: "发了" }) as never), bindActionHandler(answers as never, async () => ({ items: people, other: [] }) as never)] }));
  const { workflow } = await web.post<{ workflow: Workflow }>(path, { title: "理报名", steps: [
    { step_id: "step-read1", type: "ability", title: "查报名", group: "报名表", action: { capability_id: "fixture.desk.answers", provider_id: DESK_PROVIDER }, input: {} },
    { step_id: EACH, type: "each", uses: [{ step: "step-read1", path: "items" }], steps: [{ step_id: "step-judge", type: "judge", uses: [{ step: EACH, path: "item.note" }], test: { operator: "contains", than: "吗" }, paths: [
      { path_id: "path-asks1", when: ["yes"], steps: [{ step_id: "step-write", type: "ai", how: "write", instructions: "写一封回信", uses: [{ step: EACH, path: "item.note" }] }, { step_id: "step-look1", type: "review", uses: [{ step: "step-write", path: "text" }] },
        { step_id: "step-letter", type: "ability", title: "发信", group: "报名表", action: { capability_id: letter.capability_id, provider_id: DESK_PROVIDER }, input: { title: { text: ["给", { step: EACH, path: "item.name" }, "的回信：", { step: "step-look1", path: "text" }] } } }] },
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
  await waitFor(`${row(first)}?.querySelector('[data-wf-read]')`, 20_000);
  const words = pageTextForPacks("zh", [shippedPagePack("workflows", "zh")]);
  assert.ok((await evaluate<string>("document.body.textContent")).includes(words("workflows.each.left-out", { count: 1 })), "one that shares its number with another is said to be left out");
  assert.equal(await evaluate(`${row(first)}.querySelector('[data-wf=fold]').ariaExpanded`), "false");
  await click(`[data-wf-item="${first}"] [data-wf=fold]`);
  assert.equal(await evaluate(`${row(first)}.querySelector('[data-wf=fold]').ariaExpanded`), "true", "what was written for this one opens");
  // What the person writes for one stays with that one.
  const revise = (text: string) => evaluate(`(() => { const box = ${row(first)}.querySelector('[data-wf-read]'); box.value = ${JSON.stringify(text)}; box.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await revise("只给林夏的话");
  await click('[data-wf-item="2"] .wf-item__row');
  await waitFor(`!${row(first)}.querySelector('[data-wf-read]')`);
  const unsaved = "!!JSON.parse(document.querySelector('[data-assistant-context]').dataset.assistantContext).unsaved";
  assert.equal(await evaluate(unsaved), true, "closing the page now would lose a folded edit");
  await click(`[data-wf-item="${first}"] .wf-item__row`);
  await waitFor(`${row(first)}?.querySelector('[data-wf-read]')`);
  assert.equal(await evaluate(`${row(first)}.querySelector('[data-wf-read]').value`), "只给林夏的话");
  // Refuse the first answer. The same field must become editable again, even without switching rows.
  await browser.evaluate(`(() => { const send = window.fetch; window.fetch = async (url, init) => {
    if (!String(url?.url ?? url).endsWith("/answer")) return send(url, init);
    window.fetch = send; await new Promise(resolve => window.refuseAnswer = resolve);
    return Response.json({ error: "稍后再试", code: "workflows.invalid" }, { status: 400 });
  }; })()`);
  await click("[data-wf=read]");
  await browser.waitFor("typeof window.refuseAnswer === 'function'");
  await waitFor(`${row(first)}.querySelector('[data-wf-read]')?.readOnly`);
  await browser.evaluate("window.refuseAnswer()");
  await waitFor(`${row(first)}.querySelector('[data-wf-read]')?.readOnly === false`);
  assert.equal(await evaluate(`${row(first)}.querySelector('[data-wf-read]').value`), "只给林夏的话");
  await revise("只给林夏的话，照常来");
  await click("[data-wf=read]");
  await browser.waitFor("document.querySelector('[data-send-area] [data-send-field=\"0\"]')?.value === '给林夏的回信：只给林夏的话，照常来'", 20_000);
  assert.equal(await evaluate(unsaved), false, "the edit has reached the send preview");
  assert.ok(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "nothing slides sideways at a phone's width");
  await waitFor(`${row("2")}?.querySelector('[data-mark=done]')`, 20_000);
  const second = await evaluate<string>(`${row("2")}.querySelector('.wf-item__row').textContent`);
  assert.ok(second.includes("周原") && second.includes("到时见") && !second.includes("重号的"), second);
  // Not sent: that one is left out, and the next that waits opens by itself.
  await browser.waitFor("!document.querySelector('[data-send-area] [data-framed-control=\"send\"]')?.disabled && !document.querySelector('[data-send-area]').hasAttribute('data-unready')", 30_000);
  assert.equal(await browser.evaluate("document.querySelector('[data-send-area] [data-framed-control=\"later\"]').textContent"), "放弃发送", "leaving it here is for good, and the button says so");
  await browser.click("[data-send-area] [data-framed-control=\"later\"]");
  await waitFor(`${row("3")}?.querySelector('[data-wf-read]')`, 20_000);
  // Opened again it is no card any more: it says that nothing went out, and what had been written.
  assert.ok((await evaluate<string>(`${row(first)}.querySelector('.wf-item__row').textContent`)).endsWith(words("workflows.item.left")));
  await click(`[data-wf-item="${first}"] .wf-item__row`);
  await waitFor(`${row(first)}.textContent.includes("给林夏的回信")`, 20_000);
  const read = await evaluate<string>(`${row(first)}.textContent`);
  assert.ok(read.includes(words("workflows.result.not-sent")) && read.includes("可以吗") && !await evaluate(`!!${row(first)}.querySelector('[data-wf-send]')`), read);
  await click(`[data-wf-item="3"] .wf-item__row`);
  await waitFor(`${row("3")}?.querySelector('[data-wf-read]')`, 20_000);
  assert.equal(await evaluate(`${row("3")}.querySelector('[data-wf-read]').value`), "可以带孩子来");
  await click("[data-wf=stop]");
  await waitFor("document.querySelector('[data-wf=start]')", 20_000);
  people = [...people, { id: "4", name: "新来的", note: "好" }];
  await click("[data-wf=start]");
  await waitFor(`${row("4")}?.querySelector('[data-mark=done]') && ${row("3")}?.querySelector('[data-wf-read]')`, 20_000);
  const { items: [last] } = await web.get<{ items: { run_id: string }[] }>(`${path}/${workflow.workflow_id}/runs`), { items } = await web.get<RunView>(`${path}/runs/${last!.run_id}`);
  assert.deepEqual(items[EACH]!.map(one => [one.id, one.state]), [["3", "waiting"], ["4", "done"]], "what was done or left out is not taken again");

  // Put together by hand: what is done first for each thing reads the thing itself, never its number or how many were done.
  const { workflow: empty } = await web.post<{ workflow: Workflow }>(path, { title: "空的", steps: [
    { step_id: "step-read1", type: "ability", title: "查报名", group: "报名表", action: { capability_id: "fixture.desk.answers", provider_id: DESK_PROVIDER }, input: {} }, { step_id: EACH, type: "each", uses: [{ step: "step-read1", path: "items" }], steps: [] }] });
  const inside = async () => { const { workflow: now } = await web.get<{ workflow: Workflow }>(`${path}/${empty.workflow_id}`), each = now.steps[1]!; return each.type === "each" ? each.steps.map(step => [step.type, step.type === "ability" ? [] : step.uses]) : []; };
  const settledAs = async (want: unknown) => { for (const end = Date.now() + 10_000; ; await new Promise(resolve => setTimeout(resolve, 50))) { const now = await inside(); if (JSON.stringify(now) === JSON.stringify(want) || Date.now() > end) return assert.deepEqual(now, want); } };
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${WORKFLOWS_PLUGIN_ID}&openItem=${empty.workflow_id}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS_PLUGIN_ID);
  const adds = async (own: string) => { await waitFor(`document.querySelector('[data-wf=add][data-inside="${EACH}"]')`, 20_000); await click(`[data-wf=add][data-inside="${EACH}"]`); await waitFor(`document.querySelector('.wf-pop [data-wf=choose-own][data-own=${own}]')`); await click(`.wf-pop [data-wf=choose-own][data-own=${own}]`); };
  // Switching lists replaces the previous source. An each step reads exactly one list.
  for (const pathName of ["other", "items"]) {
    const source = '[data-wf-step="step-each1"] [data-wf=word][data-about="value:uses"]';
    await waitFor(`document.querySelector('${source}')`, 20_000);
    await click(source);
    const to = `.wf-pop [data-wf=take][data-path="${pathName}"]`;
    await waitFor(`document.querySelector('${to}')`);
    await click(to);
    for (const end = Date.now() + 10_000; ; await new Promise(resolve => setTimeout(resolve, 50))) {
      const { workflow: now } = await web.get<{ workflow: Workflow }>(`${path}/${empty.workflow_id}`), each = now.steps[1]!;
      assert.equal(each.type, "each");
      if (each.uses[0]?.path === pathName || Date.now() > end) {
        assert.deepEqual(each.uses, [{ step: "step-read1", path: pathName }]);
        break;
      }
    }
  }
  await adds("judge");
  await settledAs([["judge", [{ step: EACH, path: "item.name" }]]]);
  assert.equal(await evaluate("document.querySelector('.wf-problem') === null"), true, "nothing is wrong with what the page itself chose");
  await click('[data-wf-step="step-each1"] .wf-paths [data-wf=word][data-about=how]');
  await waitFor("document.querySelector('.wf-pop [name=than]')");
  const room = await evaluate<number>("(() => { const box = document.querySelector('.wf-pop [name=than]'), style = getComputedStyle(box); return box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight); })()");
  assert.ok(room >= 48, `what it is compared with can be read while it is typed: ${room}`);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await adds("ai");
  await settledAs([["judge", [{ step: EACH, path: "item.name" }]], ["ai", [{ step: EACH, path: "item" }]]]);

  // A real plugin's list: what the person said is on its line and whole under it, by the names that plugin gave, and nothing of what is kept beside it.
  const form = async <T>(action: string, input: object) => await host.actionClient(reference).invoke(await host.localPersonContext(reference), { capability_id: `form.${action}`, provider_id: FORM_PLUGIN_ID }, input) as T;
  const { form: { id } } = await form<{ form: { id: string } }>("create", { title: "周六报名" });
  const { form: { questions } } = await form<{ form: { questions: { id: string }[] } }>("update", { id, questions: [{ id: "who", type: "text", title: "怎么称呼", required: true, order: 0 }, { id: "ask", type: "text", title: "想问的", required: false, order: 1 }] });
  await form("publish", { id });
  await form("submit", { id, answers: { [questions[0]!.id]: "林夏", [questions[1]!.id]: "想问能不能带孩子来" } });
  const { workflow: real } = await web.post<{ workflow: Workflow }>(path, { title: "看报名", steps: [
    { step_id: "step-read1", type: "ability", title: "查看答卷", group: "Forms", action: { capability_id: "form.results", provider_id: FORM_PLUGIN_ID }, input: { id: { value: id } } },
    { step_id: EACH, type: "each", uses: [{ step: "step-read1", path: "items" }], steps: [{ step_id: "step-look1", type: "review", uses: [{ step: EACH, path: "item.answered" }] }] }] });
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${WORKFLOWS_PLUGIN_ID}&openItem=${real.workflow_id}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS_PLUGIN_ID);
  await waitFor("document.querySelector('[data-wf=start]')", 20_000);
  await click("[data-wf=start]");
  await waitFor("document.querySelector('[data-wf=each-answer][data-answer=all]')", 20_000);
  await click("[data-wf=each-answer][data-answer=all]");
  await waitFor("document.querySelector('.wf-facts')", 20_000);
  const line = await evaluate<string>("document.querySelector('.wf-item__title').textContent"), under = await evaluate<string>("document.querySelector('.wf-facts').textContent");
  assert.deepEqual([line.startsWith("林夏"), line.includes("想问的：想问能不能带孩子来"), under.includes("想问的：想问能不能带孩子来")], [true, true, true], `${line} / ${under}`);
  assert.doesNotMatch(line + under, /preview|\{|T\d\d:/u);
});
