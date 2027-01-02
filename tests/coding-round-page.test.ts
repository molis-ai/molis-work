// 115-2A: how Coding's page marks words an AI handed over, and that a round which got nowhere is said once.
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { fakeFailureView } from "./fixtures/page-request.js";
import { MiniElement } from "./fixtures/mini-element.js";
import { codingModule } from "./coding-piece.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

/** Whatever this test does not look at: it answers every read and call with itself. */
const rest: any = new Proxy(function () {}, { get: (_target, key) => key === Symbol.toPrimitive ? () => "" : key === Symbol.iterator ? [][Symbol.iterator].bind([]) : rest, set: () => true, apply: () => rest });
const node = (own: object = {}) => new Proxy({ dataset: {}, children: [], marks: new Set<string>(), hasAttribute: () => true, querySelectorAll: () => [],
  toggleAttribute(this: any, name: string, on: boolean) { if (on) this.marks.add(name); else this.marks.delete(name); }, ...own } as any, { get: (target, key) => key in target ? target[key] : rest });
const page = () => { const context = createContext({ document: { documentElement: { lang: "zh" }, createElement: () => node() }, window: {}, CSS: { escape: String } }); runInContext(pageTextScript("zh", "coding"), context); return context; };

test("the draft names the session worktree separately from project files and never substitutes a missing folder", () => {
  const { drawWelcome } = runInContext(codingModule("main/home"), page()) as { drawWelcome(page: object): void };
  const main = { workspace_id: "main", canonical_path: "/code/main", display_name: "主项目", access: "write" };
  const show = (workspaceId: string, worktree: { canonical_path: string } | null) => {
    let html = "";
    const turns = node({ querySelector: () => null, insertAdjacentHTML: (_where: string, value: string) => { html = value; } });
    drawWelcome({ turns, input: { value: "修复搜索" }, root: node(), s: { intent: "execute", sessionOnShow: true, workspaceId, worktree,
      state: { workspace: main, workspaces: [main] } } });
    return html;
  };
  assert.match(show("main", null), /主项目/);
  const selected = show("main", { canonical_path: "/code/feature" });
  assert.match(selected, /工作树 · feature/);
  assert.match(selected, /查看项目文件/);
  assert.doesNotMatch(selected, /主项目/);
  const lost = show("missing", null);
  assert.doesNotMatch(lost, /主项目|本轮可以编辑文件/);
  assert.match(lost, /原项目目录暂不可用/);
});

test("a late priority reply cannot retarget the next conversation's menu", async () => {
  const ctx = page(), button = new MiniElement("button");
  const message = node({ textContent: "", prepend(...words: string[]) { message.textContent = words.join("") + message.textContent; } });
  const reply = Promise.withResolvers<object>(), writes: [string, boolean][] = [];
  ctx.molisWorkRequest = Object.assign((path: string, { body }: { body?: { on: boolean } }) => {
    if (!body) throw new Error("session list unavailable");
    writes.push([path, body.on]);
    return reply.promise;
  }, fakeFailureView().view);
  const s = { current: "slides", sessionOnShow: true, state: { sessions: [] }, ports: { status() {} } };
  const scope = { s, refs: {}, input: node(), host: { pluginRoute: String, returns: { arrived: async () => null } },
    q: (key: string) => key === "[data-coding-priority]" ? button : message,
    lifetime: { alive: true, listen(el: MiniElement, type: string, fn: () => void) { el.addEventListener?.(type, fn); } } };
  const { renderPriority } = runInContext(codingModule("main/read"), ctx);
  runInContext(codingModule("main/mount-submit"), ctx).mountComposer(scope);
  renderPriority(scope, s.current, false);
  button.click();
  renderPriority(scope, s.current, false);
  assert.ok(button.disabled, "a refresh must not allow a second click while saving");
  s.current = "signup";
  renderPriority(scope, s.current, false);
  assert.equal(button.disabled, false, "other conversations are immediately usable");
  reply.resolve({ priority: true, notified: [] });
  await tick();
  assert.equal(message.textContent, "");
  const reading = Promise.withResolvers<string>();
  Object.assign(s, { loading: true, reading: reading.promise });
  button.click();
  await tick();
  assert.ok(button.disabled, "wait for the pending read before accepting another change");
  reading.resolve("failed");
  await tick();
  assert.deepEqual(writes, [["/sessions/slides/priority", true], ["/sessions/signup/priority", true]]);
  assert.equal(button.getAttribute("aria-checked"), "true");
  assert.equal(button.disabled, false);
  assert.equal(message.textContent, pageText("zh", "coding")("coding.priority.no-one") + " session list unavailable");
});

