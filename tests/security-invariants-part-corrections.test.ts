/**
 * S-agent-handout (docs/system/security-invariants/S-agent-handout.md), for the Assistant: what the person says about a part goes to it as they wrote it,
 * while it is at work too, and nothing the Assistant writes does until the part has ended.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { bench, until, HAND, theyAsk, there, type Call, type Reply } from "./fixtures/assistant-bench.js";

/** The person's words are passed on to a part by its id alone. */
const PASS = (work_id: string): Call => ({ name: "follow-up-delegated-work", input: { work_id } });
const MORE = (work_id: string, text: string): Call => ({ name: "follow-up-delegated-work", input: { work_id, text } });
const OWN: Call = { ...HAND, input: { ...HAND.input, role: undefined } };
/** How often a request holds these words of the person's. */
const count = (said: string, words: string) => said.split(words).length - 1;
const KEPT = /What they said is kept for it as they wrote it/u;
const answered = (said: string) => said.slice(said.lastIndexOf('[{"content":'));
/** What of the person's was passed on to whoever does the part, as its request to the model holds it, oldest first. */
const since = (said: string): string[] => (JSON.parse(said) as { content: unknown }[]).flatMap(({ content }) => {
  const note = typeof content === "string" && content.startsWith("[app note") ? JSON.parse(content.slice(content.indexOf("\n") + 1)) as { text?: string } : undefined;
  const data = note?.text?.split("\n").find(line => line.startsWith('{"source":"supplement"'));
  return data ? (JSON.parse(data) as { event?: { source: string; person_said: string[] } }).event?.person_said ?? [] : [];
});

for (const own of [false, true]) test(`S-agent-handout what the person says while a part ${own ? "of its own" : "in another plugin"} is at work goes into that round as they wrote it and once, and nothing of the Assistant's does`, { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), WORDS = "  按钮别用蓝色，\n用「#2563eb」以外的  ", told: string[] = [], refused: string[] = [];
  t.after(() => held.resolve());
  let part = "", at = 0;
  const work: Reply[] = [async () => { at++; await held.promise; return "先看到这里。"; }, (said: string) => { told.push(...since(said)); return "按你说的改了。"; }], rest: Reply[] = [
    () => own ? OWN : HAND, () => "交出去了。",
    () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "ASSISTANT_SAYS 深一点" } }), said => { refused.push(answered(said)); return PASS(part); }, said => { refused.push(answered(said)); return PASS(part); }, said => { refused.push(answered(said)); return "转过去了。"; },
    () => PASS(part), said => { refused.push(answered(said)); return "没有新的。"; }, () => "都好了。"];
  const b = await bench(t, { assistant: rest, maker: work });
  const id = await b.say("把按钮改成蓝色吧");
  if (!own) await b.allow(id);
  await b.ended(id, 1);
  part = (await b.part(id))!.work_id;
  await until(() => at === 1, "the part at work");
  await b.say(WORDS, id);
  await b.ended(id, 2);
  held.resolve();
  await b.ended(id, 3);
  assert.deepEqual(told, [WORDS], "word for word");
  assert.match(refused[0]!, /still running, so nothing of yours goes to it now.*work_id alone/u);
  assert.match(refused[1]!, /What the person said is with it now/u);
  assert.match(refused[2]!, /said nothing new in this turn/u, "each once");
  const view = await b.read(part), [step] = (await b.part(id))!.steps!;
  assert.deepEqual([view.rounds.length, (await b.part(id))!.steps!.length, step!.task_id.includes(".f")], [1, 1, false], "no step and no round of its own");
  const shown = view.rounds[0]!.turns.filter(turn => turn.steer).map(({ text, steer }) => [text, steer!.source]);
  assert.deepEqual(shown, [[WORDS, "host"]], "shown as they wrote it, and not as said by them there");
  assert.equal(JSON.stringify(view.rounds).includes("ASSISTANT_SAYS"), false);
});

