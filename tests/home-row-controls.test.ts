import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { HomeLayout, SurfaceItem } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import { homeController } from "./fixtures/home-controller.js";

const owner = "aa73aa23-114f-43a9-b759-b6e5da4bb539";
const layout: HomeLayout = { blocks: [{ kind: "plugin", plugin_id: owner, id: "sessions" }] };
const item = (id: string): SurfaceItem => ({
  subject: { kind: "coding_session", id }, owner_plugin_id: owner, form: "row", state: "ok",
  actions: [{ ref: "open", primary: true }], fields: [{ key: "title", role: "title" }],
});
const first = item("one"), second = item("two:一"), waiting = item("waiting"), outline = item("outline");
const action = (key: string, row = second) => "layout:row-" + key + ":" + row.subject.kind + ":" + encodeURIComponent(row.subject.id);
function row({ subject, fields }: SurfaceItem, title: string): SurfaceHomeRowDisplay {
  return {
    owner, subject, installation: { scope: "project", manifest_digest: "digest", install_id: "inst", installation_generation: "gen" },
    declaration: { kind: subject.kind, owner, owner_prefix: "example", fields, forms: { row: { fields: ["title"] }, card: { fields: ["title"] } } },
    read: { state: "ok", revision: "one", values: { title } },
  };
}
function rows(): Pick<SurfaceHomeDisplay, "display" | "groups" | "position"> {
  return {
    position: { kind: "home", pin: true, forms: ["row", "card"] },
    groups: [
      { kind: "attention", items: [waiting], state: "ok" },
      { kind: "plugin", owner_plugin_id: owner, state: "ok", items: [first, second] },
      { kind: "outline", owner_plugin_id: owner, state: "ok", items: [outline], outline: [{ subject: outline.subject, depth: 0 }],
        title: { owner: "workbench", key: "workbench.home.sources" } },
    ],
    display: { owners: { [owner]: { name: "My plugin" } }, rows: [
      row(waiting, "Please review"), row(first, "Session A"), row(second, "Session B"), row(outline, "My progress"),
    ] },
  };
}

for (const locale of ["zh", "en", "ja"]) test("a normal row can be pinned, changed, hidden and restored on the home in " + locale, async t => {
  const view = await homeController(t, locale, layout, [], rows());
  const check = (pinned: boolean) => {
    const html = view.html();
    const [attention, a, b] = ["Please review", "Session A", "Session B"].map(text => html.indexOf(text));
    assert.ok(attention! >= 0 && attention! < a! && attention! < b!);
    assert.equal(b! < a!, pinned);
    assert.ok(html.includes("My progress"));
    assert.ok(!html.includes(action("pin", waiting)) && !html.includes(action("pin", outline)));
    assert.equal(html.includes(action("pin")), !pinned);
  };
  check(false);
  assert.ok(view.html().includes(view.word("workbench.surfaces.correct.pin")));
  const writing = Promise.withResolvers<void>();
  view.source.save = () => writing.promise;
  view.click(action("pin")); await setImmediate();
  check(true);
  writing.resolve(); await setImmediate();
  assert.deepEqual(structuredClone(view.saves[0]?.row_overrides), [{ subject: second.subject, pinned_position: 0 }]);
  await view.refresh();
  check(true);
  view.click(action("form:card")); await setImmediate();
  view.click(action("hide")); await setImmediate();
  assert.ok(!view.html().includes("Session B"));
  view.click("adjust"); await setImmediate();
  view.click("layout:row-reset-hidden"); await setImmediate();
  check(true);
  assert.deepEqual(structuredClone(view.saves.at(-1)?.row_overrides), [{ subject: second.subject, pinned_position: 0, form: "card" }]);
  view.click(action("restore")); await setImmediate();
  check(false);
  assert.equal(view.saves.at(-1)?.row_overrides, undefined);
  assert.deepEqual(view.calls, Array(5).fill("save"));
});

for (const state of ["no pin", "no position", "stale", "fallback", "unreadable"]) {
  test("the home does not offer to pin a row with " + state, async t => {
    const data = rows();
    if (state === "no pin") data.position!.pin = false;
    if (state === "no position") delete data.position;
    if (state === "stale") data.groups[1]!.items[1] = { ...second, state: "stale" };
    if (state === "fallback") data.display.rows[2]!.fallback = true;
    if (state === "unreadable") data.display.rows[2]!.read = { state: "unreadable" };
    const view = await homeController(t, "en", layout, [], data);
    assert.ok(view.html().includes("Session A"));
    assert.ok(!view.html().includes(action("pin")));
    assert.deepEqual(view.calls, []);
  });
}

test("pinning a row in card form preserves that choice and other rows, even after undo and redo", async t => {
  const other = { subject: first.subject, form: "row" as const };
  const mine = { subject: second.subject, form: "card" as const };
  const view = await homeController(t, "en", { ...layout, row_overrides: [other, mine] }, [], rows());
  view.click(action("pin")); await setImmediate();
  assert.deepEqual(structuredClone(view.saves[0]?.row_overrides), [other, { ...mine, pinned_position: 0 }]);
  view.click("adjust"); await setImmediate();
  view.click("layout:undo"); await setImmediate();
  assert.ok(view.html().includes(action("pin")));
  assert.ok(view.html().includes(action("form:row")));
  view.click("layout:undo"); await setImmediate();
  assert.ok(!view.html().includes(action("pin")));
  assert.ok(view.html().indexOf("Session B") < view.html().indexOf("Session A"));
  view.click(action("restore")); await setImmediate();
  assert.deepEqual(structuredClone(view.saves.at(-1)?.row_overrides), [other]);
  assert.deepEqual(view.calls, ["save", "undo", "undo", "save"]);
});
