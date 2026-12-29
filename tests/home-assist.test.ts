import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HomePlace } from "@molis-ai/molis-work-design-system";
import { createHomeAssist, homePageActions, inputShape } from "../apps/local-host/dist/surface-home-assist.js";
import { AssistantOffers } from "../horizontal/assistant/dist/assistant-offers.js";

// Asking the assistant about the home (decision 132): it picks from what the page lists and draws one block. The answer is a proposal: an
// unknown ref, a look a place does not have or an answer of the wrong shape changes nothing (what the page makes of it: home-layout-browser).

function assist(t: { after(fn: () => void): void }, structured: unknown, validateResult: () => void = () => {}, kept: readonly string[] = []) {
  const home = mkdtempSync(join(tmpdir(), "home-assist-")), asked: string[] = [], dispatched: string[] = [];
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const made = createHomeAssist(home, ({ id }) => kept.includes(id), () => (async (prompt: string, options: { beforeDispatch?(): Promise<void> }) => { await options.beforeDispatch?.(); asked.push(prompt); return { structured, validateResult }; }) as never);
  return { ...made, asked, dispatched, call: { signal: new AbortController().signal, beforeDispatch: () => { dispatched.push("asked"); } } };
}
const places: HomePlace[] = [{ ref: "b1", name: "最近", kind: "since", stands: true, width: 6 }, { ref: "b2", name: "报名表", kind: "plugin", stands: true, width: 6, looks: ["list", "card"] }, { ref: "o1", name: "分布 · 报名", kind: "figure", stands: false, width: 3, looks: ["columns", "share"] }];

test("an arrangement holds only what the page listed, in one place each, with the person's words given as they are", async t => {
  const model = assist(t, { blocks: [{ ref: "o1", look: "columns", width: "half" }, { ref: "b2", look: "globe" }, { ref: "b2" }, { ref: "x9" }, { ref: "b1" }], in_order: true, away: ["b1", "x8"], why: " 图表放最前。 " });
  assert.deepEqual(await model.arrange({ request: "把<b>图表</b>放最前", places }, model.call), { blocks: [{ ref: "o1", look: "columns", width: 3 }, { ref: "b2" }], in_order: true, away: ["b1"], why: "图表放最前。" });
  assert.equal(model.asked.length, 1, "one call, no retry");
  assert.match(model.asked[0]!, /把<b>图表<\/b>放最前/u);
  assert.deepEqual(model.dispatched, ["asked"], "the person's authority is checked before anything is sent");
});

test("the model receives the latest message separately from the unfinished ones on the same block or layout", async t => {
  const block = assist(t, { name: "活动", html: "<p>日曜</p>", css: "", js: "" });
  const layout = assist(t, { blocks: [], in_order: false, away: ["b2"], why: "裏へ" });
  const previous_requests = ["Keep  this\nline", "字を大きく"];
  for (const [target, request] of [[block, "换成蓝色"], [layout, "第二个移到后面"]] as const) {
    if (target === block) await block.draw({ request, previous_requests }, [], block.call);
    else await layout.arrange({ request, previous_requests, places }, layout.call);
    assert.equal(target.asked.length, 1);
    assert.ok(target.asked[0]!.includes(JSON.stringify(request)));
    assert.ok(target.asked[0]!.includes(JSON.stringify(JSON.stringify(previous_requests))));
  }
  await block.draw({ request: "其他区块" }, [], block.call);
  assert.ok(!block.asked[1]!.includes(previous_requests[1]!));
});

