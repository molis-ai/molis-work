import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { INPUT_RECEIPTS_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { pageText } from "./fixtures/page-text.js";

// specs/ai-input-receipts §3.3, §3.6, §4.2, §4.3 (stage 3c): the one receipt Coding and the Assistant show under a
// supplement. The shipped program runs here on a small DOM port.
const focus: { on: Node | null } = { on: null };
class Node {
  className = ""; textContent = ""; parent: Node | null = null; children: Node[] = []; dataset: Record<string, string> = {};
  attributes = new Map<string, string>(); listeners = new Map<string, Array<(event: object) => void>>();
  open = false; type = ""; disabled = false; value = ""; selectionStart = 0; focused = 0; revealed = 0;
  constructor(public tag: string) {}
  addEventListener(type: string, listener: (event: object) => void) { this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]); }
  fire(type: string, event: object = {}) { for (const listener of this.listeners.get(type) ?? []) listener({ preventDefault() {}, stopPropagation() {}, ...event }); }
  click() { this.fire("click"); }
  focus() { this.focused++; focus.on = this; }
  closest(selector: string): Node | null {
    const matches = selector.startsWith(".") ? this.className.split(" ").includes(selector.slice(1)) : this.tag === selector;
    return matches ? this : this.parent?.closest(selector) ?? null;
  }
  contains(node: unknown): boolean { return node === this || this.children.some(child => child.contains(node)); }
  querySelectorAll(selector: string): Node[] { return selector === "button" ? this.buttons() : []; }
  scrollIntoView() { this.revealed++; }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; } }
  prepend(...nodes: Node[]) { const rest = this.children; this.children = []; this.append(...nodes); for (const child of rest) { this.children.push(child); } }
  get childElementCount() { return this.children.length; }
  querySelector(selector: string): Node | null {
    const wanted = selector.split(" ").at(-1)!.replace(/^\./u, "");
    return wanted === "summary" ? this.find(node => node.tag === "summary") : this.find(node => node.className.split(" ").includes(wanted));
  }
  find(match: (node: Node) => boolean): Node | null {
    for (const child of this.children) { if (match(child)) return child; const found = child.find(match); if (found) return found; }
    return null;
  }
  buttons(): Node[] { return [...(this.tag === "button" ? [this] : []), ...this.children.flatMap(child => child.buttons())]; }
  button(label: string): Node { const found = this.buttons().find(node => node.text === label); assert.ok(found, `a button 「${label}」`); return found; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  append(...nodes: Array<Node | string>) {
    for (const node of nodes) {
      const child = typeof node === "string" ? Object.assign(new Node("#text"), { textContent: node }) : node;
      child.parent?.children.splice(child.parent.children.indexOf(child), 1);
      child.parent = this; this.children.push(child);
    }
  }
  replaceChildren(...nodes: Node[]) { for (const child of this.children) child.parent = null; this.children = []; this.append(...nodes); }
  get isConnected(): boolean { return this.tag === "body" || Boolean(this.parent?.isConnected); }
  get text(): string { return this.textContent + this.children.map(child => child.text).join(""); }
  all(className: string): Node[] {
    return this.children.flatMap(child => [...(child.className.split(" ").includes(className) ? [child] : []), ...child.all(className)]);
  }
}

// The surfaces that draw receipts and trays: the Assistant's thread, Coding's conversation.
const here = {} as Element, beside = {} as Element;
type Turn = { turn_id: string; kind: string; text: string; steer?: Record<string, unknown> };
type Actions = { withdraw(inputId: string): Promise<string | void>; correct(about: string, text: string, key: string): Promise<string | void> };
type Translate = ReturnType<typeof pageText>;
function receipts(locale = "zh") {
  const body = new Node("body");
  let keys = 0;
  // Observe every callback in order, including two identical announcements.
  const announcements: string[] = [];
  const pointer = new Map<string, Array<(event: object) => void>>();
  const window = { molisAnnounce: (text: string) => { announcements.push(text); }, setTimeout,
    addEventListener: (type: string, listener: (event: object) => void) => { pointer.set(type, [...pointer.get(type) ?? [], listener]); } };
  const point = (type: string, target: Node) => { for (const listener of pointer.get(type) ?? []) listener({ type, target, pointerType: "mouse" }); };
  const program = vm.runInNewContext(`(${INPUT_RECEIPTS_CLIENT_SCRIPT})`, {
    document: { createElement: (tag: string) => new Node(tag), body, get activeElement() { return focus.on; } },
    window, Node, Element: Node, clearTimeout, queueMicrotask, crypto: { randomUUID: () => `key-${++keys}` },
  }) as (read: Translate) => { release(owner: object): void; line(owner: object, turn: Turn, round?: object, act?: Actions): Node | null; tray(owner: object, queued: object[] | undefined, round?: object, act?: Pick<Actions, "withdraw">): Node | null;
    link(owner: object, inputId: string): Node | null; step(state: string): string; added(owner: object, inputId: string): string;
    source(owner: object, run_id: string, read_by: string): { text: string; open(): void } | undefined; redraw(owner: object): void };
  const ui = program(pageText(locale));
  const said = () => new Promise<string[]>(resolve => setTimeout(() => resolve(announcements.splice(0)), 0));
  return { ui, body, said, point };
}
const supplement = (steer: Record<string, unknown>): Turn => ({ turn_id: "t1", kind: "user", text: "顺便把注册接口也覆盖一下", steer: { id: "steer-1", ...steer } });