test("a check that only a sub-task's change made old can be looked at again by the button under it", async () => {
  const ctx = page(), sent: object[] = [], shown: unknown[] = [];
  Object.assign(ctx, { structuredClone: (value: unknown) => value, crypto });
  ctx.molisWorkRequest = Object.assign(async () => ({}), { show: (_place: unknown, error: unknown) => { shown.push(error); }, text: String });
  const at = (minute: number) => `2026-09-21T00:0${minute}:00Z`, done = (call_id: string, name: string, activity_kind: string, target: string, more: object = {}) => ({ call_id, name, activity_kind, target, state: "completed", ...more });
  const run = { ref: { session_id: "s", run_id: "r" }, phase: "completed", turns: [], frozen: { directory: { canonical_path: "/repo" } }, activity: [done("w", "write", "file-change", "a.ts", { at: at(1) }), done("t", "run-command", "command", "pnpm test", { command_end: 0, at: at(2) }), done("s", "subagent", "tool", "改", { child_run: { session_id: "c", run_id: "c1" }, at: at(3) })] };
  const own = { current: "slides", aside: null, record: "", records: [], planEntries: [], state: new Proxy({}, { get: () => [] }), allRuns: [run], lastRun: run, sendingSessions: new Set(), subagentGroups: [{ run_id: "r", children: [{ child_run: { session_id: "c", run_id: "c1" }, workspace_path: "/repo", activity: [done("x", "write", "file-change", "b.ts")] }] }] };
  // The session's other choices are none.
  const s = new Proxy(own, { get: (held, key) => key in held ? held[key as keyof typeof own] : new Map() });
  const { ROUND_CLICKS } = runInContext(codingModule("main/click-round"), ctx) as { ROUND_CLICKS: [string, (page: object, target: object) => unknown][] };
  const press = ROUND_CLICKS.find(([selector]) => selector === "[data-coding-read-check]")![1], words: string[] = [];
  const beside = (held: object) => new Proxy(held, { get: (one, key) => Reflect.get(one, key) ?? rest });
  const refs = { composerModels: beside({ value: () => JSON.stringify(["p", "m"]), effort: () => undefined }), inputReceipts: { start: async (_id: string, body: object) => { sent.push(body); return {}; } } };
  void press({ s, refs: beside(refs), host: { pluginRoute: String }, readText: String, lifetime: { alive: true }, q: () => node({ set textContent(value: string) { words.push(value); } }), root: node(), turns: node(), input: node() }, { dataset: { codingReadCheck: "r", codingCheckCall: "t" } });
  for (let turn = 0; turn < 5 && !sent.length; turn++) await tick();
  assert.deepEqual([words.includes(pageText("zh", "coding")("coding.round.card.check-changed")), (sent[0] as { read_check?: { call_id: string } } | undefined)?.read_check?.call_id], [false, "t"], String(shown[0]));
});

test("selecting a session closes its old reader but leaves one opened during refresh in place", async () => {
  const { openCodingItem } = runInContext(codingModule("main/select"), page()) as { openCodingItem(page: object, id: string): Promise<void> };
  const loading = Promise.withResolvers<void>();
  const s = { current: "s", sessionOnShow: true, itemTicket: 0, reportTicket: 0, selectionTask: loading.promise, state: { sessions: [] } };
  let reader = "previous";
  const opening = openCodingItem({ s, host: {}, q: () => node(), root: node(), turns: node(),
    refs: { changeReview: { close() { reader = ""; } } } }, "s");
  const before = reader;
  reader = "chosen while loading";
  loading.resolve();
  await opening;
  assert.equal(reader, "chosen while loading");
  assert.equal(before, "");
});

