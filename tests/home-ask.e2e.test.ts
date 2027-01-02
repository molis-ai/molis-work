import assert from "node:assert/strict";
import test from "node:test";
import { pageText } from "./fixtures/page-text.js";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { BAR, BAR_FIELD, sayBelow, sendBelow } from "./fixtures/home-box.js";
import { STEADY_MS } from "./fixtures/steady-press.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

// Asking on the page itself (decision 132). The model's answers are given here in place of the Host's, so what is checked is what the page
// does with them: a suggestion saves nothing until it is agreed to, and what a drawn block asks for runs only on the person's own press.

test("the home input can queue a change or interrupt a drawing without forgetting the earlier instructions", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] }); if (!b) return;
  const project = b.projectId!, ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project });
  const client = typedActionClient(b.localHost!.actionClient(ref)), me = await b.localHost!.localPersonContext(ref);
  await client.invoke(me, todoActions.create, { title: "准备周末活动" });
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await b.waitFor(`document.querySelector('[data-home-row]') && !document.querySelector('[data-home-control="adjust"]').hidden`, 25_000);
  await b.evaluate(`(() => {
    const original = globalThis.fetch;
    globalThis.draws = []; globalThis.saves = [];
    globalThis.fetch = async (url, init) => {
      const body = typeof init?.body === "string" && String(url).includes("surface-home") ? JSON.parse(init.body) : {};
      if (body.draw) {
        const number = globalThis.draws.push(body.draw);
        if (number === 1) await new Promise(resolve => { globalThis.firstAnswer = resolve; });
        return Response.json({ name: "活动", html: "<p>" + number + "</p>", css: "", js: "" });
      }
      const saved = await original(url, init);
      if (saved.ok && body.layout?.change === "save") {
        for (const piece of body.layout.pieces ?? []) if (piece.content.kind === "page" && piece.content.html) globalThis.saves.push(piece.content.html);
      }
      return saved;
    };
  })()`);
  await b.click('[data-home-control="adjust"]');
  await b.click('[data-home-control="add:page"]');
  const block = pageText("zh")("workbench.home.draw.this");
  const send = async (text: string, mode?: "after-run" | "interrupt") => {
    await sayBelow(b, block, text);
    if (mode) {
      await b.click(`${BAR} [data-compose-menu-toggle]`);
      await b.click(`${BAR} [data-composer-delivery=${mode}]`);
    }
    await sendBelow(b);
    await b.waitFor(`document.querySelector('${BAR_FIELD}').value === ""`);
  };
  await send("显示活动倒计时");
  await b.waitFor("!!globalThis.firstAnswer");
  await send("字再大些", "after-run");
  assert.equal(await b.evaluate("globalThis.draws.length"), 1);
  await send("改成蓝色", "interrupt");
  await b.waitFor("globalThis.saves.length === 2");
  await b.evaluate("globalThis.firstAnswer()");
  await b.waitFor(`!document.querySelector('${BAR} [data-composer-stop]')`);
  assert.deepEqual(await b.evaluate("globalThis.draws.map(d => [d.request, d.previous_requests ?? [], d.current?.html ?? null])"), [
    ["显示活动倒计时", [], null], ["改成蓝色", ["显示活动倒计时"], null], ["字再大些", [], "<p>2</p>"],
  ]);
  assert.deepEqual(await b.evaluate("globalThis.saves"), ["<p>2</p>", "<p>3</p>"]);
});