test("RCPT-311, RC-12: the fact line says only the ledger's state", () => {
  const { ui } = receipts();
  const facts = ["received", "applied", "read", "unread", "withdrawn"].map(state => ui.line(here, { ...supplement({ state }), turn_id: state })!.all("mw-receipt__fact")[0]!.text);
  assert.deepEqual(facts, ["已送达", "AI 已接收，等待回复", "AI 已读取", "本轮结束时 AI 未读取，已保留至下一轮", "已撤回"]);
  const root = ui.line(here, supplement({ state: "read" }))!;
  assert.equal(root.all("mw-receipt__fact")[0]!.text, "AI 已读取");
  assert.equal(root.all("mw-receipt__added").length, 0, "nothing was added on reading it: the ledger's state is all there is to say");
  assert.match(root.all("mw-receipt__note")[0]!.text, /AI 已读取并不表示已采纳执行/u, "the caveat is text, not a tooltip");
});

test("RCPT-311 questions and the waiting round: a supplement sent while a question waits says so, and an open question shows", () => {
  const { ui } = receipts();
  assert.equal(ui.line(here, supplement({ state: "applied" }), { awaiting_input: [{}] })!.all("mw-receipt__fact")[0]!.text, "已补充到本轮。仍有问题等待回答。");
  const asked = ui.line(here, { ...supplement({ state: "read", questions: [{ pending_id: "pend-2", state: "open" }] }), turn_id: "t2" })!;
  assert.equal(asked.all("mw-receipt__ask")[0]!.text, "有相关问题等待回答");
  const ended = ui.line(here, { ...supplement({ state: "unread", questions: [{ pending_id: "pend-2", state: "unresolved" }] }), turn_id: "t3" })!;
  assert.equal(ended.all("mw-receipt__ask")[0]!.text, "本轮结束时仍有相关问题未回答");
});

test("RCPT-311, RC-12: the Host's note gets the Host's mark, never a receipt; turns without a supplement get nothing", () => {
  const { ui } = receipts();
  const note = ui.line(here, { turn_id: "n", kind: "notice", text: "宿主说明", steer: { id: "s", state: "read" } })!;
  assert.equal(note.text, "系统说明（非你发送的消息）");
  assert.equal(note.all("mw-receipt__fact").length, 0);
  assert.equal(ui.line(here, { turn_id: "n", kind: "notice", text: "宿主说明", steer: { id: "s", state: "read" } }), note, "drawn again it is the same mark, not one more under the note");
  assert.notEqual(ui.line(beside, { turn_id: "n", kind: "notice", text: "宿主说明", steer: { id: "s", state: "read" } }), note, "another page's copy has its own");
  assert.equal(ui.line(here, { turn_id: "u", kind: "user", text: "任务" }), null);
  assert.equal(ui.line(here, { turn_id: "h", kind: "notice", text: "其他宿主说明" }), null, "other Host notices stay as they are");
  assert.equal(ui.line(here, { turn_id: "a", kind: "assistant", text: "好的", steer: { id: "s", state: "read" } }), null);
});

test("RCPT-312, RC-15: a change is made in place and said once on the page's status region, naming the supplement; the first paint says nothing", async () => {
  const { ui, said } = receipts();
  const first = ui.line(here, supplement({ state: "applied" }))!;
  assert.equal(first.getAttribute("aria-live"), "off", "the receipt does not speak through a surrounding log");
  assert.deepEqual(await said(), [], "the first paint is not news");
  first.setAttribute("open", "");
  assert.equal(ui.line(here, supplement({ state: "applied" })), first);
  assert.deepEqual(await said(), [], "an unchanged redraw is not news");
  assert.equal(ui.line(here, supplement({ state: "read", questions: [{ pending_id: "p", state: "open" }] })), first, "the same element, so an open detail stays open");
  assert.equal(first.getAttribute("open"), "");
  assert.deepEqual(await said(), ["你的补充「顺便把注册接口也覆盖一下」：AI 已读取", pageText("zh")("common.input-receipts.question-about-waits-answer")]);
  ui.line(here, supplement({ state: "read", questions: [{ pending_id: "p", state: "open" }] }));
  assert.deepEqual(await said(), [], "redrawing an announced change is silent");
});

test("RCPT-312, RC-15, D28: a receipt is known by its round and input; turn ids repeat in every round", async () => {
  const { ui, said } = receipts();
  const turn = (input: string, state: string): Turn => ({ turn_id: "user-4", kind: "user", text: "补一条回归测试", steer: { id: input, state } });
  // One repaint draws the old round, then the new one, whose supplement has the same turn id.
  const paint = (state: string) => [ui.line(here, turn("steer-1", "read"), { run_id: "run-1" }), ui.line(here, turn("steer-9", state), { run_id: "run-2" })];
  const [old, fresh] = paint("received");
  assert.notEqual(old, fresh, "two supplements, two receipts");
  assert.deepEqual(await said(), [], "a new supplement's first receipt is not a change");
  paint("received"); paint("read");
  assert.deepEqual(await said(), ["你的补充「补一条回归测试」：AI 已读取"], "the new supplement moving on is said once, and 已送达 is never said");
});

test("RCPT-312, D28: a supplement carried into the next round under the same input id has a receipt in each round, and they never take turns being said", async () => {
  const { ui, said } = receipts();
  const turn = (state: string): Turn => ({ turn_id: "user-2", kind: "user", text: "改完补一条回归测试", steer: { id: "steer-6", state } });
  const paint = (carried: string) => [ui.line(here, turn("unread"), { run_id: "run-1" }), ui.line(here, turn(carried), { run_id: "run-2" })];
  const [old, carried] = paint("applied");
  assert.notEqual(old, carried, "the round that did not read it and the round that carried it each keep their own receipt");
  paint("applied");
  assert.deepEqual(await said(), [], "repaints say nothing");
  paint("read");
  assert.deepEqual(await said(), ["你的补充「改完补一条回归测试」：AI 已读取"], "only the carrying round's move is said");
});