test("C-09 an answer of the wrong shape, one withdrawn while it was made, and a home with no model leave the page as it was", async t => {
  const shape = assist(t, { blocks: [{ ref: "b1", width: "3" }], in_order: true, away: [], why: "" });
  await assert.rejects(shape.arrange({ request: "x", places }, shape.call), { text_key: "workbench.home.ask.unusable" });
  const gone = assist(t, { blocks: [], in_order: false, away: [], why: "" }, () => { throw new Error("withdrawn"); });
  await assert.rejects(gone.arrange({ request: "x", places }, gone.call), /withdrawn/u);
  const empty = assist(t, { name: "图", html: "  ", css: "", js: "" });
  await assert.rejects(empty.draw({ request: "x" }, [], empty.call), { text_key: "workbench.home.ask.unusable" });
  const none = createHomeAssist(mkdtempSync(join(tmpdir(), "home-assist-")), () => false, () => undefined);
  await assert.rejects(none.draw({ request: "x" }, [], shape.call), { text_key: "common.error.model-required" });
});

test("what the person keeps from AI is named to no model: not among the objects of a drawn block, nor as what a figure is about", async t => {
  const drawn = assist(t, { name: "看板", html: "<p>1</p>", css: "", js: "" }, undefined, ["2"]);
  const item = (id: string, title: string) => ({ plugin: "待办", plugin_id: "todo", kind: "todo_item", id, title, values: { note: `${title}的备注` } });
  await drawn.draw({ request: "看板", page_data: { items: [item("1", "买灯泡"), item("2", "体检结果")] } }, [], drawn.call);
  assert.match(drawn.asked[0]!, /买灯泡/u);
  assert.doesNotMatch(drawn.asked[0]!, /体检结果/u);
  const arranged = assist(t, { blocks: [{ ref: "o2" }, { ref: "b1" }], in_order: false, away: [], why: "" }, undefined, ["2"]);
  const about = (ref: string, name: string, id: string): HomePlace => ({ ref, name, kind: "figure", stands: false, width: 3, about: { kind: "dataset", id } });
  const answer = await arranged.arrange({ request: "加两张图", places: [...places, about("o2", "分布 · 工资表", "2"), about("o3", "分布 · 场地表", "3")] }, arranged.call);
  assert.doesNotMatch(arranged.asked[0]!, /工资表/u);
  assert.match(arranged.asked[0]!, /场地表/u);
  assert.deepEqual(answer.blocks, [{ ref: "b1" }], "a place it was not told of is no place it can use");
});

test("a drawn block may ask only for a plugin's own change on this machine", () => {
  const view = (capability_id: string, more: { kind?: string; operation?: string; effect?: string; audiences?: string[]; available?: boolean; input_type?: string; permissions?: string[]; external?: boolean; account?: object } = {}) => ({ capability_id, operation: more.operation ?? "command",
    provider: { kind: more.kind ?? "plugin", provider_id: "p", title: "p" }, availability: { available: more.available ?? true }, action: { effect: more.effect ?? "local_write", audiences: more.audiences ?? ["user", "agent"], permissions: more.permissions ?? [], ...(more.external ? { external: true } : {}), ...(more.account ? { account: more.account } : {}), ...(more.input_type ? { input_type: more.input_type } : {}) } }) as unknown as ActionView;
  const all = [view("ok"), view("kept-from-agents", { audiences: ["user"] }), view("protocol", { input_type: "molis.presentation.values.request.v1" }), view("system", { kind: "system" }), view("read", { operation: "query", effect: "read" }), view("send", { effect: "external_write" }), view("wipe", { effect: "destructive" }), view("agent", { audiences: ["agent"] }), view("off", { available: false }),
    // Changing something here on the way does not make it a change on this machine: what is on the page would go out with it.
    view("fetches", { permissions: ["materials:fetch"] }), view("outside", { external: true }), view("account", { account: { service: "x" } })];
  assert.deepEqual(homePageActions(all, "project-1").map(found => found.capability_id), ["ok"]);
});

