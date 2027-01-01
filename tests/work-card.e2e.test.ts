import assert from "node:assert/strict";
import test from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { HomePiece, HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { datasetActions } from "@molis-ai/molis-work-plugin-dataset";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { connectorAssistantModel, untilSetup, type ScriptedCall } from "./fixtures/connector-assistant-model.js";
import { enablePersonalPlugin, openGoalBrowser } from "./fixtures/goal-browser.js";
import { testProjectReference } from "./fixtures/test-home.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

test("a personal work card shown in a project reads its rows and figures there in personal space, and opens the original item", { timeout: 120_000 }, async t => {
  const calls: ScriptedCall[] = [];
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo", "dataset"],
    prepareHome: async home => { await connectorAssistantModel(t, home, (_body, turn) => calls[turn - 1] ?? "已整理。"); } });
  if (!b) return;
  for (const name of ["todo", "dataset"]) await enablePersonalPlugin(b.web, builtinPluginUuid(name));
  const ref = await testProjectReference(b.localHost!, b.homeDirectory)("personal"), me = await b.localHost!.localPersonContext(ref);
  const client = typedActionClient(b.localHost!.actionClient(ref));
  const { item } = await client.invoke(me, todoActions.create, { title: "核对个人报名" });
  const { dataset } = await client.invoke(me, datasetActions.create, { title: "个人报名表" });
  calls.push({ name: "suggest-action", input: { title: "报名进度", summary: "已整理。", items: [
    { subject_kind: "todo_item", subject_id: item.id },
    { plugin_id: builtinPluginUuid("dataset"), block_id: "figure", subject_kind: "dataset", subject_id: dataset.id },
  ] } });
  const { work } = await b.web.post<{ work: { work_id: string } }>("/api/assistant/send", { text: "核对报名人数", request_id: "req-personal-card-01", scope: "personal" });
  await untilSetup(async () => {
    const view = await b.web.get<{ work: { state: string }; work_cards?: unknown[] }>("/api/assistant/works/" + work.work_id);
    if (view.work.state === "completed") { assert.equal(view.work_cards?.length, 1); return true; }
  }, "the personal work to finish");
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId }, b.sessionId));
  await b.waitFor("document.querySelector('[data-assistant-composer]')", 25_000);
  await b.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: "${work.work_id}" } }))`);
  const card = "[data-work-card]", row = card + ' [data-kind="object"] .mw-presentation__row-title';
  await b.waitFor(`document.querySelector('${card} .mw-block__title')?.textContent.includes("个人报名表") && document.querySelector('${row}')?.textContent.includes("核对个人报名")`, 20_000);
  assert.equal(await b.evaluate("document.body.dataset.projectId"), b.projectId);
  const child = await pluginFrameBrowser(t, b, builtinPluginUuid("todo"));
  const opened: string[] = [];
  await b.command("Network.enable", {}, b.sessionId);
  const off = b.on("Network.requestWillBeSent", event => {
    const request = event.request as { url: string; postData?: string };
    if (request.url.endsWith("/api/mainline/open") && request.postData && JSON.parse(request.postData).subject?.id === item.id) opened.push(new URL(request.url).pathname);
  });
  try {
    await b.navigate(() => b.click(row));
    await untilSetup(async () => opened.length ? true : undefined, "the original project to open the selected item");
    assert.deepEqual(opened, ["/projects/personal/api/mainline/open"]);
    await child.waitFor("document.querySelector('[data-todo-field=title]')?.value === '核对个人报名'", 20_000);
  } finally { off(); }
});

// A card of several things (decision 132): made in a round, shown in its conversation, kept on the home. Only the model's words are
// scripted; what it names is checked, read and run by the real Host.

test("a round puts an object, a figure and an action on one card; the card shows them as they are now, is rearranged, runs its action on a press, and is kept on the home with what the person left on it", { timeout: 180_000 }, async t => {
  const calls: ScriptedCall[] = []; let requests: { messages: unknown[] }[] = [];
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo", "dataset"],
    prepareHome: async home => { requests = (await connectorAssistantModel(t, home, (_body, turn) => calls[turn - 1] ?? "人还差两位。")).requests as typeof requests; } });
  if (!b) return;
  const project = b.projectId!, ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project }), me = await b.localHost!.localPersonContext(ref);
  const client = typedActionClient(b.localHost!.actionClient(ref)), dataset = builtinPluginUuid("dataset");
  const { item } = await client.invoke(me, todoActions.create, { title: "问两位没回的志愿者" }), { dataset: table } = await client.invoke(me, datasetActions.create, { title: "志愿者报名" });
  const provider = (await b.localHost!.actionClient(ref).discover(me)).find(view => view.capability_id === todoActions.create.capability_id)!.provider.provider_id;
  const titles = async () => (await client.invoke(me, todoActions.list, { view: "all" })).items.map((row: { title: string }) => row.title).sort();
  const card3 = { title: "周六还差什么", summary: "人和场地各差一步。" }, gone = { subject_kind: "todo_item", subject_id: "no-such-item" };
  calls.push({ name: "suggest-action", input: { ...card3, items: [{ subject_kind: "todo_item", subject_id: item.id }, gone] } }, { name: "suggest-action", input: { ...card3, items: [{ subject_kind: "todo_item", subject_id: item.id },
    { capability_id: todoActions.create.capability_id, provider_id: provider, title: "记下", summary: "加一条", input: { name: "x" } }] } }, { name: "suggest-action", input: { ...card3, items: [
    { subject_kind: "todo_item", subject_id: item.id },
    { plugin_id: dataset, block_id: "figure", subject_kind: "dataset", subject_id: table.id },
    { capability_id: todoActions.create.capability_id, provider_id: provider, title: "记下订场地", summary: "加一条待办", input: { title: "订周六的场地" } },
    gone,
  ] } });
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await b.waitFor("document.querySelector('[data-home-row]')", 25_000);
  const sent = await b.evaluate(`molisWorkRequest("/projects/${project}/api/assistant/send", { method: "POST", body: { text: "周六还差什么？放一起给我看", request_id: "req-work-card-01", scope: "${project}" } }).then(answer => answer.work.work_id)`) as string;
  const view = async () => await b.evaluate(`molisWorkRequest("/projects/${project}/api/assistant/works/${sent}")`) as { work: { state: string }; cards: { card_id: string; on_card?: string; status: string }[]; work_cards?: { card_id: string; kept?: boolean; items: { kind: string; off?: boolean }[] }[]; next_html?: string };
  const made = await untilSetup(async () => { const now = await view(); return now.work.state === "completed" ? now : undefined; }, "the round to end");
  assert.deepEqual(made.work_cards?.map(card => card.items.map(one => one.kind)), [["object", "figure", "action"]]);
  assert.match(JSON.stringify(requests[1]!.messages), /fewer than two of these can be shown here.*no-such-item/u, "with one thing left there is no card");
  assert.match(JSON.stringify(requests[2]!.messages.at(-1)), /title/u, "an action given the wrong input comes back with what it takes");
  assert.match(JSON.stringify(requests[3]!.messages), /left_out.*no-such-item/u, "the model is told which item is not on the card");
  assert.equal(made.cards[0]!.on_card, made.work_cards![0]!.card_id);
  assert.ok(!made.next_html?.includes("记下订场地"), "what stands on the card is not offered a second time over the input");

  await b.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: "${sent}" } }))`);
  const card = "[data-work-card]", line = (text: string) => `[...document.querySelectorAll('${card} .work-card__item')].find(node => node.textContent.includes(${JSON.stringify(text)}))`;
  await b.waitFor(`document.querySelectorAll('${card} .work-card__item').length === 3 && ${line("问两位没回的志愿者")} && document.querySelector('${card} .mw-block')`, 20_000);
  assert.equal(await b.evaluate("document.querySelectorAll('[data-assistant-thread] [data-card]').length"), 0, "its action stands on the card, not under it too");

  await b.click(`${card} [data-work-card-act^="see:"]`);
  await b.waitFor(`document.querySelector('${card} .work-card__do [data-ix-action="run"]')`);
  assert.deepEqual(await titles(), [item.title], "looking at what an action would do runs nothing");
  await b.click(`${card} .work-card__do [data-ix-action="run"]`);
  await b.waitFor(`document.querySelector('${card} [data-status="done"]')`, 15_000);
  assert.deepEqual(await titles(), ["订周六的场地", item.title].sort());

  await b.click(`${card} [data-work-card-act="text"]`);
  assert.match(await b.evaluate(`document.querySelector('${card} .work-card__text').innerText`) as string, /问两位没回的志愿者[\s\S]*志愿者报名[\s\S]*记下订场地/u, "what a figure is about is named");
  await b.click(`${card} [data-work-card-act="change"]`);
  await b.waitFor(`document.querySelectorAll('${card} [data-work-card-act^="up:"]').length === 3`);
  const up = await b.evaluate(`${line("记下订场地")}.querySelector('[data-work-card-act^="up:"]').dataset.workCardAct`) as string;
  await b.click(`[data-work-card-act="${up.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"]`);
  await b.waitFor(`document.querySelectorAll('${card} .work-card__item')[1]?.textContent.includes("记下订场地")`);
  const off = await b.evaluate(`document.querySelector('${card} [data-kind="figure"] [data-work-card-act^="off:"]').dataset.workCardAct`) as string;
  await b.click(`[data-work-card-act="${off.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"]`);
  await b.waitFor(`document.querySelectorAll('${card} .work-card__item').length === 2 && document.querySelector('${card} .work-card__off button')`);
  assert.deepEqual((await view()).work_cards![0]!.items.map(one => [one.kind, Boolean(one.off)]), [["object", false], ["action", false], ["figure", true]]);
  await b.click(`${card} [data-work-card-act="change"]`);
  await b.click(`${card} [data-work-card-act="keep"]`);
  await b.waitFor(`document.querySelector('${card} [data-work-card-act="go"]')`, 15_000);

  const kept = "[data-home-card-slot]";
  await b.waitFor(`document.querySelectorAll('${kept} .work-card__item').length === 2 && document.querySelector('${kept}').textContent.includes("问两位没回的志愿者")`, 20_000);
  assert.ok((await view()).work_cards![0]!.kept);
  const saved = async () => ((await b.evaluate(`molisWorkRequest("/projects/${project}/api/host/surface-home", { method: "POST", body: { layout: { change: "read" } } })`)) as HomeLayoutState).layout!;
  const { blocks } = await saved();
  assert.equal(blocks.at(-1)!.name, "周六还差什么", "it goes after what the page shows by itself, on a home nobody arranged yet too");
  assert.ok(blocks.some(block => block.kind === "plugin" && block.plugin_id === dataset));
  await b.click(`${card} [data-work-card-act="go"]`);
  await b.waitFor(`document.querySelector("[data-assistant-panel]").hidden && (() => { const at = document.querySelector('${kept}').getBoundingClientRect(); return at.top >= 0 && at.bottom <= innerHeight; })()`, 5_000);
  await b.click(`${kept} [data-work-card-act^="see:"]`);
  await b.waitFor(`document.querySelector('${kept} .work-card__do [data-ix-action="run"]')`, 15_000);
  await b.click(`${kept} .work-card__do [data-ix-action="dismiss"]`);
  await b.waitFor(`document.querySelector('${kept} [data-work-card-act^="see:"]').ariaExpanded === "false"`);
  await b.click(`${kept} [data-work-card-act^="see:"]`);
  await b.waitFor(`document.querySelector('${kept} .work-card__do [data-ix-action="run"]')`, 15_000);
  await b.evaluate(`document.querySelector('${kept} .work-card__do [data-ix-action="run"]').click()`);
  assert.equal((await titles()).length, 2, "C-08: a press no person made runs nothing on the home either");
  await b.click(`${kept} .work-card__do [data-ix-action="run"]`);
  const doneLabel = pageText("zh")("workbench.home.card.done-at", { at: "" }).replace(/[，,\s]+$/u, "");
  await b.waitFor(`document.querySelector('${kept} [data-kind="action"]').textContent.includes(${JSON.stringify(doneLabel)}) && !document.querySelector('${kept} .work-card__do:not([hidden])')`, 15_000);
  assert.equal((await titles()).length, 3);
  // It was done, and says so on the page the person comes back to; it can still be done again.
  for (let tries = 0; tries < 50; tries++) { const { pieces, layout } = await b.evaluate(`molisWorkRequest("/projects/${project}/api/host/surface-home", { method: "POST", body: { layout: { change: "read" } } })`) as HomeLayoutState & { pieces: Record<string, HomePiece> }; const last = layout!.blocks.at(-1)!, content = last.kind === "piece" ? pieces[last.piece_id]?.content : undefined; if (content?.kind === "card" && content.items.some(item => item.kind === "action" && item.done_at)) break; await new Promise(resolve => setTimeout(resolve, 100)); }
  await b.navigate(() => b.command("Page.reload", {}, b.sessionId));
  await b.waitFor(`document.querySelector('${kept} [data-kind="action"]')?.textContent.includes(${JSON.stringify(doneLabel)}) && document.querySelector('${kept} [data-work-card-act^="see:"]')`, 25_000);
  await b.click(`${kept} [data-work-card-act="change"]`);
  await b.waitFor(`document.querySelector('${kept} [data-kind="object"] [data-work-card-act^="off:"]')`);
  const before = (await saved()).blocks.at(-1) as { id: string; piece_id: string };
  await b.click(`${kept} [data-kind="object"] [data-work-card-act^="off:"]`);
  await b.waitFor(`document.querySelectorAll('${kept} .work-card__item').length === 1`);
  const after = (await saved()).blocks.at(-1) as { id: string; piece_id: string };
  assert.equal(after.id, before.id); assert.notEqual(after.piece_id, before.piece_id, "an edit is a new piece, so stepping back brings the content back too");
  // Taken off the home, it can be kept there again from its conversation.
  const { layout: held } = { layout: await saved() };
  await b.evaluate(`molisWorkRequest("/projects/${project}/api/host/surface-home", { method: "POST", body: { layout: { change: "save", layout: ${JSON.stringify({ blocks: held.blocks.slice(0, -1) })} } } })`);
  const found = await b.evaluate(`molisWorkRequest("/projects/${project}/api/assistant/works/${sent}/work-cards/${made.work_cards![0]!.card_id}/find", { method: "POST", body: {} })`) as { kept?: string };
  assert.equal(found.kept, undefined);
});

