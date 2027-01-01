import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createContext, runInContext } from "node:vm";
import type { ConversationBoardState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingModule } from "./coding-piece.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

// specs/conversation-execution-ui CUI-03, CUI-21, CUI-22: what the board says when part of it is folded away, stale or not readable.

const task = (id: string, state: AgentBoardTask["state"], more: Partial<AgentBoardTask> = {}): AgentBoardTask => ({ id, generation: 1, title: id, title_from: "ai", state, ...more });
const view = (...tasks: AgentBoardTask[]) => ({ session_id: "s", version: 1, tasks });
const page = createContext({ document: { documentElement: { lang: "zh" } }, window: {} });
runInContext(pageTextScript("zh", "coding"), page);
const { boardHtml, glanceHtml, paintBoard } = runInContext(codingModule("task-lines"), page) as {
  boardHtml(state: ConversationBoardState, opened: Record<string, boolean>): string;
  glanceHtml(state: Exclude<ConversationBoardState, { kind: "loading" }>): string;
  paintBoard(place: HTMLElement, html: string): void;
};

test("a stage the person folded still says that something in it waits for them, and one that failed says so", () => {
  const board = view(task("stage", "running"), task("ask", "waiting", { parent: "stage" }), task("write", "running", { parent: "stage" }), task("broken", "failed", { parent: "stage" }));
  const line = (opened: Record<string, boolean>) => boardHtml({ kind: "board", view: board, at: 0 }, opened);
  assert.match(line({}), /data-task="ask"/, "a stage with work under way is open");
  const folded = line({ stage: false });
  assert.doesNotMatch(folded, /data-task="ask"/);
  assert.match(folded, /<button[^>]*data-task="stage"[^>]*data-state="waiting"[\s\S]*待你处理/);
  const failed = boardHtml({ kind: "board", view: view(task("stage", "running"), task("broken", "failed", { parent: "stage" })), at: 0 }, { stage: false });
  assert.match(failed, /data-task="stage"[^>]*data-state="failed"[\s\S]*失败/);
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
  assert.match(waiting, /ask/); assert.match(waiting, /待你处理/);
  assert.match(line(task("write", "done"), task("send", "done")), /2/, "nothing under way: how many are done");
  const coming = line(task("plan", "queued"), task("write", "queued", { parent: "plan" }), task("send", "queued"));
  assert.match(coming, /write/, "nothing taken up yet: the step that comes next"); assert.doesNotMatch(coming, /已完成|data-state="done"/, "that none is done says nothing");
  assert.match(line(task("write", "done"), task("send", "queued")), /send/);
  const stood = line(task("doing", "held"), task("part", "done", { parent: "doing" }));
  assert.match(stood, /doing[^]*已暂停/, "the AI was at it itself, though all that it holds is done"); assert.doesNotMatch(stood, /已完成/);
  assert.equal(line(), "", "no tasks, no line");
  assert.notEqual(glanceHtml({ kind: "unreadable" }), "", "a board that cannot be read is not one without tasks");
});

