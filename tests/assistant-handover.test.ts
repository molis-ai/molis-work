/**
 * What becomes of a part of the Assistant's work once another plugin has it (dispatch/hand-over.ts): it is a sub-task of the work like any
 * other, carried by that plugin. The refusals are tests/security-invariants-agent-handover.test.ts.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantAttachments } from "@molis-ai/molis-work-app-local-host/testing";
import { theirOwn } from "@molis-ai/molis-work-service-agent-host";
import { MAKER, TAKER } from "./fixtures/work-taker.js";
import { bench, until, HAND, PROJECT, theyAsk, there, type Call } from "./fixtures/assistant-bench.js";

test("a part another plugin finishes before the reply that handed it over ends still starts the next round", { timeout: 90_000 }, async t => {
  for (const slow of ["the reply", "the part"] as const) await t.test(`${slow} ends last`, async t => {
    const held = Promise.withResolvers<void>();
    const b = await bench(t, { assistant: [() => HAND, async () => { if (slow === "the reply") await held.promise; return "交出去了。"; }, said => { assert.match(said, /蓝色好了/u); return "都好了。"; }], maker: [async () => { if (slow === "the part") await held.promise; return "蓝色好了。"; }] });
    const id = await b.say("把按钮改成蓝色");
    await b.allow(id);
    const { work_id } = await until(() => b.part(id), "the part");
    if (slow === "the reply") await until(async () => (await b.read(work_id)).work.state === "completed", "the part's end");
    else await b.ended(id, 1);
    held.resolve();
    assert.match(JSON.stringify((await b.ended(id, 2)).rounds.at(-1)!.turns), /都好了/u);
    assert.equal(b.taker.started.length, 1);
  });
});

const KEEPER = "4bf2ba62-9fbf-4992-afb8-a439d8224336";
const FOLLOW = (said: string, text = "再改改"): Call => ({ name: "follow-up-delegated-work", input: { work_id: /work_id\\+": ?\\+"(work-[0-9a-f-]{36})/u.exec(said)![1], text } });
/** What the person stops or takes back, as the page names it. */
const binding = async (b: Awaited<ReturnType<typeof bench>>, id: string) => (await b.service.workSubtasks.conversation(id)).binding!;

test("the step ends with the whole conversation there, not with a turn of it: one that waits for something of its own goes on by itself, and only then does its result come back", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), results: string[] = [];
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", said => { results.push(said); return "都好了。"; }],
    maker: [() => ({ name: "delegate-work", input: { subagent: { instruction: "MIX_THE_PAINT", idempotencyKey: "paint", background: true } } }), ...Array.from({ length: 3 }, () => async (said: string) => {
      if (said.includes("MIX_THE_PAINT") && !said.includes("PAINT_THE_BUTTON")) { await held.promise; return "调好了。"; }
      return said.includes("调好了") ? "蓝色好了。" : "先等颜料。";
    })] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  const { work_id } = await until(() => b.part(id), "the part");
  await until(async () => (await b.read(work_id)).rounds.length === 1 && (await b.waits(work_id)).some(wait => wait.state === "waiting" && wait.background_subtasks), "its own wait");
  await b.ended(id, 1);
  assert.deepEqual([(await b.part(id))!.state, results.length], ["running", 0], "its first turn is over and it is not done");
  held.resolve();
  await b.ended(id, 2);
  assert.match(results[0]!, /蓝色好了/u);
  assert.doesNotMatch(results[0]!, /先等颜料/u, "what it said while it waited is not its result");
  assert.deepEqual([(await b.part(id))!.state, b.taker.started.length], ["completed", 1]);
});

test("a fact of the assignment it asks for is told as a question of the part, and the work's own AI answers it from what the person said, marked as the work's", { timeout: 90_000 }, async t => {
  const answers: string[] = [];
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", said => {
    const [, pending_id] = /pending_id\\+": ?\\+"([\w-]+)/u.exec(said)!, [, work_id] = /work_id\\+": ?\\+"(work-[0-9a-f-]{36})/u.exec(said)!;
    assert.match(said, /哪个页面的按钮/u);
    return { name: "follow-up-delegated-work", input: { work_id, pending_id, facts: ["登录页"] } };
  }, said => { answers.push(said.slice(-400)); return "告诉它了。"; }, said => { assert.match(said, /登录页的好了/u); return "都好了。"; }],
  maker: [() => ({ name: "ask-user", input: { purpose: "information", why: "哪个页面的按钮？" } }), said => { assert.match(said, /登录页/u); return "登录页的好了。"; }] });
  const id = await b.say("把登录页的按钮改成蓝色");
  await b.allow(id);
  const view = await b.ended(id, 3), part = (await b.part(id))!;
  assert.match(JSON.stringify(view.rounds.at(-1)!.turns), /都好了/u);
  assert.doesNotMatch(answers[0]!, /handout_|forbidden/u);
  assert.deepEqual([part.state, b.taker.started.length], ["completed", 1]);
});

test("what it asks the person is on its step here and answered here, also after a restart", { timeout: 90_000 }, async t => {
  for (const restarted of [false, true]) await t.test(restarted ? "after a restart" : "live", async t => {
    const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", said => { assert.match(said, /深蓝好了/u); return "都好了。"; }],
      maker: [() => ({ name: "ask-user", input: { purpose: "person", why: "哪种蓝？" } }), said => { assert.match(said, /深一点的/u); return "深蓝好了。"; }] });
    const id = await b.say("把按钮改成蓝色");
    await b.allow(id);
    const { work_id } = await until(() => b.part(id), "the part"), asked = async () => (await b.read(work_id)).rounds.at(-1)?.awaiting_input[0];
    await until(asked, "the question");
    await b.ended(id, 1);
    if (restarted) await b.restart();
    const question = (await until(asked, "the question again"))!, run_id = (await b.read(work_id)).rounds.at(-1)!.run_id;
    assert.equal((await b.part(id))!.state, "waiting-input");
    assert.deepEqual((await b.read(id)).delegated_questions?.map(one => [one.pending_id, one.delegated_from]), [[question.pending_id, { work_id, run_id }]], "the conversation that handed it out asks it too");
    await b.service.outcomes.answer(work_id, { run_id, pending_id: question.pending_id, ...(question.pending_revision ? { pending_revision: question.pending_revision } : {}), text: "深一点的" }, { project_ref: PROJECT });
    await b.ended(id, 2);
    assert.equal(b.taker.started.length, restarted ? 2 : 1);
  });
});

test("what the person wrote and attached goes along with a part as it is, on the card as in what is sent, and a call-back brings only what they said since", { timeout: 90_000 }, async t => {
  const WORDS = "按钮改成蓝色，\n  「别的」都别动\t！", MORE = "再深一点 ——  一点点";
  // Fenced as JSON inside the JSON of the request.
  const times = (said: string, words: string) => said.split(JSON.stringify(JSON.stringify({ person_said: [words] }).slice(1, -1)).slice(1, -1)).length - 1;
  let part = "";
  const seen: number[][] = [];
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "蓝色好了。", () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "颜色调深。" } }), () => "转过去了。", () => "都好了。"],
    maker: [said => { seen.push([times(said, WORDS), times(said, MORE), said.split("圆角 4px").length - 1]); return "蓝色好了。"; }, said => { seen.push([times(said, WORDS), times(said, MORE), said.split("圆角 4px").length - 1]); return "深蓝好了。"; }] });
  const { work: { work_id: id } } = await b.service.send({ text: WORDS, request_id: randomUUID(), materials: [{ material_id: "spec", kind: "text", title: "规范", text: "圆角 4px", explicit: true }] }, { project_ref: PROJECT });
  const [card] = await until(async () => { const { reviews } = await b.read(id); return reviews.length ? reviews : undefined; }, "the card");
  assert.deepEqual(card!.fields!.filter(({ value }) => value === WORDS || value === "圆角 4px").length, 2, JSON.stringify(card!.fields));
  await b.allow(id);
  await b.ended(id, 2);
  part = (await b.part(id))!.work_id;
  await b.say(MORE, id);
  await b.ended(id, 4);
  assert.deepEqual(seen, [[1, 0, 1], [1, 1, 1]], "each once, in the round it is for");
});

