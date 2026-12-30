import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantCard, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import {
  agentQuestionHtml, assistantCardHtml, assistantOutcomeSteps, assistantStepRow, drawAssistantReply, questionErrors,
} from "@molis-ai/molis-work-app-local-host/testing";
import { assistantReviewHtml } from "@molis-ai/molis-work-app-workbench";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { cardInputValues, instantIn, questionAnswer } from "@molis-ai/molis-work-plugin-sdk";
import { pageText, withPageText } from "./fixtures/page-text.js";

// The Assistant's questions, action cards and next steps are drawn on the Host with the design system's shared parts
// (specs/ai-interaction-experience A1, H2); the page only binds them.
/** The opening tag of the option with this value inside the field with this id, whatever order its attributes are written in. */
const optionTag = (html: string, field: string, value: string) => html.slice(html.indexOf(`data-ix-field="${field}"`)).match(new RegExp(`<button[^>]*data-ix-option="${value}"[^>]*>`))?.[0] ?? "";
const say = pageText("zh");

test("SAI-07: Assistant renders empty peer notices in its page language", () => {
  for (const [locale, words] of [["zh", ["收到一条对话更新", "有人向这项子任务补充了输入"]], ["en", ["Conversation update received", "A person added input to this sub-task"]]] as const) {
    const shown = view("completed");
    shown.rounds[0]!.turns = [
      { turn_id: "peer", kind: "notice", text: "", notice: "peer-update", at: null },
      { turn_id: "input", kind: "notice", text: "", notice: "subagent-input", at: null },
      { turn_id: "report", kind: "notice", text: "Original report", at: null },
    ];
    drawAssistantReply({ view: shown }, { say: pageText(locale), drafts: () => ({}), card: () => "" });
    assert.deepEqual(shown.rounds[0]!.turns.map(turn => turn.text), [...words, "Original report"]);
  }
});

