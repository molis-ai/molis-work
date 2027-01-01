import assert from "node:assert/strict";
import test from "node:test";
import { CONVERSATION_READING_STYLES } from "@molis-ai/molis-work-design-system";
import { READING_SCENES, readingChecked, readingTurns, renderPrimitiveCatalog } from "@molis-ai/molis-work-design-board";
import { madeVerb, readTurn, renderTurn, type ReadingStep, type ReadingTurn } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { renderMadeList, renderMaterialList, renderOutcomes, renderProcessLine, renderUnsettled } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UNAVAILABLE_WORDS, withBoardText } from "./fixtures/board-text.js";

// 134-3: the parts one turn of a conversation is read with (docs/design/conversation-reading/README.md, decision 120).

const HOSTILE = `<img src=x onerror="alert(1)">`;
const states = (html: string) => [...html.matchAll(/class="mw-process__step"(?: data-state="(\w+)")?/g)].map(match => match[1]);

test("CUI-26 a refusal is said beside the line and carries no mark of a failure; only a failure and an unknown result do", () => {
  const html = renderProcessLine({ state: "ended", text: "查了日程", declined: "你拒绝了建提醒，没有执行", time: "5 秒", steps: [
    { icon: "calendar", text: "查了明天的日程" }, { icon: "bell", text: "建提醒", note: "你拒绝了，没有执行" },
    { icon: "terminal", text: "跑浏览器验证", state: "failed", note: "没跑起来" }, { icon: "mail", text: "发邮件", state: "verify", note: "还不能确认" }] });
  assert.deepEqual(states(html), [undefined, undefined, "failed", "verify"]);
  const line = html.slice(html.indexOf("<summary"), html.indexOf("</summary>"));
  assert.ok(line.includes("你拒绝了建提醒，没有执行"), "read without opening it");
  assert.doesNotMatch(line, /data-mw-state|mw-state-ring/, "an ended line has a chevron, never a result ring: neither a red one nor a green tick");
  assert.ok(html.includes("<small>没跑起来</small>") && html.includes("<small>还不能确认</small>"), "each says why");
  const mark = (state: "live" | "waiting") => /data-mw-state="([\w-]+)"/.exec(renderProcessLine({ state, text: "…", steps: [] }))?.[1];
  assert.deepEqual([mark("live"), mark("waiting")], ["running", "approval"]);
});

test("CUI-28 a line with nothing behind it is words, not a control; only an ended turn says how long it took", () => {
  const live = renderProcessLine({ state: "live", text: "正在准备", time: "3 秒", steps: [] });
  assert.doesNotMatch(live, /<details|<summary|<time/);
  assert.match(renderProcessLine({ state: "ended", text: "看了 1 份资料", time: "3 秒", steps: [{ icon: "file", text: "看了资料" }] }), /<details><summary[\s\S]*<time>3 秒<\/time>/);
});

test("CUI-27 nothing made and no materials draw nothing; a name with nowhere to go is not a button; two of one name keep what tells them apart", () => {
  assert.equal(renderMadeList({ label: "做出来的", rows: [] }), "");
  assert.equal(renderMaterialList({ label: "资料", groups: [{ title: "做出来的", rows: [] }, { title: "你附上的", rows: [] }], foot: "<button>显示设置</button>" }), "");
  const made = renderMadeList({ label: "做出来的", rows: [{ verb: "已更新", name: "交接", open: { "data-open": "1" } }, { verb: "已更新", name: "旧稿", meta: "后来被删了", attention: true }] });
  assert.match(made, /<button type="button" class="mw-made__name"[^>]*data-open="1"/);
  assert.match(made, /<li class="mw-made__item" data-attention>[\s\S]*<span class="mw-made__name" title="旧稿">/);
  const list = renderMaterialList({ label: "资料", groups: [{ title: "空的", rows: [] }, { title: "你附上的", rows: [
    { icon: "database", name: "发货清单.xlsx", meta: "今天 15:50", open: {}, turn: { label: "第 1 轮", title: "回到那句话" } }, { icon: "database", name: "发货清单.xlsx", meta: "昨天 18:10", open: {} }] }] });
  assert.doesNotMatch(list, /空的/, "an empty group has no heading");
  assert.deepEqual([...list.matchAll(/<b>([^<]+)<\/b><small>([^<]+)</g)].map(match => match[2]), ["今天 15:50", "昨天 18:10"]);
  assert.equal(list.match(/class="mw-materials__turn"/g)?.length, 1, "a turn is only offered where it is known");
});