test("S-agent-handout only what the person says now is passed on: nothing of a round before, and nothing once the yes for that plugin is taken back", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), told: string[] = [], refused: string[] = [];
  t.after(() => held.resolve());
  let part = "", at = 0;
  const pass = () => PASS(part), last = (said: string) => { refused.push(answered(said)); return "知道了。"; };
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "那是另一件事。", pass, last, pass, last, () => "都好了。"],
    maker: [async () => { at++; await held.promise; return "先看到这里。"; }, said => { told.push(...since(said)); return "好了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 1);
  part = (await b.part(id))!.work_id;
  await until(() => at === 1, "the part at work");
  await b.say("EARLIER 顺便问一下，周报写好了吗", id);
  await b.ended(id, 2);
  await b.say("NOW 按钮别用蓝色", id);
  await b.ended(id, 3);
  await b.takeBack();
  await b.say("LATER 用绿色", id);
  await b.ended(id, 4);
  assert.match(refused[1]!, /did not let this part go to that plugin, or no longer does/u);
  held.resolve();
  await b.ended(id, 5);
  assert.deepEqual(told, ["NOW 按钮别用蓝色"]);
});

for (const own of [false, true]) test(`S-agent-handout what was passed on to a round of a part ${own ? "of its own" : "in another plugin"} that was cut off before it read it goes along once as the part is called back, with what was attached`, { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), asked: string[] = [];
  t.after(() => held.resolve());
  let part = "", at = 0;
  const b = await bench(t, { assistant: [() => own ? OWN : HAND, () => "交出去了。", () => PASS(part), () => "转过去了。", () => MORE(part, "接着做"), () => "让它接着做。", () => MORE(part, "再细一点"), () => "让它再细一点。", () => "都好了。"],
    maker: [async () => { at++; await held.promise; return "没人听见。"; }, ...Array.from({ length: 3 }, () => (said: string) => { asked.push(said); return "好了。"; })] });
  const id = await b.say("把按钮改成蓝色");
  if (!own) await b.allow(id);
  await b.ended(id, 1);
  part = (await b.part(id))!.work_id;
  await until(() => at === 1, "the part at work");
  await b.send("WORDS 按钮别用蓝色", { work_id: id, materials: [{ material_id: "m", kind: "text", title: "色板", text: "PALETTE #0a7d33", explicit: true }] });
  await b.ended(id, 2);
  await b.restart();
  await b.ended(id, 5);
  assert.deepEqual(asked.map(said => [count(said, "WORDS"), count(said, "PALETTE")]), [[1, 1], [1, 1]], "once, whatever the Assistant asks for after that by itself");
  assert.deepEqual((await b.read(part)).queued_inputs ?? [], [], "nothing of it waits there");
  // Nor does it come up again as they say something there themselves.
  await b.say("THEIRS 字大一点", part);
  await until(() => asked.length === 3, "their own round");
  assert.equal(count(asked[2]!, "WORDS"), 1);
});

test("S-agent-handout what a round of a part was stopped before it read is not carried into what the person begins there themselves", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let part = "", at = 0, theirs = "";
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => PASS(part), () => "转过去了。", ...Array.from({ length: 3 }, () => () => "好。")],
    maker: [async () => { at++; await held.promise; return "没人听见。"; }, said => { theirs = said; return "好了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 1);
  part = (await b.part(id))!.work_id;
  await until(() => at === 1, "the part at work");
  await b.say("WORDS 按钮别用蓝色", id);
  await b.ended(id, 2);
  const binding = (await b.service.workSubtasks.conversation(part)).binding!;
  await b.service.control(part, { kind: "stop", request_id: randomUUID(), subtask: binding });
  await until(async () => (await b.read(part)).rounds.at(-1)!.phase === "stopped", "the stop");
  await theyAsk(b, part, "THEIRS 看看标题");
  await until(() => theirs, "their own round");
  assert.deepEqual([count(theirs, "THEIRS") > 0, count(theirs, "WORDS")], [true, 0]);
});

