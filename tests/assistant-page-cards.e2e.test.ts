import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import type { AssistantCard, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { openWork, readWork, sendBrowser } from "./fixtures/assistant-send-journey.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { asideReply } from "./fixtures/ending-review.js";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";

// W2-18-PAGE-CARDS-01: two actual page offers share a work; rendering one cannot remove its sibling.
test("W2-18-PAGE-CARDS-01: both page cards remain visible and executing or ignoring each survives rereading", { timeout: 90_000 }, async t => {
  // The cards record into Todo, a plugin of the project since batch 108.
  const browser = await sendBrowser(t, false, ["pages", "todo"]); if (!browser) return;
  const offer = (title: string, work?: string) => browser.evaluate<{ work_id: string; card: AssistantCard }>(`fetch('/projects/${browser.projectId}/api/assistant/cards', {
    method: 'POST', headers: molisWorkControlHeaders(), body: JSON.stringify({ message_id: crypto.randomUUID(), source: { surface: 'pages', title: 'Pages' },
      ${work ? `work_id: ${JSON.stringify(work)},` : ""} card: { title: ${JSON.stringify(title)}, summary: '把选中的文字记到待办', reference: { capability_id: 'todo.items.create', version: 1, provider_id: 'e09bb1cc-e709-492a-a1f8-b27ed89514c8' },
        input: { title: ${JSON.stringify(title)} } } })
  }).then(async r => { const body = await r.json(); if (!r.ok) throw new Error(JSON.stringify(body)); return body; })`);
  const first = await offer("执行第一张页面卡"), second = await offer("忽略第二张页面卡", first.work_id);
  assert.equal(second.work_id, first.work_id);
  assert.deepEqual((await readWork(browser, first.work_id)).cards.map(card => card.status), ["ready", "ready"]);
  await openWork(browser, first.work_id);
  await browser.waitFor("document.querySelector('[data-assistant-thread] > [data-card]')");
  const cards = () => browser.evaluate<Array<[string, string]>>("[...document.querySelectorAll('[data-assistant-thread] > [data-card]')].map(node => [node.dataset.card, node.dataset.status])");
  assert.deepEqual(await cards(), [[first.card.card_id, "ready"], [second.card.card_id, "ready"]], "both Host cards must be reachable in the same work");
  const savedTodos = () => {
    const store = openTodoStore(browser.homeDirectory, undefined, browser.projectId!);
    try { return store.list({ actor: "user", actorId: "web-user" }).map(todo => todo.title); }
    finally { store.close(); }
  };
  assert.ok(!savedTodos().includes("执行第一张页面卡"), "placing a card performs no business action");
  await browser.click(`[data-assistant-thread] > [data-card="${first.card.card_id}"] [data-ix-action="run"]`);
  await browser.waitFor(`document.querySelector('[data-assistant-thread] > [data-card="${first.card.card_id}"]')?.dataset.status === 'done'`);
  assert.deepEqual(await cards(), [[first.card.card_id, "done"], [second.card.card_id, "ready"]], "executing the first leaves the second ready");
  assert.equal(savedTodos().filter(title => title === "执行第一张页面卡").length, 1);
  await browser.click(`[data-assistant-thread] > [data-card="${second.card.card_id}"] [data-ix-action="dismiss"]`);
  await browser.waitFor(`!document.querySelector('[data-assistant-thread] > [data-card="${second.card.card_id}"]')`);
  assert.deepEqual((await readWork(browser, first.work_id)).cards.map(card => [card.card_id, card.status]), [[first.card.card_id, "done"], [second.card.card_id, "dismissed"]]);
  assert.ok(!savedTodos().includes("忽略第二张页面卡"), "ignoring the second performs no business action");
  await browser.reloadPage();
  await browser.waitFor(`document.querySelector('[data-assistant-thread] > [data-card="${first.card.card_id}"]')?.dataset.status === 'done'`);
  assert.deepEqual(await cards(), [[first.card.card_id, "done"]], "rereading keeps the executed card and omits only the dismissed sibling");
  assert.equal(savedTodos().filter(title => title === "执行第一张页面卡").length, 1, "rereading never repeats the action");
});

function turn(tool?: { name: string; input: unknown }, text = "好的。"): string {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture-model", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: `call-${Math.random().toString(36).slice(2)}`, name: tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return events.join("");
}

type Stop = { where: string; name: string; action: string; visible: boolean; ring: boolean; zone: string; geo: string };
const SUGGESTED = "另记一条：买咖啡豆", CONFIRMED = "整理周报";

// BL-033 (specs/archive/system-assistant/implementation.md §14 「未做」): a confirmation card and a suggestion card in one
// conversation, walked with Tab, Shift+Tab and Enter only — real key events, no scripted focus.
test("BL-033: Tab and Shift+Tab walk through a confirmation card and a suggestion card, and Enter on one leaves the other reachable", { timeout: 150_000 }, async t => {
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const { runWithMolisWorkHome, resetSecretStoreCache } = await import("@molis-ai/molis-work-storage");
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (prior === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior; resetSecretStoreCache(); });
  // The round proposes a ready Todo card, then asks to write another Todo item, which the Host holds for the person.
  let turns = 0;
  const model = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8"), aside = asideReply(raw);
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (aside) { res.end(turn(undefined, aside)); return; }
    const index = turns++, todo = { capability_id: "todo.items.create", version: 1, provider_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" };
    if (index === 0) res.end(turn({ name: "suggest-action", input: { ...todo, title: SUGGESTED, summary: "建议另记一条待办", input: { title: SUGGESTED } } }));
    else if (index === 1) res.end(turn({ name: "change-capability", input: { ...todo, input: { title: CONFIRMED } } }));
    else res.end(turn());
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  const address = model.address(); assert.ok(address && typeof address !== "string");
  const prepareHome = async (homeDirectory: string) => {
    await runWithMolisWorkHome(homeDirectory, () => withMolisWorkProjectCatalog({ homeDirectory }, catalog => {
      const connection = withConnectorConnections(homeDirectory, store => { const created = store.createToken({ serviceId: "model-api", displayName: "local-only", token: "fixture-local-model-key" }); store.assertTarget(created.connection_id, "model-api", `http://127.0.0.1:${address.port}`); return created; });
      catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "local-only", display_name: "本机 HTTP 模型", base_url: `http://127.0.0.1:${address.port}`, api_format: "anthropic-messages", models: [{ model_id: "fixture-model", enabled: true }] });
    }));
  };
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { prepareHome, projectPlugins: ["todo"] }); if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, projectId, homeDirectory } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 640, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${encodeURIComponent(`/projects/${projectId}/`)}` }, sessionId));
  const key = async (name: "Tab" | "Enter", shift = false) => {
    const code = name === "Tab" ? 9 : 13, modifiers = shift ? 8 : 0;
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code, modifiers, ...(name === "Enter" ? { text: "\r" } : {}) }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code, modifiers }, sessionId);
    await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))");
  };
  await click("[data-assistant-composer] .mw-composer__input");
  await command("Input.insertText", { text: "记一下：" + CONFIRMED }, sessionId);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 }, sessionId);
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 }, sessionId);
  await waitFor("Boolean(document.querySelector('[data-assistant-thread] [data-review] [data-assistant-decision=approve]')) && Boolean(document.querySelector('[data-assistant-thread] [data-card] [data-ix-action=run]'))", 40_000);
  const workId = await evaluate<string>(CURRENT_WORK);
  const thisWork = () => evaluate<AssistantWorkView>(`fetch('/api/assistant/works/${workId}').then(r => r.json())`);
  const todos = () => { const store = openTodoStore(homeDirectory, undefined, projectId!); try { return store.list({ actor: "user", actorId: "web-user" }).map(todo => todo.title); } finally { store.close(); } };

  // Where focus is, read only (never moved by script): which card, which control, whether it is on screen and inside the conversation's view.
  const here = () => evaluate<Stop>(`(() => { const a = document.activeElement, card = a?.closest('[data-review], [data-card]'), box = a.getBoundingClientRect();
    const view = a.closest('.assistant-thread')?.getBoundingClientRect();
    const visible = box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth
      && (!view || (box.top >= view.top - 1 && box.bottom <= view.bottom + 1));
    const where = card ? (card.dataset.review ? 'confirm' : 'suggest') : a.closest('[data-assistant-composer]') ? 'composer' : a.closest('[data-assistant-thread]') ? 'thread' : a.closest('[data-assistant-panel]') ? 'panel' : a === document.body ? 'body' : 'page';
    return { where, name: (a.getAttribute('aria-label') || a.textContent || a.tagName).replace(/\\s+/g, ' ').trim().slice(0, 48),
      action: a.dataset.ixAction || a.dataset.assistantDecision || (a.tagName === 'SUMMARY' ? 'summary' : a.tagName.toLowerCase()), visible, ring: a.matches(':focus-visible'),
      zone: [...(a.closest('[data-assistant-thread]')?.children || [])].find(child => child.contains(a))?.className.split(' ')[0] || '',
      geo: [box.top, box.bottom, view?.top, view?.bottom, innerHeight].map(n => n === undefined ? '-' : Math.round(n)).join('/') }; })()`);
  const walk = async (shift: boolean, until: (stop: Stop, all: Stop[]) => boolean, limit = 60) => {
    const stops: Stop[] = [];
    for (let step = 0; step < limit; step++) { await key("Tab", shift); const stop = await here(); stops.push(stop); if (until(stop, stops)) return stops; }
    assert.fail(`walk did not end: ${JSON.stringify(stops)}`);
  };
  // The order actually walked goes into the test's diagnostics (the evidence written into BL-033's tombstone).
  const show = (label: string, stops: Stop[]) => { t.diagnostic(`[BL-033] ${label}\n` + stops.map((s, i) => `${String(i + 1).padStart(2)}. ${s.where.padEnd(8)} ${s.action.padEnd(10)} ${s.visible ? "visible" : "HIDDEN "} ${s.ring ? "ring" : "NO-RING"} ${s.zone.padEnd(22)} ${s.geo.padEnd(20)} ${s.name}`).join("\n")); };
  const onCards = (stops: Stop[]) => stops.filter(stop => stop.where === "confirm" || stop.where === "suggest").map(stop => `${stop.where}:${stop.action}`);
  const seen = (label: string, stops: Stop[]) => { show(label, stops); for (const stop of stops) assert.ok(stop.visible && stop.ring, `${label}: every stop is on screen with its focus ring: ${JSON.stringify(stop)}`); };
  const state = async () => { const view = await thisWork(); return { cards: view.cards.map(card => [card.title, card.status]), reviews: view.reviews.length, todos: todos() }; };

  // Start in front of the cards: a pointer press on the person's own message (not a control) sets where Tab begins.
  await click("[data-assistant-thread] [data-round] .assistant-msg--user");
  const ORDER = ["suggest:run", "suggest:dismiss", "confirm:summary", "confirm:approve", "confirm:reject", "confirm:button"];
  const forward = await walk(false, stop => stop.where === "composer");
  seen("forward (Tab)", forward);
  assert.deepEqual(onCards(forward), ORDER, "Tab goes through the suggestion, then the confirmation, each control once, in reading order");
  const backward = await walk(true, (stop, all) => all.some(s => s.where === "confirm" || s.where === "suggest") && !["confirm", "suggest"].includes(stop.where));
  seen("backward (Shift+Tab)", backward);
  assert.deepEqual(onCards(backward), [...ORDER].reverse(), "Shift+Tab walks the same stops in reverse");
  assert.deepEqual(backward.map(stop => stop.name), forward.slice(0, -1).reverse().map(stop => stop.name), "and every stop outside the cards too");
  assert.deepEqual(await state(), { cards: [[SUGGESTED, "ready"]], reviews: 1, todos: [] }, "walking never acts");
  // The held write is this conversation's own work waiting: its confirmation card is right here (and by now the line has long read it waiting: the walks took dozens of reads), so the conversation carries no
  // 「去处理」 row pointing back at itself (WLN-06 rows are for other tasks; #2450 shows them in any conversation in front).
  assert.equal(await evaluate<number>("document.querySelectorAll('[data-assistant-thread] [data-waiting-task]').length"), 0, "no 去处理 row for the conversation's own waiting work");

  // Enter on the suggestion's run: that card runs once; focus stays on it; the confirmation stays held and reachable both ways.
  await key("Tab"); assert.equal(`${(await here()).where}:${(await here()).action}`, "suggest:run");
  await key("Enter");
  await waitFor(`document.querySelector('[data-assistant-thread] [data-card]')?.dataset.status === 'done' && document.activeElement !== document.body`, 20_000);
  const afterRun = await here(); show("after Enter on the suggestion's run", [afterRun]);
  assert.ok(afterRun.where === "suggest" && afterRun.visible && afterRun.ring, `focus stays on the card it ran: ${JSON.stringify(afterRun)}`);
  assert.deepEqual(await state(), { cards: [[SUGGESTED, "done"]], reviews: 1, todos: [SUGGESTED] }, "one Enter ran that card only");
  const toConfirm = await walk(false, stop => stop.action === "approve" || stop.where === "composer");
  seen("Tab from there to the confirmation", toConfirm);
  assert.equal(`${toConfirm.at(-1)!.where}:${toConfirm.at(-1)!.action}`, "confirm:approve");
  seen("Shift+Tab back to the suggestion", await walk(true, stop => stop.where === "suggest" || stop.zone.includes("assistant-ix") || stop.where === "thread"));
  await walk(false, stop => stop.action === "approve" || stop.where === "composer");

  // Enter on 允许执行: only the held write runs; the card that ran is left as it was and still reached by Shift+Tab.
  await key("Enter");
  await waitFor("!document.querySelector('[data-assistant-thread] [data-review]') && document.activeElement !== document.body", 20_000);
  const afterApprove = await here(); show("after Enter on 允许执行", [afterApprove]);
  assert.ok(afterApprove.where === "composer" && afterApprove.visible && afterApprove.ring, `the confirmation leaves; focus goes back to the input: ${JSON.stringify(afterApprove)}`);
  for (let wait = 0; wait < 100 && (await thisWork()).work.state !== "completed"; wait++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(await state(), { cards: [[SUGGESTED, "done"]], reviews: 0, todos: [SUGGESTED, CONFIRMED] }, "one Enter approved that write only");
  // The work line hears of the completion after the API does: its card redraws the task's row (live → done, 停止 goes) and a row
  // focused at that moment is replaced. Walk once the line has caught up, as a person's next Shift+Tab would.
  await waitFor(`!document.querySelector('[data-assistant-panel] .work-task-row[data-state="live"]')`, 20_000);
  const back = await walk(true, stop => stop.where === "suggest" || stop.where === "thread");
  seen("Shift+Tab from the input back to the suggestion", back);
});