test("CUI-28 what changed is closed until it is opened, and lines added and removed are told apart by their sign", () => {
  const row = (open: boolean) => renderMadeList({ label: "做出来的", rows: [{ verb: "已修改", name: "2 个文件", counts: { added: 128, removed: 45 }, changes: { id: "c1", label: "查看改动", closeLabel: "收起改动", open, html: "<p>改动</p>" } }] });
  assert.match(row(false), /aria-expanded="false" aria-controls="c1"[^>]*>[\s\S]*查看改动[\s\S]*<div class="mw-made__changes" id="c1" hidden>/);
  assert.match(row(true), /aria-expanded="true" aria-controls="c1"[^>]*>[\s\S]*收起改动[\s\S]*<div class="mw-made__changes" id="c1"><p>改动<\/p>/);
  assert.match(row(false), /<\/span><span class="mw-made__count" translate="no"><b data-added>\+128<\/b><b data-removed>−45<\/b><\/span><small>/, "beside the note, not in it, where a long name would cut a digit off");
});

test("CUI-26 what is not known is marked to check, and a settled one says whether it happened", () => {
  const ring = (html: string) => /data-mw-state="([\w-]+)"/.exec(html)?.[1];
  const drawn = [renderUnsettled({ state: "open", text: "还不能确认", action: { label: "核对" } }), renderUnsettled({ state: "checking", text: "正在核对" }), renderUnsettled({ state: "settled", happened: true, text: "已经发出" }), renderUnsettled({ state: "settled", happened: false, text: "没有推上去" })];
  assert.deepEqual(drawn.map(ring), ["verify", "running", "done", "stopped"]);
  assert.match(drawn[0]!, /<span role="status">还不能确认<\/span><button/, "the words are announced, the button is not read out with them");
});

test("121-2a what was cut off shows what is not known apart from what is, and never offers to do it again by itself", () => withBoardText("zh", () => {
  const html = renderOutcomes({ title: "这一轮", items: [{ outcome: "completed", text: "改了文件" }, { outcome: "unknown", text: "推送" }, { outcome: "not-dispatched", text: "发信" }], blockers: ["还在收尾"] });
  assert.deepEqual([...html.matchAll(/data-known="(\w+)"|<li data-outcome="([\w-]+)"/g)].map(match => match[1] ?? match[2]), ["false", "unknown", "true", "completed", "not-dispatched"], "the unknown one first, whatever the order it came in");
  assert.match(html, /<p>还在收尾<\/p>/); assert.doesNotMatch(html, /<button/, "only what its caller offers can be pressed");
  assert.match(renderOutcomes({ items: [] }), /<section[^>]*><p>[^<]+<\/p><\/section>/, "nothing recorded says so");
}));

test("C-05 names, words and notes that come from people and services are text in every part", () => {
  const html = renderProcessLine({ state: "ended", text: HOSTILE, declined: HOSTILE, time: HOSTILE, tail: [HOSTILE], steps: [{ icon: "file", text: HOSTILE, note: HOSTILE }] })
    + renderMadeList({ label: HOSTILE, rows: [{ verb: HOSTILE, name: HOSTILE, meta: HOSTILE, open: { "data-id": HOSTILE }, more: { label: HOSTILE }, changes: { id: HOSTILE, label: HOSTILE, closeLabel: HOSTILE } }] })
    + renderUnsettled({ state: "open", text: HOSTILE, action: { label: HOSTILE } })
    + withBoardText("zh", () => renderOutcomes({ title: HOSTILE, notes: [HOSTILE], items: [{ outcome: "unknown", text: HOSTILE }, { outcome: "failed", text: HOSTILE }], blockers: [HOSTILE] }))
    + renderMaterialList({ label: HOSTILE, groups: [{ title: HOSTILE, rows: [{ icon: "file", name: HOSTILE, meta: HOSTILE, open: { "data-id": HOSTILE }, turn: { label: HOSTILE, title: HOSTILE } }] }] });
  assert.doesNotMatch(html, /<img/);
});