const TEXT = (title: string, text: string, more: object = {}) => ({ material_id: "m", kind: "text", title, text, explicit: true, ...more });
const LOOK: Call = { name: "delegate-work", input: { subagent: { instruction: "LOOK_AROUND", idempotencyKey: "look", background: true } } };

for (const by of ["a time that came", "a page"] as const) test(`a round opened by ${by} hands out nothing of what the person said and attached before it`, { timeout: 60_000 }, async t => {
  const b = await bench(t, { assistant: [() => "改好了。", () => HAND, () => "交出去了。"], maker: [() => "好了。"] });
  const work_id = await b.send("改登录页文案", { materials: [TEXT("工资表", "UNRELATED")] });
  await b.ended(work_id, 1);
  if (by === "a page") await b.service.send({ work_id, text: "把这个按钮调好", written_by: "page", request_id: randomUUID() } as never, { project_ref: PROJECT });
  else await b.service.send({ work_id, text: "每天看一眼按钮", request_id: randomUUID() }, { schedule_label: "每日" } as never, "host");
  assert.deepEqual((await b.card(work_id)).filter(([label]) => /原话|附上/u.test(label!)), []);
});

test("what the person said and attached still goes along when the Assistant first waited for something of its own, and so does what they sent meanwhile", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const b = await bench(t, { assistant: [() => LOOK, () => "先看看。", () => HAND, () => "交出去了。"], maker: [() => "看完了。", () => "好了。"] });
  const id = await b.send("把按钮改一下", { materials: [TEXT("规范", "圆角 4px")] });
  assert.deepEqual((await b.card(id)).filter(([label]) => /原话|附加/u.test(label!)), [["你的原话", "把按钮改一下"], ["你附加的内容 · 规范", "圆角 4px"]]);
  const more = await bench(t, { assistant: [async () => { await held.promise; return { name: "delegate-work", input: { subagent: { instruction: "LOOK_AROUND", idempotencyKey: "look" } } }; }, () => HAND, said => { assert.match(said, /left_out[^\]]*草图/u); return "交出去了。"; }], maker: [() => "看完了。", () => "好了。"] });
  const work_id = await more.send("把按钮改一下");
  await until(async () => (await more.read(work_id)).rounds.length === 1, "the round");
  await more.send("照这个来", { work_id, materials: [TEXT("规范", "圆角 8px"), { material_id: "p", kind: "text", title: "草图", explicit: true }] });
  held.resolve();
  assert.deepEqual((await more.card(work_id)).filter(([label]) => /原话|附加/u.test(label!)), [["你的原话", "把按钮改一下\n\n照这个来"], ["你附加的内容 · 规范", "圆角 8px"]]);
  await more.allow(work_id);
  await until(async () => (await more.part(work_id))?.state === "completed", "its end");
});

for (const when of ["with the first words", "while the round runs"] as const) test(`a file the person sent ${when} goes along with its text, which stays with the file alone`, { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const b = await bench(t, { assistant: [...when === "while the round runs" ? [async () => { await held.promise; return { name: "delegate-work", input: { subagent: { instruction: "LOOK_AROUND", idempotencyKey: "look" } } }; }] : [], () => HAND, said => { assert.doesNotMatch(said, /left_out/u); return "交出去了。"; }], maker: when === "while the round runs" ? [() => "看完了。", said => { assert.match(said, /按钮要圆角/u); return "好了。"; }] : [said => { assert.match(said, /按钮要圆角/u); return "好了。"; }] });
  const { attachment } = await assistantAttachments(b.home).attach({ file_name: "需求.md", data_base64: Buffer.from("按钮要圆角").toString("base64") } as never), materials = [{ material_id: "d", kind: "file", title: "需求.md", explicit: true, file_attachment: attachment.ref }];
  const work_id = await b.send("照这份改按钮", when === "with the first words" ? { materials } : {});
  if (when === "while the round runs") { await until(() => b.store.rounds(work_id).length === 1, "the round"); await b.send("还有这份", { work_id, materials }); held.resolve(); }
  assert.deepEqual((await b.card(work_id)).filter(([label]) => /附加/u.test(label!)), [["你附加的内容 · 需求.md", "按钮要圆角"]]);
  await b.allow(work_id);
  await until(async () => (await b.part(work_id))?.state === "completed", "its end");
  assert.doesNotMatch(JSON.stringify(b.store.rounds(work_id)), /按钮要圆角/u);
});

test("what is handed out before the round itself is recorded is for that round's words, not for those before it", { timeout: 60_000 }, async t => {
  let handed = false, before = false;
  const b = await bench(t, { assistant: [() => "改好了。", () => { handed = true; return HAND; }, () => "交出去了。"], maker: [() => "好了。"] });
  const work_id = await b.send("改登录页文案", { materials: [TEXT("工资表", "UNRELATED")] });
  await b.ended(work_id, 1);
  // The last look before the round is written down is slower than the model.
  const sent = b.send("改按钮", { work_id }, { beforeStart: async () => {
    // Each look waits a little for the model, so that the one after the round began is over only once it has handed the work out.
    for (const end = Date.now() + 400; !handed && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 10));
    if (handed) { await new Promise(resolve => setTimeout(resolve, 100)); before ||= b.store.rounds(work_id).length === 1; }
  } });
  assert.deepEqual((await b.card(work_id)).filter(([label]) => /原话|附上/u.test(label!)), [["你的原话", "改按钮"]]);
  await sent;
  assert.ok(before, "it was handed out before that");
});

test("what was taken back, or lent to an earlier round alone, does not go along, and the Assistant is told; what waits for its turn is looked at once more", { timeout: 90_000 }, async t => {
  const page = TEXT("工资表", "KEPT_FROM_AI", { kind: "object", object: { kind: "page", id: "p1" } });
  for (const [what, material, taken] of [["kept from AI since", page, true], ["never saved", TEXT("草稿", "UNSAVED", { draft: true }), false]] as const) await t.test(what, async t => {
    const b = await bench(t, { assistant: [() => LOOK, () => "先看看。", () => HAND, said => { assert.ok(/left_out/u.test(said)); return "交出去了。"; }], maker: [() => { b.kept_from_ai.on = taken; return "看完了。"; }, said => { assert.doesNotMatch(said, /KEPT_FROM_AI|UNSAVED/u); return "好了。"; }] });
    const id = await b.send("照这份改按钮", { materials: [material] });
    assert.deepEqual((await b.card(id)).filter(([label]) => /附上/u.test(label!)), []);
    await b.allow(id);
    await until(async () => (await b.part(id))?.state === "completed", "its end");
  });
  await t.test("a draft goes with the round it came with", async t => {
    const b = await bench(t, { assistant: [() => HAND, () => "交出去了。"], maker: [() => "好了。"] });
    assert.deepEqual((await b.card(await b.send("照这份改按钮", { materials: [TEXT("草稿", "UNSAVED", { draft: true })] }))).filter(([label]) => /附加/u.test(label!)), [["你附加的内容 · 草稿", "UNSAVED"]]);
  });
  await t.test("while it waits for its turn", async t => {
    const held = Promise.withResolvers<void>(), told: string[] = [];
    let back = "";
    const b = await bench(t, { assistant: [() => ({ ...HAND, input: { ...HAND.input, title: "按钮" } }), () => ({ ...HAND, input: { ...HAND.input, title: "标题" } }), () => "交出去了。", said => { back = said; return "知道了。"; }], maker: [async said => { told.push(said); await held.promise; return "好了。"; }, said => { told.push(said); return "好了。"; }] });
    b.taker.changes = true;
    const id = await b.send("照这份改", { materials: [page] });
    await b.allow(id);
    await until(async () => (await b.read(id)).delegated?.map(one => one.state).join() === "running,queued", "one at work, one in line");
    b.kept_from_ai.on = true;
    held.resolve();
    await b.ended(id, 2);
    assert.equal(told.length, 1, "it never begins");
    assert.match(back.replaceAll("\\", ""), /"title":"标题","state":"not-started"/u, "and the Assistant hears of it");
  });
});

