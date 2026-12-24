// 115-2A 2A-3: the person changes a conversation's board in place, with the same part on Coding's board and the Assistant's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { AgentBoardChange, AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { boardHand, conversationTaskLines, keepHand, installTextForTest, renderBoardFoot, renderStepWork, renderTaskBoard, type BoardHand } from "@molis-ai/molis-work-plugin-sdk/ui";

installTextForTest({ locale: "zh", packs: [JSON.parse(readFileSync("apps/workbench/resources/locales/zh.json", "utf8"))] });

const task = (id: string, state: AgentBoardTask["state"], more: Partial<AgentBoardTask> = {}): AgentBoardTask => ({ id, generation: 1, title: id, title_from: "ai", state, ...more });
const me = { kind: "person", actor_id: "user" } as const, tasks = [
  task("read", "running", { attempt: { session_id: "s", run_id: "r" } }),
  task("write", "queued", { title: "写 <说明>", after: ["read"], changeable: true }),
  task("ship", "queued", { after: ["read", "write"], changeable: true }),
  task("sign", "waiting", { holder: me, changeable: true }),
  task("asked", "waiting", { changeable: true, attempt: { session_id: "s", run_id: "r" } }),
];
const states = Object.fromEntries(["queued", "running", "waiting", "held", "checking", "failed", "skipped", "done", "unknown"].map(state => [state, state])) as Record<AgentBoardTask["state"], string>;
const board = (hand?: BoardHand) => renderTaskBoard({ label: "任务", lines: conversationTaskLines({ session_id: "s", version: 1, tasks }, { words: { states, elapsed: String }, worker: () => undefined, now: 0, ...(hand ? { hand } : {}) }),
  ...(hand ? { foot: renderBoardFoot(hand, tasks) } : {}) });
const lineOf = (html: string, id: string) => new RegExp(`<(button|div)[^>]*class="mw-task-line"[^>]*data-task="${id}"[^>]*>`).exec(html)![0];

test("only a step nobody has begun opens its changes, right under its own line, and only where changes are taken", () => {
  const closed = board({});
  for (const id of ["write", "ship", "sign"]) assert.match(lineOf(closed, id), /^<button[^>]*data-step-change=""[^>]*aria-expanded="false"/, id);
  // One under way leads to what was done there; one that was begun and stopped opens its changes as well.
  assert.doesNotMatch(lineOf(closed, "read"), /data-step-change/);
  assert.match(lineOf(closed, "asked"), /data-step-change="also"/);
  // A heading whose steps were all taken off opens its own changes instead of folding.
  const bare = conversationTaskLines({ session_id: "s", version: 1, tasks: [task("stage", "queued", { changeable: true }), task("gone", "skipped", { parent: "stage" })] }, { words: { states, elapsed: String }, worker: () => undefined, now: 0, hand: {} })[0]!;
  assert.deepEqual([bare.phase, bare.attrs?.["data-step-change"]], [undefined, ""]);
  assert.match(closed, /加一步/);
  // A board kept through a cut, or one of another's, is only read: there is nothing to press on what has not started.
  assert.match(lineOf(board(), "write"), /^<div/);
  assert.doesNotMatch(board(), /加一步/);

  const open = board({ at: "write" });
  assert.match(open, /data-task="write"[^>]*>(?:(?!<\/button>).)*<\/button><div class="mw-step-change" data-task="write\/change" data-step="write"/);
  assert.equal(open.match(/class="mw-step-change"/g)?.length, 1);
  assert.match(open, /<textarea[^>]*>写 &lt;说明&gt;<\/textarea>/, "its own words, ready to be changed");
  // What comes first is chosen among what is still to be done; what it waits for now is what is chosen.
  assert.deepEqual([...open.matchAll(/<option value="([^"]*)"( selected)?[^>]*>([^<]*)</g)].map(([, value, chosen, label]) => [value, Boolean(chosen), label]), [
    ["", false, "不用等别的"], ["read", true, "做完「read」再做"], ["ship", false, "做完「ship」再做"], ["sign", false, "做完「sign」再做"], ["asked", false, "做完「asked」再做"],
    ["session", true, "AI 来做"], ["me", false, "我自己来"]]);
  assert.doesNotMatch(open, /我做好了/, "only who does a step says how it went");
  // Two it waits for are said as they are; a step of the person's own can be finished by them.
  assert.match(board({ at: "ship" }), /selected disabled>等read[和与、]写 &lt;说明&gt;都做完</);
  const mine = board({ at: "sign" });
  assert.match(mine, /data-step-result="succeeded"[^>]*>[^]*我做好了/);
  assert.match(mine, /<option value="me" selected>/);
  assert.match(mine, /<input[^>]*data-step-note[^>]*placeholder="怎么做的，或为什么没做成（可以不写）"/);
  assert.doesNotMatch(open, /data-step-note/);
});

