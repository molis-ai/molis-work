import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { ASSISTANT_WENT_ON_EVENT } from "@molis-ai/molis-work-contracts/platform/dom-events";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { assistantViewFixtures } from "./fixtures/assistant-browser-contract.js";
import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";

const readText = pageTextForPacks("zh", chinesePagePacks());

for (const after of ["stay", "finishing", "stopped", "switch", "another project", "new round", "busy", "back", "undo interrupted", "needs connection", "adoption failed"]) test(`adopting a setup continues only its own round and keeps undo there: ${after}`, async () => {
  const original = assistantViewFixtures.running;
  const view = (work_id: string, run_id: string) => ({ ...original, work: { ...original.work, work_id, state: "completed" },
    rounds: [{ ...original.rounds[0], run_id, phase: "completed", activity: work_id === "a" || after === "switch" ? [{ capability_id: "arrangement.proposal.save", state: "completed" }] : [] }] });
  const a = view("a", "first"), b = view("b", "second"), session = { project: { id: a.work.scope.project_id }, curId: "a", view: a };
  const busy = after === "busy" || after === "back", away = after === "switch" || after === "another project" || busy;
  if (after === "stopped") a.work.state = "stopped";
  if (after === "another project") b.work.scope = { ...b.work.scope, project_id: "other" };
  const read = Promise.withResolvers<void>(), apply = Promise.withResolvers<void>(), undo = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>();
  const effects: string[] = [], sent: unknown[] = [], reverted: string[] = [], opened: string[] = [], window = new EventTarget();
  for (const name of ["molis:assistant-effect", ASSISTANT_WENT_ON_EVENT]) window.addEventListener(name, event => {
    const { work_id, capability_id } = (event as CustomEvent).detail;
    effects.push(work_id, capability_id ?? name);
  });
  const label = { textContent: readText("workbench.arrange.plan.go") };
  const card = Object.assign(new EventTarget(), { querySelector: () => label, dataset: { setupAct: "" }, hidden: true, innerHTML: "", isConnected: false,
    closest() { return this; }, remove() { this.isConnected = false; } });
  const thread = { append() { card.isConnected = true; } }, document = { createElement: () => card };
  const source = after === "switch" ? { kind: "saved", setup_id: "film" } : after === "busy" ? { kind: "draft", draft_id: "draft" } : { kind: "package", plugin_id: "film" };
  const open = { id: "plan", proposal: { title: "河岸放映会", understanding: "筹备放映", source, gaps: [] } };
  const parts = [{ part_id: "doors", decision: "create", proposal: { kind: "plugin", name: { literal: "入场" } } },
    ...after === "needs connection" ? [{ part_id: "mail", decision: "needs_connection", proposal: { kind: "connection", purpose: { literal: "接收报名" } } }] : [],
    ...source.kind === "saved" ? [{ part_id: "proof", decision: "update", proposal: { kind: "skill", name: { literal: "校对" }, state: "off" } }] : []];
  let taken = false;
  const interrupted = after === "undo interrupted";
  const molisWorkRequest = async (path: string, { body }: { body: { adoption_id: string; request_id: string; part_ids: string[] } }) => {
    if (path.includes("?proposal=")) return { open: taken ? null : open };
    if (path.endsWith("/library") && source.kind !== "draft") return { packs: [{ source: { kind: "package", plugin_id: "other" }, part_ids: ["stage"] }, { source, part_ids: parts.map(part => part.part_id) }] };
    if (path.endsWith("/draft?id=draft")) return { draft: { blueprint: { parts } } };
    if (path.endsWith("/preview")) return { preview_id: "one", parts: parts.filter(part => body.part_ids.includes(part.part_id)) };
    if (path.endsWith("/apply")) {
      await apply.promise;
      return { adoption_id: "reserved", steps: body.part_ids.map(part_id => ({ part_id, state: part_id === "mail" ? "needs_connection" : "applied" })) };
    }
    if (path.endsWith("/adopt")) { taken = true; return after === "adoption failed" ? { phase: "failed", error: "未能放入资料" } : { phase: "complete" }; }
    if (path.endsWith("/revert")) {
      assert.equal(body.adoption_id, "reserved"); reverted.push(body.request_id); await undo.promise;
      if (interrupted && reverted.length === 1) throw new Error("offline");
      const result = interrupted ? { state: "skipped", reason: "revision_changed" } : { state: "detached" };
      return { undo: { steps: [{ part_id: "doors", ...result }] } };
    }
    throw new Error(path);
  };
  molisWorkRequest.text = () => "暂时离线";
  const api = async (path: string, method: string, body: Record<string, unknown>, route = session.project.id + "/api/assistant" + path) => {
    if (path === "/works/a") { opened.push(route); if (after === "back") await read.promise; return busy ? { ...a, work: { ...a.work, state: "running" } } : a; }
    sent.push([path, method, route, body.work_id, body.goes_on_run, body.only_if_last, body.written_by, body.text]);
    await reply.promise;
  };
  const ui = assistantModule("setup-card", { crypto, document, window, CustomEvent, molisWorkRequest }).createSetupCard({
    session, thread, signal: new AbortController().signal, readText, api, inPartition: (id: string, path: string) => id + path,
  });
  const show = async (next: typeof a) => {
    session.curId = next.work.work_id; session.project.id = next.work.scope.project_id; session.view = next; ui.sync(); await tick();
  };
  const click = (act: string) => { assert.ok(card.isConnected && card.innerHTML.includes(`data-setup-act="${act}"`)); card.dataset.setupAct = act; card.dispatchEvent(new Event("click")); };
  await show(after === "finishing" || after === "stay" ? { ...a, work: { ...a.work, state: "running" } } : a);
  if (after === "stay") {
    assert.ok(card.innerHTML.includes(label.textContent));
    const { activity } = a.rounds[0]!;
    activity.push(activity[0]!);
    await show(a);
    assert.equal(label.textContent, readText("workbench.assistant-setup.adopt"));
  }
  assert.ok(card.innerHTML.includes('data-setup-part="doors"'));
  if (source.kind === "saved") assert.ok(card.innerHTML.includes("校对") && card.innerHTML.includes(readText("workbench.skill-picks.state-off")));
  click("adopt");
  if (away) {
    await show(b);
    assert.ok(!card.isConnected, "the same project proposal cannot be taken again from an older conversation");
  }
  if (after === "new round") await show(view("a", "later"));
  if (after === "finishing") await show(a);
  apply.resolve(); await tick();
  if (after === "back") { await show(a); read.resolve(); await tick(); }
  assert.deepEqual(effects, ["a", "blueprints.adoption.apply"]);
  assert.deepEqual(opened, away ? ["fixture-project/api/assistant/works/a"] : []);
  if (after === "new round" || after === "stopped" || after === "finishing" || busy) return assert.deepEqual(sent, []);
  if (after === "adoption failed") {
    assert.ok(card.innerHTML.includes("未能放入资料"));
    assert.deepEqual(sent, []);
    click("undo"); undo.resolve(); await tick();
    return assert.deepEqual(reverted, ["reserved:revert"]);
  }
  if (after === "needs connection") {
    assert.ok(card.innerHTML.includes("接收报名") && card.innerHTML.includes(readText("workbench.scene.needs_connection")));
    assert.ok(!card.innerHTML.includes(readText("workbench.assistant-setup.done", { title: "河岸放映会" })));
  }
  assert.deepEqual(sent, [["/send", "POST", "fixture-project/api/assistant/send", "a", "first", true, "page", readText("workbench.assistant-setup.go-on")]]);
  if (!away) await show(b);
  reply.resolve(); await tick();
  assert.deepEqual(effects.slice(2), ["a", ASSISTANT_WENT_ON_EVENT]);
  assert.ok(!card.isConnected);
  await show(a); click("undo"); await show(b); undo.resolve(); await tick();
  assert.equal(card.isConnected, false);
  await show(a);
  if (interrupted) {
    assert.match(card.innerHTML, /暂时离线/);
    assert.deepEqual(effects.slice(4), []);
    click("undo"); await tick();
    assert.ok(card.innerHTML.includes("入场") && card.innerHTML.includes(readText("workbench.scene.revision_changed")));
    assert.ok(!card.innerHTML.includes("data-setup-act"));
  } else assert.ok(card.innerHTML.includes(readText("workbench.assistant-setup.undone", { title: "河岸放映会" })));
  assert.deepEqual(reverted, interrupted ? ["reserved:revert", "reserved:revert"] : ["reserved:revert"]);
  assert.deepEqual(effects.slice(4), ["a", "blueprints.adoption.revert"]);
});