test("a Skill the person named is read for a part the Assistant does itself, too", { timeout: 60_000 }, async t => {
  const ref = { install_id: "pack-1", skill_id: "weekly", source: { kind: "plugin", plugin_id: "c2b0f5d8-1a57-4c39-9a41-6f5f0e9b7d11" }, version: "1" };
  const told = Promise.withResolvers<string>();
  const b = await bench(t, { assistant: [() => ({ name: "delegate-work", input: { title: "标题", brief: "WRITE_TITLE", acceptance: "有标题" } }), () => "交出去了。"], maker: [said => { told.resolve(said); return "写好了。"; }] }, { skill: ref });
  await b.send("用周报的写法写个标题", { materials: [{ material_id: "s", kind: "method", title: "周报", explicit: true, method: { kind: "skill", ref } }] });
  assert.match(await told.promise, /SKILL_BODY/u);
});

test("whom the person named is told by id, with what each already has here and whether it can take work now; naming alone hands nothing out", { timeout: 90_000 }, async t => {
  const named: unknown[] = [], read = (said: string) => {
    // Quoted several times over in the request; nothing in it holds a backslash of its own.
    const found = [...said.replaceAll("\\", "").matchAll(/"source":"named","named":(\[.*?\])\}"/gu)].at(-1);
    named.push(found && JSON.parse(found[1]!));
  };
  const b = await bench(t, { assistant: [said => { read(said); return HAND; }, () => "交出去了。", () => "蓝色好了。", said => { read(said); return "它现在接不了，你看要不要我来做。"; }], maker: [() => "蓝色好了。"] });
  const send = async (text: string, hand_to: unknown, work_id?: string) => (await b.service.send({ text, hand_to: hand_to as never, request_id: randomUUID(), ...(work_id ? { work_id } : {}) }, { project_ref: PROJECT })).work.work_id;
  const whom = [{ id: `plugin:${TAKER}`, title: "Workshop" }];
  // Which of its ways is meant their words say: each is listed, with whether it changes files.
  b.taker.changes = b.taker.looks = true;
  for (const wrong of [[{ id: whom[0]!.id }], [...whom, ...whom], "Maker"]) await assert.rejects(send("按钮改成蓝色", wrong), { code: "assistant.invalid" });
  const id = await send("@Workshop 按钮改成蓝色", whom);
  await b.allow(id);
  await b.ended(id, 2);
  b.taker.on = false;
  await send("@Workshop 再深一点", whom, id);
  const view = await b.ended(id, 3), part = (await b.part(id))!;
  assert.deepEqual(named, [[{ title: "Workshop", roles: [{ id: MAKER, title: "Maker", changes_files: true }, { id: MAKER.replace("maker", "looker"), title: "Looker", read_only: true }], parts: [] }], [{ title: "Workshop", roles: [], problem: "还没有模型", parts: [{ work_id: part.work_id, title: part.title, role: MAKER, state: "completed" }] }]]);
  assert.deepEqual(b.store.rounds(id).map(round => round.hand_to), [whom, undefined, whom]);
  assert.equal(b.taker.started.length, 1);
  assert.deepEqual(view.not_handed, whom, "nothing went to the one they named, and that is said");
});

const LOOKER = MAKER.replace("maker", "looker"), LOOK_AT = (role?: string): Call => ({ ...HAND, input: { ...HAND.input, title: "看按钮", brief: "LOOK_AT_THE_BUTTON", role } });
/** Whether the last call was refused as one of a round that changes nothing. */
const kept = (said: string) => /changes nothing, so a part goes only to a role marked `read_only`/u.test(said.slice(said.lastIndexOf('[{"content":'))) ? "refused" : "went";
const setTo = (b: Awaited<ReturnType<typeof bench>>, part: string, mode: "make" | "look") => { const { executor } = b.store.get("web-user", part); assert.ok(executor.kind === "plugin"); b.taker.modes.set(executor.session_id!, mode); };

test("a round whose role changes nothing hands on only to a role another plugin declares to read only, and tells a part more only while it works as one there", { timeout: 90_000 }, async t => {
  const role = { looks: false }, refused: string[] = [], parts: string[] = [], held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const more = (work_id: string, text: string): Call => ({ name: "follow-up-delegated-work", input: { work_id, text } }), last = (said: string) => { refused.push(kept(said)); };
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。",
    () => LOOK_AT(MAKER), said => { last(said); return LOOK_AT("personal:editor"); }, said => { last(said); return more(parts[0]!, "再深一点"); }, said => { last(said); return { name: "follow-up-delegated-work", input: { work_id: parts[0]!, pending_id: "asked", facts: ["蓝色"] } }; },
    said => { last(said); return { name: "stop-delegated-work", input: { work_id: parts[0]! } }; }, said => { last(said); return LOOK_AT(LOOKER); }, said => { last(said); return "让它看看。"; }, () => "看过了。",
    () => more(parts[1]!, "再看看别处"), said => { last(said); return "再看看。"; }, () => "都看过了。",
    () => more(parts[1]!, "顺手改了"), said => { last(said); return "这要你换个角色。"; }],
    maker: Array.from({ length: 3 }, () => async (said: string) => { if (said.includes("LOOK_AT_THE_BUTTON")) return "按钮是蓝的。"; await held.promise; return "蓝色好了。"; }) }, { role });
  b.taker.looks = true;
  const id = await b.say("按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 1);
  const part = async (title: string) => (await b.read(id)).delegated!.find(one => one.title === title)!;
  parts.push((await part("按钮")).work_id);
  await until(() => b.taker.started.length === 1, "the first at work");
  role.looks = true;
  await b.send("看看按钮什么颜色", { work_id: id });
  await b.ended(id, 3);
  parts.push((await part("看按钮")).work_id);
  assert.deepEqual([refused.splice(0), b.taker.opened.map(({ place }) => place.role_id), b.taker.started.length, (await part("按钮")).state], [["refused", "refused", "refused", "refused", "refused", "went"], ["maker", "looker"], 2, "running"]);
  await b.send("别处呢", { work_id: id });
  await b.ended(id, 5);
  assert.deepEqual([refused.splice(0), b.taker.started.length], [["went"], 3]);
  // The person had it make things there since.
  setTo(b, parts[1]!, "make");
  await b.send("顺手改掉", { work_id: id });
  await b.ended(id, 6);
  assert.deepEqual([refused, b.taker.started.length], [["refused"], 3]);
});

