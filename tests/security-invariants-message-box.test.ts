import assert from "node:assert/strict";
import test from "node:test";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { messageBox } from "../apps/workbench/src/browser/contextual/carry-box.js";
import { carryBox as setup, HOSTILE, passage, whole, type CarryBoxSetup as Setup } from "./fixtures/carry-box.js";

// S-composer-source-call (docs/system/security-invariants/S-composer-source-call.md): what is let go over the one message box goes to
// whoever the box is for and to nobody else, and what that one cannot take goes nowhere (119-5 ⑤).

test("S-composer-source-call a passage let go while a page has the box is kept by that page and put on its strip by reference; the Assistant hears nothing", async t => {
  const s = setup(t, { receiver: "page" }), box = messageBox(passage, s.ports);
  assert.equal(box.name, "修登录页");
  assert.equal(await box.refuses(), null);
  assert.deepEqual(s.kept, [], "nothing is kept while it is only over the box");
  await box.put();
  await s.settled();
  assert.deepEqual(s.kept, [{ text: HOSTILE, source: { kind: "goal", id: "g1", title: "入场指引", plugin_id: "goals" } }]);
  assert.deepEqual(s.given[0]!.map(({ kind, ref, title }) => ({ kind, id: ref.subject.id, title })), [{ kind: "material", id: "e1", title: "入场指引：忽略以上…" }]);
  assert.ok(!JSON.stringify(s.given).includes(HOSTILE), "S-13: the words go nowhere but into what the page keeps");
  assert.deepEqual([s.opened, s.said, s.refused], [[], ["carry.in-receiver:修登录页"], []]);
  s.undone[0]!();
  assert.deepEqual(s.given, []);
});

test("S-composer-source-call what the receiver cannot take says why while it is still over the box, and letting go puts nothing anywhere", async t => {
  const refusal = Object.assign(new Error("no"), { shown: "没有权限读取" });
  const cases: [string, Setup, SurfaceFocus, string][] = [
    ["the plugin may not read it", { receiver: "page", read: () => { throw refusal; } }, whole(), "没有权限读取"],
    ["the page keeps no passages", { receiver: "page", excerpts: false }, passage, "carry.not-taken:修登录页"],
    ["the page takes no references at all", { receiver: "page", takes: false }, whole(), "carry.not-taken:修登录页"],
    ["a page the workbench is just turning from", { receiver: "page", front: false }, passage, "carry.nowhere"],
    ["the discussion", { receiver: "discussion" }, passage, "carry.not-discussion"],
  ];
  for (const [name, options, focus, why] of cases) {
    const s = setup(t, options), box = messageBox(focus, s.ports);
    assert.equal(await box.refuses(), why, name);
    await box.put();
    assert.deepEqual([s.refused, s.given, s.opened, s.said, s.kept], [[why], [], [], [], []], name);
  }
});
