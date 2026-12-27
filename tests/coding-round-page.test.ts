// 115-2A: how Coding's page marks words an AI handed over, and that a round which got nowhere is said once.
import assert from "node:assert/strict";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { codingModule } from "./coding-piece.js";
import { pageTextScript } from "./fixtures/page-text.js";

/** Whatever this test does not look at: it answers every read and call with itself. */
const rest: any = new Proxy(function () {}, { get: (_target, key) => key === Symbol.toPrimitive ? () => "" : key === Symbol.iterator ? [][Symbol.iterator].bind([]) : rest, set: () => true, apply: () => rest });
const node = (own: object = {}) => new Proxy({ dataset: {}, children: [], marks: new Set<string>(), hasAttribute: () => true, querySelectorAll: () => [],
  toggleAttribute(this: any, name: string, on: boolean) { if (on) this.marks.add(name); else this.marks.delete(name); }, ...own } as any, { get: (target, key) => key in target ? target[key] : rest });
const page = () => { const context = createContext({ document: { documentElement: { lang: "zh" }, createElement: () => node() }, window: {}, CSS: { escape: String } }); runInContext(pageTextScript("zh", "coding"), context); return context; };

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
