import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { doneAgain, hasRecord } from "../plugins/native/coding/src/active-steps.js";
import { codingModule } from "./coding-piece.js";
import { pageTextScript } from "./fixtures/page-text.js";

// 115-7: what the person says at the end of a step's record. The module runs as the page has it; only what it sends and what it is drawn into stand in.

class El {}
class Field extends El { value = ""; }
type Post = readonly [url: string, body: { readonly action: string; readonly notes: string; readonly generation: number }];
const STEP = "plan-1.step-1", DRAFT = (session: string) => `molis-coding-step-notes:/coding:${session}:${STEP}`;
/** Anything else of the page these do not turn on. */
const rest: unknown = new Proxy(function () {}, { get: (_, key) => key === Symbol.toPrimitive ? () => "" : key === "then" ? undefined : rest, apply: () => rest });
const beside = <T extends object>(own: T, other: unknown = rest): T => new Proxy(own, { get: (held, key) => key in held ? held[key as keyof T] : other });

function record() {
  const posts: Post[] = [], shown: string[] = [], told: (readonly [string, string])[] = [], kept = new Map<string, string>(), heard = new Map<string, (event: object) => void>();
  let answer: (() => void) | undefined, lost = false, refs: Record<string, unknown>;
  const context = createContext({ console, setTimeout, clearTimeout, crypto, structuredClone, window: {}, location: { pathname: "/coding" }, Element: El, HTMLElement: El, HTMLTextAreaElement: Field,
    document: { documentElement: { lang: "zh" }, activeElement: null, hasFocus: () => true, createElement: () => ({ append() {} }) },
    sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) },
    molisWorkRequest: Object.assign(async (url: string, options: { readonly method: string; readonly body: Post[1] }) => { if (options.method !== "POST") return {}; if (url.endsWith("/scope-check")) return { overlaps: [] }; posts.push([url, options.body]); if (lost) throw new Error("connection lost"); return { verdict: { status: options.body.action, notes: options.body.notes } }; }, { show: (_place: unknown, error: unknown) => shown.push(String(error)), text: String }) });
  runInContext(pageTextScript("zh", "coding"), context);
  const { mountVerdict, verdictHtml } = runInContext(codingModule("main/step-verdict"), context) as typeof import("../plugins/native/coding/src/browser/main/step-verdict.js");
  const work = { generation: 2, ended: "succeeded" as const, commands: [], files: [] }, task = { id: STEP, title: "补闰年", state: "done", generation: 2 } as AgentBoardTask;
  const s = beside({ current: "A", stepSaying: STEP, stepWork: { step: "k", revision: "1", work } as { step: string; revision?: string; work: typeof work & { verdict?: { status: string; notes: string } } }, allRuns: [], recovery: false, checkpointBusy: false, sendingSessions: new Set(), lastRun: { ref: { run_id: "r" }, phase: "running" },
    board: { state: { kind: "board", view: { tasks: [task] }, at: 0 } }, ports: { refresh() {} }, state: { models: [], workspaces: [], sessions: [] }, stateLoaded: true, stateNext: new Promise(() => {}) }, undefined);
  const page = beside({ s, host: { pluginRoute: (path: string) => path }, lifetime: { alive: true, visible: true, listen: (_: unknown, type: string, hear: (event: object) => void) => heard.set(type, hear) },
    refs: refs = beside<Record<string, unknown>>({ inputReceipts: { steer: (session: string, _run: string, words: string) => { told.push([session, words]); return new Promise(resolve => { answer = () => resolve("ok"); }); } } }) }) as never;
  const field = Object.assign(new Field(), { value: "还差闰年" }), place = { setAttribute() {}, removeAttribute() {}, querySelector: () => field } as never;
  kept.set(DRAFT("A"), field.value);
  mountVerdict(page, place, () => ({ task, work: s.stepWork.work as never }), () => {});
  return { s, refs: refs!, posts, shown, told, kept, html: (tasks = [task]) => { s.board.state.view.tasks = tasks; return verdictHtml(page, task, s.stepWork.work as never); },
    lose: () => { lost = true; }, press: (act: string) => heard.get("click")!({ target: Object.assign(new El(), { closest: () => ({ dataset: { stepVerdict: act } }) }) }), submit: () => heard.get("submit")!({ preventDefault() {} }), arrive: async () => { await setImmediate(); answer!(); for (let turn = 0; turn < 5; turn++) await setImmediate(); } };
}