test("BL-360: Assistant review cards show only decisions the original owner still accepts", () => {
  const blocked = { available: false as const, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.authority-ended" } };
  const review: AssistantWorkView["reviews"][number] = { review_id: "r", version: "v1", decisions: { approve: blocked, reject: { available: true } }, run_id: "run", kind: "operation", summary: "保存页面", fields: [], requested_at: "" };
  const rejectOnly = withPageText("zh", [], () => assistantReviewHtml(review, say));
  assert.doesNotMatch(rejectOnly, /data-assistant-decision="approve"/);
  assert.match(rejectOnly, /data-assistant-decision="reject"/);
  assert.match(rejectOnly, /workbench.agent-review.authority-ended/);
  const closed = withPageText("zh", [], () => assistantReviewHtml({ ...review, decisions: { approve: blocked, reject: blocked } }, say));
  assert.doesNotMatch(closed, /data-assistant-decision/);
  assert.match(closed, /assistant-card-actions/);
});

test("a review card that cannot be read follows its decisions in place: the reason line comes and goes, and rejecting stays", () => {
  const closed = (key: string) => ({ available: false as const, code: "agent.review_not_permitted", reason: { owner: "workbench", key } });
  const shown = (decisions: AssistantWorkView["reviews"][number]["decisions"]) => {
    const review: AssistantWorkView["reviews"][number] = { review_id: "r", version: "v1", decisions, run_id: "run", kind: "operation", summary: "读不出来", fields: [], requested_at: "" };
    return { ...review, html: withPageText("zh", [], () => assistantReviewHtml(review, say)) };
  };
  const unreadable = shown({ approve: closed("workbench.agent-review.unreadable"), reject: { available: true } });
  const saving = shown({ approve: closed("workbench.agent-review.decision-saving"), reject: closed("workbench.agent-review.decision-saving") });
  // Only what the card's in-place update touches: its action row and its reason line.
  type Part = { innerHTML: string; replaceWith(next: Part): void };
  // A part taken from the new card's markup belongs to the page's card once it is put there.
  let place: (next: Part) => void = () => assert.fail("only the page's card is changed in place");
  const root = () => {
    let parts: Record<string, Part | undefined> = {};
    return { dataset: {}, isConnected: true, addEventListener() {}, querySelectorAll: () => [], querySelector: (selector: string) => parts[selector] ?? null,
      putHint(next: Part) { parts[".assistant-card-hint"] = next; },
      set innerHTML(html: string) {
        const part = (name: string, tag: string): Part | undefined => {
          const found = html.match(new RegExp(`<${tag} class="${name}"[^>]*>([\\s\\S]*?)</${tag}>`));
          return found ? Object.assign({ innerHTML: found[1]!, replaceWith(next: Part) { assert.ok(next, "there is a line to put in its place"); place(next); } },
            { contains: () => false, addEventListener() {}, querySelectorAll: () => [] }) : undefined;
        };
        parts = { ".assistant-card-actions": part("assistant-card-actions", "div"), ".assistant-card-hint": part("assistant-card-hint", "p") };
      } };
  };
  const document = { activeElement: null, createElement: () => { const content = root(); return { content, set innerHTML(html: string) { content.innerHTML = html; } }; } };
  const card = root(), text = (selector: string) => card.querySelector(selector)!.innerHTML;
  place = next => card.putHint(next);
  const { mountWorkReview } = assistantModule("review", { document }).createReview({ kit: {}, bindReviewCode() {} });
  const mounted = mountWorkReview(card, unreadable, { current: () => true, decide: async () => undefined, refresh() {}, error: assert.fail });
  assert.equal(text(".assistant-card-hint"), "");
  mounted.update(saving);
  assert.match(text(".assistant-card-hint"), /decision-saving/);
  assert.doesNotMatch(text(".assistant-card-actions"), /data-assistant-decision/);
  mounted.update(unreadable);
  assert.equal(text(".assistant-card-hint"), "");
  assert.match(text(".assistant-card-actions"), /data-assistant-decision="reject"/);
});

const questionnaire: AgentPendingQuestion = {
  pending_id: "pending-1", pending_revision: 2, kind: "questionnaire", prompt: "怎么安排<复盘>？", options: [], allows_free_text: false,
  questions: [
    { index: 0, prompt: "方式", type: "choice", required: true, multiple: false, allow_other: true,
      options: [{ index: 0, label: "一起复盘", description: "先对齐", recommended: true }, { index: 1, label: "异步审阅" }] },
    { index: 1, prompt: "材料", type: "choice", required: false, multiple: true, allow_other: false, options: [{ index: 0, label: "周报" }, { index: 1, label: "纪要" }] },
  ],
};

test("AC-21: a questionnaire is drawn as the shared question card, escaped, with the person's half-written answer in place", () => {
  const html = agentQuestionHtml(questionnaire, say, { q0: { picked: ["1"], other: "看情况" }, q1: ["0"] });
  assert.match(html, /data-ix-question="q-pending-1"/);
  assert.match(html, /mw-ix-kicker[^>]*><svg[^>]*data-mw-state="answer"/, "RING-07: the Host question carries the waiting state in its shared heading");
  assert.match(html, /怎么安排&lt;复盘&gt;？/, "the Runtime's words are shown as text, never as markup");
  assert.match(html, /data-ix-field="q0"[\s\S]*role="radiogroup"/, "one pick is a radio group");
  assert.match(html, /data-ix-option="1" role="radio" aria-checked="true"/, "the drafted pick is selected again");
  assert.match(html, /data-ix-option="0" role="radio" aria-checked="false"[\s\S]*推荐/, "the recommendation is marked, not picked");
  assert.match(html, /data-ix-other="q0"[^>]*value="看情况"|value="看情况"[^>]*data-ix-other="q0"/, "the drafted other answer is back");
  assert.match(html, /data-ix-field="q1"[\s\S]*data-ix-multiple/, "several picks are a plain group");
  assert.match(html, /<span class="mw-ix-optional">选填<\/span>/, "an optional question is marked");
  assert.match(html, /data-ix-action="answer"[^>]*type="submit"|type="submit"[^>]*data-ix-action="answer"/);
});

test("118-4: only a questionnaire whose every question is prefilled becomes one line per question; a recommendation is not an answer", () => {
  const choice = (index: number, extra: object = {}) => ({ index, prompt: `第 ${index} 题`, type: "choice" as const, required: true, multiple: false, allow_other: true,
    options: [{ index: 0, label: "东门", recommended: true }, { index: 1, label: "放映厅" }], ...extra });
  const ask = (...questions: ReturnType<typeof choice>[]): AgentPendingQuestion => ({ pending_id: "p3", kind: "questionnaire", prompt: "先对一下", options: [], allows_free_text: false, questions });
  const settled = agentQuestionHtml(ask(choice(0, { default: [0] }), choice(1, { default: [1] })), say);
  assert.equal(settled.match(/data-ix-ask /g)?.length, 2);
  assert.match(settled, /确认并继续/);
  assert.doesNotMatch(settled, /不改你的设置/, "whoever asks, the card alone cannot promise what an answer will be used for");
  assert.match(agentQuestionHtml(ask(choice(0, { default: [0] }), choice(1, { default: [1] })), say, { q0: { picked: ["1"], other: "" } }), /data-ix-answer[^>]*>放映厅</, "the person's draft is what the line says");
  for (const open of [ask(choice(0, { default: [0] }), choice(1)), ask(choice(0)), ask(choice(0, { default: [] }))]) {
    const html = agentQuestionHtml(open, say);
    assert.doesNotMatch(html, /data-ix-ask /, "one question without an answer keeps every control in sight");
    assert.match(html, /提交回答/);
  }

  // Only the Assistant is held to using such answers once; a plugin's Agent or work handed on may ask about something lasting.
  const line = (own: boolean, below = false) => {
    const shown = view("awaiting-input");
    if (!own) Object.assign(shown.work, { executor: { kind: "plugin", plugin_id: "coder" } });
    const asks = ask(choice(0, { default: [0] }));
    if (below) shown.delegated_questions = [{ ...asks, delegated_from: { work_id: "child", run_id: "run-9" } }]; else shown.rounds[0]!.awaiting_input = [asks];
    drawAssistantReply({ view: shown }, { say, drafts: () => ({}), card: () => "" });
    return /data-ix-note[^>]*>([^<]*)</.exec(((shown.delegated_questions ?? shown.rounds[0]!.awaiting_input)[0] as { html?: string }).html!)![1];
  };
  const goesOn = "提交回答后将继续执行本轮任务。";
  assert.deepEqual([line(true), line(false), line(true, true)], ["仅本次任务生效，不会更改你的设置。", goesOn, goesOn]);
});

test("AC-21: a plain question offers its options and words; a question that can no longer be answered says why and offers no answer", () => {
  const plain: AgentPendingQuestion = { pending_id: "p2", kind: "clarify", prompt: "要发给谁？", options: [{ value: "team", label: "团队" }], allows_free_text: true };
  const html = agentQuestionHtml(plain, say, { text: "只发给我" });
  assert.match(html, /data-ix-field="pick"/);
  assert.match(html, /data-ix-field="text"[\s\S]*只发给我<\/textarea>/);
  const closed = agentQuestionHtml({ ...plain, answerable: false, unavailable_reason: "这个问题已经过期" }, say);
  assert.match(closed, /data-ix-banner[^>]*>\s*<p data-ix-banner-text>这个问题已经过期/);
  assert.doesNotMatch(closed, /data-ix-action="answer"/);
  assert.match(closed, /mw-ix-kicker[^>]*><svg[^>]*data-mw-state="unavailable"/, "RING-07: an unavailable question does not still ask for an answer");
});

test("AC-21: what the card sends becomes the Runtime's answer: every question once, words before a pick, nothing for nothing", () => {
  assert.deepEqual(questionAnswer({ q0: { picked: ["1"], other: " 看情况 " }, q1: [] }), { answers: [{ question: 0, indexes: [1], other: "看情况" }, { question: 1, indexes: [] }] });
  assert.deepEqual(questionAnswer({ pick: ["team"], text: "" }), { text: "team" });
  assert.deepEqual(questionAnswer({ pick: ["team"], text: " 只发给我 " }), { text: "只发给我" });
  assert.equal(questionAnswer({ pick: [], text: "  " }), null);
  assert.equal(questionAnswer("q0"), null);
  assert.deepEqual(questionErrors([{ question: 0, reason: "required" }, { question: 1, reason: "wrong-shape" }], say),
    { q0: "请回答此题", q1: "请修改这道题的回答后再提交。" }, "each refused question gets a line beside its own field; a reason without its own words gets the general one");
});

test("AC-21: a page can embed the SDK answer reader without its module", () => {
  const read = runInNewContext(`(${questionAnswer.toString()})`) as typeof questionAnswer;
  assert.deepEqual(structuredClone(read({ q0: ["1", 2, null, "3"] })), { answers: [{ question: 0, indexes: [1, 3] }] });
  assert.deepEqual(structuredClone(read({ pick: ["team"] })), { text: "team" });
  assert.deepEqual(structuredClone(read({ text: " ok " })), { text: "ok" });
});

const card = (status: AssistantCard["status"], fields: AssistantCard["fields"] = []): AssistantCard => ({
  card_id: "card-1", revision: 3, run_id: "run-1", title: "新建待办", summary: "把「报销」记成待办", provider: "待办", capability_title: "新建待办", capability_id: "todo.items.create",
  effect: "local_write", fields, missing: [], status, created_at: "2026-10-13T00:00:00.000Z", updated_at: "2026-10-13T00:00:00.000Z" });

test("ASC-08 ASC-36: a completed operation exposes its protected result as navigation without an execution hook", () => {
  const presentation = { summary: "接入方案已准备", title: "知识库 <工作>", link: { label: "继续接入", href: "/settings/connections?setup=request-1&from=assistant" } };
  const html = assistantCardHtml({ ...card("done"), presentation }, say);
  assert.match(html, /知识库 &lt;工作&gt;/);
  assert.match(html, /<a href="\/settings\/connections\?setup=request-1&amp;from=assistant"[^>]*class="mw-btn mw-btn--primary mw-btn--sm"/);
  assert.doesNotMatch(html, /data-ix-action="result"|data-ix-action="run"/);
  const frozen = assistantCardHtml({ ...card("done"), presentation: { summary: "提供方结果 <raw>", link: { ...presentation.link, label: "workbench.assistant-card-view.dismiss" } } }, pageText("en"));
  assert.match(frozen, /提供方结果 &lt;raw&gt;/);
  assert.match(frozen, /<a[^>]*><span data-slot="button-label">workbench\.assistant-card-view\.dismiss<\/span><\/a>/, "even a provider label that matches a known key is original text");
  assert.match(frozen, /data-ix-status[^>]*>Done<\/p>/);
  const localizedCard: AssistantCard = {
    ...card("done"),
    presentation: {
      summary: "Done",
      summary_text: { owner: "workbench", key: "common.presentation.done" },
      link: { label: "Fallback", label_text: { owner: "workbench", key: "workbench.automation-adoption.open-kit" }, href: "/settings/kit" },
    },
  };
  const localizedEn = withPageText("en", [], () => assistantCardHtml(localizedCard, pageText("en")));
  assert.match(localizedEn, /<a[^>]*><span data-slot="button-label">View in Settings<\/span><\/a>/, "allowlisted link.label_text resolves in EN");
  const localizedZh = withPageText("zh", [], () => assistantCardHtml(localizedCard, say));
  assert.match(localizedZh, /<a[^>]*><span data-slot="button-label">在设置中查看<\/span><\/a>/, "allowlisted link.label_text resolves in ZH");
  for (const status of ["failed", "unknown", "running", "stale"] as const) {
    assert.doesNotMatch(assistantCardHtml({ ...card(status), presentation }, say), /<a\b[^>]*href=|继续接入/);
  }
  for (const href of ["javascript:alert(1)", "//outside.example", "/\\outside.example", "/\noutside.example"]) {
    assert.doesNotMatch(assistantCardHtml({ ...card("done"), presentation: { ...presentation, link: { label: "Open", href } } }, say), /<a\b[^>]*href=/);
  }
});

test("104-1b: a done card whose answer was cut short adds the platform's one sentence under the result", () => {
  const presentation = { summary: "拆分结果", text: "{\"steps\":[" };
  const note = /<p class="mw-ix-result__note" data-ix-result-note>([^<]*)<\/p>/;
  assert.equal(assistantCardHtml({ ...card("done"), presentation: { ...presentation, truncated: true } }, say).match(note)?.[1], say("common.model.answer-truncated"));
  assert.doesNotMatch(assistantCardHtml({ ...card("done"), presentation }, say), note);
});

test("RING-07: Host action headings distinguish execution states from irreversible effects", () => {
  const expected = { ready: "ready", running: "running", done: "done", failed: "failed", unknown: "verify", stale: "stale", dismissed: "cancelled", "needs-input": "answer" } as const;
  for (const status of Object.keys(expected) as Array<keyof typeof expected>) {
    const html = assistantCardHtml({ ...card(status), effect: "destructive" }, say);
    const header = html.slice(0, html.indexOf("</header>"));
    assert.match(header, new RegExp(`mw-ix-kicker[^>]*><svg[^>]*data-mw-state="${expected[status]}"`), status);
    assert.equal((header.match(/data-mw-state=/g) ?? []).length, 1, "the effect badge is a description, not another execution state");
    assert.match(header, /会修改数据，无法撤销/);
    assert.equal(/data-ix-action="run"/.test(html), ["ready", "needs-input", "failed"].includes(status), "the state mark does not change whether the action can run");
  }
});

test("113 W1-d: each of the five effects has its own word; a card stored with a value outside them draws no badge, never a blank word", () => {
  const badge = (effect: string) => { const html = assistantCardHtml({ ...card("ready"), effect: effect as never }, say); return html.slice(0, html.indexOf("</header>")); };
  assert.match(badge("exec"), /会在本机运行程序/);
  assert.match(badge("external_send"), /会发到外部，不能撤回/);
  for (const old of ["write", "irreversible"]) {
    const header = badge(old);
    assert.doesNotMatch(header, /undefined|workbench\.assistant-card-view\./u, old);
    assert.match(header, /<span class="mw-ix-badge" data-ix-badge><\/span>/u, old);
  }
});

test("AC-23: an open card is the shared operation card: the fields the person may change, the rest as exactly what runs, run or set aside", () => {
  const html = assistantCardHtml({ ...card("needs-input", [
    { key: "title", label: "标题", value: "报销", editable: false },
    { key: "list", label: "清单", value: "收件箱", editable: true, raw: "inbox", options: [{ value: "inbox", label: "收件箱" }, { value: "work", label: "工作" }] },
    { key: "due", label: "截止", value: "2026-10-20", editable: true, raw: "2026-10-20", input: "date" },
    { key: "remind_at", label: "提醒", value: "", editable: true, raw: "2026-10-20T16:30:00.000Z", input: "datetime" },
  ]), missing: [{ field: "due", question: "哪天截止？" }] }, say, "America/Los_Angeles");
  assert.match(html, /data-ix-operation="card-1"/);
  assert.match(optionTag(html, "list", "inbox"), /role="radio" aria-checked="true"/, "a declared choice is picked, its current value selected");
  assert.match(optionTag(html, "list", "work"), /aria-checked="false"/);
  assert.match(html, /<label id="card-1-due-label" for="card-1-due">哪天截止？<\/label>/, "a missing field is asked by its question");
  assert.match(html, /data-ix-field="due"[\s\S]*value="2026-10-20"/);
  assert.match(html, /data-ix-part="date"[^>]*value="2026-10-20"|value="2026-10-20"[^>]*data-ix-part="date"/, "a moment shows its day in the person's zone");
  assert.match(html, /value="09:30"/, "and its time there");
  assert.match(html, /GMT-7/, "and the zone it is read in");
  assert.match(html, /data-ix-preview[\s\S]*<dt>标题<\/dt><dd>报销<\/dd>/, "what the person cannot change shows as exactly what runs");
  assert.match(html, /data-ix-preview[\s\S]*data-ix-preview-actions[\s\S]*data-ix-action="run"[\s\S]*data-ix-action="dismiss"/, "run and set aside sit under everything that would run");
  assert.match(html, /data-ix-weekday aria-hidden="true">周二</, "a day shows its weekday from the start");
  assert.match(html, /会修改数据，可在原处撤销/, "its effect is named");
});

test("AC-23: a card that ran or went stale says how it stands; a stale one only offers to be prepared again, an unconfirmed one only to be put away", () => {
  const done = assistantCardHtml({ ...card("done"), outcome: { literal: "「报销」" } }, say);
  assert.match(done, /data-ix-status role="status">已完成：「报销」/);
  assert.doesNotMatch(done, /data-ix-action="run"/);
  const stale = assistantCardHtml({ ...card("stale"), outcome: { literal: "数据在建议之后变化了" } }, say);
  assert.match(stale, /data-ix-status role="status" data-tone="waiting">已失效：数据在建议之后变化了/);
  assert.match(stale, /data-ix-recovery[\s\S]*data-ix-action="redo"/);
  assert.doesNotMatch(stale, /data-ix-action="(run|dismiss)"/);
  // An unconfirmed outcome is never run again as it stands: the person, having checked at the owner's, only puts it away.
  const unknown = assistantCardHtml(card("unknown"), say);
  assert.match(unknown, /data-ix-action="dismiss"/);
  assert.doesNotMatch(unknown, /data-ix-action="(run|redo)"/);
  const page = assistantCardHtml({ ...card("ready"), from: { surface: builtinPluginUuid("todo"), title: "待办" }, source_object: { kind: "todo_item", id: "t1", title: "报销" } }, say);
  assert.match(page, /来自「待办」页面 · 选中自「报销」/, "a page's card says where it came from");
});

test("AC-23: a card's controls come back as the strings its input takes; a moment is the exact instant it names in the person's zone", () => {
  assert.deepEqual(cardInputValues({ list: ["work"], due: "2026-10-21", remind_at: { date: "2026-10-21", time: "09:30" }, note: { picked: [] }, cleared: { date: "", time: "" } }, "America/Los_Angeles"),
    { list: "work", due: "2026-10-21", remind_at: "2026-10-21T16:30:00.000Z", note: "", cleared: "" });
  assert.equal(cardInputValues({ at: { date: "2026-10-21", time: "25:00" } }, "UTC").at, "2026-10-21 25:00", "a time that names nothing goes as written, so the input's check says why");
  assert.equal(instantIn("2026-02-30", "09:00", "UTC"), null, "nor does a day the month does not have");
  assert.equal(instantIn("2026-10-21", "9:05", "UTC"), "2026-10-21T09:05:00.000Z", "an hour may be written with one digit");
  assert.equal(instantIn("2026-03-08", "02:30", "America/Los_Angeles"), null, "a time the clock skips names no instant");
  assert.equal(instantIn("2026-11-01", "12:00", "America/Los_Angeles"), "2026-11-01T20:00:00.000Z");
  assert.deepEqual(cardInputValues(["x"], "UTC"), {});
});

/** One round; the results given in `objects` are what it made. */
const view = (phase: string, extra: Partial<AssistantWorkView> = {}): AssistantWorkView => ({
  work: { work_id: "w1", executor: { kind: "assistant" } }, reviews: [], cards: [], objects: [],
  rounds: [{ run_id: "run-1", text: "整理周报", phase, awaiting_input: [], turns: [], activity: [], materials: [], context: null, started_at: "", ended_at: null,
    made: (extra.objects ?? []).filter(object => object.relation === "result").map(({ subject, title }) => ({ subject, title, revision: null, change: "created", call_ids: [] })) }],
  ...extra } as AssistantWorkView);

test("the closed Assistant side pane leaves the single-choice waiting question visible in the strip", () => {
  const shown = view("awaiting-input");
  const work = { ...shown.work, state: "waiting-input" as const };
  const prompt = "Which room should I book?";
  shown.rounds[0]!.awaiting_input = [{ ...questionnaire, prompt, questions: [{ index: 0, prompt, type: "choice", required: true,
    multiple: false, allow_other: false, options: [{ index: 0, label: "Small" }, { index: 1, label: "Large" }] }] }];
  const restored = structuredClone(shown) as AssistantWorkView & Partial<ReturnType<typeof assistantStepRow>>;
  drawAssistantReply({ view: restored }, { say, drafts: () => ({ "pending-1": { q0: ["1"] } }), card: () => "" });
  assert.deepEqual([...(restored.next_html ?? "").matchAll(/data-ix-step-id="([^"]*)"/g)].map(match => match[1]), ["question:pending-1"]);
  assert.equal(restored.has_waiting_step, true);
  const steps = assistantStepRow(shown, say);
  assert.ok(steps.next_html);
  assert.equal(steps.has_waiting_step, false, "single choices are answer buttons without an individual waiting flag");
  const stage = { dataset: {}, textContent: "" }, now = { textContent: "" };
  const strip = { hidden: true, dataset: {}, querySelector: (selector: string) => selector === "[data-assistant-strip-state]" ? stage : now };
  const { paintStrip } = assistantModule("strip").createStrip({
    island: { querySelector: () => strip }, panel: { hidden: false }, layout: { sideOpen: () => false },
    session: { curId: work.work_id, view: { ...shown, ...steps, work } }, WAITING: new Set([work.state]),
    display: {}, handback: { browserHeld: new Set() },
    workLabel: (item: AssistantWorkView["work"]) => item.pending_control ?? item.state, ringState: (state: string) => state,
  });
  paintStrip();
  assert.equal(strip.hidden, false);
  assert.equal(now.textContent, prompt);
  work.pending_control = "stopping";
  paintStrip();
  assert.equal(stage.textContent, "stopping");
  assert.equal(now.textContent, "", "the old question is not a next step while stopping");
});

test("FSS-36: Assistant next steps carry fixed words separately from original titles and options", () => {
  const raw = "From an action card", option = "原选项 <raw>", pending: AgentPendingQuestion = { ...questionnaire, pending_id: "one", prompt: raw,
    questions: [{ index: 0, prompt: raw, type: "choice", required: true, multiple: false, allow_other: false, options: [{ index: 0, label: option, recommended: true }] }] };
  const shown = view("running", { cards: [{ ...card("ready"), title: raw }, { ...card("unknown"), card_id: "needs-check", title: option }],
    delegated: [{ work_id: "child", title: raw, state: "waiting-input", follow_ups: 0, created_at: "2026-10-02T09:00:00.000Z" }] });
  shown.rounds[0]!.awaiting_input = [pending];
  const { next_all_html } = assistantStepRow(shown, pageText("en"));
  const encoded = /<template data-assistant-next-words="([^"]+)"><\/template>/.exec(next_all_html)?.[1];
  assert.ok(encoded);
  const words = new Map(JSON.parse(encoded.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">")));
  assert.deepEqual(words.get("question:one:q0:0"), { label: { key: "workbench.agent-next-steps.label-recommended", args: { label: option } } });
  assert.deepEqual(words.get("card:card-1:run"), { title: { key: "workbench.agent-next-steps.from-an-action-card" }, waiting: { key: "workbench.agent-next-steps.waiting-on-you" } });
  assert.deepEqual(words.get("card:needs-check"), { label: { key: "workbench.agent-next-steps.open-title-detail", args: { title: option } },
    title: { key: "workbench.agent-next-steps.from-an-action-card" }, waiting: { key: "workbench.agent-next-steps.waiting-on-you" } });
  assert.deepEqual(words.get("work:child"), { label: { key: "workbench.assistant-view-html.open-sub-task-waiting" }, waiting: { key: "workbench.assistant-view-html.waiting" } });
  assert.match(next_all_html, /data-ix-step-id="card:card-1:run" title="From an action card"[^>]*>[\s\S]+?<span data-ix-step-label>From an action card<\/span>/);
});