test("a drawn block is told what an action takes in short, and only of plugins that have something on the page", async t => {
  const schema = { type: "object", required: ["id", "status"], properties: { id: { type: "string", description: "The to-do." }, status: { enum: ["open", "done"] }, due: { oneOf: [{ type: "null" }, { type: "string", format: "date" }] }, tags: { type: "array", items: { type: "string" } } } };
  assert.deepEqual(inputShape(schema), { id: "string", status: ["open", "done"], "due?": { either: ["null", "string"] }, "tags?": ["string"] });
  const view = (plugin_id: string) => ({ capability_id: `${plugin_id}.set`, provider: { kind: "plugin", provider_id: plugin_id, plugin_id }, action: { title: "Set", description: "", input_schema: schema } }) as unknown as ActionView;
  const model = assist(t, { name: " 看板 ", html: "<p>1</p>", css: "", js: "" });
  const drawn = await model.draw({ request: "看板", page_data: { items: [{ plugin: "待办", plugin_id: "todo", kind: "todo_item", id: "1", title: "买灯泡", values: {} }] } }, [view("todo"), view("shelf")], model.call);
  assert.deepEqual(drawn, { name: "看板", html: "<p>1</p>", css: "", js: "" });
  assert.match(model.asked[0]!, /todo\.set/u);
  assert.doesNotMatch(model.asked[0]!, /shelf\.set/u);
});

test("a card kept from a conversation brings along what may have been done, and nothing the person put away", () => {
  const states = ["ready", "running", "unknown", "stale", "dismissed", "done"], at = "2026-12-29T00:00:00.000Z";
  const store = { get: () => ({ work_id: "w" }), workCards: () => [{ card_id: "k", revision: 1, title: "周六", items: states.map(card_id => ({ kind: "action", card_id })) }],
    card: (_work: string, status: string) => ({ title: status, summary: "", reference: { capability_id: "c", provider_id: "p" }, input: {}, status, updated_at: at }) };
  const { content } = new AssistantOffers({ actorId: "me", store } as never).homeCard("w", "k");
  assert.deepEqual(content.items.map(item => { const { title, unsure, done_at } = item as Extract<typeof item, { kind: "action" }>; return [title, unsure ?? done_at]; }), [["ready", undefined], ["running", true], ["unknown", true], ["done", at]]);
});

