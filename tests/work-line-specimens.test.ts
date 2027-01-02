import assert from "node:assert/strict";
import test from "node:test";
import { createWorkbenchRenderer } from "@molis-ai/molis-work-app-workbench";
import { renderMolisWorkLineSpecimen, renderMolisWorkPrimitiveCatalog } from "@molis-ai/molis-work-app-workbench/board";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { plainLine, renderCardResult, renderLineEvent, renderTaskDecision } from "../apps/workbench/dist/work-line-parts.js";

// 事项线的部件在组件板上的标本：/__ui/catalog/work-line。第 32 批定样（docs/design/work-line-32，方案 E）起的头，
// 第 36A 批按底栏第十三版（specs/screen-polish 第九节、docs/design/screen-polish/helm.html 第 34 屏）换成两栏的对话：对话栏
// 一行小标题、信息栏的四个标签、三张清单、任务的卡、卡叠。标本经产品要调的同一组函数（apps/workbench/src/work-line-parts.ts）画，
// 所以这里验的是部件自己的合同：读屏名字、状态区分、一行不折、两种语言。界面在浏览器里的样子由走查和 e2e 看，不在这里断言。

installHostUiText();

const frame = (locale: "zh" | "en") => runWithLocale(locale, () => renderMolisWorkLineSpecimen(locale === "zh" ? "zh-CN" : "en"));
const main = (html: string) => html.slice(html.indexOf("<main"), html.indexOf("</main>"));
const tags = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].map(match => match[0]);
const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`, "u").exec(tag)?.[1];
const IDS = ["wl-event", "wl-stack", "wl-lists", "wl-task-panel", "wl-reply", "wl-event-card", "wl-event-page", "wl-hand", "wl-line", "wl-dialog"] as const;
/** One specimen's markup: from its marker to the next specimen's. */
const part = (html: string, id: (typeof IDS)[number]) => { const next = IDS[IDS.indexOf(id) + 1]; return html.slice(html.indexOf(`data-wl-specimen="${id}"`), next ? html.indexOf(`data-wl-specimen="${next}"`) : undefined); };
const bare = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/gu, "");

test("the board has a 事项线 section whose frame is a workbench page with the product's sheet", () => {
  const board = runWithLocale("zh", () => renderMolisWorkPrimitiveCatalog());
  assert.match(board, /<section class="mw-catalog__section" id="work-line"/u);
  assert.match(board, /<a href="#work-line"/u, "the index links to the section");
  assert.match(board, /src="\/__ui\/catalog\/work-line\?lang=zh"/u);
  const html = frame("zh");
  assert.match(html, /<link rel="stylesheet" href="\/assets\/molis-work-workbench\.css">/u, "drawn by the sheet the product loads");
  assert.deepEqual([...html.matchAll(/data-wl-specimen="(wl-[a-z-]+)"/gu)].map(match => match[1]), [...IDS]);
});

test("WLN-17: an event's accessible name says who registered it, what kind it is, its name and where it stands", () => {
  const html = main(frame("zh"));
  const events = tags(html, /<button type="button" class="work-event"[^>]*>/gu);
  assert.ok(events.length >= 14);
  for (const tag of events) {
    const label = attr(tag, "aria-label") ?? "";
    assert.ok(label.length > 0, tag);
    if (attr(tag, "data-state") !== "unreadable") assert.match(label, /^(Roadmap|Notebook|Workshop|Digest|Agenda|Checklist) · (文档|周报|代码改动|目标|待办|日程) · /u, label);
    assert.doesNotMatch(tag, / aria-current="false"/u, "aria-current is only written when it is true");
  }
  const waiting = events.find(tag => attr(tag, "data-state") === "wait")!;
  assert.equal(attr(waiting, "aria-label"), "Checklist · 待办 · 回复供应商报价 · 待决定 · 选哪一家");
  const denied = events.find(tag => attr(tag, "data-state") === "denied")!;
  assert.equal(attr(denied, "aria-label"), "Roadmap · 目标 · 无权查看", "WLN-28: an event the person may not view has no name");
  const states = new Set(events.map(tag => attr(tag, "data-state")));
  for (const state of ["", "queued", "running", "wait", "failed", "stopped", "verify", "done", "gone", "denied", "unreadable"]) assert.ok(states.has(state), `state ${state}`);
  // A state that asks for attention is a word on the row, not only a colour (WLN-17); the quiet ones keep theirs for the reader.
  for (const [state, word] of [["wait", "待决定"], ["failed", "失败"], ["stopped", "已停止"], ["verify", "结果待核对"], ["gone", "已不存在"], ["denied", "无权查看"]] as const) {
    assert.match(html, new RegExp(`data-state="${state}" data-attn[^>]*>(?:(?!</button>)[\\s\\S])*?<span class="work-event-note">${word}[ <]`, "u"), state);
  }
  assert.doesNotMatch(html, /data-state="running" data-attn/u);
});

test("121-2 (the parts): what the circle opens is one flat list, a row each with one open, answered in place, and one row for what wants a look", () => {
  for (const locale of ["zh", "en"] as const) {
    const stack = part(main(frame(locale)), "wl-stack");
    assert.deepEqual([...stack.matchAll(/data-work-stack-card="([a-z]+)"/gu)].map(match => match[1]), ["quote", "talk", "export", "merge", "look", "suggestion"], locale);
    assert.deepEqual([...stack.matchAll(/data-work-stack-see aria-expanded="(true|false)"/gu)].map(match => match[1]), ["true", "true", "false", "false", "true"]);
    // What the Assistant says by itself: what it rests on, what it wrote ahead and its copy, what Start does first and the three answers, and the line that speaks up.
    assert.deepEqual([...stack.matchAll(/data-suggestion="([a-z:0-9]+)"/gu)].map(match => match[1]), ["open:0", "open:1", "draft", "copy", "start", "skip", "mute"]);
    assert.match(stack, /class="suggestion-up"[^]*data-suggestion-see/u);
    const [direct, asked, row] = stack.split('<article class="work-stack-card"').slice(1) as [string, string, string];
    // The question is answered in the list: the same decision as on the event's card (the page's one handler for [data-task-decision]), each answer with its digit.
    assert.match(direct, /data-task-decision="d-quote" data-task="t-quote"[\s\S]*data-decision-answer="approve"[\s\S]*>1<\/kbd>[\s\S]*data-decision-answer="reject"[\s\S]*>2<\/kbd>[\s\S]*data-work-stack-open="quote"/u);
    // The owner's own card has its place in an open one, and only there.
    assert.match(asked, /data-open[\s\S]*class="work-stack-ask"[\s\S]*data-work-stack-object/u);
    assert.doesNotMatch(row, /data-open|data-work-stack-(object|open|later)/u, "one that is closed is its row and nothing else");
    assert.match(bare(stack), locale === "zh" ? /已批准/u : /Approved/u);
    // …and the objects that want a look (the bell's objects, user 2026-11-17 第 19 条) are one row that lists them.
    assert.match(stack, /data-work-stack-look aria-haspopup="true"/u);
    assert.match(bare(stack), locale === "zh" ? /有 3 项待查看/u : /3 items to review/u);
  }
});

test("WLN-37 (as specs/work-line §16 rewrote it), POLISH-16: the work state opens an overview; in the open list a source that cannot be read stands above what scrolls, the rest reads, and 办完 ends in 更早 N", () => {
  const html = main(frame("zh"));
  const lines = part(html, "wl-line").split('<div class="work-line" data-work-line').slice(1);
  assert.equal(lines.length, 4);
  // The page specimen gets the same history/expand keys. Its mounted state is exercised in the gallery browser test.
  assert.match(lines[3]!, /data-receiver="page"[^]*data-composer-control="look"/u);
  const popovers = new Set<string>();
  for (const line of lines) {
    assert.match(line, /^ role="region" aria-label="底栏"/u);
    const state = tags(line, /<button[^>]*data-work-state[^>]*>/gu);
    assert.equal(state.length, 1);
    assert.ok(attr(state[0]!, "aria-label"), "the work state has an accessible name");
    assert.equal(attr(state[0]!, "aria-expanded"), "false");
    const target = attr(state[0]!, "aria-controls");
    assert.ok(target && line.includes(`id="${target}"`));
    assert.ok(!popovers.has(target), "each example's history button identifies its own panel");
    popovers.add(target);
    assert.doesNotMatch(line, /class="work-lists"|data-work-lists\b/u, "POLISH-69: the foot holds no list of its own; the lists are the information column's");
  }
  // POLISH-20 / 第九节: the expand key shows one dot for a reply that came while closed; a conversation that waits on you is on the line, so no words stay above the input.
  assert.deepEqual(lines.map(line => /data-work-expand-dot hidden/u.test(line)), [true, true, true, true]);
  for (const line of lines) assert.doesNotMatch(line, /work-reply-mini|work-reply-peek|data-task-mark/u);
  // The disconnected conversation shows 在办 with a source that cannot be read.
  const offline = part(html, "wl-dialog").split('<section class="assistant-panel"').at(-1)!;
  assert.match(offline, /<section class="work-lists"[^>]*\bdata-work-lists\b[^>]*>/u);
  assert.doesNotMatch(offline, /<section class="work-lists"[^>]*\bhidden>/u, "the list is open");
  const sources = offline.indexOf("data-work-lists-sources"), retry = offline.indexOf("data-work-line-retry"), body = offline.indexOf("data-work-lists-body");
  assert.ok(sources > 0 && retry > sources && body > retry, "an unreadable source stands in the strip above what scrolls, not among the rows");
  assert.ok((offline.slice(body).match(/class="work-event"/g) ?? []).length >= 2, "the rest of the list reads as usual");
  assert.match(part(html, "wl-lists"), /data-work-lists-earlier>更早 5</u, "办完 ends in 更早 N");
});

test("WLN-35, WLN-36, POLISH-69: background tasks have one way in, 在办: a task is a row under its event with its step and who does it, a sub-agent's step a row under its task, tasks of no event close the list; there is no task mark and no panel", () => {
  const html = main(frame("zh"));
  assert.doesNotMatch(html, /work-task-mark|data-task-mark|work-task-banner|work-task-group|work-task-empty|data-task-panel-list/u, "the mark above the dialog and the panel's own list are gone");
  const now = part(html, "wl-lists").split('<section class="work-lists">')[2]!;
  // An event is one row; what is done for it is indented under it (data-level 1), and a sub-agent's step under its task (2).
  assert.deepEqual([...now.matchAll(/data-level="(\d)"[^>]*><button type="button" class="work-task-row-main" data-(task|subtask)-open="([^"]+)"/gu)].map(match => [match[1], match[2], match[3]]),
    [["1", "task", "t-fix"], ["2", "subtask", "s-shots"], ["1", "task", "t-talk"], ["1", "task", "t-notes"]]);
  assert.ok(now.indexOf('data-work-event="fix"') < now.indexOf('data-task-open="t-fix"') && now.indexOf('data-task-open="t-fix"') < now.indexOf('data-work-event="goal"'), "a task stands under its event");
  assert.match(now, /class="work-task-row-step">运行测试 · 第 3\/4 步 · Workshop</u, "the step comes first, then who");
  assert.match(now, /<p class="work-list-group">不属于事件<\/p><div class="work-task-row" data-level="1"[^>]*><button[^>]*data-task-open="t-notes"/u, "tasks that belong to no event close 在办 as their own group");
  assert.match(now, /data-task-control="stop" data-task="t-fix"[\s\S]*data-task-control="retry" data-task="t-talk"/u, "stop or retry in place");
  // A row opens the task's card (in the float that takes the information column's place), which leads back to what the column showed.
  const card = part(html, "wl-task-panel");
  assert.match(card, /<section class="work-task-panel" id="work-task-panel" data-task-panel data-task-card="t-fix" role="dialog" aria-label="修首屏布局">[\s\S]*aria-label="返回"[^>]*data-task-panel-close/u);
  assert.match(card, /<dt>状态<\/dt><dd>[\s\S]*?进行中 · 第 3\/4 步/u, "a task's state stands with its facts, not squeezed into the head");
  assert.match(card, /<dt>关联事件<\/dt>[\s\S]*?data-place-change="t-fix" aria-haspopup="menu"/u, "改 for where it belongs");
  assert.deepEqual([...card.matchAll(/data-step="([a-z]+)"/gu)].map(match => match[1]), ["done", "done", "current", "todo"]);
  // POLISH-54 (the part): while the connection is lost each row says 正在核对 and offers nothing to press.
  const offline = part(html, "wl-dialog").split('<section class="assistant-panel"').at(-1)!;
  const rows = tags(offline.slice(offline.indexOf("data-work-lists-body")), /<div class="work-task-row"[^>]*>[\s\S]*?<\/div>/gu);
  assert.ok(rows.length >= 3);
  for (const row of rows) { assert.match(row, /class="work-task-row-main"[^>]* disabled/u); assert.match(row, /class="work-task-row-step">正在核对</u); assert.doesNotMatch(row, /data-task-control/u); }
});

test("WLN-32: a reply says where the work went in one of five ways, each with a way to change it", () => {
  const reply = part(main(frame("zh")), "wl-reply");
  for (const [kind, words] of [["new-event", "新事件「修首屏布局」"], ["none", "不属于事件 · 在后台任务里"], ["supplement", "补充给「回复供应商报价」"], ["for-event", "关联到「周五评审」"], ["other-item", "关联到事项「品牌规范落地」"]] as const) {
    assert.match(reply, new RegExp(`data-placed="${kind}">[\\s\\S]*?<span class="work-reply-placed-where" title="${words}">${words}</span><button[^>]*data-place-change=`, "u"), kind);
  }
  assert.match(reply, /class="work-reply-returned" data-state="failed">[\s\S]*?任务失败 · 写讲稿提纲[\s\S]*?data-task-control="retry"[\s\S]*?data-task-open="t-talk"/u, "a failed task says so and offers retry and the task");
});

test("WLN-06: a task that waits on the person is the platform's own row in the conversation, with 「去处理」, folded with nothing to press once it no longer waits", () => {
  for (const locale of ["zh", "en"] as const) {
    const reply = part(main(frame(locale)), "wl-reply");
    const rows = tags(reply, /<div class="work-reply-waiting"[^>]*>[\s\S]*?<\/div>/gu);
    const open = rows.find(row => row.includes('data-waiting="open"')), settled = rows.find(row => row.includes('data-waiting="settled"'));
    assert.ok(open && settled, locale);
    assert.match(open, /role="status"/u);
    assert.match(open, new RegExp(`<button[^>]*data-waiting-go="t-quote"[^>]*>[\\s\\S]*?${locale === "zh" ? "查看处理" : "Review"}`, "u"), "the one button says 「查看处理」");
    assert.doesNotMatch(open, /去定|>Decide</u);
    assert.doesNotMatch(settled, /<button/u, "a folded row offers nothing to press");
    assert.match(settled, locale === "zh" ? /已无需你处理/u : /no longer needs your input/u, "and says so in words");
  }
});

test("WLN-08, WLN-09, WLN-11: what is known about an event is said in a fixed order — what is asked of you, how it stands — in its three forms: work in progress, a decision asked for, a result to accept", () => {
  const cards = part(main(frame("zh")), "wl-event-card");
  assert.deepEqual([...cards.matchAll(/data-event-card="([^"]+)"/gu)].map(match => match[1]), ["fix", "quote", "plan"]);
  const [live, decision, acceptance] = cards.split('<article class="work-card"').slice(1) as [string, string, string];
  for (const card of [live, decision, acceptance]) {
    assert.ok(card.indexOf("data-card-ask") < card.indexOf("work-card-now"), "该你做的 comes before 这件事现在怎样");
    // POLISH-46 (as rewritten): the column's order is what is asked of you, then how it stands; there is no 「到现在为止」 part.
    assert.deepEqual([...card.matchAll(/class="work-card-part (work-card-[a-z]+)/gu)].map(match => match[1]).slice(0, 2), ["work-card-ask", "work-card-now"]);
    assert.doesNotMatch(card, /到现在为止/u);
    assert.match(card, /data-event-park=/u, "every form can be parked in the side panel");
  }
  assert.match(live, /data-card-ask hidden>/u, "nothing is asked while it is only being worked on");
  assert.match(live, /class="work-card-quote">把首屏错位修了[\s\S]*data-level="1"[^>]*><button[^>]*data-task-open="t-fix"[\s\S]*class="work-task-row-step">运行测试 · 第 3\/4 步 · Workshop<[\s\S]*data-level="2"[^>]*><button[^>]*data-subtask-open="s-shots"/u, "the words asked, the task behind it with its step and who does it, and the step it gave a sub-agent under it");
  assert.equal(live.split(">停止<").length - 1, 1, "one way to stop the work: on its task's row");
  assert.match(decision, /data-card-ask>[\s\S]*data-task-decision="d-quote"[\s\S]*data-task-open="t-quote"/u, "the question heads the card, the task that asks stands below");
  assert.match(acceptance, /class="work-card-source"[\s\S]*已核对 v3[\s\S]*待你查看[\s\S]*>认可<[\s\S]*>请求修改<[\s\S]*>逐项审阅<[\s\S]*aria-label="在新标签页打开"[\s\S]*aria-label="添加到置物架"/u);
});

test("WLN-07, POLISH-22 (the parts): the page the platform draws for an event that has none of its own says what is asked first, then what its owner registered — its words and its facts — beside who registered it, how it stands and the tasks done for it", () => {
  const page = part(main(frame("zh")), "wl-event-page");
  assert.match(page, /<article class="work-event-page" data-event-card="quote" data-event-page>/u);
  const ask = page.indexOf("data-card-ask>"), own = page.indexOf("data-card-own>"), side = page.indexOf('class="work-event-page-side"');
  assert.ok(ask > 0 && own > ask && side > own, "asked of you, then the owner's part, then the facts column");
  assert.match(page.slice(ask, own), /data-task-decision="d-quote"[\s\S]*data-decision-answer="approve"[\s\S]*data-decision-answer="revise"[\s\S]*data-decision-answer="reject"/u);
  assert.equal((page.match(/mw-btn--primary/gu) ?? []).length, 1, "POLISH-51: one primary on the page, the first answer");
  assert.match(page.slice(own, side), /<p class="work-card-own-words">第一家 4\.2 万[^<]*<\/p><dl class="work-card-own-facts"><dt>截止<\/dt><dd title="周五 18:00">周五 18:00<\/dd><\/dl>/u, "the owner's own words and facts, as registered");
  assert.match(page.slice(side), /<dd data-fact-owner[^>]*>Checklist<\/dd>[\s\S]*<dd data-fact-state[^>]*>待决定<\/dd>[\s\S]*data-card-tasks>[\s\S]*data-task-open="t-quote"/u);
});

test("WLN-03: what goes with the next message stands in the product's own strip above the one composer", () => {
  const hand = part(main(frame("zh")), "wl-hand");
  assert.match(hand, /<div class="assistant-context-strip" role="group" aria-label="将随本次消息发送">/u);
  assert.equal([...hand.matchAll(/class="assistant-strip-chip"/gu)].length, 3);
  assert.equal([...hand.matchAll(/class="assistant-strip-act" aria-label="移除：[^"]+"/gu)].length, 3, "each can be left out");
});

test("POLISH-11, POLISH-18, POLISH-68, POLISH-69, WLN-07: the conversation is two columns — one line that names what is talked about with three keys, then only what was said; the information column's four tabs, one thing at a time; no tab row, no list in the conversation column", () => {
  for (const locale of ["zh", "en"] as const) {
    const dialogs = part(main(frame(locale)), "wl-dialog").split('<section class="assistant-panel"').slice(1);
    assert.equal(dialogs.length, 5, "a new conversation, a list, an event, a page that takes the words, disconnected");
    for (const dialog of dialogs) {
      assert.doesNotMatch(dialog, /assistant-tabbar|class="assistant-tab\b|data-assistant-tabs/u, "there is no tab row above the conversation");
      const head = dialog.slice(dialog.indexOf('<header class="assistant-head">'), dialog.indexOf("</header>"));
      assert.match(head, /<h2 class="assistant-head-title">[^<]+<\/h2><span class="assistant-head-note">[^<]+<\/span>/u, "the title line names what is talked about and whose it is");
      assert.deepEqual(tags(head, /<button class="dock-window-action"[^>]*>/gu).map(tag => attr(tag, "aria-label")), locale === "zh" ? ["最大化", "更多", "最小化"] : ["Maximize", "More", "Minimize"], "three keys: maximise, more, close");
      const mainColumn = dialog.slice(dialog.indexOf('class="assistant-main"'), dialog.indexOf('<aside class="assistant-side"'));
      assert.doesNotMatch(mainColumn, /class="work-lists"|class="work-event"|class="info-tab"/u, "the conversation column holds only what was said");
      const tabs = tags(dialog, /<button[^>]*class="info-tab"[^>]*>/gu);
      for (const tab of tabs) assert.equal(attr(tab, "role"), "tab");
      assert.deepEqual(tabs.map(tag => attr(tag, "data-info-tab")), ["info", "done", "now", "next"]);
      assert.equal(tabs.filter(tag => attr(tag, "aria-selected") === "true").length, 1, "one thing at a time");
      assert.deepEqual(tabs.map(tag => attr(tag, "tabindex")), tabs.map(tag => attr(tag, "aria-selected") === "true" ? "0" : "-1"), "the selected tab is the one stop of the row");
    }
    const [fresh, list, event, takes] = dialogs as [string, string, string, string, string];
    // A new conversation is no event yet: 信息 says how the place stands, and the tasks handed out from it.
    assert.match(fresh, /<aside class="assistant-side" data-info="info"[\s\S]*class="work-card work-place-card"[\s\S]*class="work-place-n" data-waits[\s\S]*data-place-list="now"[\s\S]*data-place-list="next"[\s\S]*data-place-list="done"[\s\S]*data-task-open="t-notes"/u);
    assert.doesNotMatch(fresh.slice(fresh.indexOf('<aside class="assistant-side"')), /data-event-card=/u);
    assert.match(list, /<aside class="assistant-side" data-info="now"[\s\S]*data-info-tab="now" aria-selected="true"[\s\S]*data-work-list-rows="now"/u, "a list takes the column while the conversation stays");
    assert.match(event, /class="assistant-head-mark"[^>]*><span class="work-event-mark"[\s\S]*<aside class="assistant-side" data-info="info"[\s\S]*data-event-card="quote"/u, "an event's conversation carries its owner's mark and its information");
    assert.match(takes, /class="assistant-main" data-page-takes>[\s\S]*<p class="assistant-page-takes"><span>[^<]+<\/span><button/u, "a page that takes the words itself says so once, with the way to ask the Assistant instead");
  }
});

test("every button in the specimens has a name, in both languages, and no key is shown raw", () => {
  for (const locale of ["zh", "en"] as const) {
    const html = main(frame(locale));
    for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gu)) {
      const text = match[2]!.replace(/<svg[\s\S]*?<\/svg>/gu, "").replace(/<[^>]+>/gu, "").trim();
      assert.ok(/ aria-label="[^"]+"/u.test(match[1]!) || text.length > 0, `unnamed button: ${match[0].slice(0, 160)}`);
    }
    assert.doesNotMatch(html, /workbench\.work-line/u);
    assert.doesNotMatch(html, /class="(?:task|reply|event-card)[-"]/u, "every class of these parts starts with work-");
  }
  const en = main(frame("en"));
  assert.match(en, /data-work-state data-state="run"[^>]*aria-label="2 in progress"/u);
  assert.match(en, /New event “Fix/u);
  assert.match(en, /A new conversation/u);
  assert.doesNotMatch(en.replace(/林夏|Lin Xia/gu, ""), /[一-鿿]/u, "the English frame has no Chinese left");
});

test("CSS Anchor Positioning in the workbench stylesheet only ever applies where the browser supports it", () => {
  const css = createWorkbenchRenderer({
    locale: {
      readText: key => key,
      currentLocale: () => "zh",
      htmlLang: () => "zh-CN",
      dateTimeLocale: () => "zh-CN",
      localeSwitchHref: () => "/",
    },
    desktop: { bootstrapScript: "" },
    catalogTextPacks: () => [],
  }).renderMolisWorkWorkbenchStylesheet();
  // Every CSS Anchor declaration in the stylesheet must live inside an @supports (anchor-name: ...) block.
  let withoutAnchorSupports = "";
  for (let i = 0; i < css.length; ) {
    const match = /^@supports\s*\(\s*anchor-name\s*:[^)]*\)\s*\{/u.exec(css.slice(i));
    if (match) {
      i += match[0].length;
      let depth = 1;
      while (i < css.length && depth > 0) {
        if (css[i] === "{") depth += 1;
        else if (css[i] === "}") depth -= 1;
        i += 1;
      }
    } else {
      withoutAnchorSupports += css[i];
      i += 1;
    }
  }
  assert.doesNotMatch(withoutAnchorSupports, /\b(?:anchor-name|position-anchor)\s*:|\banchor\(/u, "no CSS Anchor property or function leaks outside @supports (anchor-name: ...)");
});

test("a finished event's result goes to its one other place in one press, and to one of several through the menu", () => runWithLocale("zh", () => {
  const shelf = { place: "platform.shelf", title: "置物架", icon: "bookmark" }, cards = { place: "cards", title: "卡片夹", icon: "file" }, notes = { place: "notes", title: "笔记", icon: "file" };
  const card = (targets: (typeof shelf)[], placed?: string) => renderCardResult({ id: "event", preview: "", open: true, shelf: placed ? "done" : "", placed, targets, choosing: true });
  const places = (html: string) => [...html.matchAll(/ data-event-receive="([^"]*)"/gu)].map(match => match[1]);
  const two = card([shelf, cards]);
  assert.deepEqual(places(two), ["platform.shelf", "cards"]);
  assert.doesNotMatch(two, /data-event-receive-more|data-event-receive-menu/u, "one choice needs no menu");
  assert.match(bare(card([shelf, cards], "cards")), /data-event-receive="cards"[^>]*disabled|disabled[^>]*data-event-receive="cards"/u, "once placed it cannot be placed twice");
  const three = card([shelf, cards, notes]);
  assert.match(three, /data-event-receive-more="event"/u);
  assert.match(three, /data-event-receive-menu="event"[\s\S]*data-event-receive="cards"[\s\S]*data-event-receive="notes"/u);
}));

test("R-63 a name with underscores, stars or a leading number is not taken for Markdown", () => {
  const owner = { name: "Assistant", glyph: "sparkle" as const };
  for (const title of ["修一下 __init__.py 里的 __all__", "2024. 年度总结", "- 待定 - 名单", "# 频道", "给 *.ts 加检查"]) {
    const html = renderLineEvent({ id: "1", title, kind: "", owner, state: "wait", stateLabel: "", note: "**先**看 `README`" } as never);
    assert.ok(html.includes(`<span class="work-event-name">${title}</span>`), title);
    assert.ok(html.includes("先看 README"));
  }
  const command = "rm -rf `cat **/list.txt` && ls *.ts *.js";
  const decision = renderTaskDecision({ id: "d", task: "t", ask: command, changes: [], answers: ["approve"] } as never);
  assert.ok(decision.includes("rm -rf `cat **/list.txt` &amp;&amp; ls *.ts *.js"), "what is approved is what will run");
});

test("R-63 one line of a model's words loses the marks and keeps every word", () => {
  for (const [said, shown] of [["## 要点\n- 先看 **范围**\n- 再看 [说明](https://example.com/a_b)", "要点 先看 范围 再看 说明"], ["1. 甲\n2. 乙", "甲 乙"], ["2024. 总结", "2024. 总结"],
    ["改 `__init__.py` 和 a__b__c", "改 __init__.py 和 a__b__c"], ["5 ** 2 和 ~~旧~~ 新", "5 ** 2 和 旧 新"], ["```ts\nconst a = 1;\n```", "const a = 1;"]] as const) assert.equal(plainLine(said), shown);
});