test("AC-23, SLOT-01: the outcome slot under the latest round derives from the work: open what it made, at most two, or send the same words again", () => {
  assert.deepEqual(assistantOutcomeSteps(view("failed"), say), [{ id: "retry", label: "用原消息重试", source: "整理周报" }]);
  const made = (id: string, title: string): AssistantWorkView["objects"][number] => ({ relation: "result", open: { surface: builtinPluginUuid("pages"), id }, state: "current", subject: { kind: "page", id }, title,
    recorded_revision: null, current_revision: null, recorded_at: "2026-10-13T00:00:00.000Z" });
  const steps = assistantOutcomeSteps(view("completed", { objects: [made("a", "周报"), made("b", "纪要"), made("c", "附件")] }), say);
  assert.deepEqual(steps.map(step => [step.id, step.label, step.primary]), [["open:page:a", "打开「周报」", undefined], ["open:page:b", "打开「纪要」", false]]);
  assert.deepEqual(assistantOutcomeSteps(view("running"), say), []);
  const later = view("completed", { objects: [made("a", "周报")] });
  later.rounds.push({ ...later.rounds[0]!, run_id: "run-2", text: "讲讲这个词", made: [] });
  assert.deepEqual(assistantOutcomeSteps(later, say), [], "what an earlier round made is not the latest round's outcome (decision 120)");
});