for (const [again, able] of [[false, true], [true, true], [false, false]]) test(`what a round that changes nothing handed out and that waits for its turn${again ? ", called back," : ""} does not start once ${able ? "the person has it change things there" : "its plugin can take no work, and that is the reason given"}`, { timeout: 60_000 }, async t => {
  let part = "";
  const told: string[] = [], b = await bench(t, { assistant: [() => LOOK_AT(LOOKER), () => "让它看看。", ...(again ? [() => "看过了。", () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "再看看" } }), () => "再看看。"] : []), said => { told.push(said); return "没开始。"; }],
    maker: [() => "按钮是蓝的。", () => "别处也是。"] }, { role: { looks: true } });
  b.taker.looks = true;
  const { notices } = b.store, raise = notices.raise.bind(notices), stuck: string[] = [];
  t.mock.method(notices, "raise", (...args: Parameters<typeof raise>) => { if (args[0] === "stuck") stuck.push(JSON.stringify(args[2])); return raise(...args); });
  const slots = b.store.dispatchSlots("web-user"), full: string[] = [], fill = () => { full.push(...Array.from({ length: 1000 }, (_, at) => `other-${at}`).filter(one => slots.reserve(one))); };
  if (!again) fill();
  const id = await b.say("看看按钮");
  await b.allow(id);
  if (again) {
    await b.ended(id, 2);
    part = (await b.part(id))!.work_id;
    fill();
    await b.send("再看看别处", { work_id: id });
  }
  const waiting = await until(async () => { const one = await b.part(id); return one?.state === "queued" ? one : undefined; }, "its place in line");
  await b.ended(id, again ? 3 : 1);
  if (able) setTo(b, waiting.work_id, "make"); else { const { list } = b.takers; t.mock.method(b.takers, "list", async (...given: Parameters<typeof list>) => (await list(...given)).map(one => ({ ...one, roles: [] }))); }
  for (const one of full) slots.forget(one);
  await b.ended(id, again ? 4 : 2);
  assert.equal(b.taker.started.length, again ? 1 : 0);
  assert.match(told[0]!, /not-started/u, "whoever handed it out is told");
  assert.match(stuck.join(), able ? /handout-looks/u : /handout-role.*Workshop/u, "and so is the person, with why");
});

test("what is to be handed over later is asked about apart: a no to it is none to handing over now, several folders are still asked about then, and nobody unknown is set down", { timeout: 90_000 }, async t => {
  const then: string[][] = [], refused: string[] = [];
  let id = "";
  const ahead = async (wanted: string[]) => then.push(await (await b.service.delegations.letAhead(id, { title: "每周改一次", brief: "再改一次" }, wanted))());
  const b = await bench(t, { assistant: [async () => { await ahead([MAKER]); return HAND; }, () => "交出去了。", () => "收到。",
    async () => { await ahead([MAKER, "personal:editor"]); b.taker.folders.push({ workspace_id: "docs", name: "docs" } as never); await ahead([MAKER]); await b.service.delegations.letAhead(id, { title: "x", brief: "x" }, ["plugin:nobody/one"]).catch((error: { code: string }) => refused.push(error.code)); return "设好了。"; }], maker: [() => "改好了。"] });
  id = await b.say("以后每周改一次，现在先改一次");
  const answer = async (decision: "approve" | "reject", more: object = {}) => { const card = await b.card(id), [review] = (await b.read(id)).reviews; await b.service.outcomes.decide(id, { review_id: review!.review_id, version: review!.version, decision, ...more } as never); return [review!, card] as const; };
  const [first] = await answer("reject");
  await until(async () => { const [review] = (await b.read(id)).reviews; return review && review.review_id !== first.review_id ? true : undefined; }, "asked again, for now");
  await answer("approve", { remember: "permanent" });
  await b.ended(id, 2);
  await b.say("设每周的", id);
  await b.ended(id, 3);
  assert.deepEqual([then, refused, (await b.read(id)).delegated?.length], [[["Workshop"], [], ["Workshop"]], ["agent.handout_unknown"], 1]);
});

test("naming somebody who is given the work, then or once called back, leaves nothing to say", { timeout: 90_000 }, async t => {
  let part = "";
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "蓝色好了。", () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "颜色调深。" } }), () => "转过去了。", () => "都好了。"], maker: [() => "蓝色好了。", () => "深蓝好了。"] });
  const hand_to = [{ id: `plugin:${TAKER}`, title: "Workshop" }], send = async (text: string, work_id?: string) => (await b.service.send({ text, hand_to, request_id: randomUUID(), ...(work_id ? { work_id } : {}) }, { project_ref: PROJECT })).work.work_id;
  const id = await send("@Workshop 按钮改成蓝色");
  await b.allow(id);
  assert.equal((await b.ended(id, 2)).not_handed, undefined);
  part = (await b.part(id))!.work_id;
  await send("@Workshop 再深一点", id);
  assert.equal((await b.ended(id, 4)).not_handed, undefined);
});

test("who can be named is each plugin that takes work once, whatever its ways, and each role; one that can take none now says why", { timeout: 60_000 }, async t => {
  const b = await bench(t, { assistant: [], maker: [] }), names = () => b.service.nameable(undefined, PROJECT as never), workshop = { id: `plugin:${TAKER}`, title: "Workshop", plugin: true }, own = { id: "personal:editor", title: "编辑" };
  b.taker.looks = true;
  assert.deepEqual(await names(), [workshop, own]);
  b.taker.on = false;
  assert.deepEqual(await names(), [{ ...workshop, problem: "还没有模型" }, own]);
});

for (const restarted of [false, true]) test(`two parts that change the same folder in another plugin are done one after the other: the later one waits while the first waits for the person and goes on${restarted ? ", also when the app was started again meanwhile" : ""}`, { timeout: 90_000 }, async t => {
  const seen: string[] = [], held = Promise.withResolvers<void>();
  const maker = async (said: string): Promise<string | Call> => {
    if (said.includes("SECOND")) { seen.push("second"); return "标题好了。"; }
    if (said.includes("天蓝")) { seen.push("first goes on"); await held.promise; seen.push("first ends"); return "按钮好了。"; }
    seen.push("first asks");
    return { name: "ask-user", input: { purpose: "person", why: "哪种蓝？" } };
  };
  const b = await bench(t, { assistant: [() => ({ ...HAND, input: { ...HAND.input, title: "按钮", brief: "FIRST" } }), () => ({ ...HAND, input: { ...HAND.input, title: "标题", brief: "SECOND" } })], maker: Array.from({ length: 6 }, () => maker) });
  b.taker.changes = true;
  const id = await b.say("按钮和标题都改");
  await b.allow(id);
  const states = async () => (await b.read(id)).delegated?.map(part => part.state).join();
  await until(async () => await states() === "waiting-input,queued", "the first one's question");
  await b.ended(id, 1);
  if (restarted) await b.restart();
  const [first, second] = (await b.read(id)).delegated!.map(part => part.work_id) as [string, string], inLine = async (part: string) => (await b.service.workSubtasks.conversation(part)).in_line;
  assert.deepEqual([await inLine(first), await inLine(second)], [undefined, { person_said: ["按钮和标题都改"], brief: "SECOND", behind: { title: "按钮" } }], "opened, it says what it will begin with and what it waits for");
  const asked = await until(async () => { const last = (await b.read(first)).rounds.at(-1); return last?.awaiting_input[0] && { run_id: last.run_id, ...last.awaiting_input[0] }; }, "its question");
  await b.service.outcomes.answer(first, { run_id: asked.run_id, pending_id: asked.pending_id, ...(asked.pending_revision ? { pending_revision: asked.pending_revision } : {}), text: "天蓝" } as never, { project_ref: PROJECT });
  await until(() => seen.includes("first goes on"), "the first going on");
  assert.ok(!seen.includes("second"));
  held.resolve();
  await until(async () => await states() === "completed,completed", "both ends");
  assert.deepEqual(seen, ["first asks", "first goes on", "first ends", "second"]);
  assert.equal(await inLine(second), undefined);
});

test("a part keeps the folder it changes while it waits for something of its own between two rounds, and gives it up when the person stops it", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), seen: string[] = [];
  t.after(() => held.resolve());
  const maker = async (said: string): Promise<string | Call> => {
    if (said.includes("SECOND")) { seen.push("second"); return "标题好了。"; }
    if (said.includes("MIX_THE_PAINT") && !said.includes("FIRST")) { await held.promise; return "调好了。"; }
    if (!said.includes("MIX_THE_PAINT")) return { name: "delegate-work", input: { subagent: { instruction: "MIX_THE_PAINT", idempotencyKey: "paint", background: true } } };
    seen.push("first waits");
    return "先等颜料。";
  };
  const b = await bench(t, { assistant: [() => ({ ...HAND, input: { ...HAND.input, title: "按钮", brief: "FIRST" } }), () => ({ ...HAND, input: { ...HAND.input, title: "标题", brief: "SECOND" } })], maker: Array.from({ length: 8 }, () => maker) });
  b.taker.changes = true;
  const id = await b.say("按钮和标题都改");
  await b.allow(id);
  await until(() => seen.includes("first waits"), "the first one's wait");
  await b.ended(id, 1).catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual([seen, (await b.read(id)).delegated!.map(part => part.state)[1]], [["first waits"], "queued"]);
  const { work_id } = (await b.read(id)).delegated![0]!;
  await b.service.control(work_id, { kind: "stop", request_id: randomUUID(), subtask: await binding(b, work_id) });
  await until(() => seen.includes("second"), "the second beginning");
});