/** The page's side of the receipt's actions, recording each call; `fail` makes the next one throw these words. */
function actions() {
  const calls: unknown[][] = [], next: { fail?: string } = {};
  const answer = async (words: string, call: unknown[]) => { calls.push(call); if (next.fail) { const fail = next.fail; next.fail = undefined; throw new Error(fail); } return words; };
  const act: Actions = { withdraw: inputId => answer("", ["withdraw", inputId]), correct: (about, text, key) => answer("", ["correct", about, text, key]) };
  return { act, calls, next };
}
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

test("RCPT-324: a supplement no model has seen can be taken back from its receipt; one it has seen says to send a correction instead", async () => {
  const { ui } = receipts(), { act, calls } = actions();
  const received = ui.line(here, supplement({ state: "received" }), { run_id: "run-1" }, act)!;
  received.button("撤回").click();
  await settled();
  assert.deepEqual(calls, [["withdraw", "steer-1"]]);
  for (const state of ["applied", "read"]) {
    const seen = ui.line(here, { ...supplement({ state }), turn_id: state }, { run_id: "run-1" }, act)!;
    assert.equal(seen.buttons().some(node => node.text === "撤回"), false, `RCPT-324 ${state}: no withdrawal`);
    assert.match(seen.text, /AI 已读取此消息，无法撤回。如需调整，请发送更正。/u);
    assert.ok(seen.button("更正…"));
  }
  const left = ui.line(here, { ...supplement({ state: "unread" }), turn_id: "u" }, { run_id: "run-1" }, act)!;
  assert.equal(left.buttons().some(node => node.text === "撤回"), false, "RCPT-324 one left waiting in the session is the session's to give back (the tray)");
  const withdrawn = ui.line(here, { ...supplement({ state: "withdrawn" }), turn_id: "w" }, { run_id: "run-1" }, act)!;
  assert.equal(withdrawn.buttons().length, 0, "RCPT-324 one taken back offers nothing more");
  assert.equal(ui.line(here, { ...supplement({ state: "received" }), turn_id: "x" }, { run_id: "run-1" })!.buttons().length, 0, "RCPT-324 without the page's actions it only shows");
});

test("RCPT-324: a correction is the person's own words, filled from a few phrases they edit, sent with about naming the input", async () => {
  const { ui, said } = receipts(), { act, calls, next } = actions();
  const root = ui.line(here, supplement({ state: "read" }), { run_id: "run-1" }, act)!;
  root.button("更正…").click();
  const form = root.find(node => node.tag === "form")!, area = form.find(node => node.tag === "textarea")!;
  assert.equal(root.open, true); assert.ok(area.focused, "the words box takes focus");
  assert.equal(root.buttons().some(node => node.text === "更正…"), false, "one form at a time");
  assert.deepEqual(form.buttons().map(node => node.text), ["我想表达的是：", "这条针对的是：", "补充一句：", "发送更正", "取消"]);
  form.button("这条针对的是：").click();
  assert.equal(area.value, "这条针对的是：");
  form.button("补充一句：").click();
  assert.equal(area.value, "补充一句：", "an untouched phrase is replaced");
  form.fire("submit");
  assert.equal(calls.length, 0, "RCPT-324 a phrase alone is not sent");
  assert.match(form.text, /请输入需要更正的内容/u);
  area.value = "补充一句：注册接口只测失败路径";
  form.button("我想表达的是：").click();
  assert.equal(area.value, "补充一句：注册接口只测失败路径\n我想表达的是：", "RCPT-324 the person's own words are kept; a phrase is added after them");
  area.value = "补充一句：注册接口只测失败路径";

  next.fail = "没确认送到：再按一次，同一条不会重复。";
  form.fire("submit");
  await settled();
  assert.match(form.text, /没确认送到/u, "RCPT-324 a failure stays in the form, with the words");
  assert.equal(area.value, "补充一句：注册接口只测失败路径");
  form.fire("submit");
  await settled();
  assert.deepEqual(calls, [["correct", "steer-1", "补充一句：注册接口只测失败路径", "key-1"], ["correct", "steer-1", "补充一句：注册接口只测失败路径", "key-1"]],
    "RCPT-324 the same words sent again after a lost answer keep their key, so they count once");
  assert.equal(root.find(node => node.tag === "form"), null, "sent: the form closes");
  assert.ok((await said()).includes("更正已发出"));
  assert.ok(root.button("更正…").focused, "focus returns to where the form was opened");

  root.button("更正…").click();
  const again = root.find(node => node.tag === "form")!;
  again.find(node => node.tag === "textarea")!.value = "另一句";
  again.fire("submit");
  await settled();
  assert.equal(calls.at(-1)![3], "key-2", "RCPT-324 new words are a new correction");
});

for (const locale of ["zh", "en", "ja"]) test("RCPT-324: preserve typed words even when they match a starter in " + locale, async () => {
  const { ui } = receipts(locale), { act, calls } = actions();
  const t = pageText(locale);
  const root = ui.line(here, supplement({ state: "read" }), { run_id: "first" }, act)!;
  root.button(t("common.input-receipts.correct")).click();
  const form = root.find(node => node.tag === "form")!, area = form.find(node => node.tag === "textarea")!;
  const first = t("common.input-receipts.one-more-thing"), next = t("common.input-receipts.about");
  form.button(first).click();
  area.value = first + "x";
  area.fire("input");
  area.value = first;
  area.fire("input");
  form.button(next).click();
  assert.equal(area.value, first + "\n" + next);
  area.value = next;
  area.fire("input");
  form.fire("submit");
  await settled();
  assert.deepEqual(calls, [["correct", "steer-1", next.trim(), "key-1"]]);
});