test("S-agent-handout while a part waits for something of its own it takes nothing in, and neither does what the person has going on there meanwhile: it is kept, and goes along as the part is called back", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), mine = Promise.withResolvers<void>(), running = Promise.withResolvers<void>(), refused: string[] = [];
  t.after(() => { held.resolve(); mine.resolve(); });
  let part = "", asked = "";
  const pass = () => PASS(part), last = (said: string) => { refused.push(answered(said)); return "知道了。"; };
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", pass, last, pass, last, () => MORE(part, "按他们说的改"), () => "让它改了。", () => "都好了。"],
    maker: [() => ({ name: "delegate-work", input: { subagent: { instruction: "MIX_THE_PAINT", idempotencyKey: "paint", background: true } } }), ...Array.from({ length: 6 }, () => async (said: string) => {
      if (said.includes("MIX_THE_PAINT") && !said.includes("PAINT_THE_BUTTON")) { await held.promise; return "调好了。"; }
      if (said.includes("按他们说的改")) { asked = said; return "改好了。"; }
      if (said.includes("THEIRS") && !said.includes("标题好了")) { running.resolve(); await mine.promise; return "标题好了。"; }
      return said.includes("调好了") ? "蓝色好了。" : "先等颜料。";
    })] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 1);
  part = (await b.part(id))!.work_id;
  await until(async () => (await b.waits(part)).some(wait => wait.state === "waiting"), "its own wait");
  await b.say("WORDS_A 用绿色", id);
  await b.ended(id, 2);
  await theyAsk(b, part, "THEIRS 标题也改");
  await running.promise;
  await b.say("WORDS_B 圆角大一点", id);
  await b.ended(id, 3);
  for (const one of refused) assert.match(one, KEPT);
  mine.resolve();
  await until(async () => (await there(b, part))[1]!.ended_at, "the end of their round");
  held.resolve();
  await until(() => asked, "the call-back");
  const rounds = (await there(b, part)).map(run => JSON.stringify(run.turns));
  assert.deepEqual(rounds.slice(0, -1).filter(turns => turns.includes("WORDS_")), [], "in none of theirs, and in none of the part's before that");
  assert.deepEqual([count(asked, "WORDS_A 用绿色"), count(asked, "WORDS_B 圆角大一点")], [1, 1]);
  await b.ended(id, 5);
});