test("the end of the list says what became of a change, and offers to go on only when nothing runs and something is the AI's to do", () => {
  const foot = (hand: BoardHand, on: readonly AgentBoardTask[]) => renderBoardFoot(hand, on);
  assert.match(foot({ said: { text: "改好了。" }, paused: true }, tasks.slice(1)), /改好了。 AI 现在停着[^]*data-board-go-on/);
  assert.doesNotMatch(foot({ paused: true }, tasks), /data-board-go-on/, "one is running");
  assert.doesNotMatch(foot({ paused: true }, [tasks[3]!]), /data-board-go-on/, "all that is left is the person's");
  assert.doesNotMatch(foot({ paused: true }, [tasks[3]!, task("next", "queued", { after: ["sign"] })]), /data-board-go-on/, "what is the AI's waits for the person first");
  assert.doesNotMatch(foot({ paused: true }, [tasks[3]!, task("part", "queued", { after: ["sign"] }), task("inner", "queued", { parent: "part" })]), /data-board-go-on/, "and so does what a waiting heading holds");
  assert.match(foot({ at: "+", words: "先写给 <客户>" }, tasks), /<form[^>]*data-step-new=""[^>]*><textarea[^>]*>先写给 &lt;客户&gt;<\/textarea>/);
});

// What the part reads of an event: the nearest element a selector names, with its data and value.
class Part {
  dataset: Record<string, string> = {};
  value = "";
  constructor(readonly names: readonly string[], more: object = {}) { Object.assign(this, more); }
  closest(selector: string) { return selector.split(",").some(one => this.names.includes(one.trim())) ? this : selector === "[data-step]" ? this : null; }
  hasAttribute(name: string) { return this.names.includes(`[${name}]`); }
  querySelector() { return this.names.includes("textarea") ? this : null; }
}
class Choice extends Part {}
Object.assign(globalThis, { Element: Part, HTMLFormElement: class {}, HTMLSelectElement: Choice, HTMLTextAreaElement: class {}, document: { activeElement: null } });

function take(hand: BoardHand, answer: (change: AgentBoardChange) => Promise<{ node: string; told: boolean }>, goOn: () => unknown = () => undefined) {
  const sent: AgentBoardChange[] = [];
  let goneOn = 0;
  const place = { contains: () => false, querySelector: () => null } as unknown as HTMLElement;
  const part = boardHand(place, hand, { change: async change => { sent.push(change); return answer(change); }, goOn: () => { goneOn++; return goOn(); }, redraw() {}, explain: error => (error as Error).message });
  const event = (target: Part) => ({ target, preventDefault() {}, stopPropagation() {} }) as unknown as Event;
  return { sent, goneOn: () => goneOn,
    click: (target: Part) => part.click(event(target)),
    press: async (name: string, stepChange = "") => { const heard = part.click(event(new Part([name], { dataset: { task: "write", step: "write", stepChange } }))); await setImmediate(); return heard; },
    write: async (names: string[], value: string) => { part.submit(event(new Part([...names, "textarea"], { value, dataset: { step: "write" } }))); await setImmediate(); },
    choose: async (name: string, value: string, target = new Part([name], { value, dataset: { step: "write" } })) => { part.choose(event(target)); await setImmediate(); } };
}