test("paintBoard patches task rows and marks in place across elapsed-time ticks and offline transitions", () => {
  // Minimal DOM subset covering paintBoard's template parsing and child patching in node:vm.
  class El {
    readonly tagName: string;
    readonly attrs = new Map<string, string>();
    readonly children: El[] = [];
    readonly dataset: Record<string, string> = {};
    parentElement: El | null = null;
    private rawText = "";
    constructor(tag: string, readonly ownerDocument: Doc) { this.tagName = tag.toUpperCase(); }
    get className() { return this.attrs.get("class") ?? ""; }
    get attributes() { return [...this.attrs.entries()].map(([name, value]) => ({ name, value })); }
    getAttributeNames() { return [...this.attrs.keys()]; }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    hasAttribute(name: string) { return this.attrs.has(name); }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    get firstElementChild() { return this.children[0] ?? null; }
    get nextElementSibling(): El | null {
      const siblings = this.parentElement?.children;
      if (!siblings) return null;
      const index = siblings.indexOf(this);
      return index >= 0 ? siblings[index + 1] ?? null : null;
    }
    get textContent(): string { return this.children.length ? this.children.map(c => c.textContent).join("") : this.rawText; }
    set textContent(value: string) { this.children.length = 0; this.rawText = value; }
    get innerHTML(): string {
      return this.children.length
        ? this.children.map(c => `<${c.tagName.toLowerCase()}${[...c.attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join("")}>${c.innerHTML}</${c.tagName.toLowerCase()}>`).join("")
        : this.rawText;
    }
    get childNodes() { return this.children.length ? [...this.children] : [this.rawText]; }
    isEqualNode(other: El): boolean {
      if (this.tagName !== other.tagName || this.attrs.size !== other.attrs.size || this.children.length !== other.children.length || this.rawText !== other.rawText) return false;
      for (const [k, v] of this.attrs) if (other.attrs.get(k) !== v) return false;
      return this.children.every((child, i) => child.isEqualNode(other.children[i]!));
    }
    replaceChildren(...nodes: Array<El | string>) {
      this.children.length = 0;
      this.rawText = "";
      for (const node of nodes) {
        if (typeof node === "string") this.rawText += node;
        else { node.remove(); node.parentElement = this; this.children.push(node); }
      }
    }
    insertBefore(node: El, before: El | null) {
      node.remove();
      node.parentElement = this;
      const at = before ? this.children.indexOf(before) : -1;
      if (at < 0) this.children.push(node); else this.children.splice(at, 0, node);
    }
    remove() {
      if (!this.parentElement) return;
      const at = this.parentElement.children.indexOf(this);
      if (at >= 0) this.parentElement.children.splice(at, 1);
      this.parentElement = null;
    }
    querySelector(selector: string): El | null {
      if (selector === ":scope > [data-task]") return this.children.find(c => c.hasAttribute("data-task")) ?? null;
      return null;
    }
    scrollIntoView() {}
  }
  const parse = (doc: Doc, html: string): El | null => {
    const stack: El[] = [];
    let root: El | null = null;
    const token = /<\/([a-z0-9-]+)>|<([a-z0-9-]+)([^>]*)>|([^<]+)/giu;
    for (const match of html.matchAll(token)) {
      if (match[1]) { stack.pop(); continue; }
      if (match[2]) {
        const selfClose = match[3]!.endsWith("/");
        const node = new El(match[2], doc);
        for (const attr of match[3]!.matchAll(/([a-z0-9:-]+)(?:="([^"]*)")?/giu)) {
          if (attr[1] !== "/") node.setAttribute(attr[1]!, attr[2] ?? "");
        }
        const parent = stack.at(-1);
        if (parent) { node.parentElement = parent; parent.children.push(node); } else root = node;
        if (!selfClose && !/^(path|circle|line|polyline|rect|polygon)$/i.test(match[2])) stack.push(node);
      } else if (match[4] && stack.length) {
        const top = stack.at(-1)!;
        if (!top.children.length) top.textContent = top.textContent + match[4];
      }
    }
    return root;
  };
  class Doc {
    activeElement: El | null = null;
    body = new El("body", this);
    createElement(_tag: string) {
      let parsed: El | null = null;
      const doc = this;
      return {
        set innerHTML(html: string) { parsed = parse(doc, html); },
        get content() { return { firstElementChild: parsed }; },
      };
    }
  }
  const doc = new Doc(), place = new El("div", doc);
  const first = `<div class="mw-tasks" data-slot="task-board"><button type="button" class="mw-task-line" data-task="t1" data-state="running"><span class="mw-task-mark" data-state="running">spin</span><span class="mw-task-line__name">Build</span><span class="mw-task-line__note mw-num">刚刚</span></button></div>`;
  const tick = `<div class="mw-tasks" data-slot="task-board"><button type="button" class="mw-task-line" data-task="t1" data-state="running"><span class="mw-task-mark" data-state="running">spin</span><span class="mw-task-line__name">Build</span><span class="mw-task-line__note mw-num">1 分钟</span></button></div>`;
  const offline = `<div class="mw-tasks" data-slot="task-board" data-offline=""><p class="mw-tasks__notice" role="status">断线了</p><button type="button" class="mw-task-line" data-task="t1" data-state="running"><span class="mw-task-mark" data-state="running">spin</span><span class="mw-task-line__name">Build</span><span class="mw-task-line__note mw-num">1 分钟</span></button></div>`;
  paintBoard(place as unknown as HTMLElement, first);
  const board = place.firstElementChild!, button = board.children[0]!, mark = button.children[0]!, note = button.children[2]!;
  paintBoard(place as unknown as HTMLElement, tick);
  assert.equal(place.firstElementChild, board, "board container stays in place");
  assert.equal(board.children[0], button, "task button is patched in place on elapsed-time tick");
  assert.equal(button.children[0], mark, "spinning mark keeps exact DOM identity");
  assert.equal(button.children[2], note, "note span keeps DOM identity");
  assert.equal(note.textContent, "1 分钟");
  paintBoard(place as unknown as HTMLElement, offline);
  assert.equal(board.getAttribute("data-offline"), "", "offline attribute synced on board");
  assert.equal(board.children[0]!.className, "mw-tasks__notice");
  assert.equal(board.children[1], button, "task button survives offline transition without replacement");
  assert.equal(button.children[0], mark, "mark survives offline transition");
});