test("CUI-18: a correction with a lost receipt only checks its key, preserves later edits and releases the old surface", async () => {
  const { ui, said } = receipts();
  const checks: string[] = [], posted: string[][] = [];
  let state = "unknown";
  const act: Actions = { withdraw: async () => {}, async correct(about, text, key) {
    posted.push([about, text, key]);
    throw Object.assign(new Error("outcome pending"), { checkSend: async () => { checks.push(key); return state; } });
  } };
  const root = ui.line(here, supplement({ state: "read" }), { run_id: "one" }, act)!;
  const other = ui.line(beside, supplement({ state: "read" }), { run_id: "one" }, act)!;
  root.button("更正…").click();
  const form = root.find(node => node.tag === "form")!, area = form.find(node => node.tag === "textarea")!;
  area.value = "把日期改为周五";
  form.fire("submit"); form.fire("submit");
  await settled();
  assert.equal(posted.length, 1);
  assert.ok(form.button("查看发送状态"));
  form.fire("submit"); await settled();
  assert.deepEqual(checks, ["key-1"]);
  assert.equal(posted.length, 1);
  state = "not-sent";
  form.fire("submit"); await settled();
  assert.ok(form.button("发送更正"));
  assert.equal(area.value, "把日期改为周五");
  assert.equal(posted.length, 1);
  form.fire("submit"); await settled();
  assert.deepEqual(posted[1], posted[0], "only a confirmed non-delivery can be retried with its original key");
  state = "sent";
  form.fire("submit");
  area.value = "另一处的日期也要保留";
  area.fire("input");
  await settled();
  assert.equal(posted.length, 2);
  assert.deepEqual(checks, ["key-1", "key-1", "key-1"]);
  assert.equal(root.find(node => node.tag === "form"), form);
  assert.equal(area.value, "另一处的日期也要保留");
  assert.ok((await said()).includes("更正已发出"));
  const tray = ui.tray(here, [{ input_id: "steer-1", text: "原文" }], { run_id: "one" }, act)!;
  ui.release(here);
  assert.equal(ui.link(here, "steer-1"), null);
  assert.notEqual(ui.tray(here, [{ input_id: "steer-1", text: "原文" }], { run_id: "one" }, act), tray);
  assert.notEqual(ui.line(here, supplement({ state: "read" }), { run_id: "one" }, act), root);
  assert.equal(ui.line(beside, supplement({ state: "read" }), { run_id: "one" }, act), other);
});

test("CUI-18: an accepted correction never takes focus back from the main input or clears newly typed identical words", async () => {
  const { ui } = receipts();
  const gate = Promise.withResolvers<void>();
  const act: Actions = { withdraw: async () => {}, correct: () => gate.promise };
  const root = ui.line(here, supplement({ state: "read" }), { run_id: "one" }, act)!;
  root.button("更正…").click();
  const form = root.find(node => node.tag === "form")!, area = form.find(node => node.tag === "textarea")!;
  area.value = "只发周五"; form.fire("submit");
  const next = new Node("textarea");
  next.focus();
  gate.resolve(); await settled();
  assert.equal(focus.on, next);
  assert.equal(root.find(node => node.tag === "form"), null);
  root.button("更正…").click();
  const second = root.find(node => node.tag === "form")!, draft = second.find(node => node.tag === "textarea")!;
  draft.value = "只发周五"; second.fire("submit");
  draft.value = ""; draft.fire("input");
  draft.value = "只发周五"; draft.fire("input");
  await settled();
  assert.equal(root.find(node => node.tag === "form"), second);
  assert.equal(draft.value, "只发周五");
});

test("RCPT-324: a correction being written survives every repaint, and Esc or 取消 closes it", async () => {
  const { ui } = receipts(), { act } = actions();
  const root = ui.line(here, supplement({ state: "applied" }), { run_id: "run-1" }, act)!;
  root.button("更正…").click();
  const form = root.find(node => node.tag === "form")!, area = form.find(node => node.tag === "textarea")!;
  area.value = "其实先别动数据库";
  assert.equal(ui.line(here, supplement({ state: "read" }), { run_id: "run-1" }, act), root, "the round moved on");
  assert.equal(root.find(node => node.tag === "form"), form, "RCPT-324 the same form, not a new one");
  assert.equal(root.children.at(-1), form, "it stays after the detail");
  assert.equal(area.value, "其实先别动数据库", "RCPT-324 the words are untouched");
  assert.equal(root.all("mw-receipt__fact")[0]!.text, "AI 已读取", "what comes before it is drawn again");
  let stopped = 0;
  form.fire("keydown", { key: "Escape", stopPropagation: () => { stopped++; } });
  assert.equal(root.find(node => node.tag === "form"), null);
  assert.equal(stopped, 1, "Esc closes the form and goes no further");
  root.button("更正…").click();
  root.find(node => node.tag === "form")!.button("取消").click();
  assert.equal(root.find(node => node.tag === "form"), null);
});