test("two parts that wait for the person at once are both asked in the conversation that handed them out, and an answer reaches only the one that asked", { timeout: 90_000 }, async t => {
  const ask = (said: string): Call => ({ name: "ask-user", input: { purpose: "person", why: said.includes("PAINT_THE_TITLE") ? "哪种红？" : "哪种蓝？" } });
  const held = Promise.withResolvers<void>(), done = (said: string) => said.includes("PAINT_THE_TITLE") ? "标题好了。" : "按钮好了。";
  const b = await bench(t, { assistant: [() => HAND, () => ({ ...HAND, input: { ...HAND.input, title: "标题", brief: "PAINT_THE_TITLE 红色。" } }), () => "都交出去了。"], maker: [ask, ask, async said => { await held.promise; return done(said); }] });
  const id = await b.say("按钮改成蓝色，标题改成红色");
  await b.allow(id);
  const asked = async () => (await b.read(id)).delegated_questions ?? [];
  const both = await until(async () => { const found = await asked(); return found.length === 2 ? found : undefined; }, "both questions");
  const title = both.find(one => one.prompt.includes("红"))!, button = both.find(one => one !== title)!;
  assert.notEqual(title.delegated_from.work_id, button.delegated_from.work_id);
  const { work_id, run_id } = title.delegated_from;
  // Answered on that plugin's own page: nobody here took the answer, and the conversation above hears of it while the part goes on.
  const { ref } = (await there(b, work_id)).at(-1)!, heard = new Promise<void>(resolve => b.store.onChange(changed => { if (changed === work_id) resolve(); }));
  assert.equal(ref.run_id, run_id);
  await b.adapter.control(ref, { kind: "answer", pending_id: title.pending_id, ...(title.pending_revision ? { pending_revision: title.pending_revision } : {}), text: "正红" });
  await heard;
  assert.deepEqual((await asked()).map(one => one.pending_id), [button.pending_id], "the other still waits");
  held.resolve();
  await until(async () => (await b.read(work_id)).work.state === "completed", "the title's end");
  // One that is over and cannot be read any more keeps nothing of the other from the person.
  const status = b.adapter.readSessionStatus!.bind(b.adapter);
  b.adapter.readSessionStatus = async session => { if (session.session_id === ref.session_id) throw new Error("no longer readable"); return status(session); };
  assert.deepEqual((await asked()).map(one => one.pending_id), [button.pending_id]);
});

test("a part the person stops stays stopped: the work is told and cannot send it on, and the person can, in an exchange of their own that says nothing of the assignment", { timeout: 90_000 }, async t => {
  const running = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const told: string[] = [];
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", said => { assert.match(said, /按钮[^}]*stopped/u); return FOLLOW(said); }, said => { assert.match(said, /handout_/u); return "你停下了，我不动它。"; }, said => { told.push(said); return "知道了。"; }],
    maker: [async () => { running.resolve(); await held.promise; return "太晚了。"; }, said => { assert.match(said, /换成绿的/u); return "绿色好了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  const { work_id } = await until(() => b.part(id), "the part");
  await running.promise;
  await b.ended(id, 1);
  await b.service.control(work_id, { kind: "stop", request_id: randomUUID(), subtask: await binding(b, work_id) });
  await until(async () => (await b.part(id))!.state === "stopped", "its end");
  // It brought nothing back, so the work does not go on by itself: the person's next word there is told what became of it.
  await b.say("怎么样了？", id);
  await b.ended(id, 2);
  assert.equal(b.taker.started.length, 1);
  await b.say("换成绿的", work_id);
  await until(async () => (await b.read(work_id)).rounds.length === 2 && (await b.part(id))!.state === "completed", "what the person asked of it");
  await b.say("好了吗？", id);
  await b.ended(id, 3);
  assert.match(told[0]!, /asked_by\\+": ?\\+"person/u);
  assert.equal((await b.read(work_id)).rounds[1]!.written_by, undefined, "their words are theirs there too");
});

for (const kind of ["stop", "cancel"] as const) test(`a round of a part that ${kind === "stop" ? "the person stopped on that plugin's page stays stopped" : "was cut off there is no stop of the person's"}`, { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), running = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。"], maker: [async () => { running.resolve(); await held.promise; return "太晚了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await running.promise;
  const { work_id } = (await b.part(id))!, hold = () => b.store.get("web-user", work_id).continuation_hold;
  await b.adapter.control((await there(b, work_id))[0]!.ref, { kind });
  await until(async () => (await there(b, work_id))[0]!.ended_at, "its end");
  if (kind === "stop") await until(() => hold() === "stopped", "that it stays stopped");
  else { await new Promise(resolve => setTimeout(resolve, 300)); assert.equal(hold(), undefined); }
});

test("what the person said they want to look at themselves is said on the card and to whoever does it in the other plugin", { timeout: 90_000 }, async t => {
  const requirements = [{ statement: "是蓝色的", expected: "#0000ff" }, { statement: "看着舒服", requires_person: true }];
  const b = await bench(t, { assistant: [() => ({ ...HAND, input: { ...HAND.input, requirements } }), () => "交出去了。"], maker: [() => "蓝色好了。"] }), id = await b.say("把按钮改成蓝色");
  const [card] = await until(async () => { const { reviews } = await b.read(id); return reviews.length ? reviews : undefined; }, "the card");
  assert.deepEqual(card!.fields.filter(({ label }) => ["完成条件", "需你确认的项目"].includes(label)).map(({ value }) => value), ["按钮是蓝色的\n- 是蓝色的 (#0000ff)\n- 看着舒服", "- 看着舒服"]);
  await b.allow(id);
  const { given: { done_when } } = (await until(() => b.taker.opened[0], "the part there")) as { given: { done_when: string } };
  assert.deepEqual(done_when.split("\n").map(line => line.includes("themselves")), [false, false, true]);
});

test("the person hears that it is done once nothing it handed out is still to come back, not after each reply before that", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "都好了。"], maker: [async () => { await held.promise; return "蓝色好了。"; }] });
  const told: string[] = [], { notices } = b.store, raise = notices.raise.bind(notices);
  t.mock.method(notices, "raise", (...args: Parameters<typeof raise>) => { if (args[0] === "done") told.push(args[3]); return raise(...args); });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 1);
  held.resolve();
  const { rounds } = await b.ended(id, 2);
  await until(() => told.length, "that it is done");
  assert.deepEqual(told, [`${id}:${rounds[1]!.run_id}:completed`]);
});

test("a part the person takes back is not called back", { timeout: 90_000 }, async t => {
  let refused = "";
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "收到。", said => FOLLOW(said), said => { refused = /handout_\w+/u.exec(said.slice(-600))?.[0] ?? ""; return "那我自己来。"; }], maker: [() => "蓝色好了。"] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 2);
  const { work_id } = (await b.part(id))!;
  await b.service.takeBack(work_id, { subtask: await binding(b, work_id), request_id: randomUUID() });
  await b.say("再改改", id);
  await b.ended(id, 3);
  assert.deepEqual([refused.startsWith("handout_"), b.taker.started.length], [true, 1]);
});

