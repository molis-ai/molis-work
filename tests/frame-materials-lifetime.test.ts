import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { childMaterialsPicker, pageMaterialsPicker, pageSkillPicks, pageWorkspaces } from "../apps/workbench/src/browser/plugin-frame/pickers.js";
import type { FrameDown, FrameScope, FrameUp } from "../apps/workbench/src/browser/plugin-frame/types.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";

function bridge(t: TestContext) {
  const doc = Object.assign(new EventTarget(), { documentElement: { dataset: { knowledgePicker: "1" } } });
  const bodies: unknown[] = [], notices: string[] = [];
  const posts: FrameDown[] = [], checks: { path: string; signal?: AbortSignal }[] = [];
  const release = Promise.withResolvers<void>();
  const before = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, { document: doc, t: uiText, molisWorkRequest: async (path: string, options: { signal?: AbortSignal; body?: { input?: { subject?: { id: string } } } }) => {
    checks.push({ path, signal: options.signal });
    bodies.push(options.body);
    await release.promise;
    if (options.body?.input?.subject?.id === "private") throw new Error("refused");
    return { directories: [{ workspace_id: "dir", access: "read_write" }] };
  } });
  t.after(() => {
    for (const key of ["document", "molisWorkRequest", "t"]) {
      if (before[key]) Object.defineProperty(globalThis, key, before[key]!);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  let visible = true;
  const gone = new Set<() => void>();
  const scope = { alive: true, get visible() { return visible; }, own() {}, assertCurrent() {},
    whenVisible(run: () => () => void) { const off = run(); gone.add(off); return () => gone.delete(off); },
    listen(target: EventTarget, name: string, listener: EventListener) { target.addEventListener(name, listener); },
  } as unknown as FrameScope;
  const leave = () => { visible = false; for (const off of gone) off(); visible = true; };
  const port = { postMessage: (message: FrameDown) => posts.push(structuredClone(message)) } as unknown as MessagePort;
  const pick = pageMaterialsPicker(port, scope, "page", path => path, text => notices.push(text), () => true);
  const open = (request_id: string) => {
    let token = "";
    doc.addEventListener("molis-work:knowledge-pick", event => { token = (event as CustomEvent).detail.request_id; }, { once: true });
    pick({ type: "knowledge-pick", request_id, selected: [] });
    assert.ok(token);
    return (items: unknown[]) => doc.dispatchEvent(new CustomEvent("molis-work:knowledge-picked", {
      detail: { request_id: token, outcome: "confirmed", items },
    }));
  };
  return { open, pick, port, scope, doc, leave, posts, checks, notices, bodies, async finish() { release.resolve(); await setImmediate(); } };
}

const material = (id: string) => ({ title: id, ref: { subject: { kind: "note", id }, pin: { mode: "current", read_revision: "v1" } } });
const answer = (request_id: string, outcome: string, items: unknown[] = []) => ({ type: "knowledge-picked", request_id, outcome, items });

test("leaving and returning while the page checks materials cancels the choice even when the read succeeds", async t => {
  const b = bridge(t);
  b.open("before")([material("one")]);
  b.leave();
  await b.finish();
  assert.deepEqual(b.posts, [answer("before", "cancelled")]);
  assert.equal(b.checks[0]?.signal?.aborted, true);
});

test("a later request cancels an open dialog and a pending check, keeping an explicit empty choice", async t => {
  const b = bridge(t);
  const old = b.open("open");
  b.open("pending")([material("one")]);
  old([material("late")]);
  b.open("new")([]);
  await b.finish();
  assert.deepEqual(b.posts, [answer("open", "cancelled"), answer("pending", "cancelled"), answer("new", "confirmed")]);
  assert.equal(b.checks.length, 1);
});

test("the page delivers only the reference and title that it started checking", async t => {
  const b = bridge(t);
  const first = material("selected"), confirm = b.open("pick");
  confirm([first]);
  first.ref.subject.id = first.title = "other";
  confirm([material("duplicate")]);
  await b.finish();
  assert.deepEqual(b.posts, [answer("pick", "confirmed", [material("selected")])]);
  assert.equal(b.checks.length, 1);
});

test("an aborted frame request closes the outer picker and ignores its late result", t => {
  const b = bridge(t);
  const asks: FrameUp[] = [], responses: unknown[] = [];
  const port = Object.assign(new EventTarget(), { postMessage: (message: FrameUp) => asks.push(message) });
  childMaterialsPicker(port as unknown as MessagePort, b.scope, () => "press");
  b.doc.addEventListener("molis-work:knowledge-picked", event => responses.push((event as CustomEvent).detail));
  const stop = new AbortController();
  b.doc.dispatchEvent(new CustomEvent("molis-work:knowledge-pick", { detail: { request_id: "before", signal: stop.signal } }));
  stop.abort();
  const id = (asks[0] as Extract<FrameUp, { type: "knowledge-pick" }>).request_id;
  port.dispatchEvent(new MessageEvent("message", { data: answer(id, "confirmed", [material("late")]) }));
  assert.deepEqual(responses, [{ request_id: "before", outcome: "cancelled", items: [] }]);
  assert.deepEqual(asks.slice(1), [{ type: "knowledge-pick-cancel", request_id: id }]);
});

test("a skill panel from an earlier visit cannot answer the reopened view", t => {
  const b = bridge(t);
  let reply = "";
  b.doc.addEventListener("molis:skill-pick-open", event => { reply = (event as CustomEvent).detail.reply; });
  const pick = pageSkillPicks(b.port, b.scope, { getBoundingClientRect: () => ({ left: 0, top: 0 }) } as HTMLElement, "page", () => true);
  pick({ type: "skill-pick", consumer: "assistant", picks: [], index: null, box: { x: 1, y: 2, width: 10, height: 2 }, reply: "first" });
  assert.ok(reply);
  b.leave();
  b.doc.dispatchEvent(new CustomEvent("molis:skill-redo", { detail: { reply, named: [] } }));
  assert.deepEqual(b.posts, []);
});

test("returning to a folder view does not resume the previous request for write access", async t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks() }));
  const b = bridge(t);
  const request = pageWorkspaces(b.port, b.scope, "page", path => path, "viewer", "project", () => true);
  const pending = request({ type: "workspace", id: 1, operation: "set_read_write", value: "dir" });
  b.leave();
  await b.finish();
  await pending;
  assert.deepEqual(b.checks.map(check => check.path), ["/api/host/plugin-page-check"]);
  const result = b.posts[0];
  assert.ok(result?.type === "workspace-result" && result.error && !result.workspace);
});