test("an object on a kept card uses its own peek without asking the home to open a second row", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] });
  if (!b) return;
  const project = b.projectId!, ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project });
  const me = await b.localHost!.localPersonContext(ref), client = typedActionClient(b.localHost!.actionClient(ref));
  const { item } = await client.invoke(me, todoActions.create, { title: "确认入场时间" });
  const items = [{ kind: "object", subject: { kind: "todo_item", id: item.id } }];
  await b.web.post("/projects/" + project + "/api/host/surface-home", { layout: { change: "save",
    layout: { blocks: [{ id: "task", kind: "piece", piece_id: "held" }] }, pieces: [{ piece_id: "held", content: { kind: "card", items } }] } });
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project }, b.sessionId));
  const row = '[data-home-card-slot="task"] .mw-presentation__row-title';
  await b.waitFor("document.querySelector('" + row + "')?.textContent.includes('确认入场时间')", 25_000);
  await b.command("Runtime.enable", {}, b.sessionId);
  const faults: unknown[] = [];
  const off = b.on("Runtime.exceptionThrown", (event, session) => { if (session === b.sessionId) faults.push(event.exceptionDetails); });
  try {
    await b.click(row);
    await b.waitFor("document.querySelector('dialog[data-position-dialog][open] [data-position-peek]')?.textContent.includes('确认入场时间')", 15_000);
    assert.deepEqual(faults, []);
    assert.equal(await b.evaluate("document.querySelectorAll('dialog[open]').length"), 1);
    await b.click("dialog[data-position-dialog][open] [data-home-control=close]");
    await b.waitFor("!document.querySelector('dialog[data-position-dialog][open]')");
  } finally { off(); }
});