test("RCPT-325: the original says what it was changed to and the correction what it corrects, both read from about on the ledger", async () => {
  const { ui, said } = receipts(), { act } = actions();
  const original = ui.line(here, supplement({ state: "read" }), { run_id: "run-1" }, act)!;
  const turn = (state: string): Turn => ({ turn_id: "t5", kind: "user", text: "只测失败路径", steer: { id: "steer-5", state, about: "steer-1" } });
  const correction = ui.line(here, turn("received"), { run_id: "run-1" }, act)!;
  assert.equal(correction.all("mw-receipt__link")[0]!.text, "更正对象为「顺便把注册接口也覆盖一下」");
  assert.equal(original.all("mw-receipt__link")[0]!.text, "已更改为「只测失败路径」", "RCPT-325 the original's receipt changes as soon as its correction is seen");
  assert.deepEqual(await said(), [], "a link is not a change of state");
  original.button("查看更正").click();
  assert.equal(correction.open, true); assert.equal(correction.revealed, 1);
  correction.button("查看原消息").click();
  assert.equal(original.open, true); assert.equal(original.revealed, 1);
  ui.line(here, supplement({ state: "read" }), { run_id: "run-1" }, act); ui.line(here, turn("read"), { run_id: "run-1" }, act);
  assert.equal(original.all("mw-receipt__link").length, 1, "repaints add nothing");
  const lone = ui.line(here, { turn_id: "t6", kind: "user", text: "改成只看日志", steer: { id: "steer-6", state: "read", about: "steer-0" } }, { run_id: "run-2" })!;
  assert.equal(lone.all("mw-receipt__link")[0]!.text, "更正对象为较早的补充", "RCPT-325 an original the page did not draw is still named as earlier");
});

test("RCPT-325: a second correction with the same words opens its own receipt", async () => {
  const { ui, said } = receipts();
  const original = ui.line(here, supplement({ state: "read" }), { run_id: "r" })!;
  const fix = (id: string) => ui.line(here, { turn_id: id, kind: "user", text: "same", steer: { id, state: "read", about: "steer-1" } }, { run_id: "r" })!;
  const first = fix("first");
  original.button("查看更正").focus();
  const second = fix("second");
  assert.equal(focus.on?.tag, "summary");
  original.button("查看更正").click();
  assert.equal(second.revealed, 1);
  assert.equal(first.revealed, 0);
  assert.deepEqual(await said(), []);
  focus.on = null;
});

test("RCPT-324: focus on the detail's buttons survives a repaint, landing on the redrawn copy", () => {
  const { ui } = receipts(), { act } = actions();
  const root = ui.line(here, supplement({ state: "applied" }), { run_id: "run-1" }, act)!;
  root.button("更正…").focus();
  ui.line(here, supplement({ state: "read" }), { run_id: "run-1" }, act);
  const now = root.button("更正…");
  assert.equal(focus.on, now, "the new 更正… has focus");
  root.find(node => node.tag === "summary")!.focus();
  ui.line(here, supplement({ state: "read", questions: [{ pending_id: "pend-2", state: "open" }] }), { run_id: "run-1" }, act);
  assert.equal(focus.on, root.find(node => node.tag === "summary"), "focus on the summary goes to the new summary");
  focus.on = null;
});

// Stage 3b-2b (§4.4, D37, D38): the tray lists only what the ledger has, for Coding and the Assistant alike.
const drawn = (ui: ReturnType<typeof receipts>["ui"], act?: Actions, owner = here) => {
  const turn = (id: string, text: string, steer: Record<string, unknown>): Turn => ({ turn_id: id, kind: "user", text, steer: { id, ...steer } });
  ui.line(owner, turn("old-read", "上一轮读到的", { state: "read" }), { run_id: "run-1" }, act);
  for (const [id, text, steer] of [
    ["s-read", "顺便看注册接口", { state: "read" }], ["s-applied", "换个说法", { state: "applied" }],
    ["s-asked", "测试放哪", { state: "read", questions: [{ pending_id: "p1", state: "open" }] }],
    ["s-left", "错误提示用中文", { state: "unread" }], ["s-back", "不要动数据库", { state: "withdrawn" }], ["s-new", "再补一句", { state: "received" }],
  ] as const) ui.line(owner, turn(id, text, steer), { run_id: "run-2" }, act);
};
const groups = (tray: Node) => tray.all("mw-tray__list").map(list => [list.getAttribute("aria-label"), list.children.map(item => item.buttons().map(node => node.text))]);

test("RCPT-331, D37: the tray lists only what the ledger has, from the latest round and the session's queue, each in a labelled list of buttons", () => {
  const { ui } = receipts(), { act } = actions();
  drawn(ui, act);
  const tray = ui.tray(here, [{ input_id: "s-left", text: "错误提示用中文" }, { input_id: "q-late", text: "提示文案再短一点" }], { run_id: "run-2" }, act)!;
  assert.equal(tray.all("mw-receipt__fact")[0]!.text, "3 条待处理");
  assert.deepEqual(groups(tray), [
    ["已排队，将在下一轮开始时带入", [["错误提示用中文", "撤回"], ["撤回"]]],
    ["相关问题待回答", [["测试放哪"]]],
  ], "RCPT-331 an earlier round, one read or in the context, one taken back and one not yet seen are not listed; a queued one is listed once");
  assert.match(tray.text, /提示文案再短一点/u, "one sent straight to the session has nothing to open: taking it back is its button");
  assert.equal(ui.tray(here, [], { run_id: "run-9" }, act), null, "nothing open, no tray");
});

test("RCPT-332, D38: an item opens its receipt and moves focus there; 撤回 takes a waiting one back through the page", async () => {
  const { ui } = receipts(), { act, calls } = actions();
  drawn(ui, act);
  const read = ui.line(here, { turn_id: "s-asked", kind: "user", text: "测试放哪", steer: { id: "s-asked", state: "read", questions: [{ pending_id: "p1", state: "open" }] } }, { run_id: "run-2" }, act)!;
  const tray = ui.tray(here, [{ input_id: "q-late", text: "提示文案再短一点" }], { run_id: "run-2" }, act)!;
  tray.button("测试放哪").click();
  assert.equal(read.open, true, "RCPT-332 its receipt opens");
  assert.equal(focus.on, read.find(node => node.tag === "summary"), "RCPT-332 focus moves to the receipt");
  tray.button("撤回").click();
  await settled();
  assert.deepEqual(calls, [["withdraw", "q-late"]], "RCPT-332 the page's own withdraw, with the input id");
  assert.equal(ui.tray(here, [], { run_id: "run-2" })!.buttons().some(node => node.text === "撤回"), false, "without the page's actions it only lists");
});