test("permission checks distinguish a partial choice, total failure and an intentional clear", async t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks() }));
  const b = bridge(t), first = material("visible"), last = material("also visible"), hidden = material("private");
  b.open("partial")([first, hidden, last]);
  await b.finish();
  b.open("none")([hidden]);
  await b.finish();
  b.open("clear")([]);
  await b.finish();
  assert.deepEqual(b.posts, [
    answer("partial", "confirmed", [first, last]),
    answer("none", "cancelled"),
    answer("clear", "confirmed"),
  ]);
  assert.equal(b.notices.length, 2);
});

test("the folder reference is checked with the folder reader, not a knowledge text request", async t => {
  const b = bridge(t), folder = material("ws:src");
  folder.ref.subject.kind = "workspace_folder";
  folder.ref.pin.read_revision = "a".repeat(64);
  b.open("folder")([folder]);
  await b.finish();
  assert.deepEqual(b.posts, [answer("folder", "confirmed", [folder])]);
  assert.deepEqual(b.bodies, [{ reference: { capability_id: "materials.read" }, input: { ref: folder.ref, mode: "head" } }]);
});

test("reusing a child id cannot adopt the first result, even when cancel opens a third request", t => {
  const b = bridge(t), asks: FrameUp[] = [], responses: unknown[] = [];
  const port = Object.assign(new EventTarget(), { postMessage: (message: FrameUp) => asks.push(message) });
  childMaterialsPicker(port as unknown as MessagePort, b.scope, () => "press");
  const ask = (id: string) => b.doc.dispatchEvent(new CustomEvent("molis-work:knowledge-pick", { detail: { request_id: id } }));
  b.doc.addEventListener("molis-work:knowledge-picked", event => {
    responses.push((event as CustomEvent).detail);
    if (responses.length === 1) ask("same");
  });
  ask("same");
  ask("interrupted");
  const picks = asks.filter((item): item is Extract<FrameUp, { type: "knowledge-pick" }> => item.type === "knowledge-pick");
  assert.equal(picks.length, 2);
  assert.notEqual(picks[0]!.request_id, picks[1]!.request_id);
  for (const [index, request] of picks.entries())
    port.dispatchEvent(new MessageEvent("message", { data: answer(request.request_id, "confirmed", [material(String(index))]) }));
  assert.deepEqual(responses, [
    { request_id: "same", outcome: "cancelled", items: [] },
    { request_id: "interrupted", outcome: "cancelled", items: [] },
    { request_id: "same", outcome: "confirmed", items: [material("1")] },
  ]);
});

test("late cancellation only closes the matching parent request", async t => {
  const b = bridge(t);
  b.open("old")([material("old")]);
  const next = b.open("next");
  b.pick({ type: "knowledge-pick-cancel", request_id: "old" });
  next([material("new")]);
  await b.finish();
  assert.deepEqual(b.posts, [answer("old", "cancelled"), answer("next", "confirmed", [material("new")])]);
});
