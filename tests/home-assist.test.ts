import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HomeBlock, SurfaceBlockOffer } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomePlace } from "@molis-ai/molis-work-design-system";
import { createHomeAssist, homePageActions, inputShape } from "../apps/local-host/dist/surface-home-assist.js";
import { arrangedBlocks, changesBetween, placesOf, withoutChange } from "../apps/workbench/src/browser/home/proposal.js";

// Asking the assistant about the home (decision 130): it picks from what the page lists and draws one block. The answer is a proposal: an
// unknown ref, a look a place does not have or an answer of the wrong shape changes nothing, and each change can be left out by itself.

function assist(t: { after(fn: () => void): void }, structured: unknown, validateResult: () => void = () => {}) {
  const home = mkdtempSync(join(tmpdir(), "home-assist-")), asked: string[] = [], dispatched: string[] = [];
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const made = createHomeAssist(home, () => (async (prompt: string, options: { beforeDispatch?(): Promise<void> }) => { await options.beforeDispatch?.(); asked.push(prompt); return { structured, validateResult }; }) as never);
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

test("C-09 an answer of the wrong shape, one withdrawn while it was made, and a home with no model leave the page as it was", async t => {
  const shape = assist(t, { blocks: [{ ref: "b1", width: "3" }], in_order: true, away: [], why: "" });
  await assert.rejects(shape.arrange({ request: "x", places }, shape.call), { text_key: "workbench.home.ask.unusable" });
  const gone = assist(t, { blocks: [], in_order: false, away: [], why: "" }, () => { throw new Error("withdrawn"); });
  await assert.rejects(gone.arrange({ request: "x", places }, gone.call), /withdrawn/u);
  const empty = assist(t, { name: "图", html: "  ", css: "", js: "" });
  await assert.rejects(empty.draw({ request: "x" }, [], empty.call), { text_key: "workbench.home.ask.unusable" });
  const none = createHomeAssist(mkdtempSync(join(tmpdir(), "home-assist-")), () => undefined);
  await assert.rejects(none.draw({ request: "x" }, [], shape.call), { text_key: "common.error.model-required" });
});

test("a drawn block may ask only for a plugin's own change on this machine", () => {
  const view = (capability_id: string, more: { kind?: string; operation?: string; effect?: string; audiences?: string[]; available?: boolean } = {}) => ({ capability_id, operation: more.operation ?? "command",
    provider: { kind: more.kind ?? "plugin", provider_id: "p", title: "p" }, availability: { available: more.available ?? true }, action: { effect: more.effect ?? "local_write", audiences: more.audiences ?? ["user"] } }) as unknown as ActionView;
  const all = [view("ok"), view("system", { kind: "system" }), view("read", { operation: "query", effect: "read" }), view("send", { effect: "external_write" }), view("wipe", { effect: "destructive" }), view("agent", { audiences: ["agent"] }), view("off", { available: false })];
  assert.deepEqual(homePageActions(all).map(found => found.capability_id), ["ok"]);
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

test("a suggestion is what the page would become, and each of its changes can be left out", () => {
  const blocks: HomeBlock[] = [{ id: "since", kind: "platform", block: "since" }, { id: "todo", kind: "plugin", plugin_id: "todo" }, { id: "note", kind: "text", body: "周四前定" }, { id: "old", hidden: true, kind: "text", body: "旧" }, { id: "later", kind: "kept", value: { kind: "hologram" } }];
  const offer = { plugin_id: "dataset", block_id: "tally", title: { literal: "分布" }, gives: "series", of: "dataset" } as unknown as SurfaceBlockOffer;
  const listed = placesOf([...blocks, { id: "bare", kind: "platform", block: "going" } as const].map(block => ({ block, title: block.id, holds: "", empty: block.id === "bare" })), [{ offer, name: "分布 · 报名", looks: ["columns", "share"], about: { id: "d1", label: "报名" } }]);
  assert.deepEqual(listed.places.map(place => [place.ref, place.name, place.stands]), [["b1", "since", true], ["b2", "todo", true], ["b3", "note", true], ["b4", "old", false], ["b6", "bare", false], ["o1", "分布 · 报名", false]], "one this version cannot show is not offered");
  const after = arrangedBlocks(blocks, { in_order: true, blocks: [{ ref: "o1", look: "share", width: 3 }, { ref: "b2", look: "card", width: 3 }], away: ["b1", "b6"], why: "" }, listed), added = after[0]!;
  assert.deepEqual(added, { id: added.id, width: 3, kind: "figure", plugin_id: "dataset", block_id: "tally", subject: { kind: "dataset", id: "d1" }, name: "报名", look: "share" });
  assert.deepEqual(after.slice(1).map(block => [block.id, Boolean(block.hidden)]), [["todo", false], ["since", true], ["note", false], ["old", true], ["later", false]]);
  const changes = changesBetween(blocks, after);
  assert.deepEqual(changes, [{ kind: "added", id: added.id }, { kind: "changed", id: "todo" }, { kind: "away", id: "since" }], "putting one away is not a new order for the others");
  assert.deepEqual(withoutChange(blocks, after, changes[0]!).map(block => block.id), ["todo", "since", "note", "old", "later"]);
  assert.deepEqual(withoutChange(blocks, after, changes[1]!).find(block => block.id === "todo"), blocks[1]);
  assert.equal(withoutChange(blocks, after, changes[2]!).find(block => block.id === "since")!.hidden, undefined);

  const kept = arrangedBlocks(blocks, { in_order: false, blocks: [{ ref: "b3", width: 3 }, { ref: "b4" }], away: [], why: "" }, listed);
  assert.deepEqual(kept.map(block => block.id), blocks.map(block => block.id), "a change of width moves nothing");
  assert.deepEqual(changesBetween(blocks, kept), [{ kind: "changed", id: "note" }, { kind: "added", id: "old" }]);
  const turned = arrangedBlocks(blocks, { in_order: true, blocks: [{ ref: "b3" }], away: [], why: "" }, listed), moved = changesBetween(blocks, turned);
  assert.deepEqual(moved, [{ kind: "moved", id: "" }]);
  assert.deepEqual(changesBetween(blocks, withoutChange(blocks, turned, moved[0]!)), []);
  assert.deepEqual(changesBetween(blocks, arrangedBlocks(blocks, { in_order: false, blocks: [], away: [], why: "" }, listed)), []);
});