test("S-agent-handout a part of its own takes nothing in while the person has a round of theirs going on there", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let part = "", at = 0, refused = "";
  const b = await bench(t, { assistant: [() => OWN, () => "交出去了。", () => "好了。", () => PASS(part), said => { refused = answered(said); return "知道了。"; }], maker: [() => "好了。", async () => { at++; await held.promise; return "字大了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.ended(id, 2);
  part = (await b.part(id))!.work_id;
  await b.say("THEIRS 字大一点", part);
  await until(() => at === 1, "their round");
  await b.say("WORDS 用绿色", id);
  await b.ended(id, 3);
  assert.match(refused, KEPT);
  assert.equal(JSON.stringify((await b.read(part)).rounds).includes("WORDS"), false);
});

for (const when of ["the yes is taken back", "the round ends"] as const) test(`S-agent-handout nothing is passed on when ${when} right before it is sent`, { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(), asked: string[] = [];
  t.after(() => held.resolve());
  let part = "", at = 0, refused = "";
  const back = when === "the yes is taken back";
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => PASS(part), said => { refused = answered(said); return "没转过去。"; }, () => MORE(part, "按他们说的改"), () => "让它改了。", () => "都好了。"],
    maker: [async () => { at++; await held.promise; return "蓝色好了。"; }, said => { asked.push(said); return "绿色好了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 1);
  part = (await b.part(id))!.work_id;
  await until(() => at === 1, "the part at work");
  b.taker.before = async what => {
    if (what !== "tell") return;
    if (back) return b.takeBack();
    held.resolve();
    await until(async () => (await there(b, part))[0]!.ended_at, "the end of the round");
  };
  await b.say("WORDS 用绿色", id);
  await until(() => refused, "the answer");
  if (back) { assert.match(refused, /did not let this part go to that plugin, or no longer does/u); held.resolve(); await b.allow(id); } else assert.match(refused, KEPT);
  await until(() => asked.length === 1, "the call-back");
  assert.deepEqual([count(JSON.stringify((await there(b, part))[0]!.turns), "WORDS"), count(asked[0]!, "WORDS")], [0, back ? 0 : 1], "what only came too late is kept for it");
  await b.ended(id, 4);
});

for (const waits of [false, true]) test(`S-agent-handout what the person said is not taken for given when the call-back that brought it ${waits ? "waited for its turn and then " : ""}could not start`, { timeout: 60_000 }, async t => {
  const asked: string[] = [];
  let part = "", away = false;
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "蓝色好了。", () => MORE(part, "改成他们要的"), () => "让它改了。", ...(waits ? [() => PASS(part), () => "也带上了。", () => "没能开始。"] : []), () => MORE(part, "再试一次"), () => "再试。", () => "都好了。"],
    maker: [() => "蓝色好了。", said => { asked.push(said); return "好了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 2);
  part = (await b.part(id))!.work_id;
  const slots = b.store.dispatchSlots("web-user"), full = waits ? Array.from({ length: 1000 }, (_, at) => `other-${at}`).filter(one => slots.reserve(one)) : [];
  b.taker.before = async what => { if (what === "start" && away) throw new ActionError("actions.model_required", "No model now", { text_key: "common.error.model-required" }); };
  away = true;
  await b.say("WORDS 用绿色", id);
  await b.ended(id, 3);
  if (waits) {
    await b.say("MORE_WORDS 圆角也要", id);
    await b.ended(id, 4);
    for (const one of full) slots.forget(one);
    await b.ended(id, 5);
  }
  away = false;
  await b.say("AGAIN 再试试", id);
  await until(() => asked.length === 1, "the call-back that starts");
  assert.deepEqual(["WORDS 用绿色", "MORE_WORDS", "AGAIN"].map(words => count(asked[0]!, words)), [1, waits ? 1 : 0, 1]);
});

for (const fails of [false, true]) test(`S-agent-handout what the person says while a call-back is just starting is kept beside what that one carries, and ${fails ? "both go" : "it goes"} along with the next when ${fails ? "it cannot start" : "it did"}`, { timeout: 60_000 }, async t => {
  const starting = Promise.withResolvers<void>(), go = Promise.withResolvers<void>(), asked: string[] = [];
  t.after(() => go.resolve());
  let part = "", first = true, answer = "";
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "蓝色好了。", () => MORE(part, "改成他们要的"), () => "在排队。", () => PASS(part), said => { answer = answered(said); return "知道了。"; }, () => MORE(part, "再带上那句"), () => "让它改了。", () => "都好了。"],
    maker: [() => "蓝色好了。", ...Array.from({ length: 2 }, () => (said: string) => { asked.push(said); return "好了。"; })] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 2);
  part = (await b.part(id))!.work_id;
  const slots = b.store.dispatchSlots("web-user"), full = Array.from({ length: 1000 }, (_, at) => `other-${at}`).filter(one => slots.reserve(one));
  b.taker.before = async what => {
    if (what !== "start" || !first) return;
    first = false;
    starting.resolve();
    await go.promise;
    if (fails) throw new ActionError("actions.model_required", "No model now", { text_key: "common.error.model-required" });
  };
  await b.say("WORDS_A 用绿色", id);
  await b.ended(id, 3);
  for (const one of full) slots.forget(one);
  await starting.promise;
  await b.say("WORDS_B 圆角也要", id);
  await until(() => answer, "the answer");
  assert.match(answer, KEPT);
  go.resolve();
  await until(() => asked.length === (fails ? 1 : 2), "the call-back after that");
  assert.deepEqual(asked.map(said => [count(said, "WORDS_A 用绿色"), count(said, "WORDS_B 圆角也要")]), fails ? [[1, 1]] : [[1, 0], [1, 1]]);
});

test("S-agent-handout an attachment that is no longer there keeps nothing back: the words go along without it, and the Assistant is told which", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(), asked: string[] = [];
  t.after(() => held.resolve());
  let part = "", at = 0, answer = "";
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => PASS(part), () => "转过去了。", () => MORE(part, "接着做"), said => { answer = answered(said); return "让它接着做。"; }, () => "都好了。"],
    maker: [async () => { at++; await held.promise; return "没人听见。"; }, said => { asked.push(said); return "好了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 1);
  part = (await b.part(id))!.work_id;
  await until(() => at === 1, "the part at work");
  await b.send("WORDS 按这份资料来", { work_id: id, materials: [{ material_id: "m", kind: "text", title: "色板资料", text: "OBJECT_TEXT", explicit: true, object: { kind: "note", id: "n1" } }] });
  await b.ended(id, 2);
  b.kept_from_ai.on = true;
  await b.restart();
  await until(() => asked.length === 1, "the call-back");
  assert.deepEqual([count(asked[0]!, "WORDS"), count(asked[0]!, "OBJECT_TEXT")], [1, 0]);
  await until(() => answer, "the answer");
  assert.match(answer.replaceAll("\\", ""), /"left_out":\["色板资料"\]/u);
});

for (const ended of [false, true]) test(`S-agent-handout what the person says for a part ${ended ? "that has ended" : "they are at work in themselves"} is kept for it whatever turn goes on with it, and what they attached that could not go is named then`, { timeout: 60_000 }, async t => {
  const mine = Promise.withResolvers<void>(), asked: string[] = [];
  t.after(() => mine.resolve());
  let part = "", at = 0, kept = "", answer = "";
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "蓝色好了。", () => PASS(part), said => { kept = answered(said); return "知道了。"; }, () => MORE(part, "按他们说的改"), said => { answer = answered(said); return "让它改了。"; }, () => "都好了。"],
    maker: [() => "蓝色好了。", ...(ended ? [] : [async () => { at++; await mine.promise; return "标题好了。"; }]), said => { asked.push(said); return "好了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 2);
  part = (await b.part(id))!.work_id;
  if (!ended) { await theyAsk(b, part, "THEIRS 标题也改"); await until(() => at === 1, "their own round"); }
  b.kept_from_ai.on = true;
  await b.send("WORDS 按这份资料来", { work_id: id, materials: [{ material_id: "m", kind: "text", title: "色板资料", text: "OBJECT_TEXT", explicit: true, object: { kind: "note", id: "n1" } }] });
  await b.ended(id, 3);
  assert.match(kept, /is kept for it as they wrote it/u);
  mine.resolve();
  if (!ended) await until(async () => (await there(b, part)).at(-1)!.ended_at, "the end of their round");
  await b.say("继续", id);
  await until(() => asked.length === 1, "the call-back");
  assert.deepEqual([count(asked[0]!, "WORDS"), count(asked[0]!, "OBJECT_TEXT")], [1, 0]);
  await until(() => answer, "the answer");
  assert.match(answer.replaceAll("\\", ""), /"left_out":\["色板资料"\]/u);
});

test("S-agent-handout what the person sends to a part themselves stays theirs when its round ends without reading it: it waits there, attachments included", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let at = 0;
  const b = await bench(t, { assistant: [() => OWN, () => "交出去了。", ...Array.from({ length: 2 }, () => () => "好。")], maker: [async () => { at++; await held.promise; return "没人听见。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.ended(id, 1);
  const part = (await b.part(id))!.work_id, binding = async () => (await b.service.workSubtasks.conversation(part)).binding!;
  await until(() => at === 1, "the part at work");
  await b.send("MINE 我自己说的", { work_id: part, subtask: { binding: await binding(), operation: "send" }, materials: [{ material_id: "m", kind: "text", title: "附件", text: "ATTACHED", explicit: true }] });
  await b.service.control(part, { kind: "stop", request_id: randomUUID(), subtask: await binding() });
  await until(async () => (await b.read(part)).rounds.at(-1)!.phase === "stopped", "the stop");
  assert.deepEqual((await b.read(part)).queued_inputs?.map(({ text, source }) => [text, source]), [["MINE 我自己说的", "person"]]);
});

test("S-agent-handout what is passed on to a part as its turn comes is not lost: it goes along, or is refused", { timeout: 60_000 }, async t => {
  const asked: string[] = [];
  let part = "", free: (() => void) | undefined, answer = "";
  const b = await bench(t, { assistant: [() => HAND, () => "在排队。", () => PASS(part), said => { answer = answered(said); return "带上了。"; }, () => "好了。"], maker: [said => { asked.push(said); return "好了。"; }] });
  const slots = b.store.dispatchSlots("web-user"), full = Array.from({ length: 1000 }, (_, at) => `other-${at}`).filter(one => slots.reserve(one));
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 1);
  part = (await b.part(id))!.work_id;
  // A place comes free after the words went into its record, and before that is saved.
  const { handouts } = b.adapter.collaboration!.boards!, write = handouts.write.bind(handouts);
  t.mock.method(handouts, "write", (...[session, id, change, check]: Parameters<typeof write>) => write(session, id, now => {
    const next = change(now);
    if (next?.pending?.original?.said.some(({ text }) => text.startsWith("WORDS")) && !free) { free = () => { for (const one of full) slots.forget(one); }; free(); }
    return next;
  }, check));
  await b.say("WORDS 用绿色", id);
  await until(() => asked.length === 1, "its start");
  assert.match(answer, /What the person said is with it now/u);
  assert.equal(count(asked[0]!, "WORDS"), 1);
});

for (const restarted of [false, true]) test(`S-agent-handout what the person says while a part waits for its turn goes along as it starts, and one they no longer want never starts${restarted ? ", also after the app was started again" : ""}`, { timeout: 90_000 }, async t => {
  const refused: string[] = [], asked: string[] = [], parts: string[] = [];
  const b = await bench(t, { assistant: [() => HAND, () => ({ ...HAND, input: { ...HAND.input, title: "标题", brief: "PAINT_THE_TITLE" } }), () => "都在排队。",
    () => PASS(parts[0]!), said => { refused.push(answered(said)); return { name: "stop-delegated-work", input: { work_id: parts[1]! } }; }, () => "按钮的话带上了，标题不做了。", () => "好了。"], maker: [said => { asked.push(said); return "好了。"; }, said => { asked.push(said); return "不该有这一轮。"; }] });
  const slots = b.store.dispatchSlots("web-user"), full = Array.from({ length: 1000 }, (_, at) => `other-${at}`).filter(one => slots.reserve(one));
  const id = await b.say("按钮和标题都改成蓝色");
  await b.allow(id);
  await b.ended(id, 1);
  const states = async () => (await b.read(id)).delegated!.map(one => [one.title, one.state]);
  await until(async () => (await states()).every(([, state]) => state === "queued"), "both in line");
  const { delegated } = await b.read(id);
  parts.push(...["按钮", "标题"].map(title => delegated!.find(one => one.title === title)!.work_id));
  await b.say("按钮别用蓝色，标题不改了", id);
  await b.ended(id, 2);
  assert.match(refused[0]!, /What the person said is with it now/u);
  if (restarted) await b.restart();
  for (const one of full) slots.forget(one);
  await until(async () => (await states()).some(([title, state]) => title === "按钮" && state === "completed"), "the first done");
  await b.ended(id, 3);
  assert.equal(asked.length, 1);
  assert.match(asked[0]!.replaceAll("\\", ""), /"person_said":\["按钮和标题都改成蓝色","按钮别用蓝色，标题不改了"\]/u);
  assert.deepEqual(b.taker.started.length, 1);
});

test("S-agent-handout the person has a part changed as often as they ask, and the Assistant by itself only as often as their setting allows", { timeout: 90_000 }, async t => {
  let part = "";
  const more = (text: string): Call => ({ name: "follow-up-delegated-work", input: { work_id: part, text } }), refused: string[] = [];
  const asks = [1, 2, 3].flatMap(n => [() => more(`第 ${n} 次`), () => "让它改了。", () => `第 ${n} 次改好了。`]);
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "蓝色好了。", ...asks,
    // The person says one thing; what the Assistant asks for after that, going by the results alone, is its own.
    () => more("他们要的"), () => "让它改了。", () => more("我自己要的 1"), () => "再改。", () => more("我自己要的 2"), () => "再改。", () => more("我自己要的 3"), said => { refused.push(answered(said)); return "不能再改了。"; }], maker: Array.from({ length: 9 }, () => () => "好了。") });
  assert.equal(b.store.preferences.budgets("web-user").followUps, 2);
  const id = await b.say("按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 2);
  part = (await b.part(id))!.work_id;
  for (const n of [1, 2, 3]) { await b.say(`再改第 ${n} 次`, id); await b.ended(id, 2 + 2 * n); }
  assert.equal(b.taker.started.length, 4, "three times over a limit of two");
  await b.say("最后再改一次", id);
  await b.ended(id, 12);
  assert.match(refused[0]!, /limit of 2 follow-ups/u);
  assert.deepEqual([b.taker.started.length, (await b.part(id))!.steps!.map(step => step.task_id.replace(/^.*?(\.f\d+)?$/u, "$1"))], [7, ["", ".f1", ".f2", ".f3", ".f4", ".f5", ".f6"]]);
});
