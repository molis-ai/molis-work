/**
 * S-agent-handout (docs/system/security-invariants/S-agent-handout.md), for the Assistant: what the person says about a part goes to it as they wrote it,
 * while it is at work too, and nothing the Assistant writes does until the part has ended.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { bench, until, HAND, theyAsk, there, type Call, type Reply } from "./fixtures/assistant-bench.js";

/** The person's words are passed on to a part by its id alone. */
const PASS = (work_id: string): Call => ({ name: "follow-up-delegated-work", input: { work_id } });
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
    () => own ? ({ ...HAND, input: { ...HAND.input, role: undefined } }) : HAND, () => "交出去了。",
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
  assert.match(refused[2]!, /said nothing it was not given already/u, "each once");
  const view = await b.read(part), [step] = (await b.part(id))!.steps!;
  assert.deepEqual([view.rounds.length, (await b.part(id))!.steps!.length, step!.task_id.includes(".f")], [1, 1, false], "no step and no round of its own");
  const shown = view.rounds[0]!.turns.filter(turn => turn.steer).map(({ text, steer }) => [text, steer!.source]);
  assert.deepEqual(shown, [[WORDS, "host"]], "shown as they wrote it, and not as said by them there");
  assert.equal(JSON.stringify(view.rounds).includes("ASSISTANT_SAYS"), false);
});

test("S-agent-handout only what the person says now is passed on: nothing of a round before, and nothing once the yes for that plugin is taken back or while they are at something there themselves", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), theirs = Promise.withResolvers<void>(), told: string[] = [], refused: string[] = [];
  t.after(() => { held.resolve(); theirs.resolve(); });
  let part = "", at = 0;
  const pass = () => PASS(part), last = (said: string) => { refused.push(answered(said)); return "知道了。"; };
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "那是另一件事。", pass, last, pass, last, () => "都好了。", pass, last],
    maker: [async () => { at++; await held.promise; return "先看到这里。"; }, said => { told.push(...since(said)); return "好了。"; }, async () => { at++; await theirs.promise; return "标题好了。"; }] });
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
  // They go on there themselves: that round is theirs, and the Assistant's part is over.
  void theyAsk(b, part, "THEIRS 标题也改").catch(() => {});
  await until(() => at === 2, "their own round");
  await b.say("AGAIN 再大一点", id);
  await b.ended(id, 6);
  assert.match(refused[2]!, /handout_[a-z]+/u);
  theirs.resolve();
  await until(async () => (await there(b, part)).at(-1)!.phase === "completed", "the end of their round");
  assert.equal(JSON.stringify((await there(b, part)).map(run => run.turns)).includes("AGAIN"), false);
});

test("S-agent-handout what was passed on to a round that was cut off before it read it goes along as the part is called back", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let part = "", at = 0, asked = "", again = "";
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => PASS(part), () => "转过去了。", () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "接着做" } }), () => "让它接着做。", () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "再细一点" } }), () => "让它再细一点。", () => "都好了。"],
    maker: [async () => { at++; await held.promise; return "没人听见。"; }, said => { asked = said; return "好了。"; }, said => { again = said; return "好了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 1);
  part = (await b.part(id))!.work_id;
  await until(() => at === 1, "the part at work");
  await b.say("按钮别用蓝色", id);
  await b.ended(id, 2);
  await b.restart();
  await b.ended(id, 5);
  const words = (said: string) => said.replaceAll("\\", "").split('"person_said":["按钮别用蓝色"]').length - 1;
  assert.deepEqual([words(asked), words(again)], [1, 1], "once, whatever the Assistant asks for after that by itself");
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