test("RCPT-332: refreshing a queue keeps keyboard withdrawal on the selected input even with identical labels", async () => {
  const { ui } = receipts(), { act, calls } = actions();
  const list = (...ids: string[]) => ui.tray(here, ids.map(input_id => ({ input_id, text: "same" })), { run_id: "r" }, act)!;
  const tray = list("one", "two");
  tray.open = true;
  tray.buttons()[1]!.focus();
  list("one", "new", "two");
  focus.on!.click();
  await settled();
  assert.deepEqual(calls, [["withdraw", "two"]]);
  list("one", "new");
  assert.equal(focus.on?.tag, "summary", "a removed input must not transfer focus to another withdrawal");
  focus.on = null;
});

test("RCPT-332: after a step moves, keyboard activation opens the same step even when another has the same name", () => {
  const { ui } = receipts(), opened: string[] = [];
  const draw = (ids: string[]) => ui.line(here, supplement({ state: "read", read_by: "call" }), {
    run_id: "r", added: () => ids.map(id => ({ id, title: "same", state: "ready" })),
    openStep(id: string) { opened.push(id); },
  })!;
  const receipt = draw(["a", "b"]);
  receipt.open = true;
  receipt.buttons()[1]!.focus();
  draw(["a", "new", "b"]);
  focus.on!.click();
  assert.deepEqual(opened, ["b"]);
  focus.on = null;
});

test("RCPT-333: the tray is one element across repaints, and its count is said once when it changes, never on the first paint", async () => {
  const { ui, said } = receipts();
  drawn(ui);
  const queue = [{ input_id: "q-1", text: "补一条" }];
  const tray = ui.tray(here, queue, { run_id: "run-2" })!;
  tray.open = true;
  assert.deepEqual(await said(), [], "RCPT-333 the first paint is not news");
  assert.equal(ui.tray(here, queue.map(one => ({ ...one })), { run_id: "run-2" }), tray);
  assert.deepEqual(await said(), [], "an unchanged repaint says nothing");
  assert.equal(ui.tray(here, [...queue, { input_id: "q-2", text: "再补一条" }], { run_id: "run-2" }), tray, "the same element, so an open tray stays open");
  assert.equal(tray.open, true);
  assert.deepEqual(await said(), ["3 条待处理"], "RCPT-333 a changed count is said once, on the page's status region");
});

test("RCPT-334, 3b-2c: a queue that was not read is not an empty one, and a new round is not news", async () => {
  const { ui, said } = receipts();
  drawn(ui);
  const tray = ui.tray(here, undefined, { run_id: "run-2" })!;
  assert.deepEqual(groups(tray).map(([label]) => label), ["相关问题待回答"], "RCPT-334 not read: the tray says nothing of the queue");
  const read = (state: Record<string, unknown>): Turn => ({ turn_id: "r-1", kind: "user", text: "改用新 fixture", steer: { id: "r-1", state: "read", ...state } });
  const asked = { questions: [{ pending_id: "p", state: "open" }] }, answered = { questions: [{ pending_id: "p", state: "settled" }] };
  ui.line(here, read(asked), { run_id: "run-3" });
  assert.ok(ui.tray(here, undefined, { run_id: "run-3" }));
  ui.line(here, read(answered), { run_id: "run-3" });
  assert.equal(ui.tray(here, undefined, { run_id: "run-3" }), null, "nothing left open in the round");
  assert.deepEqual((await said()).filter(text => text.includes("待处理")), [], "RCPT-334 with the queue unread, none left in the round is not said as none left at all");
  ui.line(here, read(asked), { run_id: "run-4" });
  assert.ok(ui.tray(here, [], { run_id: "run-4" }));
  ui.line(here, read(answered), { run_id: "run-4" });
  assert.equal(ui.tray(here, [], { run_id: "run-4" }), null);
  const told = (await said()).filter(text => text.includes("待处理"));
  assert.deepEqual(told, [pageText("zh")("common.input-receipts.nothing-still-open")], "only the empty queue is announced");
});

test("RCPT-337, 3b-2c: one tray per surface that draws it, so the Assistant and a Coding page showing the same round each keep their own", async () => {
  const { ui, said } = receipts();
  drawn(ui); drawn(ui, undefined, beside);
  const mine = ui.tray(here, [{ input_id: "q-1", text: "补一条" }], { run_id: "run-2" })!, theirs = ui.tray(beside, undefined, { run_id: "run-2" })!;
  assert.notEqual(mine, theirs, "RCPT-337 two surfaces, two elements");
  assert.equal(groups(mine)[0]![0], "已排队，将在下一轮开始时带入");
  assert.equal(groups(theirs)[0]![0], "相关问题待回答", "RCPT-337 each draws its own queue: one not read stays not read beside one that was");
  assert.equal(ui.tray(here, [{ input_id: "q-1", text: "补一条" }], { run_id: "run-2" }), mine, "each keeps its own element across repaints");
  assert.equal(ui.tray(beside, undefined, { run_id: "run-2" }), theirs);
  assert.deepEqual(await said(), [], "RCPT-337 the other surface's paint is no change in this one's count, so nothing is said twice");
});