test("SLOT-01: the outcome slot follows whatever waits on the person; the row still shows three and folds the rest", () => {
  const made = (id: string): AssistantWorkView["objects"][number] => ({ relation: "result", open: { surface: builtinPluginUuid("pages"), id }, state: "current", subject: { kind: "page", id }, title: id,
    recorded_revision: null, current_revision: null, recorded_at: "2026-10-13T00:00:00.000Z" });
  const ids = (html: string) => [...html.matchAll(/data-ix-step-id="([^"]*)"/g)].map(match => match[1]);
  const done = view("completed", { cards: [card("ready")], objects: [made("a"), made("b"), made("c")] });
  assert.deepEqual(ids(assistantStepRow(done, say).next_all_html), ["card:card-1:run", "open:page:a", "open:page:b"], "the card that waits first, then two outcomes");
  const crowded = view("completed", { cards: done.cards, objects: done.objects,
    reviews: [{ review_id: "r1", version: "v1", decisions: { approve: { available: true }, reject: { available: true } }, run_id: "run-1", kind: "operation", summary: "删除「报销」", fields: [], requested_at: "" }] });
  const row = assistantStepRow(crowded, say);
  assert.equal(row.has_waiting_step, true);
  assert.deepEqual(ids(row.next_html), ["review:r1", "card:card-1:run", "open:page:a"]);
  assert.match(row.next_html, /data-ix-steps-more="1" data-secondary>另有 1 项</, "an outcome never pushes what waits out of the first three");
  const delegated = assistantStepRow(view("completed", { objects: done.objects, reviews: crowded.reviews,
    delegated: [{ work_id: "child-1", title: "查价格", state: "waiting-input", follow_ups: 0, created_at: "2026-10-02T09:00:00.000Z" }] }), say);
  assert.deepEqual(ids(delegated.next_all_html), ["review:r1", "work:child-1", "open:page:a", "open:page:b"]);
  assert.deepEqual(ids(delegated.next_html), ["review:r1", "work:child-1", "open:page:a"], "nor a sub-task that waits on the person");
  const delivered = assistantStepRow(view("completed", { objects: [made("data-waiting: design notes")] }), say);
  assert.ok(delivered.next_html, "there is an outcome to open");
  assert.equal(delivered.has_waiting_step, false, "the outcome's title cannot make the work wait");
  const shut = made("b"); delete shut.open;
  const missing = view("completed", { objects: [{ ...made("a"), state: "missing" }, shut] });
  assert.deepEqual(assistantOutcomeSteps(missing, say), [], "a result that is gone or cannot be opened is not a step");
});

