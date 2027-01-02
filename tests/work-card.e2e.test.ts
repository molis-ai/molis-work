import assert from "node:assert/strict";
import test from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { HomePiece, HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { datasetActions } from "@molis-ai/molis-work-plugin-dataset";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { connectorAssistantModel, untilSetup, type ScriptedCall } from "./fixtures/connector-assistant-model.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

// A card of several things (decision 132): made in a round, shown in its conversation, kept on the home. Only the model's words are
// scripted; what it names is checked, read and run by the real Host.

test("a round puts an object, a figure and an action on one card; the card shows them as they are now, is rearranged, runs its action on a press, and is kept on the home with what the person left on it", { timeout: 180_000 }, async t => {
  const calls: ScriptedCall[] = []; let requests: { messages: unknown[] }[] = [];
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["todo", "dataset"],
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