test("drawRecords marks task record tabs inert when board is offline, unreadable, missing the task, or bound to a stale generation, and heads one with what was done at its step", async () => {
  const reads: string[] = [];
  const recPage = createContext({
    document: { documentElement: { lang: "zh" }, activeElement: null, createElement: () => ({}) },
    window: {},
    HTMLElement: class {}, DOMException,
    molisWorkRequest: async (path: string, { signal }: { signal?: AbortSignal }) => {
      reads.push(path);
      if (path.startsWith("/sessions/sess-2/")) throw new Error("Read failed");
      if (path.startsWith("/sessions/sess-3/") && signal === visible.signal) {
        await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      }
      return { files: [{ path: "src/a.ts", added_lines: 4, removed_lines: 1 }], commands: [{ command: "npm test", end: 0 }], ...(path.endsWith("t-who") ? { elsewhere: true } : {}) };
    },
  });
  runInContext(pageTextScript("zh", "coding"), recPage);
  const { drawRecords } = runInContext(codingModule("main/records"), recPage) as {
    drawRecords(page: unknown): void;
  };
  const { boardVerified } = runInContext(codingModule("main/board"), recPage) as {
    boardVerified(page: unknown): boolean;
  };
  const makeBox = () => {
    const attrs = new Set<string>();
    return {
      dataset: {} as Record<string, string>,
      innerHTML: "",
      hidden: false,
      inert: false,
      children: [] as unknown[],
      contains: () => false,
      querySelector: () => null,
      querySelectorAll: () => [],
      toggleAttribute(name: string, force?: boolean) { if (force) attrs.add(name); else attrs.delete(name); return attrs.has(name); },
      hasAttribute: (name: string) => attrs.has(name),
    };
  };
  let goThere: (() => void) | undefined;
  const root = makeBox(), turns = makeBox(), recordsEl = makeBox(), pathEl = makeBox(), childEl = makeBox(), recordEl = makeBox(), workEl = Object.assign(makeBox(), { querySelector: (selector: string): any => selector === "[data-step-work-there]" ? { addEventListener: (_type: string, run: () => void) => { goThere = run; } } : null });
  const shownChildren: unknown[] = [];
  const baseTask = task("t-child", "running", {
    generation: 2,
    holder: { kind: "session", relation: "subtask", session_id: "s-child", subagent_id: "sub-1", title: "Subtask" },
    attempt: { session_id: "s-main", run_id: "run-1" },
  });
  const binding = JSON.stringify([2, ["s-child", "sub-1"], "s-main", "run-1"]);
  const visible = new AbortController();
  const fakePage = {
    root,
    turns,
    host: { pluginRoute: (path: string) => path },
    lifetime: { visible: true, alive: true },
    q: (selector: string) => ({ "[data-coding-records]": recordsEl, "[data-coding-record-path]": pathEl, "[data-coding-record-child]": childEl, "[data-coding-record]": recordEl, "[data-coding-record-work]": workEl }[selector] ?? makeBox()),
    refs: { subtaskRecord: { show: (addr: unknown) => { shownChildren.push(addr); } }, planProgress: { render: () => null } },
    s: {
      current: "sess-1",
      viewSignal: visible.signal,
      record: "tab-1",
      records: [{ key: "tab-1", title: "Subtask", target: { kind: "child", run: "run-1", child: "sub-1" } as { kind: string; run: string; child?: string }, task: "t-child", binding }],
      state: { sessions: [{ session_id: "sess-1", title: "Main" }] },
      allRuns: [],
      planEntries: [],
      ROLE_NAMES: { reader: "查资料" }, subagentGroups: [] as unknown[],
      board: { session: { runtime_id: "rt", session_id: "s-main" }, state: { kind: "board", view: view(baseTask), at: 1 } as ConversationBoardState, opened: {}, quiet: false, readAgain: () => {}, stop: () => {} },
    },
  };
  const lastShown = () => JSON.parse(JSON.stringify(shownChildren.at(-1)));
  // Verified online board matching binding: interactive and child shown.
  assert.equal(boardVerified(fakePage), true);
  drawRecords(fakePage);
  assert.equal(root.hasAttribute("data-record-blocked"), false);
  assert.equal(childEl.inert, false);
  assert.deepEqual(lastShown(), { session: "sess-1", run: "run-1", child: "sub-1" });

  // Offline board: record blocked & inert, child kept mounted for reconnect.
  fakePage.s.board.state = { kind: "board", view: view(baseTask), at: 1, offline: true };
  assert.equal(boardVerified(fakePage), false);
  drawRecords(fakePage);
  assert.equal(root.hasAttribute("data-record-blocked"), true);
  assert.equal(childEl.inert, true);
  assert.deepEqual(lastShown(), { session: "sess-1", run: "run-1", child: "sub-1" });

  // Unreadable board: record blocked & inert.
  fakePage.s.board.state = { kind: "unreadable", view: view(baseTask), at: 1 };
  assert.equal(boardVerified(fakePage), false);
  drawRecords(fakePage);
  assert.equal(root.hasAttribute("data-record-blocked"), true);
  assert.equal(childEl.inert, true);

  // Completed child returning to parent keeps the same child record interactive even if generation advances.
  fakePage.s.board.state = { kind: "board", view: view({ ...baseTask, generation: 3, state: "done", holder: { kind: "session", relation: "self", session_id: "s-main" }, returned_by: { session_id: "s-child", subagent_id: "sub-1" } }), at: 2 };
  assert.equal(boardVerified(fakePage), true);
  drawRecords(fakePage);
  assert.equal(root.hasAttribute("data-record-blocked"), false);
  assert.equal(childEl.inert, false);
  assert.deepEqual(lastShown(), { session: "sess-1", run: "run-1", child: "sub-1" });

  // Verified board reassigned to a different child: record blocked & inert, stale child hidden.
  fakePage.s.board.state = { kind: "board", view: view({ ...baseTask, generation: 4, holder: { kind: "session", relation: "subtask", session_id: "s-child-2", subagent_id: "sub-2", title: "Other" } }), at: 2 };
  assert.equal(boardVerified(fakePage), true);
  drawRecords(fakePage);
  assert.equal(root.hasAttribute("data-record-blocked"), true);
  assert.equal(childEl.inert, true);
  assert.equal(shownChildren.at(-1), null);

  // Verified board missing the task altogether: record blocked & inert, child hidden.
  fakePage.s.board.state = { kind: "board", view: view(), at: 3 };
  drawRecords(fakePage);
  assert.equal(root.hasAttribute("data-record-blocked"), true);
  assert.equal(childEl.inert, true);
  assert.equal(shownChildren.at(-1), null);

  // Round tab while offline or stale generation: turns.inert is true; back online with matching binding: turns.inert clears.
  const roundTask = task("t-round", "running", { generation: 1, attempt: { session_id: "s-main", run_id: "run-1" } });
  fakePage.s.records = [{ key: "tab-r", title: "Round", target: { kind: "round", run: "run-1" }, task: "t-round", binding: JSON.stringify([1, undefined, "s-main", "run-1"]) }];
  fakePage.s.record = "tab-r";
  fakePage.s.board.state = { kind: "board", view: view(roundTask), at: 4, offline: true };
  drawRecords(fakePage);
  assert.equal(root.hasAttribute("data-record-blocked"), true);
  assert.equal(turns.inert, true);
  fakePage.s.board.state = { kind: "board", view: view({ ...roundTask, generation: 2 }), at: 5 };
  drawRecords(fakePage);
  assert.equal(root.hasAttribute("data-record-blocked"), true);
  assert.equal(turns.inert, true);
  fakePage.s.board.state = { kind: "board", view: view(roundTask), at: 6 };
  drawRecords(fakePage);
  assert.equal(root.hasAttribute("data-record-blocked"), false);
  assert.equal(turns.inert, false);

  // What was done at the step stands at its head; it is read again as the step moves on, and not for every drawing.
  await setImmediate();
  assert.match(workEl.innerHTML, /<span>AI<\/span>[^]*改了[^]*src\/a\.ts[^]*跑了[^]*npm test[^]*成功/);
  assert.equal(reads.at(-1), "/sessions/sess-1/steps?step=t-round");
  const before = reads.length;
  drawRecords(fakePage);
  assert.equal(reads.length, before);
  fakePage.s.board.state = { kind: "board", view: { ...view({ ...roundTask, state: "done" }), version: 9 }, at: 7 };
  drawRecords(fakePage);
  assert.equal(reads.length, before + 1);

  // Who did it is a name, never the step's own words again: the role of a sub-task here, or the plugin it was handed to, with the way there.
  const opened: unknown[] = [];
  Object.assign(fakePage.host, { surfaceFor: (kind: string) => `surface:${kind}`, openItem: (...at: unknown[]) => { opened.push(at); } });
  const headed = async (id: string, child?: object) => {
    fakePage.s.subagentGroups = child ? [{ children: [child] }] : [];
    fakePage.s.records = [{ key: "tab-1", title: "画按钮", target: { kind: "child", run: "run-1", child: id }, task: "t-who", binding: "" }]; fakePage.s.record = "tab-1";
    fakePage.s.board.state = { kind: "board", view: view(task("t-who", "running", { title: "画按钮", holder: { kind: "session", relation: "subtask", session_id: `s-${id}`, subagent_id: id, title: "画按钮" } })), at: 8 };
    drawRecords(fakePage); await setImmediate();
    return workEl.innerHTML;
  };
  assert.match(await headed("sub-r", { subagent_id: "sub-r", role_id: "reader", role_name: "Reader" }), /<h2>画按钮<\/h2><span>查资料<\/span>/);
  const there = await headed("sub-t", { subagent_id: "sub-t", role_id: "maker", role_name: "Maker", works_in: { title: "画图", session: { kind: "drawing", id: "d-1" } } });
  assert.match(there, /<span>画图<\/span>[^]*data-step-work-there[^>]*>[^]*画图/);
  assert.ok(there.slice(there.indexOf("data-step-work-there")).includes(pageText("zh", "coding")("coding.sub.open-there", { plugin: "画图" })));
  goThere!(); assert.deepEqual(opened, [["surface:drawing", "d-1", "画按钮"]]);
  assert.match(await headed("sub-gone"), /<span>子任务<\/span>/, "one that cannot be found any more is called a sub-task");
  // CUI-27. An identical step number belongs to a different session.
  assert.match(workEl.innerHTML, /src\/a\.ts[^]*npm test/);
  fakePage.s.current = "sess-2";
  drawRecords(fakePage);
  assert.doesNotMatch(workEl.innerHTML, /src\/a\.ts|npm test/);
  await setImmediate();
  assert.equal(reads.at(-1), "/sessions/sess-2/steps?step=t-who");
  assert.match(workEl.innerHTML, /data-step-work-again/);
  assert.doesNotMatch(workEl.innerHTML, /src\/a\.ts|npm test/);

  // The first read of a completed step was interrupted when the person switched tabs.
  fakePage.s.current = "sess-3";
  fakePage.s.board.state = { kind: "board", view: view({ ...roundTask, state: "done" }), at: 9 };
  fakePage.s.records = [{ key: "tab-r", title: "Round", target: { kind: "round", run: "run-1" }, task: "t-round", binding: JSON.stringify([1, undefined, "s-main", "run-1"]) }];
  fakePage.s.record = "tab-r";
  const readCount = reads.length;
  drawRecords(fakePage);
  fakePage.lifetime.visible = false;
  visible.abort();
  await setImmediate();
  assert.equal(reads.length, readCount + 1, "no retry while hidden");
  assert.doesNotMatch(workEl.innerHTML, /data-step-work-again/);
  assert.equal(workEl.hidden, true);
  fakePage.s.viewSignal = new AbortController().signal;
  fakePage.lifetime.visible = true;
  drawRecords(fakePage);
  await setImmediate();
  drawRecords(fakePage);
  assert.deepEqual(reads.slice(readCount), Array(2).fill("/sessions/sess-3/steps?step=t-round"));
  assert.equal(workEl.hidden, false);
  assert.match(workEl.innerHTML, /src\/a\.ts[^]*npm test/);
});