test("a kept card records a delayed result only on the action the person ran, even after reordering", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] });
  if (!b) return;
  const project = b.projectId!, ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project });
  const me = await b.localHost!.localPersonContext(ref), client = b.localHost!.actionClient(ref);
  const capability_id = todoActions.create.capability_id;
  const provider_id = (await client.discover(me)).find(action => action.capability_id === capability_id)!.provider.provider_id;
  const path = "/projects/" + project + "/api/host/surface-home";
  const items = ["准备门票", "准备名牌"].map(title => ({ kind: "action", title, summary: "", reference: { provider_id, capability_id }, input: { title } }));
  await b.web.post(path, { layout: { change: "save", layout: { blocks: [{ id: "tasks", kind: "piece", piece_id: "original" }] },
    pieces: [{ piece_id: "original", content: { kind: "card", items } }] } });
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project }, b.sessionId));
  const kept = '[data-home-card-slot="tasks"]', first = kept + " .work-card__item:first-child", last = kept + " .work-card__item:last-child";
  await b.waitFor("document.querySelector('" + first + "')?.textContent.includes('准备门票')", 25_000);
  await b.click(first + ' [data-work-card-act^="see:"]');
  const run = first + ' [data-ix-action="run"]';
  await b.waitFor("document.querySelector('" + run + "')", 15_000);
  // The Host already did the work. Delay just the reply until a different row stands in its original place.
  await b.evaluate(`(() => {
    const request = window.fetch.bind(window);
    window.deliver = Promise.withResolvers();
    window.fetch = async (input, init) => {
      const reply = await request(input, init);
      if (String(input).endsWith("/api/host/surface-home") && typeof init?.body === "string" && JSON.parse(init.body).run?.piece_id === "original") {
        window.received = reply.ok;
        await window.deliver.promise;
      }
      return reply;
    };
  })()`);
  try {
    await b.click(run);
    await b.waitFor("window.received", 15_000);
    await b.click(kept + ' [data-work-card-act="change"]');
    await b.click(last + ' [data-work-card-act^="up:"]');
    await b.waitFor("document.querySelector('" + first + "')?.textContent.includes('准备名牌')");
  } finally { await b.evaluate("window.deliver.resolve()"); }
  const saved = await untilSetup(async () => {
    const page = await b.web.post<HomeLayoutState & { pieces: Record<string, HomePiece> }>(path, { layout: { change: "read" } });
    const block = page.layout?.blocks.find(one => one.id === "tasks"), card = block?.kind === "piece" && page.pieces[block.piece_id]?.content;
    if (!card || card.kind !== "card" || !card.items.some(item => item.kind === "action" && item.done_at)) return;
    return card.items.flatMap(item => item.kind === "action" ? [[item.title, Boolean(item.done_at)]] : []);
  }, "the kept card to save the result");
  assert.deepEqual(saved, [["准备名牌", false], ["准备门票", true]]);
  const rows = await typedActionClient(client).invoke(me, todoActions.list, { view: "all" });
  assert.deepEqual(rows.items.map((item: { title: string }) => item.title), ["准备门票"]);
});