test("RCPT-345: link opens a receipt this page drew, and is null when it drew none", () => {
  const { ui } = receipts();
  const root = ui.line(here, supplement({ state: "read" }), { run_id: "run-1" })!;
  assert.equal(ui.link(here, "steer-9"), null, "RCPT-345 not drawn on this page (an earlier round): no button that does nothing");
  const link = ui.link(here, "steer-1")!;
  assert.equal(link.text, "关于补充「顺便把注册接口也覆盖一下」");
  focus.on = null;
  link.click();
  assert.equal(root.open, true, "RCPT-345 the receipt opens");
  assert.equal(focus.on, root.find(node => node.tag === "summary"), "RCPT-345 focus lands on its summary");
  focus.on = null;
});

// 120-3: the one effect the records prove, a step the AI added to its list in the very reply that read these words.
const listed = (steps: Record<string, Array<{ id: string; title: string; state: string }>>, opened: string[] = []) =>
  ({ run_id: "run-1", added: (read_by: string) => steps[read_by] ?? [], openStep: (id: string) => { opened.push(id); } });
const priced = { id: "s4", title: "写上票价 60 元", state: "进行中" };
const other = (id: string, read_by: string) => ({ turn_id: id, kind: "user", text: "标题也短一点", steer: { id, state: "read", read_by } });

test("120-3: a supplement whose reply added a step names it with its state now, and opens it from the detail, never from inside the summary", async () => {
  const { ui, said } = receipts(), opened: string[] = [];
  const mine = supplement({ state: "read", read_by: "call-3" });
  const root = ui.line(here, mine, listed({ "call-3": [priced] }, opened))!;
  assert.equal(root.all("mw-receipt__added")[0]!.text, "已新增步骤「写上票价 60 元」 · 进行中");
  assert.equal(root.all("mw-receipt__fact")[0]!.text, "AI 已读取", "what was read stays its own fact");
  const summary = root.find(node => node.tag === "summary")!;
  assert.equal(summary.buttons().length, 0, "a disclosure's summary holds no button");
  root.button("写上票价 60 元").click();
  assert.deepEqual(opened, ["s4"]);
  assert.equal(ui.added(here, "steer-1"), "已新增步骤「写上票价 60 元」 · 进行中", "the delivery note is given the same words");
  assert.equal(ui.added(here, "steer-9"), "", "and none for a receipt this page did not draw");

  assert.deepEqual(await said(), [], "the first paint says nothing");
  assert.equal(ui.line(here, mine, listed({ "call-3": [{ ...priced, title: "写上票价 80 元", state: "已完成" }] })), root, "the same element");
  assert.equal(root.all("mw-receipt__added")[0]!.text, "已新增步骤「写上票价 80 元」 · 已完成", "a step renamed or moved on reads as it is now");
  assert.deepEqual(await said(), [], "a step moving on is not news about the supplement");
});

test("120-3: a step added is said once when it appears; what was not read, or read by a reply that added nothing, names none", async () => {
  const { ui, body, said } = receipts(), steps: Record<string, Array<typeof priced>> = {};
  const round = listed(steps), root = ui.line(here, supplement({ state: "read", read_by: "call-3" }), round)!;
  body.append(root);
  assert.equal(root.all("mw-receipt__added").length, 0);
  steps["call-3"] = [priced];
  ui.redraw(here);
  assert.equal(root.all("mw-receipt__added")[0]!.text, "已新增步骤「写上票价 60 元」 · 进行中", "the board moved: what is drawn is read again");
  assert.equal((await said()).filter(text => /已新增步骤/u.test(text)).length, 1);
  ui.redraw(here);
  assert.deepEqual(await said(), [], "drawn again, it is not said again");
  for (const state of ["received", "applied", "unread", "withdrawn"]) {
    const line = ui.line(here, { ...supplement({ state, read_by: "call-3" }), turn_id: state, steer: { id: state, state, read_by: "call-3" } }, round)!;
    assert.equal(line.all("mw-receipt__added").length, 0, `${state}: nobody read it, so no step came of reading it`);
  }
  assert.equal(ui.line(here, other("late", "call-9"), round)!.all("mw-receipt__added").length, 0, "another reply's steps are not this one's");
  assert.equal(ui.line(beside, supplement({ state: "read", read_by: "call-3" }), { run_id: "run-1" })!.all("mw-receipt__added").length, 0, "a page that shows no list names no step");
});

test("120-3: several steps are counted after the first and all listed; words read together say so, since either may be why", () => {
  const { ui, body } = receipts(), round = listed({ "call-3": [priced, { id: "s5", title: "通知志愿者", state: "未开始" }] });
  const root = ui.line(here, supplement({ state: "read", read_by: "call-3" }), round)!;
  assert.equal(root.all("mw-receipt__added")[0]!.text, "已新增「写上票价 60 元」等 2 个步骤");
  root.button("通知志愿者");
  assert.doesNotMatch(root.text, /同时读取/u);
  assert.equal(ui.source(here, "run-1", "call-3")!.text, "来自补充「顺便把注册接口也覆盖一下」");
  const second = ui.line(here, other("steer-2", "call-3"), round)!;
  body.append(root, second);
  ui.redraw(here);
  for (const one of [root, second]) assert.match(one.text, /AI 同时读取了另外 1 条消息，新增步骤不一定均由此消息触发。/u);
  assert.equal(ui.source(here, "run-1", "call-3")!.text, "来自补充「顺便把注册接口也覆盖一下」等 2 条", "the step's own place does not pin it on the first");
  assert.deepEqual([ui.source(here, "run-2", "call-3"), ui.source(here, "run-1", "call-9"), ui.source(beside, "run-1", "call-3")], [undefined, undefined, undefined], "another round, another reply and another surface have none");
  focus.on = null;
  ui.source(here, "run-1", "call-3")!.open();
  assert.equal(root.open, true);
  assert.equal(focus.on, root.find(node => node.tag === "summary"));
  focus.on = null;
});

