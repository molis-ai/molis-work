import assert from "node:assert/strict";
import test from "node:test";
import { CONVERSATION_READING_STYLES } from "@molis-ai/molis-work-design-system";
import { renderPrimitiveCatalog } from "@molis-ai/molis-work-design-board";
import { renderMadeList, renderMaterialList, renderProcessLine, renderUnsettled } from "@molis-ai/molis-work-plugin-sdk/ui";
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

test("C-05 names, words and notes that come from people and services are text in every part", () => {
  const html = renderProcessLine({ state: "ended", text: HOSTILE, declined: HOSTILE, time: HOSTILE, tail: [HOSTILE], steps: [{ icon: "file", text: HOSTILE, note: HOSTILE }] })
    + renderMadeList({ label: HOSTILE, rows: [{ verb: HOSTILE, name: HOSTILE, meta: HOSTILE, open: { "data-id": HOSTILE }, more: { label: HOSTILE }, changes: { id: HOSTILE, label: HOSTILE, closeLabel: HOSTILE } }] })
    + renderUnsettled({ state: "open", text: HOSTILE, action: { label: HOSTILE } })
    + renderMaterialList({ label: HOSTILE, groups: [{ title: HOSTILE, rows: [{ icon: "file", name: HOSTILE, meta: HOSTILE, open: { "data-id": HOSTILE }, turn: { label: HOSTILE, title: HOSTILE } }] }] });
  assert.doesNotMatch(html, /<img/);
});

test("the board shows the four parts in every language, on the product's tokens only", () => {
  for (const locale of ["zh", "en", "ja"] as const) {
    const board = withBoardText(locale, () => renderPrimitiveCatalog({ page: "platform" }));
    for (const id of ["process-line", "made-list", "unsettled", "material-list"]) assert.equal(board.split(`data-primitive="${id}"`).length, 2, `${locale}: ${id} once`);
    const section = board.slice(board.indexOf('id="conversation-reading"'), board.indexOf('id="generated-connection"'));
    assert.ok(section.length > 8_000 && !/workbench\.catalog-/.test(section) && !UNAVAILABLE_WORDS.some(words => section.includes(words)), `${locale}: a missing word`);
  }
  assert.doesNotMatch(CONVERSATION_READING_STYLES, /#[0-9a-f]{3,8}\b|rgba?\(/i);
});