// specs/ai-interaction-experience §15.11: the card that ran last puts its result in the outcome slot.
const RESULT = { summary: "接入方案已准备", title: "知识库", link: { label: "继续接入", href: "/settings/connections?setup=request-1" } };
const ranCard = (id: string, status: AssistantCard["status"], at: string, extra: Partial<AssistantCard> = {}): AssistantCard =>
  ({ ...card(status), card_id: id, updated_at: at, ...(status === "done" ? { presentation: RESULT } : {}), ...extra });
const roundMade: AssistantWorkView["objects"][number] = { relation: "result", open: { surface: builtinPluginUuid("pages"), id: "a" }, state: "current", subject: { kind: "page", id: "a" }, title: "周报",
  recorded_revision: null, current_revision: null, recorded_at: "2026-10-13T00:00:00.000Z" };
/** A work whose latest round began at 01:00 and is now `phase`, with these cards and one result of its own. */
const afterCards = (cards: AssistantCard[], phase = "completed"): AssistantWorkView => {
  const shown = view(phase, { cards, objects: [roundMade] });
  shown.rounds[0]!.started_at = "2026-10-13T01:00:00.000Z";
  return shown;
};

test("AC-06-1: the card's result offers its 「打开」 to the row, and the step presses exactly that control", () => {
  const done = ranCard("c1", "done", "2026-10-13T01:05:00.000Z");
  assert.deepEqual(assistantOutcomeSteps(afterCards([done]), say), [{ id: "card:c1:open", label: "打开「知识库」", source: "来自操作卡片" }]);
  assert.match(assistantCardHtml(done, say), /<a href="\/settings\/connections\?setup=request-1"[^>]*data-ix-press="open"[^>]*>[\s\S]*?继续接入/,
    "the card draws the control the step names, on the result's own link");
  const plain = assistantOutcomeSteps(afterCards([{ ...done, presentation: { ...RESULT, title: undefined } }]), say);
  assert.equal(plain[0]?.label, "打开「新建待办」", "a result without a title of its own is named by its card");
});

