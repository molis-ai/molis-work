import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import type { AcceptanceDecideRequest, AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { chinesePagePacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";
import { browserBundle } from "./fixtures/workbench-browser-module.js";

const subject = { provider_id: "fixture", subject: { kind: "task", id: "trip" } };
function delivery(version: string): AcceptanceView {
  return {
    subject, version, round: 1, complete: false, asked: null, changes: null,
    counts: { total: 2, verified: 0, needs_person: 2, accepted: 0, satisfied: 0 },
    requirements: ["route", "map"].map(id => ({
      id, version: 1, statement: id, expected: null, part: null, requires_person: true,
      stands_on: version, carried: false, recheck: null, check: null, hands_on: null, attached: [],
      verified: false, gap: null, person: "pending", decision: null, awaiting_voucher: false, satisfied: false, history: [],
    })),
  };
}

class Button {
  readonly action: string;
  readonly id: string;
  readonly column: Column;
  constructor(action: string, id: string, column: Column) { this.action = action; this.id = id; this.column = column; }
  matches(selectors: string) { return selectors.split(", ").includes("[data-acceptance-" + this.action + "]"); }
  closest(selector: string) {
    if (selector === "button") return this;
    if (selector === "[data-requirement]") return { dataset: { requirement: this.id, requirementVersion: "1" }, querySelector: () => this.column.field };
    return null;
  }
}
class Column {
  dataset = {};
  field?: { value: string; focus(): void };
  html = "";
  private clicks: ((event: { target: Button }) => void)[] = [];
  addEventListener(type: string, fn: (event: { target: Button }) => void) { if (type === "click") this.clicks.push(fn); }
  closest() { return null; }
  querySelector(selector: string) { return selector === "textarea" ? this.field : null; }
  set innerHTML(html: string) {
    this.html = html;
    this.field = html.includes("<textarea") ? { value: "", focus() {} } : undefined;
  }
  click(action: string, id: string) { for (const fn of this.clicks) fn({ target: new Button(action, id, this) }); }
}

async function openColumn() {
  const column = new Column(), document = Object.assign(new EventTarget(), {
    documentElement: {}, body: { dataset: {} }, querySelector: () => column,
  });
  const { installAcceptance } = runInNewContext(pageTextScriptForPacks("zh", chinesePagePacks()) + "\n" + browserBundle("browser/work-acceptance"),
    { document, Element: Button, CustomEvent, queueMicrotask, crypto, setTimeout, clearTimeout });
  const decisions: AcceptanceDecideRequest[] = [], errors: unknown[] = [];
  const reads: (string | null)[] = [];
  let current = delivery("edition-1");
  const request = async (path: string, { body }: { body: AcceptanceDecideRequest }) => {
    if (path.endsWith("/read")) { reads.push(current.version); return { views: [current] }; }
    assert.equal(path, "/api/acceptance/decide");
    decisions.push(structuredClone(body));
    if (body.version !== current.version) throw new Error("delivery changed");
    return current;
  };
  request.show = (_slot: unknown, error: unknown) => errors.push(error);
  const acceptance = installAcceptance((path: string) => path, request, () => {});
  document.dispatchEvent(new CustomEvent("molis:acceptance-review-requested", { detail: { subject } }));
  await settled();
  const slot = { contains: () => false, innerHTML: "" }, overview = acceptance.overview(slot, () => [subject]);
  return { column, decisions, errors, async updateCard() { current = delivery("edition-2"); overview.update(); await settled(); assert.deepEqual(reads, ["edition-1", "edition-2"]); } };
}

test("an event card can learn of the next delivery before the open review column does", async () => {
  const { column, decisions, errors, updateCard } = await openColumn();
  await updateCard();
  assert.ok(column.html.includes("edition-1"));
  column.click("accept", "map");
  await settled();
  assert.deepEqual(decisions, [{ subject, version: "edition-1", accepts: [{ id: "map", version: 1 }], returns: [] }]);
  assert.equal(errors.length, 1);
  assert.ok(column.html.includes("edition-2"));
  column.click("accept", "map");
  await settled();
  assert.deepEqual(decisions.map(item => item.version), ["edition-1", "edition-2"]);
});

test("answering another requirement keeps the unfinished return, and only sending it records its words", async () => {
  const { column, decisions } = await openColumn();
  column.click("return", "route");
  const note = "  确认北门\n再看站名";
  column.field!.value = note;
  column.click("accept", "map");
  await settled();
  assert.equal(column.field?.value, note);
  assert.deepEqual(decisions[0]?.returns, []);
  column.click("note-send", "route");
  await settled();
  assert.deepEqual(decisions[1]?.returns, [{ id: "route", version: 1, note: note.trim() }]);
  assert.equal(column.field, undefined);
});

test("switching forms preserves the original delivery and cancel discards just that note", async () => {
  const { column, decisions, errors, updateCard } = await openColumn();
  column.click("return", "route");
  column.field!.value = "门牌号";
  await updateCard();
  column.click("return", "map");
  column.field!.value = "方向";
  column.click("return", "route");
  assert.equal(column.field?.value, "门牌号");
  column.click("note-send", "route");
  await settled();
  assert.equal(errors.length, 1);
  assert.equal(decisions.length, 0);
  column.click("cancel", "route");
  column.click("return", "map");
  assert.equal(column.field?.value, "方向");
  column.click("return", "route");
  assert.equal(column.field?.value, "");
});