test("stopping only the reply loses nothing that was handed over: it comes back and the work goes on with it", { timeout: 90_000 }, async t => {
  const replying = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => { reply.resolve(); held.resolve(); });
  const b = await bench(t, { assistant: [() => HAND, async () => { replying.resolve(); await reply.promise; return "太晚了。"; }, said => { assert.match(said, /蓝色好了/u); return "都好了。"; }], maker: [async () => { await held.promise; return "蓝色好了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await replying.promise;
  const { run_id } = (await b.read(id)).rounds[0]!;
  await b.service.control(id, { kind: "stop", reply_run_id: run_id });
  await until(async () => (await b.read(id)).rounds[0]!.phase === "stopped", "the stopped reply");
  assert.equal((await b.part(id))!.state, "running");
  held.resolve();
  await b.ended(id, 2);
});

for (const whole of [false, true]) test(`a part that waits for something of its own there waits no more once the person stops ${whole ? "the whole work" : "it"}, and nothing of it goes on`, { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", said => { assert.match(said, /按钮[^}]*stopped/u); return "知道了。"; }],
    maker: [() => ({ name: "delegate-work", input: { subagent: { instruction: "MIX_THE_PAINT", idempotencyKey: "paint", background: true } } }), ...Array.from({ length: 3 }, () => async (said: string) => { if (!said.includes("PAINT_THE_BUTTON")) await held.promise; return "先等颜料。"; })] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  const { work_id } = await until(() => b.part(id), "the part");
  await until(async () => (await b.waits(work_id)).some(wait => wait.state === "waiting"), "its own wait");
  await b.ended(id, 1);
  // As the page sends it: for a part, with the round it shows.
  await b.service.control(whole ? id : work_id, { kind: "stop", ...(whole ? {} : { request_id: randomUUID(), subtask: await binding(b, work_id) }) });
  await until(async () => (await b.part(id))!.state === "stopped", "its end");
  held.resolve();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual([(await b.read(work_id)).rounds.length, (await b.waits(work_id)).filter(wait => wait.state === "waiting"), (await b.read(id)).rounds.length], [1, [], 1]);
  if (whole) return;
  await b.say("怎么样了？", id);
  await b.ended(id, 2);
});

test("a plugin that was turned off holds nothing up once what the Assistant's AI handed over is over there: the conversation is stopped, put away and closed with its project", { timeout: 90_000 }, async t => {
  const replying = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>();
  t.after(() => reply.resolve());
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "收到。", async () => { replying.resolve(); await reply.promise; return "太晚了。"; }], maker: [() => "蓝色好了。"] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 2);
  b.taker.on = false;
  void b.say("再写一段长的", id).catch(() => {});
  await replying.promise;
  await b.service.control(id, { kind: "stop" });
  await until(async () => (await b.read(id)).rounds.at(-1)!.phase === "stopped", "the stopped reply");
  assert.equal((await b.part(id))!.state, "completed", "what was done there stands");
  await b.service.archive(id, true);
  await b.service.closeForProjectDeletion(id);
});

test("a part still going on when its plugin cannot be reached any more does not keep its project from being deleted", { timeout: 90_000 }, async t => {
  const running = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。"], maker: [async () => { running.resolve(); await held.promise; return "太晚了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await running.promise;
  await b.ended(id, 1);
  b.taker.on = false;
  await assert.rejects(b.service.control(id, { kind: "stop" }), { code: "assistant.executor_unavailable" }, "the person is told what still runs cannot be stopped");
  await b.service.closeForProjectDeletion(id);
});

test("a part a plugin has that the person lets begin nothing any more is stopped all the same", { timeout: 90_000 }, async t => {
  const running = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。"], maker: [async () => { running.resolve(); await held.promise; return "太晚了。"; }] });
  const above = await b.say("把按钮改成蓝色");
  await b.allow(above);
  await running.promise;
  await b.ended(above, 1);
  const { work_id: id } = (await b.part(above))!;
  b.taker.begins = false;
  await b.service.control(id, { kind: "stop", request_id: randomUUID(), subtask: await binding(b, id) });
  await until(async () => (await b.read(id)).rounds.at(-1)!.phase === "stopped", "the round to be stopped");
  await assert.rejects(b.service.send({ text: "再来", work_id: id, request_id: randomUUID() }, { project_ref: PROJECT }), { code: "assistant.executor_unavailable" }, "and no other is begun");
});

test("what the person has going on in a conversation that was taken is theirs: the work's AI is told it runs, and nothing of it is steered into their round", { timeout: 90_000 }, async t => {
  const mine = Promise.withResolvers<void>(), running = Promise.withResolvers<void>();
  t.after(() => mine.resolve());
  let answer = "";
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "收到。", said => FOLLOW(said, "ASSISTANT_SAYS 再深一点"), said => { answer = said.slice(-900); return "等它。"; }],
    maker: [() => "蓝色好了。", async () => { running.resolve(); await mine.promise; return "标题好了。"; }] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 2);
  const { work_id } = (await b.part(id))!;
  const text = "PERSON_SAYS 标题也改", input_id = randomUUID();
  void b.service.send({ text, request_id: input_id, work_id }, { project_ref: PROJECT, original_input: { input_id, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } }).catch(() => {});
  await running.promise;
  await b.say("再改改", id);
  await b.ended(id, 3);
  assert.match(answer, /handout_[a-z]+[^}]*(still|running)/iu);
  mine.resolve();
  await until(async () => (await b.read(work_id)).rounds.at(-1)!.phase === "completed", "the person's round");
  const { rounds } = await b.read(work_id);
  assert.deepEqual([rounds.length, JSON.stringify(rounds).includes("ASSISTANT_SAYS")], [2, false]);
  // What it asks is the work's to tell; how it ended is that plugin's, for an exchange the person began.
  assert.deepEqual(b.taker.tells, [["asks", "end"], ["asks"]]);
});

test("a part held there for the person, which goes on only by their word, waits no more once they stop it here", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。"], maker: [() => ({ name: "delegate-work", input: { subagent: { instruction: "MIX_THE_PAINT", idempotencyKey: "paint", background: true } } }), ...Array.from({ length: 3 }, () => async (said: string) => { if (!said.includes("PAINT_THE_BUTTON")) await held.promise; return "先等颜料。"; })] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  const { work_id } = await until(() => b.part(id), "the part");
  await until(async () => (await b.waits(work_id)).some(wait => wait.state === "waiting"), "its own wait");
  await b.ended(id, 1);
  b.taker.refuses = "agent.auto_round_cap"; held.resolve();
  await until(async () => (await b.part(id))!.state === "waiting-input", "what is held");
  await b.service.control(work_id, { kind: "stop", request_id: randomUUID(), subtask: await binding(b, work_id) });
  await until(async () => (await b.part(id))!.state === "stopped", "its end");
  assert.deepEqual([await b.waits(work_id), (await b.read(work_id)).rounds.length], [[], 1]);
});

test("a part that is over is taken back also while its plugin is off", { timeout: 90_000 }, async t => {
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "收到。"], maker: [() => "蓝色好了。"] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 2);
  const { work_id } = (await b.part(id))!, subtask = await binding(b, work_id);
  b.taker.on = false;
  await b.service.takeBack(work_id, { subtask, request_id: randomUUID() });
  assert.ok(b.store.get("web-user", work_id).delegated_by!.taken_back_at);
});

/** The person's own words in the part's conversation, sent on that plugin's page; and the rounds there. */