test("AC-06-2: only the card that ran last counts, and only when its result can be opened and the round is over", () => {
  const ids = (shown: AssistantWorkView) => assistantOutcomeSteps(shown, say).map(step => step.id);
  assert.deepEqual(ids(afterCards([ranCard("c1", "done", "2026-10-13T01:05:00.000Z"), ranCard("c2", "done", "2026-10-13T01:09:00.000Z")])), ["card:c2:open"], "the later of two");
  assert.deepEqual(ids(afterCards([ranCard("c1", "done", "2026-10-13T01:05:00.000Z"), ranCard("c2", "dismissed", "2026-10-13T01:09:00.000Z"), ranCard("c3", "stale", "2026-10-13T01:09:00.000Z")])),
    ["card:c1:open"], "a card put away or gone stale did not run");
  const failedLast = afterCards([ranCard("c1", "done", "2026-10-13T01:05:00.000Z"), ranCard("c2", "failed", "2026-10-13T01:09:00.000Z")]);
  assert.deepEqual(ids(failedLast), ["open:page:a"], "the card that ran last failed: no card result, the round's own comes");
  assert.ok([...assistantStepRow(failedLast, say).next_all_html.matchAll(/data-ix-step-id="([^"]*)"/g)].some(match => match[1] === "card:c2"), "the failed card is reached among what waits");
  assert.deepEqual(ids(afterCards([ranCard("c1", "unknown", "2026-10-13T01:05:00.000Z")])), ["open:page:a"], "nor an unconfirmed one");
  assert.deepEqual(ids(afterCards([ranCard("c1", "done", "2026-10-13T00:59:00.000Z")])), ["open:page:a"], "a card that ran before this round began is not its outcome");
  assert.deepEqual(ids(afterCards([ranCard("c1", "done", "2026-10-13T01:05:00.000Z", { presentation: { summary: "已建好" } })])), ["open:page:a"], "a result with nothing to open");
  for (const phase of ["running", "awaiting-input", "reconcile-required", "unknown"]) assert.deepEqual(ids(afterCards([ranCard("c1", "done", "2026-10-13T01:05:00.000Z")], phase)), [], phase);
  const stopped = afterCards([ranCard("c1", "done", "2026-10-13T01:05:00.000Z")], "stopped");
  assert.deepEqual(ids(stopped), ["card:c1:open"], "a round the person stopped is over too");
  assert.deepEqual(ids(afterCards([ranCard("c1", "done", "2026-10-13T01:05:00.000Z")], "failed")), ["retry"], "a failed round leaves the slot to its retry alone (context-program §21.9)");
  assert.deepEqual(ids({ ...stopped, rounds: [] }), ["card:c1:open"], "a page's card, with no round at all");
});

test("AC-06-3, SLOT-01: the card's result takes the outcome slot alone, after what waits, before the round's own result", () => {
  const ids = (html: string) => [...html.matchAll(/data-ix-step-id="([^"]*)"/g)].map(match => match[1]);
  const shown = afterCards([card("ready"), ranCard("c1", "done", "2026-10-13T01:05:00.000Z")]);
  assert.deepEqual(ids(assistantStepRow(shown, say).next_all_html), ["card:card-1:run", "card:c1:open"], "one outcome at a time: the round's 「周报」 waits for the next");
  assert.deepEqual(ids(assistantStepRow(afterCards([card("ready")]), say).next_all_html), ["card:card-1:run", "open:page:a"]);
});

test("FLOW-04, context-program flow 05: the row above the input puts what waits first, shows three and folds the rest; nothing in it re-runs an unknown result", () => {
  const busy = view("needs-check", { work: { work_id: "w1", state: "needs-check", executor: { kind: "assistant" } } as AssistantWorkView["work"],
    reviews: [{ review_id: "r1", version: "v1", decisions: { approve: { available: true }, reject: { available: true } }, run_id: "run-1", kind: "operation", summary: "删除「报销」", fields: [], requested_at: "" }],
    cards: [card("ready"), { ...card("unknown"), card_id: "card-2" }, { ...card("done"), card_id: "card-3" }],
    delegated: [{ work_id: "child-1", title: "查价格", state: "waiting-input", follow_ups: 0, created_at: "2026-10-02T09:00:00.000Z" }, { work_id: "child-2", title: "已收回", state: "waiting-input", follow_ups: 0, taken_back: true, created_at: "2026-10-02T09:00:00.000Z" }] });
  const { next_html, next_all_html } = assistantStepRow(busy, say);
  const ids = (html: string) => [...html.matchAll(/data-ix-step-id="([^"]*)"/g)].map(match => match[1]);
  assert.deepEqual(ids(next_all_html), ["review:r1", "card:card-1:run", "card:card-2", "check", "work:child-1"]);
  assert.deepEqual(ids(next_html), ids(next_all_html).slice(0, 3));
  assert.match(next_html, /data-ix-steps-more="2" data-secondary>另有 2 项</);
  assert.doesNotMatch(next_all_html, /card:card-2:run|card:card-3/, "an unknown card is only reached; a done one is not a step");
  assert.deepEqual(assistantStepRow(view("running"), say), { next_html: "", next_all_html: "", has_waiting_step: false });
});

test("AC-21, AC-23: a reply's views and cards are drawn wherever it carries them, with each question's draft", () => {
  const waiting = view("awaiting-input", { cards: [card("ready")] });
  waiting.rounds[0]!.awaiting_input = [questionnaire];
  const reply = { version: "v1", view: waiting };
  drawAssistantReply(reply, { say, drafts: () => ({ "pending-1": { q1: ["1"] } }), card: shown => `<card ${shown.card_id}>` });
  const drawn = waiting.rounds[0]!.awaiting_input[0] as AgentPendingQuestion & { html?: string };
  assert.match(optionTag(drawn.html ?? "", "q1", "1"), /aria-pressed="true"/, "the question is drawn with its draft");
  assert.match(optionTag(drawn.html ?? "", "q1", "0"), /aria-pressed="false"/);
  assert.equal((waiting.cards[0] as AssistantCard & { html?: string }).html, "<card card-1>");
  // FLOW-02, FLOW-01: two questions are only reached; the ready card's step is its own run button, by the card's title.
  const row = waiting as AssistantWorkView & Partial<ReturnType<typeof assistantStepRow>>;
  assert.equal(row.has_waiting_step, true);
  assert.deepEqual([...(row.next_html ?? "").matchAll(/data-ix-step-id="([^"]*)"/g)].map(match => match[1]), ["question:pending-1", "card:card-1:run"]);
  assert.match(row.next_html ?? "", /aria-label="下一步"/);
  assert.equal(row.next_all_html, row.next_html, "nothing folded, so unfolding shows the same");
  const single = { work_id: "w1", card: card("done") };
  drawAssistantReply(single, { say, drafts: () => ({}), card: () => "<drawn>" });
  assert.equal((single.card as AssistantCard & { html?: string }).html, "<drawn>", "a reply that carries one card gets it drawn");
});

test("AC-03: standalone and mixed text questions restore only their own card drafts", () => {
  const text = (index: number) => ({ index, prompt: "补充要求", type: "text" as const, required: true, options: [], multiple: false, allow_other: false });
  const words: AgentPendingQuestion = { pending_id: "w", kind: "question", prompt: "哪里坏了？", options: [], allows_free_text: true };
  const single = { ...questionnaire, pending_id: "t", questions: [text(0)] };
  const mixed = { ...questionnaire, pending_id: "m", questions: [...questionnaire.questions!, text(2)] };
  const drafts = { w: { text: "标签栏" }, t: { t0: "写个标题" }, m: { t2: "只读周报" } };
  for (const pending of [[words], [single], [mixed], [words, single, mixed]]) {
    const waiting = view("awaiting-input");
    waiting.work.draft = "尚未发送的消息";
    waiting.rounds[0]!.awaiting_input = structuredClone(pending);
    drawAssistantReply(waiting, { say, drafts: () => drafts, card: () => "" });
    for (const question of waiting.rounds[0]!.awaiting_input) {
      assert.ok("html" in question && typeof question.html === "string");
      const html = question.html;
      for (const [id, draft] of Object.entries(drafts)) {
        assert.equal(html.includes(Object.values(draft)[0]!), question.pending_id === id);
      }
      assert.equal(html.includes(waiting.work.draft), false);
      assert.equal("from_composer" in question || "draft_from_composer" in question, false);
    }
  }
});

// PAS-15: direct reads and long-poll/send envelopes project the latest raw words; stored facts do not acquire HTML.
test("PAS-15: reply projection redraws text and reviews in direct and wrapped views without trusting supplied HTML", () => {
  const raw = view("running");
  raw.rounds[0]!.turns = [{ turn_id: "t1", kind: "assistant", text: "**first**", at: "" }, { turn_id: "u1", kind: "user", text: "<b>person</b>", at: "" }];
  raw.reviews = [{ review_id: "r1", version: "v1", decisions: { approve: { available: true }, reject: { available: true } }, run_id: "run-1", kind: "text-edit", summary: "<not markup>", fields: [{ label: "改动", value: "+ saved" }], requested_at: "" }];
  const drawn = structuredClone(raw), ports = { say, drafts: () => ({}), card: () => "" };
  Object.assign(drawn.rounds[0]!.turns[0]!, { html: "<script>untrusted</script>" });
  drawAssistantReply(drawn, ports);
  const shown = drawn.rounds[0]!.turns[0] as { text: string; html?: string };
  assert.equal(shown.text, "**first**");
  assert.equal(shown.html, '<div class="assistant-rich"><p><strong>first</strong></p></div>');
  assert.equal("html" in drawn.rounds[0]!.turns[1]!, false);
  assert.match((drawn.reviews[0] as { html?: string }).html ?? "", /&lt;not markup&gt;/);
  shown.text += " second";
  drawAssistantReply({ version: "v2", view: drawn }, ports);
  assert.equal(shown.html, '<div class="assistant-rich"><p><strong>first</strong> second</p></div>');
  assert.equal("html" in raw.rounds[0]!.turns[0]!, false);
  assert.equal("html" in raw.reviews[0]!, false);
});