test("a delayed review read keeps checks refreshed while waiting and still reads a new verdict", async () => {
  const context = page(), reply = Promise.withResolvers<unknown>(), rendered = Promise.withResolvers<string>();
  context.molisWorkRequest = () => reply.promise;
  const { mountFileReview } = runInContext(codingModule("main/file-review"), context) as { mountFileReview(page: object): (data: object) => void };
  const run = { ref: { run_id: "r" }, phase: "completed", activity: [], checks: { runs: [], unseen: 1 } };
  const state = { current: "s", allRuns: [run], olderViews: new Map([["r", run]]), windowRuns: [], subagentGroups: [] };
  const footer = node(), refs = node();
  Object.defineProperty(footer, "innerHTML", { set: rendered.resolve });
  const open = mountFileReview({ refs, s: state, host: { pluginRoute: (path: string) => path }, lifetime: node({ alive: true, visible: false }),
    q: (selector: string) => selector === "[data-coding-verdict]" ? footer : node() });
  open({ change: { run_id: "r", origin: { session_id: "s" }, applied: true, files: [{ review: { execution: "applied" } }] } });
  refs.refreshFileChecks([{ ...run, checks: { runs: [{ when: "after-changes", check_id: "rules", display_name: "Page rules", files: ["cap.ts"], state: "failed", exit_code: 1 }] } }]);
  reply.resolve({ runs: [{ ...run, file_review: { revision: 1, status: "accepted" } }] });
  const html = await rendered.promise;
  assert.match(html, /「Page rules」未通过/);
  assert.doesNotMatch(html, /等你看过/);
  assert.match(html, /已验收/);
});

test("words another conversation's AI handed over are marked, and what the person typed is not", () => {
  const { turnNode } = runInContext(codingModule("main/run-turn"), page()) as { turnNode(page: unknown, block: unknown, turn: unknown, run: unknown, all: unknown[]): { marks: Set<string> } };
  const at = { host: { receipts: { line: () => null } }, turns: node(), s: { renderedText: new WeakMap(), current: "s" }, refs: { writerDirectories: { renderTurn: () => true }, inputReceipts: { act: () => rest } } };
  const opening = { turn_id: "t1", kind: "user", text: "把按钮改成蓝色" }, later = { turn_id: "t2", kind: "user", text: "再深一点", steer: { id: "i" } };
  const marked = (turn: object, written_by?: "host") => {
    const run = { ref: { run_id: "r" }, phase: "completed", frozen: {}, turns: [opening, later], ...(written_by ? { original_input: { written_by } } : {}) };
    return turnNode(at, node(), turn, run, [run]).marks.has("data-handed");
  };
  assert.deepEqual([marked(opening, "host"), marked(opening), marked(later, "host")], [true, false, false], "a word the person adds meanwhile is their own");
});

test("a round that got nowhere is said under its answer alone; one that broke is also said on the status line", () => {
  const { renderFacts } = runInContext(codingModule("main/run-facts"), page()) as { renderFacts(page: unknown, all: unknown[]): void };
  const said = (stop_category?: string) => {
    const status = { textContent: "-", dataset: {} as Record<string, string> }, run = { ref: { run_id: "r" }, phase: "failed", usage: { tokens: {} }, turns: [], activity: [], frozen: { model_id: "m", role_id: "builder", skills: [], text_materials: [], directory: null }, stop_category };
    renderFacts({ q: (selector: string) => selector === "[data-coding-status]" ? status : node(), lifetime: { alive: true }, readText: String, refs: { roundView: { explainFailure: () => ({ title: "这一轮没有完成" }) } },
      s: { phases: {}, state: {}, ROLE_NAMES: {}, lastRun: run, sessionOnShow: true } }, [run]);
    return [status.textContent, status.dataset.error];
  };
  assert.deepEqual(said("no-progress"), ["", "false"]);
  assert.deepEqual(said("provider"), ["这一轮没有完成", "true"]);
});