for (const how of ["the whole work is stopped", "the part is taken back", "the work goes on"] as const) test(`what the person has going on in the part's conversation on that plugin's page is theirs while ${how}: the part stands as it ended, and their round runs on`, { timeout: 90_000 }, async t => {
  const mine = Promise.withResolvers<void>(), running = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>(), replying = Promise.withResolvers<void>();
  t.after(() => { mine.resolve(); reply.resolve(); });
  let refused: string | undefined;
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "收到。", ...how === "the whole work is stopped" ? [async () => { replying.resolve(); await reply.promise; return "太晚了。"; }]
    : [(said: string) => FOLLOW(said), (said: string) => { refused = /handout_\w+/u.exec(said.slice(-700))?.[0] ?? ""; return "好。"; }]], maker: [() => "蓝色好了。", async () => { running.resolve(); await mine.promise; return "标题好了。"; }, () => "又改了。"] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 2);
  const { work_id } = (await b.part(id))!, subtask = await binding(b, work_id);
  await theyAsk(b, work_id, "标题也改");
  await running.promise;
  assert.equal((await b.part(id))!.state, "completed");
  if (how === "the whole work is stopped") {
    void b.say("再写一段长的", id).catch(() => {});
    await replying.promise;
    await b.service.control(id, { kind: "stop" });
    await until(async () => (await b.read(id)).rounds.at(-1)!.phase === "stopped", "the stopped reply");
  } else if (how === "the part is taken back") {
    // The page shows the part with the round it has now.
    await b.service.takeBack(work_id, { subtask: { ...subtask, ...(await binding(b, work_id)) }, request_id: randomUUID() });
  } else {
    // Their own stop there is no stop of the part: the work may call it back.
    await b.adapter.control((await there(b, work_id))[1]!.ref, { kind: "stop" });
    await until(async () => (await there(b, work_id))[1]!.phase === "stopped", "their stop");
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual([(await b.part(id))!.state, b.store.get("web-user", work_id).continuation_hold], ["completed", undefined]);
    await b.say("再改改", id);
    await until(async () => (await there(b, work_id))[2]?.phase === "completed", "the part, called back");
    assert.equal(refused, "");
    return;
  }
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await there(b, work_id))[1]!.phase, "running");
});

for (const how of ["the part is stopped", "the whole work is stopped", "nothing is stopped"] as const) test(`what the person begins there while the part waits for a helper is theirs as well, and leaves the part's step to the part: ${how}`, { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), mine = Promise.withResolvers<void>(), running = Promise.withResolvers<void>(), results: string[] = [];
  t.after(() => { held.resolve(); mine.resolve(); });
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", said => { results.push(said); return "收到。"; }],
    maker: [() => ({ name: "delegate-work", input: { subagent: { instruction: "MIX_THE_PAINT", idempotencyKey: "paint", background: true } } }), ...Array.from({ length: 4 }, () => async (said: string) => {
      if (said.includes("MIX_THE_PAINT") && !said.includes("PAINT_THE_BUTTON")) { await held.promise; return "调好了。"; }
      if (said.includes("调好了")) return "蓝色好了。";
      if (said.includes("标题也改")) { running.resolve(); await mine.promise; return "标题好了。"; }
      return "先等颜料。";
    })] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  const { work_id } = await until(() => b.part(id), "the part"), subtask = await until(async () => (await b.waits(work_id)).some(wait => wait.state === "waiting") && await binding(b, work_id), "its own wait");
  await b.ended(id, 1);
  await theyAsk(b, work_id, "标题也改");
  await running.promise;
  if (how !== "nothing is stopped") {
    await b.service.control(how === "the part is stopped" ? work_id : id, { kind: "stop", ...(how === "the part is stopped" ? { request_id: randomUUID(), subtask: { ...subtask, ...(await binding(b, work_id)) } } : {}) });
    await until(async () => (await b.part(id))!.state === "stopped", "the part's end");
    assert.deepEqual((await b.waits(work_id)).filter(wait => wait.state === "waiting"), [], "nothing of the part goes on");
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal((await there(b, work_id))[1]!.phase, "running", "theirs does");
  }
  mine.resolve();
  await until(async () => (await there(b, work_id))[1]!.ended_at, "the end of theirs");
  assert.deepEqual([(await there(b, work_id))[1]!.phase, results], ["completed", []], "which is no result of the part");
  held.resolve();
  if (how === "nothing is stopped") {
    await b.ended(id, 2);
    assert.match(results[0]!, /蓝色好了/u);
    assert.doesNotMatch(results[0]!, /标题好了/u);
    assert.equal((await b.part(id))!.state, "completed");
  }
});

test("what the person asks of the part here ends with the whole work, and what runs there of the part does when the record of it cannot be read", { timeout: 90_000 }, async t => {
  for (const unread of [false, true]) await t.test(unread ? "a record that cannot be read" : "their words here", async t => {
    const held = Promise.withResolvers<void>(), running = Promise.withResolvers<void>();
    t.after(() => held.resolve());
    const slow = async () => { running.resolve(); await held.promise; return "太晚了。"; };
    const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "收到。"], maker: unread ? [slow] : [() => "蓝色好了。", slow] });
    const id = await b.say("把按钮改成蓝色");
    await b.allow(id);
    const { work_id } = await until(() => b.part(id), "the part");
    if (!unread) { await b.ended(id, 2); await b.say("标题也改", work_id); }
    await running.promise;
    if (unread) { await b.ended(id, 1); const { handouts } = b.adapter.collaboration!.boards!, session = handouts.session.bind(handouts); t.mock.method(handouts, "session", (one: string) => { const at = session(one); return at?.handed_from ? { ...at, rounds: [] } : at; }); }
    await b.service.control(id, { kind: "stop" });
    await until(async () => (await there(b, work_id)).at(-1)!.phase === "stopped", "its end");
  });
});

test("a call-back that does not say whose words it opens with is the work's all the same, also after the person was at work there themselves: it has no side panel, and ends with the whole work", { timeout: 90_000 }, async t => {
  const running = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "收到。", said => ({ name: "follow-up-delegated-work", input: { work_id: /work_id\\+": ?\\+"(work-[0-9a-f-]{36})/u.exec(said)![1], text: "再改改" } }), () => "让它改。"],
    maker: [() => "蓝色好了。", () => "标题也改了。", async () => { running.resolve(); await held.promise; return "太晚了。"; }] });
  const starts = t.mock.method(b.adapter, "start");
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  await b.ended(id, 2);
  const { work_id } = (await b.part(id))!, { executor } = b.store.get("web-user", work_id), session = executor.kind === "plugin" ? executor.runtime_session_id! : "";
  await theyAsk(b, work_id, "标题也改");
  await until(async () => (await there(b, work_id))[1]?.phase === "completed", "the person's own");
  await b.say("再改改", id);
  await running.promise;
  const rounds = await there(b, work_id), { boards } = b.adapter.collaboration!;
  assert.equal(rounds[2]!.original_input, undefined, "this plugin was told nothing of whose words they are");
  assert.deepEqual(rounds.map(({ ref }) => theirOwn(boards!, session, ref.run_id)), [false, true, false]);
  const begun = starts.mock.calls.map(({ arguments: [request] }) => request as { session: { session_id: string }; role: object }).filter(request => request.session.session_id === session);
  assert.deepEqual(begun.map(({ role }) => "side_panel" in role), [false, true, false]);
  await b.service.control(id, { kind: "stop" });
  await until(async () => (await there(b, work_id))[2]!.phase === "stopped", "the call-back is stopped");
});