test("the board shows the parts and the same turns at both ends in every language, on the product's tokens only", () => {
  for (const locale of ["zh", "en", "ja"] as const) {
    const board = withBoardText(locale, () => renderPrimitiveCatalog({ page: "platform" }));
    for (const id of ["process-line", "made-list", "turn-end", "unsettled", "outcomes", "material-list", "reading-turns", "reading-turns-coding"]) assert.equal(board.split(`data-primitive="${id}"`).length, 2, `${locale}: ${id} once`);
    const section = board.slice(board.indexOf('id="conversation-reading"'), board.indexOf('id="generated-connection"'));
    assert.ok(section.length > 20_000 && !/workbench\.catalog-|common\.reading\./.test(section) && !UNAVAILABLE_WORDS.some(words => section.includes(words)), `${locale}: a missing word`);
  }
  assert.doesNotMatch(CONVERSATION_READING_STYLES, /#[0-9a-f]{3,8}\b|rgba?\(/i);
});

const say = (key: string, values?: Record<string, string | number>) => `${key.split(".").at(-1)}${values ? JSON.stringify(values) : ""}`;
const step = (id: string, outcome: ReadingStep["outcome"], extra: Partial<ReadingStep> = {}): ReadingStep => ({ id, icon: "file", outcome, words: { name: id, doing: `正在${id}`, done: `${id}好了` }, ...extra });
const turn = (steps: ReadingStep[], extra: Partial<ReadingTurn> = {}): ReadingTurn => ({ id: "t", phase: "ended", steps, ...extra });
const zh = <T>(run: () => T): T => withBoardText("zh", run);

test("CUI-26: only outstanding execution failures take precedence over the model's reply", () => zh(() => {
  const failed = step("remind", "failed", { matters: true, same: "a" });
  const checked = (happened: boolean) => step("mail", "unknown", { matters: true, checked: { happened, text: "checked" } });
  const folded = (given: ReadingTurn) => Boolean(renderTurn(readTurn(given)).originalReply);
  assert.equal(folded(turn([failed, step("other", "done", { same: "b" })])), true);
  assert.equal(folded(turn([checked(false)])), true);
  assert.equal(folded(turn([], { checks: [{ name: "test", mark: "failed" }] })), true);
  assert.equal(folded(turn([step("save", "failed", { matters: true, held: true }), failed])), true, "what nobody held back still counts");
  for (const given of [
    turn([failed, step("retry", "done", { same: "a" })]), turn([failed], { phase: "live" }),
    turn([step("read", "failed", { action: { label: "retry" } })]),
    turn([step("no", "declined", { matters: true }), step("lost", "unknown", { matters: true }), checked(true)]),
    turn([step("stop", "stopped", { matters: true })], { phase: "stopped" }),
    turn([], { checks: [{ name: "old", mark: "stale", attention: true }, { name: "pending", mark: "verify" }] }),
    // The person's own checks say what they found or held back; the reply is where the model answers to it.
    turn([step("save", "failed", { matters: true, held: true })], { checks: [{ name: "rules", mark: "failed", told: true }] }),
  ]) assert.equal(folded(given), false, JSON.stringify(given));
}));

test("CUI-26 each step is judged on its own, whatever order the results came back in and however often they are read again", () => zh(() => {
  const saved = step("改文档", "done", { matters: true, shown: true }), refused = step("建提醒", "declined", { matters: true }), lost = step("发邮件", "unknown", { matters: true }), broke = step("建日程", "failed", { matters: true, reason: "时间已经过了" });
  const orders = [[saved, refused, lost, broke], [broke, lost, refused, saved], [lost, saved, broke, refused]];
  for (const steps of orders) for (const again of [steps, structuredClone(steps)]) {
    const { process, results, unsettled } = readTurn(turn(again, { made: [{ verb: "已更新", name: "明早先找谁" }] }));
    assert.equal(process?.declined, "已拒绝「建提醒」，未执行");
    assert.deepEqual(results.map(row => [row.name, row.meta, row.mark]), [["建日程", "时间已经过了", "failed"]], "only the real failure; never the refusal, never covered by a later success");
    assert.deepEqual(unsettled.map(one => [one.state, one.text]), [["open", "「发邮件」的执行结果还未确认"]]);
    assert.deepEqual(process?.steps.map(one => one.state).filter(Boolean).sort(), ["failed", "verify"]);
  }
}));

test("CUI-26 a refusal offers nothing to press; a doubtful step offers only the check, and what was found decides the next one", () => zh(() => {
  const press = { label: "再来一次" };
  const refused = renderTurn(readTurn(turn([step("建提醒", "declined", { matters: true, action: press })])));
  assert.doesNotMatch(refused.process + refused.after, /<button/);
  const ask = (checked: ReadingStep["checked"], outcome: ReadingStep["outcome"] = "unknown") => readTurn(turn([step("推送", outcome, { matters: true, action: press, ...(checked === undefined ? {} : { checked }) })]));
  assert.equal(ask("checking").unsettled[0]?.action, undefined, "nothing to press while it is being asked");
  assert.equal(ask({ happened: true, text: "已经推上去了" }).unsettled[0]?.action, undefined, "it happened: nothing to do again");
  assert.deepEqual(ask({ happened: false, text: "没有推上去" }).unsettled[0]?.action, press);
  const nothing = ask("no-word").unsettled[0]!;
  assert.deepEqual([nothing.state, nothing.action], ["open", press], "nothing on record yet: still in doubt, and it can be asked again");
  assert.notEqual(nothing.text, ask(undefined).unsettled[0]!.text, "the press is answered where it was made");
  const caught = ask({ happened: false, text: "没有推上去" }, "failed");
  assert.deepEqual([caught.unsettled.length, caught.results.length], [1, 0], "the owner's record catching up does not say it a second time");
}));

test("CUI-26 a turn that ended without an answer still says what is certain, and a stopped one never says it was undone", () => zh(() => {
  const steps = [step("改文档", "done", { matters: true, shown: true }), step("发邮件", "not-run", { matters: true })];
  for (const [phase, text] of [["broken", "本轮执行已中断，已完成的工作已保留"], ["stopped", "已手动停止，已完成的工作已保留"]] as const) {
    const parts = readTurn(turn(steps, { phase, made: [{ verb: "已更新", name: "明早先找谁" }] }));
    assert.equal(parts.process?.text, text);
    assert.equal(parts.made.length, 1);
    assert.deepEqual([parts.results.length, parts.unsettled.length], [0, 0], "what never ran is neither a failure nor in doubt");
    assert.equal(parts.process?.steps[1]?.note, "本轮已结束，未执行");
  }
}));

test("CUI-26 a turn that is over has nothing going on: what nobody saw end is in doubt, what was still waiting for the person never ran", () => zh(() => {
  for (const phase of ["ended", "stopped", "broken"] as const) {
    const parts = readTurn(turn([step("发邮件", "running", { matters: true }), step("建提醒", "waiting", { matters: true })], { phase }));
    assert.deepEqual(parts.process?.steps.map(one => [one.text, one.state, one.note]), [["发邮件", "verify", "结果未确认"], ["建提醒", undefined, "本轮已结束，未执行"]], phase);
    assert.deepEqual(parts.unsettled.map(one => one.text), ["「发邮件」的执行结果还未确认"], phase);
  }
  for (const [phase, text] of [["waiting", "待你决定"], ["paused", "已暂停"]] as const) {
    const parts = readTurn(turn([step("建提醒", "waiting", { matters: true })], { phase }));
    assert.deepEqual([parts.process?.state, parts.process?.text, parts.unsettled.length], [phase, text, 0]);
    assert.deepEqual(parts.process?.steps.map(one => [one.text, one.state, one.note]), [["建提醒", undefined, "待你决定"]], "not said to be going on while it waits");
  }
}));

test("CUI-26 a refusal the person took back is not said beside what was then made; one they did not still is", () => zh(() => {
  const said = (...after: ReadingStep[]) => readTurn(turn([step("建提醒", "declined", { matters: true, same: "remind" }), ...after], { made: [{ verb: "已新建", name: "提醒" }] })).process;
  const back = said(step("again", "done", { matters: true, shown: true, same: "remind" }));
  assert.equal(back?.declined, undefined);
  assert.equal(back?.steps[0]?.note, "已拒绝，未执行", "the steps still tell it as it happened");
  for (const outcome of ["failed", "unknown"] as const) assert.equal(said(step("again", outcome, { matters: true, same: "remind" }))?.declined, undefined, "it did run the second time, whatever came of it");
  assert.equal(said(step("again", "declined", { matters: true, same: "remind" }))?.declined, "已拒绝「again」，未执行", "one thing refused twice is one");
  for (const after of [step("again", "not-run", { matters: true, same: "remind" }), step("other", "done", { matters: true, shown: true, same: "else" })]) assert.equal(said(after)?.declined, "已拒绝「建提醒」，未执行");
}));

test("CUI-26 a turn cut short still says what it deleted or sent, and a subtask that goes on after its turn is neither lost nor in doubt", () => zh(() => {
  const gone = step("删旧稿", "done", { matters: true }), child = step("查资料", "running", { matters: true, outlives: true });
  for (const [phase, text] of [["broken", "本轮执行已中断，已完成的工作已保留"], ["stopped", "已手动停止，已完成的工作已保留"]] as const) {
    const mail = (id: string) => step(id, "done", { matters: true, tally: { key: "mail", thing: id, say: n => `发了 ${n} 封邮件` } }), read = step("看资料", "done", { tally: { key: "read", say: n => `看了 ${n} 份资料` } });
    assert.equal(readTurn(turn([read, mail("a"), mail("b"), gone], { phase })).process?.text, `${text} · 发了 2 封邮件 · 删旧稿好了`, "counted or not; what it only read is not said");
  }
  const parts = readTurn(turn([child], { made: [{ verb: "已更新", name: "明早先找谁" }] }));
  assert.deepEqual([parts.process?.text, parts.process?.steps[0]?.state, parts.made.length, parts.unsettled.length], ["正在查资料", "running", 1, 0]);
  const held = readTurn(turn([{ ...child, outcome: "waiting" }]));
  assert.deepEqual([held.process?.text, held.process?.steps[0]?.note], ["待你决定", "待你决定"], "one held for the person after its turn has not been called off");
}));

test("CUI-26 what the person stopped is said as stopped, never as a failure or as something that did not run", () => zh(() => {
  const child = step("查三家报价", "stopped", { matters: true, same: "quotes" });
  const ended = readTurn(turn([child]));
  assert.deepEqual([ended.process?.text, ended.results.length, ended.unsettled.length], ["「查三家报价」已停止", 0, 0]);
  assert.deepEqual(ended.process?.steps.map(one => [one.text, one.state, one.note]), [["查三家报价", undefined, "已停止"]]);
  assert.equal(readTurn(turn([child], { phase: "stopped" })).process?.text, "已手动停止，已完成的工作已保留", "once is enough");
  assert.equal(readTurn(turn([child, step("again", "done", { matters: true, shown: true, same: "quotes" })])).process?.text, "查看执行过程", "begun again and finished");
}));

test("CUI-26 a turn that edits a thing and then deletes it says both: the row speaks for the edit, the line for the delete", () => zh(() => {
  // As the Assistant's record gives it: the entry of an object names only the steps that made or changed it (`AssistantRoundResult.call_ids`).
  const made = { change: "updated" as const, call_ids: ["改旧稿"] }, said = (id: string) => made.call_ids.includes(id);
  const parts = readTurn(turn(["改旧稿", "删旧稿"].map(id => step(id, "done", { matters: true, shown: said(id) })), { made: [{ verb: madeVerb(made.change), name: "旧稿", meta: "已经不在了", attention: true }] }));
  assert.deepEqual([parts.process?.text, parts.made.length], ["删旧稿好了", 1]);
}));

test("CUI-27 the word before what was made says created or updated only when the record does", () => zh(() => {
  assert.deepEqual([madeVerb("created"), madeVerb("updated"), madeVerb(undefined)], ["已新建", "已更新", "已处理"]);
}));

test("CUI-28 the line says once what was read and run; what a row says is not said again, and a failure made good is not a failure", () => zh(() => {
  const read = (thing: string, outcome: ReadingStep["outcome"] = "done") => step(`看${thing}`, outcome, { same: thing, tally: { key: "read", thing, say: n => `看了 ${n} 份资料` } });
  const check = (outcome: ReadingStep["outcome"]) => step("单测", outcome, { matters: true, shown: true, tally: { key: "check", ran: true, say: n => `跑了 ${n} 个检查` } });
  const line = (steps: ReadingStep[]) => readTurn(turn(steps)).process?.text;
  assert.equal(line([read("a"), read("a"), read("b"), check("done"), check("failed")]), "看了 2 份资料，跑了 2 个检查");
  assert.equal(line([step("改文档", "done", { matters: true, shown: true, tally: { key: "edit", say: () => "改了 1 份文档" } })]), "查看执行过程");
  assert.equal(line([read("a"), read("b", "failed")]), "看了 1 份资料，1 项未能读取", "a read that failed only touches the answer: said, not raised");
  assert.equal(line([read("a"), read("b", "unknown")]), "看了 1 份资料，1 项未能读取", "one cut short was not read either");
  assert.equal(line([read("a"), step("删掉旧稿", "done", { matters: true }), step("发邮件", "done", { matters: true })]), "看了 1 份资料 · 删掉旧稿好了 · 发邮件好了", "what changed something and has no row is said in the line");
  const good = readTurn(turn([read("b", "failed"), read("b")]));
  assert.equal(good.process?.text, "看了 1 份资料");
  assert.deepEqual(good.process?.steps.map(one => [one.state, one.note]), [[undefined, "重试后已完成"], [undefined, undefined]]);
  assert.equal(readTurn(turn([])).process, null, "a plain question ends at its answer");
}));

test("CUI-28 while a turn goes on or waits, nothing under the answer moves yet and the line says the one thing happening now", () => zh(() => {
  const running = step("跑单测", "running", { matters: true }), made = [{ verb: "已更新", name: "明早先找谁" }];
  const live = readTurn(turn([step("看资料", "done"), running], { phase: "live", tail: ["✔ 1"], made }));
  assert.deepEqual([live.process?.text, live.process?.tail, live.made.length], ["正在跑单测", ["✔ 1"], 0]);
  assert.equal(readTurn(turn([step("看资料", "done")], { phase: "live", writing: true, tail: ["old"] })).process?.text, "正在生成回复");
  assert.equal(readTurn(turn([], { phase: "live" })).process?.text, "正在处理");
  for (const now of [{ phase: "live", writing: true }, { phase: "ended" }] as const) assert.equal(readTurn(turn([], now)).process, null, "nothing was done: from its first word on, only the answer");
  assert.equal(readTurn(turn([step("看资料", "done")], { phase: "live", tail: ["old"] })).process?.tail, undefined, "a finished command's lines go with it");
  assert.equal(readTurn(turn([], { phase: "waiting" })).process?.state, "waiting");
}));

test("CUI-10 while a turn goes on, its line says what already did not come out; at the end only what no row says", () => zh(() => {
  const running = step("跑检查", "running"), read = step("读资料", "failed"), sent = step("发出去", "failed", { matters: true }), ran = (more: object = {}) => step("跑命令", "done", { unpassed: "退出 1", ...more });
  const line = (steps: ReadingStep[], more: object = {}) => { const { process } = readTurn(turn(steps, more)); return [process?.text ?? "", ...(process?.amiss ? [process.amiss] : [])].join(" · "); };
  const live = { phase: "live" } as const, over = { phase: "ended" } as const;
  assert.equal(line([sent, ran(), read, running], live), "正在跑检查 · 1 项未完成 · 1 项未通过 · 1 项未能读取");
  assert.equal(line([ran({ shown: true }), running], live), "正在跑检查 · 1 项未通过", "no row under the answer says it yet");
  assert.doesNotMatch(line([ran({ shown: true })], over), /未通过/, "then the row does");
  assert.match(line([ran()], over), /1 项未通过/);
  // Housekeeping is nobody's to put right, and what was done again with success is good.
  assert.equal(line([step("记任务板", "failed", { aside: true }), running], live), "正在跑检查");
  const same = { same: "cmd" };
  assert.doesNotMatch(line([ran(same), step("跑命令", "done", same)], over), /未通过/);
  assert.match(line([step("跑命令", "done", same), ran(same)], over), /1 项未通过/, "a later run that did not pass is not covered by an earlier one");
  assert.deepEqual(readTurn(turn([ran()], over)).results, [], "it is never called a failure");
  assert.match(renderTurn(readTurn(turn([ran(), running], live))).process, /<span class="mw-process__text">正在跑检查<\/span><span class="mw-process__amiss">1 项未通过<\/span>/, "in a part of its own, never cut with the words");
  // The time is the page's to move; the turn's end replaces it.
  const since = "2026-12-24T08:00:00.000Z";
  assert.match(renderTurn(readTurn(turn([running], { ...live, since }))).process, /<time data-reading-since="2026-12-24T08:00:00\.000Z">/);
  assert.doesNotMatch(renderTurn(readTurn(turn([ran()], { ...over, since }))).process, /data-reading-since/);
}));

test("CUI-26 CUI-27 the same turns at both ends read by the same rules; a later turn that made nothing shows nothing of an earlier one", () => zh(() => {
  for (const end of ["assistant", "coding"] as const) {
    const scenes = readingTurns(say, end), parts = Object.fromEntries(READING_SCENES.map(scene => [scene, readTurn(scenes[scene])]));
    assert.ok(parts.declined!.process?.declined, end);
    assert.deepEqual([parts.declined!.results.length, parts.declined!.unsettled.length], [0, 0], `${end}: a refusal ends quietly`);
    assert.equal(parts.plain!.process, null);
    assert.deepEqual(renderTurn(parts.plain!), { process: "", after: "" });
    assert.equal(parts.mixed!.unsettled.length, 1); assert.equal(parts.mixed!.made.length, 1);
    assert.deepEqual([parts.live!.made.length, parts.waiting!.made.length], [0, 0]);
    for (const checked of ["checking", "settled"] as const) assert.equal(readTurn(readingChecked(say, end, checked)).unsettled[0]?.state, checked);
  }
  assert.deepEqual(readTurn(readingTurns(say, "assistant").declined).made, [], "the reminder refused in this turn leaves the document of the turn before it where it was");
  assert.equal(readTurn(readingTurns(say, "coding").made).results.filter(row => row.mark === "failed").length, 1, "the check that did not run is said once, by its row");
}));

test("a change that can be taken back is a row of its own once the turn stops to be read, and a sub-task that failed after making one is still said to have failed", () => withBoardText("zh", () => {
  const undo = { undo_id: "u1", title: "待办 · 新建待办", what: "买纸", state: "available" as const }, words = { name: "改动", doing: "正在改", done: "改了" };
  const step = (more: Partial<ReadingStep>): ReadingStep => ({ id: "s", icon: "zap", outcome: "done", matters: true, words, undos: [undo], ...more }), turn = (phase: ReadingTurn["phase"], one: ReadingStep) => readTurn({ id: "r1", phase, steps: [one] });
  const done = turn("ended", step({}));
  assert.deepEqual([done.made.map(({ verb, name, actions }) => [verb, name, actions?.length]), done.results], [[["已改好", "待办 · 新建待办「买纸」", 1]], []]);
  assert.ok(!done.process!.text.includes("改了"), "the row says it, so the line does not");
  assert.deepEqual([turn("live", step({})).made.length, turn("waiting", step({})).made.length], [0, 1]);
  assert.deepEqual(turn("ended", step({ undos: [{ ...undo, state: "undone" }] })).made.map(({ verb, actions }) => [verb, actions]), [["已撤销", undefined]]);
  const failed = turn("ended", step({ outcome: "failed", outlives: true, reason: "没做完" }));
  assert.deepEqual([failed.made.length, failed.results.map(({ mark, meta }) => [mark, meta]), Boolean(failed.originalReply)], [1, [["failed", "没做完"]], true]);
}));