test("what the person writes of a step goes to the AI as they wrote it, and is kept as said of that step once it is there", async () => {
  const at = record();
  assert.match(at.html(), /data-step-say[^]*data-step-verdict="back"/, "the line can be put away without a key");
  at.submit();
  await setImmediate();
  assert.deepEqual([at.told, at.posts, at.kept.get(DRAFT("A"))], [[["A", "「补闰年」：还差闰年"]], [], "还差闰年"], "nothing is called handed over before it is");
  await at.arrive();
  assert.deepEqual(at.posts.map(([url, body]) => [url.endsWith(`/sessions/A/steps/${STEP}/verdict`), { ...body }]), [[true, { action: "needs-work", notes: "还差闰年", generation: 2 }]]);
  assert.deepEqual([at.kept.has(DRAFT("A")), at.s.stepSaying, at.s.stepWork.work.verdict?.notes, at.shown], [false, "", "还差闰年", []]);
  assert.equal(at.s.stepWork.revision, undefined, "read once more: a reading that left before knows nothing of it");
});

test("the page turned to another conversation meanwhile: what was said stays with the one it was said in", async () => {
  const at = record();
  at.submit();
  await setImmediate();
  at.s.current = "B"; at.s.stepSaying = "other";
  await at.arrive();
  assert.deepEqual([at.posts.map(([url]) => url.includes("/sessions/A/")), at.kept.has(DRAFT("A")), at.s.stepSaying], [[true], false, "other"]);
});

test("told once, the AI is not told again because that could not be written down", async () => {
  const at = record();
  at.lose(); at.submit();
  await at.arrive();
  assert.deepEqual([at.told.length, at.posts.length, at.kept.has(DRAFT("A")), at.s.stepSaying, at.shown.length], [1, 1, false, "", 1]);
  assert.equal(at.s.stepWork.revision, "1", "what is kept here is all there is of it");
  assert.match(at.html(), /还差闰年[^]*已交给它/);
  assert.doesNotMatch(at.html(), /data-step-say|data-step-verdict="fix"/);
});

test("what was begun and put away is kept when the AI is told something else", async () => {
  const at = record();
  at.s.stepSaying = "";
  at.press("fix");
  await at.arrive();
  assert.deepEqual([at.told.map(([, words]) => words), at.kept.get(DRAFT("A"))], [["「补闰年」：没做成，接着做。"], "还差闰年"]);
});

test("what is to be put right goes to a round that may change files where the folder allows it, whatever the box is set to", async () => {
  for (const [writes, intent] of [[true, "execute"], [false, "review"]] as const) {
    const at = record(), started: unknown[] = [], none = () => new Map();
    Object.assign(at.s, { stepSaying: "", intent: "review", writes, lastRun: { ref: { run_id: "r" }, phase: "completed" }, workspaceId: "w", state: { models: [{ provider_id: "p", model_id: "m" }], workspaces: [{ workspace_id: "w" }], sessions: [] }, follow: { resume() {} },
      methodSelections: none(), mcpSourceSelections: none(), materialSelections: none(), characterSelections: none(), characterSkills: none() });
    Object.assign(at.refs, { inputReceipts: { open: async (_id: string, _words: string, _landed: unknown, start: () => Promise<boolean>) => start(), start: async (_id: string, body: { intent: string }) => { started.push(body.intent); return null; } },
      composerModels: beside({ value: () => JSON.stringify(["p", "m"]), effort: () => ({}) }), draft: { owns: () => false, flush: async () => {} } });
    at.press("fix");
    for (let turn = 0; turn < 20; turn++) await setImmediate();
    assert.deepEqual([started, at.s.intent, at.shown], [[intent], "review", []]);
  }
});

test("a step that was done again since is judged where that was, by its place on the board", () => {
  const at = record(), again = (number: number) => ({ id: `plan-1.rerun--step-1--${number}`, title: "补闰年", state: "done", generation: 1 }) as AgentBoardTask;
  at.s.stepSaying = "";
  assert.match(at.html(), /data-step-verdict="accepted"/);
  assert.equal(at.html([{ id: STEP } as AgentBoardTask, again(1)]), "");
  assert.deepEqual([doneAgain("plan-1.rerun--step-1--1", [STEP, "plan-1.rerun--step-1--2"]), doneAgain("plan-1.rerun--step-1--10", ["plan-1.rerun--step-1--9", "plan-2.rerun--step-1--11"]), doneAgain("note", ["note"])], [true, false, false]);
  assert.deepEqual([hasRecord(undefined), hasRecord({}), hasRecord({ returned_by: {} } as never)], [false, false, true], "one a sub-task handed back can be opened");
});