test("each change goes out as the person made it, once, and what is open follows what they are doing", async () => {
  const hand: BoardHand = {}, at = take(hand, async () => ({ node: "user-1", told: false }));
  assert.equal(await at.press("[data-step-change]"), true);
  assert.equal(hand.at, "write");
  await at.write(["[data-step-words]"], "  写给客户看的\n说明 ");
  assert.deepEqual(at.sent, [{ kind: "rename", node: "write", title: "  写给客户看的\n说明 " }], "nothing typed is touched on the way");
  assert.deepEqual([hand.at, hand.paused, hand.said?.problem], [undefined, true, undefined]);
  await at.write(["[data-step-words]"], " \n");
  assert.equal(at.sent.length, 1, "no words are no change");

  hand.at = "write";
  await at.choose("[data-step-order]", "");
  await at.choose("[data-step-who]", "me");
  assert.deepEqual(at.sent.slice(1), [{ kind: "order", node: "write", after: null }, { kind: "assign", node: "write", to: "me" }]);
  assert.equal(hand.at, "write", "the step stays open for the next choice");
  await at.press("[data-board-go-on]");
  assert.deepEqual([at.goneOn(), hand.paused], [1, true], "the way on stays until a round runs");
  assert.equal(await at.press("[data-task]"), false, "any other line is the page's own");
  delete hand.at;
  assert.equal(await at.press("[data-step-change]", "also"), false, "one that was begun has a record too, which the page opens");
  assert.equal(hand.at, "write");
});

test("a result goes with what the person says of it, and a choice made while another is on its way goes back to what holds", async () => {
  const hand: BoardHand = { at: "sign" }, on = Promise.withResolvers<{ node: string; told: boolean }>(), at = take(hand, () => on.promise);
  const note = { value: " 签好了，在桌上 " }, button = Object.assign(new Part(["[data-step-result]"], { dataset: { step: "sign", stepResult: "failed" } }), { closest: (selector: string) => selector === ".mw-step-change" ? { querySelector: () => note } : selector === "[data-step]" || selector === "[data-step-result]" ? button : null }) as Part;
  at.click(button);
  const options = [{ selected: true, defaultSelected: false }, { selected: false, defaultSelected: true }];
  await at.choose("[data-step-who]", "session", new Choice(["[data-step-who]"], { options, value: "session", dataset: { step: "sign" } }));
  assert.deepEqual(at.sent, [{ kind: "resolve", node: "sign", state: "failed", note: " 签好了，在桌上 " }]);
  assert.deepEqual(options.map(one => one.selected), [false, true]);
  on.resolve({ node: "sign", told: false });
  await setImmediate();
  assert.equal(hand.at, undefined);
});

test("words the board would not take, for whatever reason, are still in the step's own field", async () => {
  const hand: BoardHand = { at: "write" }, at = take(hand, async () => { throw new Error("连不上"); });
  await at.write(["[data-step-words]"], "写给客户看的说明");
  assert.deepEqual({ ...hand }, { at: "write", words: "写给客户看的说明", said: { text: "连不上", problem: true } });
  assert.match(board(hand), /data-step-words=""[^>]*><textarea[^>]*>写给客户看的说明<\/textarea>/);
});

test("a way on that could not start says why and can be asked for again", async () => {
  const hand: BoardHand = { paused: true }, at = take(hand, async () => ({ node: "", told: false }), async () => { throw new Error("没有可用的模型"); });
  await at.press("[data-board-go-on]");
  assert.deepEqual([hand.paused, hand.said], [true, { text: "没有可用的模型", problem: true }]);
  keepHand({ querySelector: () => null } as never, hand, [], true);
  assert.equal(hand.paused, undefined, "a round runs");
});