test("a time that handed work on says it waits for the person while the part asks them something, and goes on once they answered", { timeout: 90_000 }, async t => {
  const b = await bench(t, { assistant: [() => HAND, () => "交给它了。", () => "都好了。"], maker: [() => ({ name: "ask-user", input: { purpose: "person", why: "哪种蓝？" } }), () => "蓝色好了。"] }), line = "nightly", text = "把按钮改成蓝色";
  const keeper = { actor_id: "web-user", project_id: PROJECT.project_id, audience: "plugin", principal: { kind: "plugin", plugin_uuid: KEEPER }, permissions: ["agent:run"], host_plugin: { plugin_id: KEEPER, install_id: "keeper", declaration: { manifest: { name: "Keeper" } } }, beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  const { scheduled } = b.service, card = () => until(() => b.queue.list(PROJECT.project_id, "pending")[0], "the card");
  const yes = async (more: object = {}) => { const { review_id, reference: { version } } = await card(); await b.queue.respond({ review_id, version, actor_id: "web-user", decision: "approve", ...more } as never); };
  await scheduled.arrange({ line, text, hand_to: { plugin_id: TAKER } }, PROJECT.project_id, keeper, "person");
  await Promise.all([scheduled.let({ line, title: "每晚检查" }, PROJECT.project_id, keeper, "person"), yes({ remember: "permanent" })]);
  const told: string[] = [], { work_id } = await scheduled.run({ request_id: "one", title: "每晚检查", text, line }, PROJECT as never, keeper, () => undefined);
  const stands = async () => (await scheduled.read([work_id], PROJECT.project_id, KEEPER)).works[0]!.state;
  // Read as whoever shows it reads it: whenever the conversation or its part says that something changed.
  const off = b.store.onChange(() => { void stands().then(state => { if (told.at(-1) !== state) told.push(state); }, () => {}); });
  t.after(off);
  await until(() => told.at(-1) === "waiting", "that it waits for the person");
  assert.equal(await stands(), "waiting");
  const part = (await b.read(work_id)).delegated![0]!.work_id, asked = await until(async () => { const last = (await b.read(part)).rounds.at(-1); return last?.awaiting_input[0] && { run_id: last.run_id, ...last.awaiting_input[0] }; }, "its question");
  await b.service.outcomes.answer(part, { run_id: asked.run_id, pending_id: asked.pending_id, ...(asked.pending_revision ? { pending_revision: asked.pending_revision } : {}), text: "天蓝" } as never, { project_ref: PROJECT });
  await b.ended(work_id, 2);
  assert.equal(await stands(), "succeeded");
});

test("a conversation the person wanted without automatic Skills stays without them in the round it goes on with once the part is back, until they write again", { timeout: 90_000 }, async t => {
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "按钮蓝了。", () => "不客气。"], maker: [() => "蓝色好了。"] });
  const id = await b.send("把按钮改成蓝色", { auto_skills: false });
  await b.allow(id);
  await b.ended(id, 2);
  await b.say("谢谢", id);
  const { work, rounds } = await b.ended(id, 3);
  const picks = await Promise.all(rounds.map(async round => (await b.adapter.read({ session_id: work.session_id!, run_id: round.run_id! })).frozen.auto_skills));
  assert.deepEqual(picks.map(auto => auto !== false), [false, false, true]);
});

test("what a part found as it reviewed stands under the answer it came back to, says which version that was, and is settled by the person there", { timeout: 90_000 }, async t => {
  const finding = (line: number, problem: string) => ({ file: "button.css", line, problem, effect: "看不清。", evidence: "这一行写的是灰色。" }), opened: string[] = [], handed: string[] = [];
  const b = await bench(t, { assistant: [said => { opened.push(said); return HAND; }, () => "请它看了。", said => { handed.push(said); return "先改两处。"; }, () => "好的。"],
    maker: [() => ({ name: "submit-result", input: { files: ["button.css"], findings: [finding(1, "按钮是灰的。"), finding(2, "字太小。")], covered: "看了样式。", unverified: ["夜间模式"] } }), () => "有两处要改。"] }, { reviews: true });
  await writeFile(join(b.home, "button.css"), "a { color: gray }\nb { font: 9px }\n");
  const id = await b.say("按钮能交了吗？");
  await b.allow(id);
  const view = await b.ended(id, 2), part = view.delegated![0]!, [shown, ...more] = view.looks ?? [];
  assert.deepEqual([shown!.run_id, shown!.work_id, shown!.by, more.length], [view.rounds.at(-1)!.run_id, part.work_id, { id: `plugin:${TAKER}`, title: "Workshop" }, 0]);
  assert.deepEqual([shown!.look.review, shown!.look.files.map(one => one.path), shown!.look.findings.map(one => [one.problem, one.stands])], [{}, ["button.css"], [["按钮是灰的。", "left"], ["字太小。", "left"]]]);
  // The AI that answers knows how much of it the person is shown, so as not to go through it again.
  assert.match(handed[0]!.replaceAll("\\", ""), /"review":\{"left":2,"files":1,"unverified":\["夜间模式"\]\}/u);
  // How to tell it comes with such a result alone: what every round opens with has no room for it.
  const told = /looked over by another AI[^]*Each finding still left is listed for the person/u;
  assert.deepEqual([told.test(opened[0]!), told.test(handed[0]!)], [false, true]);
  // One is left as it is; changed by hand since, the record says so of the other.
  await b.service.settleLook(id, { part_id: part.work_id, finding: shown!.look.findings[1]!.id, waived: true });
  await writeFile(join(b.home, "button.css"), "a { color: blue }\n");
  const now = (await b.read(id)).looks![0]!.look;
  assert.deepEqual([now.findings.map(one => one.stands), now.changed_since], [["left", "waived"], ["button.css"]]);
  await assert.rejects(b.service.settleLook(id, { part_id: "another", finding: shown!.look.findings[0]!.id, waived: true }), { code: "assistant.not_found" });
  // It stays under the answer it came back to, whatever is said after it.
  await b.say("谢谢", id);
  const after = await b.ended(id, 3);
  assert.equal(after.looks![0]!.run_id, view.rounds.at(-1)!.run_id);
  // Of a round that is not shown nothing is said under another, and the page that has it brings it along.
  const work = b.store.get("web-user", id), { delegations } = b.service;
  assert.deepEqual(await delegations.looks(work, after.rounds.slice(-1)), []);
  assert.deepEqual((await delegations.looks(work, after.rounds.slice(0, 2))).map(one => one.run_id), [view.rounds.at(-1)!.run_id]);
});

test("a round that reads what a part found by itself is told how much the person is shown of it, and it stands under that round's answer", { timeout: 90_000 }, async t => {
  const finding = { file: "button.css", line: 1, problem: "按钮是灰的。", effect: "看不清。", evidence: "这一行写的是灰色。" }, read: string[] = [];
  const b = await bench(t, { assistant: [() => HAND, () => ({ name: "check-delegated-work", input: { wait_seconds: 30 } }), said => { read.push(said); return "先改一处。"; }],
    maker: [() => ({ name: "submit-result", input: { files: ["button.css"], findings: [finding], covered: "看了样式。", unverified: [] } }), () => "有一处要改。"] }, { reviews: true });
  await writeFile(join(b.home, "button.css"), "a { color: gray }\n");
  const id = await b.say("按钮能交了吗？");
  await b.allow(id);
  const view = await b.ended(id, 1);
  assert.match(read[0]!.replaceAll("\\", ""), /"reply":"有一处要改。"[^]*"review":\{"left":1,"files":1,"unverified":\[\]\},"note":"Another AI looked over the code of this result/u);
  assert.deepEqual(view.looks?.map(one => [one.run_id, one.look.findings.length]), [[view.rounds.at(-1)!.run_id, 1]]);
});

test("what a part found while the person went on about something else stands under the answer that was told of it", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const b = await bench(t, { assistant: [() => HAND, () => "请它看了。", () => "今天晴。", () => "可以交了。"],
    maker: [async () => { await held.promise; return { name: "submit-result", input: { files: ["button.css"], findings: [], covered: "看了样式。", unverified: [] } }; }, () => "没发现问题。"] }, { reviews: true });
  await writeFile(join(b.home, "button.css"), "a { color: blue }\n");
  const id = await b.say("按钮能交了吗？");
  await b.allow(id);
  await b.ended(id, 1).catch(() => undefined);
  await b.say("今天天气怎么样？", id);
  await until(async () => (await b.read(id)).rounds.length === 2 && (await b.read(id)).rounds[1]!.ended_at, "the talk about something else");
  held.resolve();
  const view = await b.ended(id, 3);
  assert.deepEqual(view.looks?.map(one => one.run_id), [view.rounds.at(-1)!.run_id]);
});