test("identical actions on a kept card are previewed, run and marked done on the selected row only", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] });
  if (!b) return;
  const project = b.projectId!, ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project });
  const me = await b.localHost!.localPersonContext(ref), client = b.localHost!.actionClient(ref);
  const capability_id = todoActions.create.capability_id;
  const provider_id = (await client.discover(me)).find(action => action.capability_id === capability_id)!.provider.provider_id;
  const path = "/projects/" + project + "/api/host/surface-home";
  const item = { kind: "action", title: "准备门票", summary: "添加一条待办", reference: { provider_id, capability_id }, input: { title: "准备门票" } };
  await b.web.post(path, { layout: { change: "save", layout: { blocks: [{ id: "tasks", kind: "piece", piece_id: "original" }] },
    pieces: [{ piece_id: "original", content: { kind: "card", items: [item, item] } }] } });
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project }, b.sessionId));
  const kept = '[data-home-card-slot="tasks"]', first = kept + " .work-card__item:first-child", last = kept + " .work-card__item:last-child";
  await b.waitFor("document.querySelector('" + last + "')?.textContent.includes('准备门票')", 25_000);
  const asked: [string, number][] = [];
  await b.command("Network.enable", {}, b.sessionId);
  const off = b.on("Network.requestWillBeSent", event => {
    const request = event.request as { url: string; postData?: string };
    if (!request.url.endsWith(path) || !request.postData) return;
    const body = JSON.parse(request.postData);
    if (body.prepare) asked.push(["prepare", body.prepare.place]);
    if (body.run) asked.push(["run", body.run.place]);
  });
  try {
    await b.click(last + ' [data-work-card-act^="see:"]');
    const run = last + ' [data-ix-action="run"]';
    await b.waitFor("document.querySelector('" + run + "')", 15_000);
    await b.click(run);
    const saved = await untilSetup(async () => {
      const page = await b.web.post<HomeLayoutState & { pieces: Record<string, HomePiece> }>(path, { layout: { change: "read" } });
      const block = page.layout?.blocks.find(one => one.id === "tasks"), card = block?.kind === "piece" && page.pieces[block.piece_id]?.content;
      if (!card || card.kind !== "card" || !card.items.some(row => row.kind === "action" && row.done_at)) return;
      return card.items.map(row => row.kind === "action" && Boolean(row.done_at));
    }, "the selected action to save its result");
    assert.deepEqual(asked, [["prepare", 1], ["run", 1]]);
    assert.deepEqual(saved, [false, true]);
    assert.equal(await b.evaluate("document.querySelector('" + first + "').textContent.includes('已做')"), false);
    assert.equal(await b.evaluate("document.querySelector('" + last + "').textContent.includes('已做')"), true);
    assert.equal(await b.evaluate("document.querySelectorAll('" + kept + " .work-card__do:not([hidden])').length"), 0);
    const rows = await typedActionClient(client).invoke(me, todoActions.list, { view: "all" });
    assert.deepEqual(rows.items.map((row: { title: string }) => row.title), ["准备门票"]);
  } finally { off(); }
});