test("a suggestion stands on the page before it is saved, one change can be left out, and a drawn block changes a to-do only after the person agrees", { timeout: 150_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] }); if (!b) return;
  const project = b.projectId!, todo = builtinPluginUuid("todo"), endpoint = `/projects/${project}/api/host/surface-home`;
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project }), client = typedActionClient(b.localHost!.actionClient(ref)), me = await b.localHost!.localPersonContext(ref);
  const { item } = await client.invoke(me, todoActions.create, { title: "给投影仪买备用灯泡" });
  const saved = async () => (await b.evaluate(`molisWorkRequest(${JSON.stringify(endpoint)}, { method: "POST", body: { layout: { change: "read" } } })`) as HomeLayoutState).layout;
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await b.waitFor(`document.querySelector('[data-home-row]') && !document.querySelector('[data-home-control="adjust"]').hidden`, 25_000);
  const provider = (await b.localHost!.actionClient(ref).discover(me)).find(view => view.capability_id === todoActions.create.capability_id)!.provider.provider_id;
  const piece = { name: "看板", html: '<button id="go">完成</button><p id="said"></p>', css: "#go { color: var(--ink) }", js: `
    const said = document.getElementById("said"), api = window.molisCustomBlock, ask = () => api.invokeAction({ provider_id: ${JSON.stringify(provider)}, capability_id: ${JSON.stringify(todoActions.create.capability_id)} }, { title: "从块里加的" }).then(() => "done", error => error.code);
    ask().then(result => { said.dataset.unasked = result; });
    document.getElementById("go").addEventListener("click", () => ask().then(result => { said.textContent = result; }));` };
  const waiting = "A  首页\nB";
  await b.evaluate(`(() => { const send = globalThis.fetch, piece = ${JSON.stringify(piece)};
    globalThis.fetch = async (address, init) => { const body = typeof init?.body === "string" && String(address).includes("surface-home") ? JSON.parse(init.body) : {};
      if (body.arrange?.request === "排不出来") return new Response(JSON.stringify({ error: "x", code: "models.unavailable" }), { status: 503, headers: { "content-type": "application/json" } });
      if (body.arrange?.request === ${JSON.stringify(waiting)}) await new Promise(resolve => { globalThis.finishArrangement = resolve; });
      const answer = body.arrange ? (() => { const at = name => body.arrange.places.find(place => place.kind === name).ref; globalThis.asked = body.arrange; return { blocks: [{ ref: at("plugin"), width: 3, look: "card" }], in_order: true, away: [at("since")], why: "待办放最前。" }; })() : body.draw ? piece : null;
      if (body.arrange) await globalThis.holding;
      return answer ? new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } }) : send(address, init); }; })()`);
  await b.click('[data-home-control="adjust"]');
  const before = await saved();
  await sayBelow(b, "自定义首页", waiting);
  await sendBelow(b);
  await b.waitFor(`globalThis.finishArrangement && document.querySelector('${BAR_FIELD}').value === ""`);
  await b.click('[data-home-control="layout:done"]');
  await b.evaluate("globalThis.finishArrangement()");
  await b.click('[data-home-control="adjust"]');
  await b.waitFor(`document.querySelector('${BAR_FIELD}')?.value === ${JSON.stringify(waiting)}`);
  assert.deepEqual(await saved(), before);
  await b.evaluate(`document.querySelector('${BAR_FIELD}').select()`);
  await b.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, b.sessionId);
  await b.waitFor(`document.querySelector('${BAR_FIELD}').value === ""`);
  // Nothing comes of it: the page says so, and the words are back where they were written.
  await sayBelow(b, "自定义首页", "排不出来");
  const plugin = `[data-home-cell="plugin:${todo}"]`;
  const title = await b.evaluate<string>(`document.querySelector('${plugin} .home-cell__title').textContent.trim()`);
  assert.ok(title);
  await sendBelow(b);
  await b.waitFor(`document.querySelector('.home-ask [role=alert]') && document.querySelector('${BAR_FIELD}').value === "排不出来"`, 10_000);
  // Its tag leads to the Assistant and back, with the page still being customized; what was written for the page waits there.
  const receive = async (name: string) => { await b.click("[data-assistant-composer] :is([data-composer-receiver], [data-composer-add])"); await b.waitFor("document.querySelector('[data-assistant-send-to]').matches(':popover-open')");
    await b.evaluate(`[...document.querySelectorAll("[data-assistant-send-to] [role=menuitemradio]")].find(item => item.textContent.includes(${JSON.stringify(name)})).click()`); };
  await receive("助理");
  await b.waitFor(`!document.querySelector('${BAR}') && document.querySelector('[data-home-control="layout:done"]') && document.querySelector("[data-assistant-composer] .mw-composer__input").value === ""`);
  await b.click('[data-home-control="layout:done"]'); await b.click('[data-home-control="adjust"]');
  await b.waitFor(`document.querySelector('${BAR_FIELD}')?.value === "排不出来"`, 10_000);
  await b.evaluate(`document.querySelector('${BAR_FIELD}').select()`); await b.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, b.sessionId);
  // One press on a suggestion says it; they are in the box, and only while it is empty.
  await b.waitFor(`document.querySelectorAll('${BAR} .mw-composer__box > .mw-composer__next [data-ix-step-id]').length === 3`);
  await sayBelow(b, "自定义首页", "待");
  assert.equal(await b.evaluate(`document.querySelector('${BAR} .mw-composer__next')`), null, "writing puts them away");
  await b.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, b.sessionId);
  await b.click(`${BAR} .mw-composer__next [data-ix-step-id="1"]`);
  await b.waitFor(`document.querySelector('[data-home-control="ask:agree"]')`);
  assert.equal(await b.evaluate("globalThis.asked.request"), pageText("zh")("workbench.home.ask.idea-first", { name: title }));
  await b.click('[data-home-control="ask:drop"]');
  await b.waitFor(`!document.querySelector('[data-home-control="ask:agree"]')`);
  await sayBelow(b, "自定义首页", "待办放最前");
  assert.equal(await b.evaluate("document.querySelectorAll('[data-home-groups] :is(input, textarea)').length"), 0, "the page has no second box to say it in");
  await sendBelow(b);
  await b.waitFor(`document.querySelector('[data-home-control="ask:agree"]')`);
  assert.equal(await b.evaluate("globalThis.asked.request"), "待办放最前");
  assert.equal(await saved(), null, "a suggestion is only shown");
  await b.waitFor(`document.activeElement?.dataset.homeControl === "ask:agree" && document.querySelector('${BAR_FIELD}').value === ""`);
  assert.equal(await b.evaluate(`document.querySelector('${plugin}').dataset.homeWidth`), "3");
  const chips = await b.evaluate(`[...document.querySelectorAll(".home-ask__change")].map(chip => chip.textContent)`) as string[], shown = chips.findIndex(chip => chip.includes(pageText("zh")("workbench.home.ask.change-changed", { name: title })));
  assert.ok(shown >= 0, chips.join());
  await b.click(`[data-home-control="ask:leave:${shown}"]`);
  await b.waitFor(`document.querySelector('${plugin}').dataset.homeWidth === "6"`);
  await b.click('[data-home-control="ask:agree"]');
  await b.waitFor(`!document.querySelector('[data-home-control="ask:agree"]') && document.querySelector('[data-home-control="layout:undo"]')`);
  assert.equal((await saved())!.blocks.find(block => block.id === `plugin:${todo}`)?.width, undefined, "the change that was left out is not in what was saved");

  // The answer comes while the page is out of sight: it stands there when the person is back.
  const away = (gone: boolean) => b.evaluate(`document.querySelector('[data-work-surface="home"]').hidden = ${gone}`);
  await b.evaluate("globalThis.holding = new Promise(resolve => { globalThis.answerNow = resolve; }); true");
  await sayBelow(b, "自定义首页", "待办放中间");
  await sendBelow(b);
  await b.waitFor("globalThis.asked.request === '待办放中间'");
  await away(true); await b.waitFor("!document.querySelector('[data-home-cell]')");
  await b.evaluate("globalThis.answerNow(); globalThis.holding = undefined; new Promise(resolve => setTimeout(resolve, 300))");
  await away(false);
  await b.waitFor(`document.querySelector('[data-home-control="ask:agree"]') && document.querySelector('.home-edit__why')?.textContent.includes("待办放最前")`, 15_000);
  assert.equal(await b.evaluate("document.querySelectorAll('.home-ask [role=alert]').length"), 0);
  await b.click('[data-home-control="ask:drop"]');
  await b.waitFor(`!document.querySelector('[data-home-control="ask:agree"]')`);

  await b.click('[data-home-control="add:page"]');
  await sayBelow(b, pageText("zh")("workbench.home.draw.this"), "一个看板");
  await sendBelow(b);
  await b.waitFor("document.querySelector('.home-custom-block__frame')", 15_000);
  await b.click('[data-home-control="layout:done"]');
  await b.waitFor(`!document.querySelector('${BAR}')`, 10_000);
  const titles = async () => (await client.invoke(me, todoActions.list, { view: "all" })).items.map((row: { title: string }) => row.title);
  assert.equal(await b.evaluate("document.querySelectorAll('[data-home-asked]').length"), 0, "C-08: a block that asks by itself, with nobody pressing anything, gets no question on the page");
  const press = async (settled = true) => {
    await b.waitFor("document.querySelector('.home-custom-block__frame')?.style.height", 10_000);
    // A press goes to where the block was last drawn: scrolled and pressed in one go, it would land on the place the block had before.
    await b.evaluate(`(async () => { document.querySelector('.home-custom-block__frame').scrollIntoView({ block: 'center' }); for (let left = 5; left; left--) await new Promise(requestAnimationFrame); })()`);
    const at = await b.evaluate(`(() => { const { left, top } = document.querySelector('.home-custom-block__frame').getBoundingClientRect(); return { x: left + 20, y: top + 12 }; })()`) as { x: number; y: number };
    for (const type of ["mousePressed", "mouseReleased"]) await b.command("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }, b.sessionId);
    await b.waitFor("document.querySelector('[data-home-asked]')", 10_000);
    // The question has to have stood where it is before a press answers it.
    if (settled) {
      const movedAt = await b.evaluate(`(() => { document.querySelector('[data-home-asked] [data-ix-action="run"]').scrollIntoView({ block: "center" }); return performance.now(); })()`) as number;
      await b.waitFor(`performance.now() >= ${movedAt + STEADY_MS + 200}`);
    }
  };
  await press(false);
  await b.click('[data-home-asked] [data-ix-action="run"]');
  await b.waitFor("document.querySelector('[data-home-asked-again]')?.textContent.trim()");
  assert.deepEqual(await titles(), [item.title], "C-08: the last of a few quick presses in the block is no answer to what has just come up under it");
  await b.click('[data-home-asked] [data-ix-action="dismiss"]');
  await b.waitFor("!document.querySelector('[data-home-asked]')");
  await press();
  assert.match(await b.evaluate("document.querySelector('[data-home-asked]').textContent") as string, /从块里加的/u, "the card shows exactly what would run");
  await b.evaluate(`document.querySelector('[data-home-asked] [data-ix-action="run"]').click()`);
  assert.deepEqual(await titles(), [item.title], "C-08: a press that no person made runs nothing");
  await b.click('[data-home-asked] [data-ix-action="dismiss"]');
  await b.waitFor("!document.querySelector('[data-home-asked]')");
  assert.deepEqual(await titles(), [item.title]);
  await press();
  await b.click('[data-home-asked] [data-ix-action="run"]');
  await b.waitFor("!document.querySelector('[data-home-asked]')", 10_000);
  assert.deepEqual((await titles()).sort(), ["从块里加的", item.title].sort());

  // The page follows what was just made before the next press: a list that grows above the block moves it.
  await b.waitFor("[...document.querySelectorAll('[data-home-row]')].some(row => row.textContent.includes('从块里加的'))", 15_000);
  // Done, and the answer never arrived: the page says it is not known, and there is nothing left to press that would do it twice.
  await b.evaluate(`(() => { const send = globalThis.fetch; globalThis.fetch = async (address, init) => { const answer = await send(address, init); return typeof init?.body === "string" && JSON.parse(init.body).run ? new Response(JSON.stringify({ error: "x", code: "actions.outcome_unknown", recovery: "check_result" }), { status: 502, headers: { "content-type": "application/json" } }) : answer; }; })()`);
  await press();
  await b.click('[data-home-asked] [data-ix-action="run"]');
  await b.waitFor("!document.querySelector('[data-home-asked]') && document.querySelector('[data-home-cell] > .home-ask__trouble[role=alert]')", 10_000);
  assert.equal((await titles()).length, 3, "it ran once");
});