test("words being written are kept when their step begins or the connection is cut, and only then moved", () => {
  const area = { value: "写给客户看的", defaultValue: "write" }, place = { querySelector: () => area } as unknown as HTMLElement;
  const begun = tasks.map(one => one.id === "write" ? task("write", "running", { attempt: { session_id: "s", run_id: "r" } }) : one);
  const hand: BoardHand = { at: "write" };
  keepHand(place, hand, tasks, true);
  assert.deepEqual({ ...hand }, { at: "write" }, "nobody has begun it: nothing is touched");
  // Cut, then back: the same step, with the same words in it.
  keepHand(place, hand, undefined, true);
  assert.deepEqual({ ...hand }, { at: "write", words: "写给客户看的" });
  assert.match(board(hand), /data-step-words=""[^>]*><textarea[^>]*>写给客户看的<\/textarea>/);
  // It began: the words are ready as a new step, and why is said.
  keepHand(place, hand, begun, true);
  assert.deepEqual([hand.at, hand.words, hand.said?.problem], ["+", "写给客户看的", true]);
  assert.match(renderBoardFoot(hand, begun), /data-step-new=""[^>]*><textarea[^>]*>写给客户看的<\/textarea>[^]*这一步已经开始、做完或撤下了/);
  // Nothing written, nothing to keep; and while the person's own change is on its way, its answer says what happened.
  const idle: BoardHand = { at: "write" }, sending: BoardHand = { at: "write", busy: true };
  keepHand({ querySelector: () => ({ value: "write", defaultValue: "write" }) } as never, idle, begun, true);
  keepHand(place, sending, begun, true);
  assert.deepEqual([idle, sending], [{}, { at: "write", busy: true }]);
});

test("words for a step that had begun meanwhile are kept, ready to be added as a new step", async () => {
  const hand: BoardHand = { at: "write" }, at = take(hand, async change => { if (change.kind === "add") return { node: "user-1", told: true }; throw Object.assign(new Error("这一步已经在做了，改不了。可以另加一步。"), { code: "agent.board_step_started" }); });
  await at.write(["[data-step-words]"], "写给客户看的说明");
  assert.deepEqual([hand.at, hand.words, hand.said], ["+", "写给客户看的说明", { text: "这一步已经在做了，改不了。可以另加一步。", problem: true }]);
  await at.write(["[data-step-new]"], "写给客户看的说明");
  assert.deepEqual(at.sent.at(-1), { kind: "add", title: "写给客户看的说明" });
  assert.deepEqual([hand.at, hand.words, hand.said?.problem, hand.paused], ["+", undefined, undefined, undefined], "the line is there for the next one, and the round was told");
});

test("the head of a step's record says who did it, what changed with its lines, and how each command ended", () => {
  const work = { files: [{ path: "src/<a>.ts", added_lines: 12, removed_lines: 3 }], commands: [{ command: "npm test", end: 1 }, { command: "npm run build", end: 0 }, { command: "npm start" }], unreadable: 2 };
  const html = renderStepWork({ who: "评审者", work, file: path => ({ "data-coding-change-open": "run-1", "data-coding-change-path": path }) });
  assert.match(html, /谁做的：评审者/);
  assert.match(html, /改了 1 个文件[^]*<button type="button"[^>]*data-coding-change-path="src\/&lt;a&gt;\.ts"[^]*\+12[^]*−3/);
  assert.match(html, /跑了 3 条命令[^]*npm test[^]*data-tone="error">没成功（1）[^]*npm run build[^]*>成功<[^]*npm start[^]*>还在跑</);
  assert.match(html, /还有 2 条记录读不到了/);
  assert.doesNotMatch(renderStepWork({ who: "AI", work }), /<button/, "no way in where the page has no comparison");
  assert.match(renderStepWork({ who: "AI", work: { files: [], commands: [] } }), /没有改文件，也没有跑命令/);
  assert.match(renderStepWork({ who: "AI", failure: "读不到这一步做了什么。" }), /读不到这一步做了什么。[^]*data-step-work-again[^]*再读一次/);
});