test("kept-from-AI recheck inside beforeDispatch aborts both arrange and draw before model dispatch", async t => {
  const home = mkdtempSync(join(tmpdir(), "home-assist-race-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const kept = new Set<string>(), asked: string[] = [];
  const assistRace = createHomeAssist(home, ({ id }) => kept.has(id), () => (async (prompt: string, options: { beforeDispatch?(): Promise<void> }) => {
    await options.beforeDispatch?.();
    asked.push(prompt);
    return { structured: { blocks: [], in_order: false, away: [], why: "" }, validateResult() {} };
  }) as never);
  const aboutPlace: HomePlace = { ref: "o3", name: "分布 · 场地表", kind: "figure", stands: false, width: 3, about: { kind: "dataset", id: "3" } };
  await assert.rejects(
    assistRace.arrange({ request: "加图", places: [...places, aboutPlace] }, { signal: new AbortController().signal, beforeDispatch: () => { kept.add("3"); } }),
    { code: "knowledge.excluded" },
  );
  kept.clear();
  const item = { plugin: "待办", plugin_id: "todo", kind: "todo_item", id: "1", title: "买灯泡", values: {} };
  await assert.rejects(
    assistRace.draw({ request: "看板", page_data: { items: [item] } }, [], { signal: new AbortController().signal, beforeDispatch: () => { kept.add("1"); } }),
    { code: "knowledge.excluded" },
  );
  assert.deepEqual(asked, [], "model is never called once a subject becomes kept from AI before dispatch");
});

test("recordWorkCard verifies objects and figures with assistant UPS authority and keptFromAi without person authority", async () => {
  const saved: { card?: unknown } = {};
  const store = {
    rounds: () => [{ run_id: "run-1" }],
    policy: () => "allow",
    addWorkCard: (_workId: string, card: unknown) => { saved.card = card; },
  };
  const noteReader = { capability_id: "notes.read", provider: { provider_id: "p-notes", plugin_id: "p-notes", kind: "plugin" }, availability: { available: true }, action: { input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE, subject_kinds: ["note"], input_schema: { type: "object" } } };
  const datasetReader = { capability_id: "dataset.read", provider: { provider_id: "p-data", plugin_id: "p-data", kind: "plugin" }, availability: { available: true }, action: { input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE, subject_kinds: ["dataset"], input_schema: { type: "object" } } };
  const blocks = [
    { plugin_id: "p-data", block_id: "chart", of: "dataset" },
    { plugin_id: "p-custom", block_id: "custom-chart", of: "custom_item" },
    { plugin_id: "p-plain", block_id: "ok-summary" },
  ];
  const assistantActions = {
    discover: async () => [noteReader, datasetReader],
    invoke: async (action: { capability_id: string }, input: Record<string, unknown>) => {
      if (action.capability_id === "surfaces.blocks.list") return { blocks };
      if (action.capability_id === "surfaces.blocks.read") {
        const block = (input.blocks as Array<{ subject?: { id: string } }>)[0]!;
        return { results: [{ state: block.subject?.id === "ok-custom" ? "ok" : "forbidden" }] };
      }
      if (action.capability_id === "notes.read") {
        if (input.subject_id === "denied") throw Object.assign(new Error("denied"), { code: "actions.forbidden" });
        if (input.subject_id === "elsewhere") return { subject: { kind: "note", id: "elsewhere" }, title: "Other", project_id: "other-project" };
        return { subject: { kind: "note", id: String(input.subject_id) }, title: "Allowed note" };
      }
      if (action.capability_id === "dataset.read") return { subject: { kind: "dataset", id: String(input.subject_id) }, title: "Public dataset" };
      throw new Error("unexpected " + action.capability_id);
    },
  };
  const offers = new AssistantOffers({
    actorId: "me",
    store,
    now: () => new Date("2026-12-29T00:00:00.000Z"),
    authority: async () => ({ actions: async () => assistantActions }),
    personActions: async () => { throw new Error("recordWorkCard must never call personActions"); },
    keptFromAi: (_work: unknown, subject: { id: string }) => subject.id === "secret-note" || subject.id === "secret-ds",
  } as never);
  const work = { work_id: "w1", scope: { project_id: "proj-1" }, project_ref: { project_id: "proj-1" } } as never;
  const result = await offers.recordWorkCard(work, {
    title: "Summary",
    summary: "Check items",
    items: [
      { kind: "object", subject: { kind: "note", id: "ok" } },
      { kind: "object", subject: { kind: "note", id: "secret-note" } },
      { kind: "object", subject: { kind: "note", id: "denied" } },
      { kind: "object", subject: { kind: "note", id: "elsewhere" } },
      { kind: "figure", plugin_id: "p-data", block_id: "chart", subject: { kind: "dataset", id: "secret-ds" } },
      { kind: "figure", plugin_id: "p-data", block_id: "chart", subject: { kind: "dataset", id: "ok-ds" } },
      { kind: "figure", plugin_id: "p-custom", block_id: "custom-chart", subject: { kind: "custom_item", id: "ok-custom" } },
      { kind: "figure", plugin_id: "p-custom", block_id: "custom-chart", subject: { kind: "custom_item", id: "denied-custom" } },
      { kind: "figure", plugin_id: "p-plain", block_id: "ok-summary" },
      { kind: "figure", plugin_id: "p-plain", block_id: "unoffered-summary" },
    ],
  }, async () => undefined);
  assert.ok(result.offer_id);
  assert.deepEqual(result.left_out, [1, 2, 3, 4, 7, 9]);
  assert.deepEqual((saved.card as { items: unknown[] }).items, [
    { kind: "object", subject: { kind: "note", id: "ok" } },
    { kind: "figure", plugin_id: "p-data", block_id: "chart", subject: { kind: "dataset", id: "ok-ds" } },
    { kind: "figure", plugin_id: "p-custom", block_id: "custom-chart", subject: { kind: "custom_item", id: "ok-custom" } },
    { kind: "figure", plugin_id: "p-plain", block_id: "ok-summary" },
  ]);
});
