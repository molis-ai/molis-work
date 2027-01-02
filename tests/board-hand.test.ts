// 115-2A 2A-3: the person changes a conversation's board in place, with the same part on Coding's board and the Assistant's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { AgentBoardChange, AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { boardHand, conversationTaskLines, keepHand, installTextForTest, renderBoardFoot, renderStepWork, renderTaskBoard, stepWorkRead, t, type BoardHand } from "@molis-ai/molis-work-plugin-sdk/ui";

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
const board = (hand?: BoardHand) => renderTaskBoard({ label: "任务", lines: conversationTaskLines({ session_id: "s", version: 1, tasks }, { words: { states, elapsed: String, fresh: String }, worker: () => undefined, now: 0, ...(hand ? { hand } : {}) }),
  ...(hand ? { foot: renderBoardFoot(hand, tasks) } : {}) });
const lineOf = (html: string, id: string) => new RegExp(`<(button|div)[^>]*class="mw-task-line"[^>]*data-task="${id}"[^>]*>`).exec(html)![0];

test("only a step nobody has begun opens its changes, right under its own line, and only where changes are taken", () => {
  const closed = board({});
  for (const id of ["write", "ship", "sign"]) assert.match(lineOf(closed, id), /^<button[^>]*data-step-change=""[^>]*aria-expanded="false"/, id);
  // One under way leads to what was done there; one that was begun and stopped opens its changes as well.
  assert.doesNotMatch(lineOf(closed, "read"), /data-step-change/);
  assert.match(lineOf(closed, "asked"), /data-step-change="also"/);
  // A heading whose steps were all taken off opens its own changes instead of folding.
  const bare = conversationTaskLines({ session_id: "s", version: 1, tasks: [task("stage", "queued", { changeable: true }), task("gone", "skipped", { parent: "stage" })] }, { words: { states, elapsed: String, fresh: String }, worker: () => undefined, now: 0, hand: {} })[0]!;
  assert.deepEqual([bare.phase, bare.attrs?.["data-step-change"]], [undefined, ""]);
  assert.match(closed, /添加步骤/);
  // A board kept through a cut, or one of another's, is only read: there is nothing to press on what has not started.
  assert.match(lineOf(board(), "write"), /^<div/);
  assert.doesNotMatch(board(), /添加步骤/);

  const open = board({ at: "write" });
  // The open step is written in its own line: the line is nothing to press, its field stands where the name stood, and what else can change is right under it.
  assert.match(lineOf(open, "write"), /^<div[^>]*data-step="write"/);
  assert.doesNotMatch(lineOf(open, "write"), /data-step-change|aria-expanded/);
  assert.match(open, /<div class="mw-task-line"[^>]*data-task="write"[^>]*>(?:(?!<\/form>).)*<form class="mw-step-words" data-step-words=""><textarea[^>]*>写 &lt;说明&gt;<\/textarea>(?:(?!<div class="mw-task-line").)*<div class="mw-step-change" data-task="write\/change" data-step="write"/s, "its own words, ready to be changed");
  assert.equal(open.match(/class="mw-step-change"/g)?.length, 1);
  assert.match(open, /data-step-close[^>]*aria-expanded="true"/, "the mark after the words puts the changes away");
  // What comes first is chosen among what is still to be done, in a menu under the words that say what holds now. What holds takes no press.
  const choices = (html: string) => [...html.matchAll(/role="menuitemcheckbox" aria-checked="(true|false)"(?: data-step-(order|who)="([^"]*)")?>(?:(?!<span data-slot).)*<span data-slot="menu-item-label">([^<]*)</g)].map(([, chosen, part, value, label]) => [part, value, chosen === "true", label]);
  assert.deepEqual(choices(open), [
    ["order", "", false, "无需等待其他步骤"], [undefined, undefined, true, "完成「read」后执行"], ["order", "ship", false, "完成「ship」后执行"], ["order", "sign", false, "完成「sign」后执行"], ["order", "asked", false, "完成「asked」后执行"],
    [undefined, undefined, true, "由 AI 执行"], ["who", "me", false, "由我执行"]]);
  const holds = (html: string) => [...html.matchAll(/class="mw-step-pick__now">([^<]*)</g)].map(([, now]) => now);
  assert.deepEqual(holds(open), ["完成「read」后执行", "由 AI 执行"]);
  // Each menu is found by its own id from the words that open it, and the same step open on two boards names its menus apart.
  const menus = (html: string) => [...html.matchAll(/popovertarget="([^"]+)"/g)].map(([, id]) => id);
  assert.equal(menus(open).every(id => new RegExp(`class="mw-menu mw-anchored-menu mw-step-menu--(?:order|who)" data-slot="menu" role="menu" aria-labelledby="${id}-button" id="${id}" popover="auto"`).test(open)), true);
  assert.equal(new Set([...menus(open), ...menus(board({ at: "write" }))]).size, 4);
  assert.doesNotMatch(open, /<select|已完成/, "only who does a step says how it went");
  // Two it waits for are said as they are, and none of the choices holds then; a step of the person's own can be finished by them.
  const ship = board({ at: "ship" });
  assert.match(holds(ship)[0]!, /^完成read[和与、]写 &lt;说明&gt;后执行$/);
  assert.equal(choices(ship).filter(([part, , chosen]) => chosen && part === undefined).length, 1, "only who does it holds among the choices");
  const mine = board({ at: "sign" });
  assert.match(mine, /data-step-result="succeeded"[^>]*>[^]*已完成/);
  assert.deepEqual([holds(mine)[1], choices(mine).filter(([, , chosen]) => chosen).map(([, , , label]) => label)], ["由我执行", ["无需等待其他步骤", "由我执行"]]);
  assert.match(mine, /<input[^>]*data-step-note[^>]*placeholder="处理经过或未完成原因（可选）"/);
  assert.doesNotMatch(open, /data-step-note/);
});

test("the end of the list says what became of a change, and offers to go on only when nothing runs and something is the AI's to do", () => {
  const foot = (hand: BoardHand, on: readonly AgentBoardTask[]) => renderBoardFoot(hand, on);
  assert.match(foot({ said: { text: "改好了。" }, over: "" }, tasks.slice(1)), /改好了。 AI 已暂停，选择「继续执行」即可恢复。[^]*data-board-go-on/);
  assert.doesNotMatch(foot({ over: "" }, tasks), /data-board-go-on/, "one is running");
  assert.doesNotMatch(foot({ over: "" }, [tasks[3]!]), /data-board-go-on/, "all that is left is the person's");
  assert.doesNotMatch(foot({ over: "" }, [tasks[3]!, task("next", "queued", { after: ["sign"] })]), /data-board-go-on/, "what is the AI's waits for the person first");
  assert.doesNotMatch(foot({ over: "" }, [tasks[3]!, task("part", "queued", { after: ["sign"] }), task("inner", "queued", { parent: "part" })]), /data-board-go-on/, "and so does what a waiting heading holds");
  // Stopped in the middle of a step, everything else waits for that one: it is the AI's to take up again. A sub-task that was stopped has its own way on.
  const at = (holder: AgentBoardTask["holder"]) => [task("doing", "held", { holder, attempt: { session_id: "s", run_id: "r" } }), task("next", "queued", { after: ["doing"], changeable: true })];
  assert.match(foot({ over: "" }, at({ kind: "session", relation: "self", session_id: "s" })), /data-board-go-on/);
  assert.doesNotMatch(foot({ over: "" }, at({ kind: "session", relation: "subtask", session_id: "p", subagent_id: "p", title: "一部分" })), /data-board-go-on/);
  // What it held is over: it was at that step itself.
  const over = (state: AgentBoardTask["state"]) => [task("doing", "held", { holder: { kind: "session", relation: "self", session_id: "s" } }), task("part", state, { parent: "doing" })];
  assert.match(foot({ over: "" }, over("done")), /data-board-go-on/);
  assert.doesNotMatch(foot({ over: "" }, over("waiting")), /data-board-go-on/);
  assert.match(foot({ at: "+", words: "先写给 <客户>" }, tasks), /<form[^>]*data-step-new=""[^>]*><textarea[^>]*>先写给 &lt;客户&gt;<\/textarea>/);
});

test("a step the AI was at when it stopped offers to go on right under it, with nothing changed first, in one place", () => {
  const its = { kind: "session", relation: "self", session_id: "s" } as const, left = [task("read", "done"), task("doing", "held", { holder: its, attempt: { session_id: "s", run_id: "r" }, changeable: true }), task("next", "queued", { after: ["doing"], changeable: true })];
  const draw = (hand: BoardHand, on: readonly AgentBoardTask[] = left) => renderTaskBoard({ label: "任务", lines: conversationTaskLines({ session_id: "s", version: 1, tasks: on }, { words: { states, elapsed: String, fresh: String }, worker: () => undefined, now: 0, hand }), foot: renderBoardFoot(hand, on) });
  const places = (html: string) => html.split(/(?=class="mw-(?:task-line|step-add)")/u).flatMap(part => part.includes("data-board-go-on") ? [/data-task="([^"]+)"/u.exec(part)![1]] : []);
  const rests: BoardHand = {}, place = { querySelector: () => null } as never;
  keepHand(place, rests, left, { goesOn: "here" });
  assert.deepEqual(places(draw(rests)), ["doing"]);
  assert.match(draw(rests), /AI 已暂停，选择「继续执行」即可恢复。/);
  // A round runs, or what is on show has its own press: nothing here.
  keepHand(place, rests, left, { round: "r-2" });
  assert.deepEqual(places(draw(rests)), []);
  // What became of a change keeps its place, and the one press goes with it.
  assert.deepEqual(places(draw({ now: { goesOn: "here" }, over: "", on: "next", said: { text: "改好了。" } })), ["next"]);
  assert.deepEqual(places(draw({ now: { goesOn: "here" }, over: "", on: "+", said: { text: "改好了。" } })), ["+"]);
  assert.deepEqual(places(draw({ now: { goesOn: "here" }, said: { text: "没有可用的模型", problem: true } })), ["doing"], "it could not start: asked for again in the same place");
  // The conversation beside it has its own press: what became of the change is said, and that press is the one.
  const beside = draw({ now: { goesOn: "there" }, over: "", on: "next", said: { text: "改好了。" } });
  assert.deepEqual(places(beside), []);
  assert.match(beside, /data-task="next"[^]*mw-step-said[^]*改好了。</); assert.doesNotMatch(beside, /AI 已暂停/);
  // Only what the AI itself was at: steps it never began, a sub-task's, and one that waits for the person first say nothing by themselves.
  for (const [state, more] of [["queued", { holder: its }], ["held", { holder: { kind: "session", relation: "subtask", session_id: "p", subagent_id: "p", title: "一部分" } }], ["waiting", { holder: me }]] as const) assert.deepEqual(places(draw({ now: { goesOn: "here" } }, [task("one", state, more)])), [], state);
  // A heading it was at, with all that it held over, says that it stands.
  const heading = conversationTaskLines({ session_id: "s", version: 1, tasks: [task("stage", "held", { holder: its }), task("part", "done", { parent: "stage" })] }, { words: { states, elapsed: String, fresh: String }, worker: () => undefined, now: 0, hand: { now: { goesOn: "here" } } })[0]!;
  assert.deepEqual([heading.phase, heading.note, heading.below?.(0).includes("data-board-go-on")], [true, "held", true]);
});

// What the part reads of an event: the nearest element a selector names, with its data and value.
class Part {
  isConnected = true;
  dataset: Record<string, string> = {};
  value = "";
  constructor(readonly names: readonly string[], more: object = {}) { Object.assign(this, more); }
  closest(selector: string) { return selector.split(",").some(one => this.names.includes(one.trim())) ? this : selector === "[data-step]" ? this : null; }
  hasAttribute(name: string) { return this.names.includes(`[${name}]`); }
  querySelector() { return this.names.includes("textarea") ? this : null; }
}
Object.assign(globalThis, { Element: Part, HTMLTextAreaElement: class {}, document: { activeElement: null } });

function take(hand: BoardHand, answer: (change: AgentBoardChange) => Promise<{ node: string; told: boolean }>, goOn: () => unknown = () => undefined) {
  const sent: AgentBoardChange[] = [];
  let goneOn = 0;
  const place = Object.assign(new EventTarget(), { contains: () => false, querySelector: () => null }) as unknown as HTMLElement;
  const part = boardHand(place, hand, { change: async change => { sent.push(change); return answer(change); }, goOn: () => { goneOn++; return goOn(); }, redraw() {}, explain: error => (error as Error).message });
  const event = (target: Part) => ({ target, preventDefault() {}, stopPropagation() {} }) as unknown as Event;
  return { sent, goneOn: () => goneOn,
    click: (target: Part) => part.click(event(target)),
    press: async (name: string, stepChange = "") => { const heard = part.click(event(new Part([name], { dataset: { task: "write", step: "write", stepChange } }))); await setImmediate(); return heard; },
    write: async (names: string[], value: string, next?: (field: Part) => void) => {
      const field = new Part([...names, "textarea"], { value, dataset: { step: hand.at ?? "write" } });
      part.submit(event(field));
      next?.(field);
      await setImmediate();
      return field.value;
    },
    choose: async (name: "order" | "who", value: string, step = "write") => { part.click(event(new Part([`[data-step-${name}]`], { dataset: { step, ...(name === "order" ? { stepOrder: value } : { stepWho: value }) } }))); await setImmediate(); } };
}

test("each change goes out as the person made it, once, and what is open follows what they are doing", async () => {
  const hand: BoardHand = {}, at = take(hand, async () => ({ node: "user-1", told: false }));
  assert.equal(await at.press("[data-step-change]"), true);
  assert.equal(hand.at, "write");
  await at.write(["[data-step-words]"], "  写给客户看的\n说明 ");
  assert.deepEqual(at.sent, [{ kind: "rename", node: "write", title: "  写给客户看的\n说明 " }], "nothing typed is touched on the way");
  assert.deepEqual([hand.at, hand.over, hand.said?.problem], [undefined, "", undefined]);
  await at.write(["[data-step-words]"], " \n");
  assert.equal(at.sent.length, 1, "no words are no change");

  hand.at = "write";
  await at.choose("order", "");
  await at.choose("who", "me");
  assert.deepEqual(at.sent.slice(1), [{ kind: "order", node: "write", after: null }, { kind: "assign", node: "write", to: "me" }]);
  assert.equal(hand.at, "write", "the step stays open for the next choice");
  await at.press("[data-board-go-on]");
  assert.deepEqual([at.goneOn(), hand.over], [1, ""], "the way on stays until a round runs");
  assert.equal(await at.press("[data-task]"), false, "any other line is the page's own");
  delete hand.at;
  assert.equal(await at.press("[data-step-change]", "also"), false, "one that was begun has a record too, which the page opens");
  assert.equal(hand.at, "write");
});

test("a result goes with what the person says of it, and a choice made while another change is on its way is not sent", async () => {
  const hand: BoardHand = { at: "sign" }, on = Promise.withResolvers<{ node: string; told: boolean }>(), at = take(hand, () => on.promise);
  const note = { value: " 签好了，在桌上 " }, button = Object.assign(new Part(["[data-step-result]"], { dataset: { step: "sign", stepResult: "failed" } }), { closest: (selector: string) => selector === ".mw-step-change" ? { querySelector: () => note } : selector === "[data-step]" || selector === "[data-step-result]" ? button : null }) as Part;
  at.click(button);
  // The words of a choice are drawn from the board: nothing was sent, so they still say what holds.
  await at.choose("who", "session", "sign");
  assert.deepEqual(at.sent, [{ kind: "resolve", node: "sign", state: "failed", note: " 签好了，在桌上 " }]);
  on.resolve({ node: "sign", told: false });
  await setImmediate();
  assert.equal(hand.at, undefined);
});

test("words the board would not take, for whatever reason, are still in the step's own field", async () => {
  const hand: BoardHand = { at: "write" }, at = take(hand, async () => { throw new Error("连不上"); });
  await at.write(["[data-step-words]"], "写给客户看的说明");
  assert.deepEqual({ ...hand }, { at: "write", on: "write", words: "写给客户看的说明", said: { text: "连不上", problem: true } });
  assert.match(board(hand), /data-step-words=""[^>]*><textarea[^>]*>写给客户看的说明<\/textarea>/);
});

test("a reply only clears the words sent, leaving the next edit ready to submit", async () => {
  const hand: BoardHand = { at: "write" }, at = take(hand, async () => ({ node: "revised", told: true }));
  const first = "写说明", next = "写说明，附上图";
  assert.equal(await at.write(["[data-step-words]"], first, field => { field.value = next; }), next);
  const area = { value: next }, place = { querySelector: () => area } as unknown as HTMLElement;
  keepHand(place, hand, tasks, {});
  area.value += "  周五";
  keepHand(place, hand, [task("revised", "queued", { changeable: true })], {});
  assert.deepEqual([hand.at, hand.words], ["revised", next + "  周五"]);
  const revised = area.value;
  area.value = "";
  keepHand(place, hand, undefined, {});
  assert.equal(hand.words, "");
  assert.equal(await at.write(["[data-step-words]"], revised), "");
  assert.deepEqual(at.sent, [{ kind: "rename", node: "write", title: first }, { kind: "rename", node: "revised", title: next + "  周五" }]);
});

test("closing a reopened board while saving keeps what was written last", async () => {
  const hand: BoardHand = { at: "+" }, at = take(hand, async () => ({ node: "added", told: false }));
  await at.write(["[data-step-new]"], "改介绍", field => {
    let area = field;
    const place = { querySelector: () => area } as unknown as HTMLElement;
    keepHand(place, hand, tasks, {});
    keepHand(place, hand, undefined, {});
    field.isConnected = false;
    assert.equal(hand.words, "改介绍");
    keepHand(place, hand, tasks, {});
    area = new Part(["textarea"], { value: "接着发给客户" });
    keepHand(place, hand, undefined, {});
  });
  assert.equal(hand.words, "接着发给客户");
});

test("what came of a change stands under the step it was about, not after the last one", async () => {
  const saidAt = (hand: BoardHand) => { const html = board(hand), at = html.indexOf('class="mw-step-said"'); return at < 0 ? undefined : [...html.slice(0, at).matchAll(/class="mw-(?:task-line|step-add)"[^>]*? data-task="([^"]+)"/gu)].at(-1)?.[1]; };
  const hand: BoardHand = {}, at = take(hand, async () => ({ node: "write", told: false }));
  await at.write(["[data-step-words]"], "写给客户看的");
  assert.equal(saidAt(hand), "write");
  assert.equal(board(hand).match(/mw-step-said"/gu)?.length, 1, "said once");
  // A refusal is said there too, and so is what the open step's own choice came to.
  const refused: BoardHand = { at: "write" }, no = take(refused, async () => { throw new Error("连不上"); });
  await no.choose("who", "me");
  assert.equal(saidAt(refused), "write");
  // A new step is written at the end, and a step that is over stands among the finished: it is said at the end.
  await at.write(["[data-step-new]"], "再查一遍");
  assert.equal(saidAt(hand), "+");
  assert.equal(saidAt({ on: "gone", said: { text: "改好了。" } }), "+");
});

test("a way on that could not start says why and can be asked for again", async () => {
  const hand: BoardHand = { over: "" }, at = take(hand, async () => ({ node: "", told: false }), async () => { throw new Error("没有可用的模型"); });
  await at.press("[data-board-go-on]");
  assert.deepEqual([hand.over, hand.said], ["", { text: "没有可用的模型", problem: true }]);
  keepHand({ querySelector: () => null } as never, hand, [], { round: "r-2" });
  assert.equal(hand.over, undefined, "a round runs");
});

test("a change that found nothing running offers to go on until another round is under way, also where the page has not heard yet that the last one ended", async () => {
  const place = { querySelector: () => null } as never, change = async (round: string | undefined) => {
    const hand: BoardHand = {}, at = take(hand, async () => ({ node: "user-1", told: false })), draw = (now: string | undefined) => { keepHand(place, hand, tasks.slice(1), now === undefined ? {} : { round: now }); return /data-board-go-on/.test(renderBoardFoot(hand, tasks.slice(1))); };
    draw(round);
    await at.write(["[data-step-words]"], "写给客户看的");
    return { draw, at };
  };
  const late = (await change("r-1")).draw;
  assert.deepEqual([late("r-1"), late(undefined), late("r-1"), late("r-2"), late(undefined)], [true, true, true, false, false]);
  // The next round began before the page had drawn a moment with none.
  const straight = (await change("r-1")).draw;
  assert.deepEqual([straight("r-1"), straight("r-2")], [true, false]);
  const idle = (await change(undefined)).draw;
  assert.deepEqual([idle(undefined), idle("r-1")], [true, false]);
  // So it did before the change was answered.
  const slow: BoardHand = { now: { round: "r-1" } }, answer = Promise.withResolvers<{ node: string; told: boolean }>(), asked = take(slow, () => answer.promise);
  await asked.write(["[data-step-words]"], "写给客户看的");
  keepHand(place, slow, tasks.slice(1), { round: "r-2" });
  answer.resolve({ node: "user-1", told: false });
  await setImmediate();
  keepHand(place, slow, tasks.slice(1), { round: "r-2" });
  assert.doesNotMatch(renderBoardFoot(slow, tasks.slice(1)), /data-board-go-on/);
  // Pressed while the page still showed the round that was over: it is not asked for twice.
  const pressed = await change("r-1");
  await pressed.at.press("[data-board-go-on]");
  assert.equal(pressed.draw("r-1"), false);
});

test("words being written are kept when their step begins or the connection is cut, and only then moved", () => {
  const area = { value: "写给客户看的", defaultValue: "write" }, place = { querySelector: () => area } as unknown as HTMLElement;
  const begun = tasks.map(one => one.id === "write" ? task("write", "running", { attempt: { session_id: "s", run_id: "r" } }) : one);
  const hand: BoardHand = { at: "write" };
  keepHand(place, hand, tasks, { round: "r" });
  assert.deepEqual({ ...hand }, { at: "write", now: { round: "r" } }, "nobody has begun it: nothing is touched");
  // Cut, then back: the same step, with the same words in it.
  keepHand(place, hand, undefined, { round: "r" });
  assert.deepEqual({ ...hand }, { at: "write", words: "写给客户看的", now: { round: "r" } });
  assert.match(board(hand), /data-step-words=""[^>]*><textarea[^>]*>写给客户看的<\/textarea>/);
  // It began: the words are ready as a new step, and why is said.
  keepHand(place, hand, begun, { round: "r" });
  assert.deepEqual([hand.at, hand.words, hand.said?.problem], ["+", "写给客户看的", true]);
  assert.match(renderBoardFoot(hand, begun), /data-step-new=""[^>]*><textarea[^>]*>写给客户看的<\/textarea>[^]*此步骤已开始、完成或被移除，无法编辑/);
  area.value = "";
  keepHand(place, hand, undefined, { round: "r" });
  assert.deepEqual([hand.at, hand.words], ["+", ""], "clearing the new step survives reconnecting");
  // Nothing written, nothing to keep; and while the person's own change is on its way, its answer says what happened.
  const idle: BoardHand = { at: "write" }, sending: BoardHand = { at: "write", busy: true };
  keepHand({ querySelector: () => ({ value: "write", defaultValue: "write" }) } as never, idle, begun, { round: "r" });
  area.value = area.defaultValue;
  keepHand(place, sending, tasks, { round: "r" });
  keepHand(place, sending, begun, { round: "r" });
  assert.deepEqual([idle, sending], [{ now: { round: "r" } }, { at: "write", busy: true, now: { round: "r" } }]);
});

test("words for a step that had begun meanwhile are kept, ready to be added as a new step", async () => {
  const hand: BoardHand = { at: "write" }, at = take(hand, async change => { if (change.kind === "add") return { node: "user-1", told: true }; throw Object.assign(new Error("这一步已经在做了，改不了。可以另加一步。"), { code: "agent.board_step_started" }); });
  await at.write(["[data-step-words]"], "写给客户看的说明");
  assert.deepEqual([hand.at, hand.words, hand.said], ["+", "写给客户看的说明", { text: "这一步已经在做了，改不了。可以另加一步。", problem: true }]);
  await at.write(["[data-step-new]"], "写给客户看的说明");
  assert.deepEqual(at.sent.at(-1), { kind: "add", title: "写给客户看的说明" });
  assert.deepEqual([hand.at, hand.words, hand.said?.problem, hand.over], ["+", undefined, undefined, undefined], "the line is there for the next one, and the round was told");
});

test("the record of a step that is over is read once; while something of it is left or still runs, again as the board or the conversation moves on", () => {
  const over = task("fix", "done"), board = (version: number) => ({ session_id: "s", version, tasks: [over] }), read = (commands: readonly object[]) => ({ ...stepWorkRead(null, "s", board(1), over, "r1:completed"), work: { generation: 1, ended: "succeeded", files: [], commands } }) as Parameters<typeof stepWorkRead>[0];
  const again = (commands: readonly object[], version: number, now = "r1:completed") => { const held = read(commands), next = stepWorkRead(held, "s", board(version), over, now); return next !== held && next.work === held!.work; };
  const left = [{ command: "npm test", end: 1, unpassed: true }], runs = [{ command: "npm test" }], good = [{ command: "npm test", end: 0 }, { command: "npm run dev", cut_off: true }];
  assert.deepEqual([again(left, 2), again(left, 1, "r2:running"), again(runs, 2), again(left, 1)], [true, true, true, false]);
  assert.deepEqual([again(good, 2), again(good, 1, "r2:running")], [false, false]);
});

test("a step's record says what it is, who did it, what changed, how each command ended and what they say of it, each in its place", () => {
  const work = { generation: 2, ended: "succeeded", run_id: "run-1", said: "都<好>了。", files: [{ path: "src/<a>.ts", added_lines: 12, removed_lines: 3 }], commands: [{ command: "npm test", end: 1, unpassed: true, output: "1 <failed>" }, { command: "npm run build", end: 0 }, { command: "npm start" }], unreadable: 2 } as const;
  const html = renderStepWork({ title: "修<好>", who: "评审者", acceptance: "测试都过", verdict: "<i>你来定</i>", work, file: path => ({ "data-coding-change-open": "run-1", "data-coding-change-path": path }) });
  assert.match(html, /<h2>修&lt;好&gt;<\/h2><span>评审者<\/span>[^]*测试都过[^]*它说做完了，但 npm test 未通过。[^]*改了[^]*<button type="button"[^>]*data-coding-change-path="src\/&lt;a&gt;\.ts"[^]*\+12 −3[^]*跑了[^]*npm test[^]*data-failed>失败（退出码 1）[^]*1 &lt;failed&gt;[^]*npm run build[^]*>成功<[^]*npm start[^]*>运行中<[^]*另有 2 条记录无法读取。[^]*它说[^]*都&lt;好&gt;了。[^]*<i>你来定<\/i>/);
  assert.match(html, /data-made-changes="step-output:run-1:2:0"[^>]*data-opens-along/, "what is left is read at once");
  const bare = (more: object = {}) => renderStepWork({ title: "a", who: "AI", work: { generation: 1, files: [], commands: [], ...more } });
  assert.doesNotMatch(bare({ files: work.files }), /<button/, "no way in where the page has no comparison");
  assert.match(bare(), /未修改文件，也未运行命令。/);
  assert.match(bare({ commands: [{ command: "npm start", cut_off: true }] }), />已中断</);
  assert.doesNotMatch(bare({ commands: [{ command: "grep x", end: 1 }], ended: "succeeded" }), /它说做完了|data-failed/, "a look around that found nothing is no failure");
  const long = `node ${"x".repeat(200)}`, left = bare({ ended: "succeeded", commands: [{ command: long, end: 1, unpassed: true }] });
  assert.match(left, /它说做完了，但 node x+… 未通过。/); assert.ok(left.includes("x".repeat(200)), "the row has it whole");
  // Whose each is, is said where it was not all one's.
  const helped = [{ path: "b.ts", added_lines: 1, removed_lines: 0, helper: true }];
  assert.match(bare({ files: [...work.files, ...helped] }), /b\.ts<\/b><small>子任务写的/);
  assert.doesNotMatch(bare({ files: helped }), /子任务写的/);
  // What another plugin did is that plugin's to tell: here it is said where to look, never that nothing was done.
  const elsewhere = { generation: 1, files: [], commands: [], elsewhere: true } as const;
  const there = renderStepWork({ title: "a", who: "画<图>", work: elsewhere, there: { plugin: "画<图>" } });
  assert.match(there, /画&lt;图&gt;[^]*这一步在 画&lt;图&gt; 中完成，详情请到 画&lt;图&gt; 查看。/);
  assert.doesNotMatch(there, /未修改文件|<button/);
  assert.match(renderStepWork({ title: "a", who: "AI", work: elsewhere, there: { plugin: "Coding", open: { label: "在Coding里打开", attrs: { "data-step-work-there": "" } } } }), /<button[^>]*data-step-work-there[^]*在Coding里打开/);
  assert.match(renderStepWork({ title: "a", who: "AI", work: { ...work, elsewhere: true } }), /改了[^]*此步骤的部分操作在其他插件中完成，此处无法显示。/);
  assert.match(renderStepWork({ title: "a", who: "AI", failure: "读不到这一步做了什么。" }), /读不到这一步做了什么。[^]*data-step-work-again[^]*重试/);
});

class StepForm extends Part {}
class StepWords extends EventTarget {
  defaultValue = "";
  value = "";
  focused = 0;
  focus() { this.focused++; }
  setSelectionRange() {}
}
Object.assign(globalThis, { HTMLFormElement: StepForm, HTMLTextAreaElement: StepWords });

const submitted = "  本人提交的\n第一版 ", later = "继续填写\n  第二版  ";
function pendingEdit(at: "+" | "write") {
  const hand: BoardHand = { at }, sent: AgentBoardChange[] = [];
  const answer = Promise.withResolvers<{ node: string; told: boolean }>();
  const field = Object.assign(new StepWords(), { value: submitted });
  const place = Object.assign(new EventTarget(), { contains: () => false, querySelector: (selector: string) => selector.includes("textarea") ? field : null }) as unknown as HTMLElement;
  const form = Object.assign(new StepForm([at === "+" ? "[data-step-new]" : "[data-step-words]"], { dataset: { step: at } }), { querySelector: () => field });
  const controls = () => boardHand(place, hand, {
    change: change => { sent.push(change); return answer.promise; },
    goOn: () => assert.fail("a receipt cannot restart the AI"),
    redraw() {}, explain: (error: unknown) => (error as Error).message,
  });
  const submit = () => controls().submit({ target: form, preventDefault() {} } as unknown as Event);
  const edit = (value: string) => {
    field.value = value;
    place.dispatchEvent(Object.defineProperty(new Event("input"), "target", { value: field }));
  };
  const open = (task: string) => controls().click({ target: new Part(["[data-step-change]"], { dataset: { task } }) } as unknown as Event);
  submit();
  return { place, hand, field, sent, answer, submit, edit, open };
}

test("an add receipt clears only the submitted input, even if the next draft ends with identical words", async () => {
  for (const next of [later, submitted, "", undefined]) {
    const { field, hand, sent, answer, edit, submit } = pendingEdit("+");
    submit();
    if (next !== undefined) { edit(later); edit(next); }
    answer.resolve({ node: "added", told: false });
    await setImmediate();
    assert.deepEqual(sent, [{ kind: "add", title: submitted }]);
    assert.equal(field.value, next ?? "");
    assert.equal(hand.said?.text.includes(t.text("common.board.newer")), Boolean(next));
    if (next) assert.ok(renderBoardFoot(hand, tasks).includes(next));
  }
});

test("a rename receipt keeps subsequent words with its exact replacement even before the new board arrives", async () => {
  const { place, hand, sent, answer, edit } = pendingEdit("write");
  edit(later);
  answer.resolve({ node: "updated", told: true });
  await setImmediate();
  keepHand(place, hand, tasks, {});
  const updated = ["same-title", "updated"].map(id => task(id, "queued", { changeable: true, title: submitted }));
  keepHand(place, hand, updated, {});
  assert.deepEqual([hand.at, hand.words], ["updated", later]);
  assert.ok(hand.said?.text.includes(t.text("common.board.newer")));
  keepHand(place, hand, updated.map(item => ({ ...item, changeable: undefined })), {});
  assert.equal(hand.at, "+");
  assert.ok(renderBoardFoot(hand, updated).includes(later));
  assert.deepEqual(sent, [{ kind: "rename", node: "write", title: submitted }]);
});

test("an unsuccessful step edit leaves the latest input, with no success notice and no second request", async () => {
  for (const step of ["write", "+"] as const) {
    const { hand, sent, answer, edit } = pendingEdit(step);
    edit(later);
    answer.reject(new Error("offline"));
    await setImmediate();
    assert.deepEqual([hand.at, hand.words, hand.said], [step, later, { text: "offline", problem: true }]);
    assert.ok(board(hand).includes(later));
    assert.equal(sent.length, 1);
  }
});

test("a late rename never writes into or dismisses another editor, even when reopening the same step", async () => {
  for (const ok of [true, false]) for (const current of ["ship", "write"]) {
    const { hand, sent, answer, open } = pendingEdit("write");
    open("ship");
    if (current === "write") open("write");
    hand.words = later;
    if (ok) answer.resolve({ node: "updated", told: false });
    else answer.reject(new Error("offline"));
    await setImmediate();
    assert.deepEqual([hand.at, hand.words], [current, later]);
    assert.ok(board(hand).includes(later));
    assert.equal(sent.length, 1);
  }
});

test("a late add receipt cannot clear or focus the next conversation's field", async () => {
  const { place, field, answer, sent } = pendingEdit("+");
  const other: BoardHand = { at: "+", words: later };
  keepHand(place, other, tasks, {});
  field.value = later;
  answer.resolve({ node: "added", told: false });
  await setImmediate();
  assert.deepEqual([field.value, field.focused, sent.length], [later, 0, 1]);
});