test("120-3: what a list already held when it was first read is no news, nor is a conversation shown again", async () => {
  const { ui, body, said } = receipts();
  let steps: Array<typeof priced> | undefined;
  const round = { run_id: "run-1", added: () => steps }, mine = supplement({ state: "read", read_by: "call-3" });
  const root = ui.line(here, mine, round)!; body.append(root);
  steps = [priced]; ui.redraw(here);
  assert.equal(root.all("mw-receipt__added").length, 1);
  assert.deepEqual(await said(), [], "an old conversation opened: its board came after its words, and nothing just happened");
  // Another conversation takes the surface: its board says nothing of the words put away, and they come back unsaid.
  root.remove(); steps = []; ui.redraw(here);
  assert.equal(root.all("mw-receipt__added").length, 1, "one that is not on show keeps what it said");
  steps = [priced]; body.append(ui.line(here, mine, round)!);
  assert.deepEqual(await said(), []);
});

// The browser sends a click only when a press and its release reach the same element, and a round under way moves its steps at any time.
test("120-3: a receipt pressed as its step moves on is drawn again only once the press is over, and then as things stand", async () => {
  const { ui, body, point } = receipts();
  let state = "未开始";
  const round = { run_id: "run-1", added: () => [{ id: "s1", title: "改失败提示", state }], openStep() {} };
  const root = ui.line(here, supplement({ state: "read", read_by: "call-3" }), round)!; body.append(root);
  const summary = root.children[0], pressed = root.all("mw-receipt__added")[0]!;
  const reads = () => root.all("mw-receipt__added")[0]!.text, over = () => new Promise(resolve => setTimeout(resolve, 5));
  point("pointerdown", pressed);
  for (state of ["正在做", "已完成"]) ui.redraw(here);
  assert.equal(root.children[0], summary, "what is pressed is still there for the release");
  point("pointerup", pressed); point("click", pressed); await over();
  assert.equal(reads(), "已新增步骤「改失败提示」 · 已完成");
  assert.equal(root.children.filter(child => child.tag === "summary").length, 1);
  point("pointerdown", root.all("mw-receipt__added")[0]!);
  state = "正在做"; ui.redraw(here);
  assert.equal(reads(), "已新增步骤「改失败提示」 · 已完成");
  point("pointercancel", body); await over();
  assert.equal(reads(), "已新增步骤「改失败提示」 · 正在做");
  // A press anywhere else holds nothing back.
  point("pointerdown", body); state = "失败"; ui.redraw(here);
  assert.equal(reads(), "已新增步骤「改失败提示」 · 失败");
});

test("RCPT-356: a plan step's state is worded once for the receipt and the plan card, in every language", () => {
  assert.equal(receipts().ui.step("blocked"), "已受阻，等待决定");
  for (const locale of ["zh", "en", "ja"]) assert.doesNotMatch(["not-started", "ready", "running", "waiting", "succeeded", "failed", "cancelled", "blocked", "needs-reconciliation"].map(receipts(locale).ui.step).join(), /common\./u);
});

// The receipt is kept per surface, like the tray: the Assistant showing a round Coding runs, beside the Coding page.
test("RCPT-348: one receipt per surface that draws it; a correction updates every copy, and link finds only its own surface's", async () => {
  const { ui, said } = receipts();
  // A question asked about it still waits, so the tray has it open (the ledger's only open state for a read supplement).
  const asked = supplement({ state: "read", questions: [{ pending_id: "pend-1", state: "open" }] });
  const mine = ui.line(here, asked, { run_id: "run-1" })!, theirs = ui.line(beside, asked, { run_id: "run-1" })!;
  assert.notEqual(mine, theirs, "RCPT-348 two surfaces, two elements");
  assert.equal(ui.line(here, asked, { run_id: "run-1" }), mine, "each keeps its own across repaints");
  const fix = { turn_id: "t2", kind: "user", text: "不是这个意思，而是：只看登录", steer: { id: "steer-2", state: "received", about: "steer-1" } };
  ui.line(here, fix, { run_id: "run-1" }); ui.line(beside, fix, { run_id: "run-1" });
  for (const copy of [mine, theirs]) assert.equal(copy.all("mw-receipt__link")[0]?.text, "已更改为「不是这个意思，而是：只看登录」", "RCPT-348 the correction changes both copies of its original");
  assert.equal(ui.link(beside, "steer-1")!.text, "关于补充「顺便把注册接口也覆盖一下」");
  ui.link(beside, "steer-1")!.click();
  assert.equal([theirs.open, mine.open].join(), "true,false", "RCPT-348 link opens the copy on its own surface");
  assert.equal(ui.link({} as Element, "steer-1"), null, "a surface that drew none has no link");
  assert.match(ui.tray(beside, undefined, { run_id: "run-1" })!.text, /顺便把注册接口/u, "the surface's tray lists its own receipts");
  assert.equal(ui.tray({} as Element, undefined, { run_id: "run-1" }), null, "and a surface that drew none has nothing open");
  assert.deepEqual(await said(), [], "RCPT-348 two copies drawn once each say nothing twice");
  focus.on = null;
});

test("receipt announcements keep the entire person’s text across a surrogate pair", async () => {
  const { ui, said } = receipts();
  const text = "今日工作交接记录第十一🧑任务";
  ui.line(here, { ...supplement({ state: "applied" }), text });
  ui.line(here, { ...supplement({ state: "read" }), text });
  assert.deepEqual(await said(), [`你的补充「${text}」：AI 已读取`]);
});
