import assert from "node:assert/strict";
import test from "node:test";
import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createContext, runInContext } from "node:vm";
import type { ConversationBoardState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingModule } from "./coding-piece.js";
import { pageTextScript } from "./fixtures/page-text.js";

// specs/conversation-execution-ui CUI-03, CUI-21, CUI-22: what the board says when part of it is folded away, stale or not readable.

const task = (id: string, state: AgentBoardTask["state"], more: Partial<AgentBoardTask> = {}): AgentBoardTask => ({ id, generation: 1, title: id, title_from: "ai", state, ...more });
const view = (...tasks: AgentBoardTask[]) => ({ session_id: "s", version: 1, tasks });
const page = createContext({ document: { documentElement: { lang: "zh" } }, window: {} });
runInContext(pageTextScript("zh", "coding"), page);
const { boardHtml, glanceHtml } = runInContext(codingModule("task-lines"), page) as {
  boardHtml(state: ConversationBoardState, opened: Record<string, boolean>): string; glanceHtml(state: Exclude<ConversationBoardState, { kind: "loading" }>): string;
};

test("a stage the person folded still says that something in it waits for them, and one that failed says so", () => {
  const board = view(task("stage", "running"), task("ask", "waiting", { parent: "stage" }), task("write", "running", { parent: "stage" }), task("broken", "failed", { parent: "stage" }));
  const line = (opened: Record<string, boolean>) => boardHtml({ kind: "board", view: board, at: 0 }, opened);
  assert.match(line({}), /data-task="ask"/, "a stage with work under way is open");
  const folded = line({ stage: false });
  assert.doesNotMatch(folded, /data-task="ask"/);
  assert.match(folded, /<button[^>]*data-task="stage"[^>]*data-state="waiting"[\s\S]*等你/);
  const failed = boardHtml({ kind: "board", view: view(task("stage", "running"), task("broken", "failed", { parent: "stage" })), at: 0 }, { stage: false });
  assert.match(failed, /data-task="stage"[^>]*data-state="failed"[\s\S]*没成/);
});

test("a board that cannot be read is never an empty one, and one kept through a cut says from when it is", () => {
  const unreadable = boardHtml({ kind: "unreadable" }, {});
  assert.match(unreadable, /data-tasks-read-again/);
  const offline = boardHtml({ kind: "board", view: view(task("write", "running")), at: Date.UTC(2026, 11, 17, 8, 5), offline: true }, {});
  assert.match(offline, /data-task="write"/, "what was known stays");
  assert.match(offline, /data-offline/);
  assert.equal(boardHtml({ kind: "loading" }, {}), "", "not read yet is said as nothing, not as no tasks");
});

test("the one line at the conversation's end names what needs the person before what is merely under way", () => {
  const line = (...tasks: AgentBoardTask[]) => glanceHtml({ kind: "board", view: view(...tasks), at: 0 });
  const waiting = line(task("write", "running"), task("ask", "waiting"), task("send", "queued"));
  assert.match(waiting, /ask/); assert.match(waiting, /等你/);
  assert.match(line(task("write", "done"), task("send", "done")), /2/, "nothing under way: how many are done");
  assert.equal(line(), "", "no tasks, no line");
  assert.notEqual(glanceHtml({ kind: "unreadable" }), "", "a board that cannot be read is not one without tasks");
});
