import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_ASSISTANT_PROACTIVE, type ProactiveStatus } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { renderProactiveBody, renderProactiveSettings } from "../apps/workbench/src/settings-proactive.js";
import { draftToCopy, renderSuggestion } from "../apps/workbench/src/suggestion-parts.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const noop = () => {};
const flushed = () => new Promise<void>(resolve => setImmediate(resolve));

test("117-5 opening an unlisted look keeps it available but a later takeover makes it visible, with the more recent draft", async () => {
  const globals = { document: new EventTarget(), CustomEvent };
  const { createWorks } = assistantModule("works", globals), { listedWorks } = assistantModule("stage", { document: globals.document });
  const local = { work_id: "a", unlisted: true, revision: 1, draft: "留在这里", draft_revision: 3, state: "completed" };
  const session = { works: [local], curId: null, curEvent: null };
  const remote = { work_id: "a", revision: 2, draft: "", draft_revision: 1, state: "completed" };
  let taken = false;
  const list = createWorks({ host: { route: (path: string) => path }, api: async () => ({ items: taken ? [remote] : [], next_cursor: null }),
    session, island: { isConnected: true }, input: { value: "" }, heading: { drawHead: noop }, info: { paintSum: noop },
    paintList: noop, paintAim: noop, streaming: () => false });
  await list.loadWorks(true);
  assert.equal(list.problem(), undefined);
  assert.deepEqual([session.works.length, listedWorks(session.works).length], [1, 0]);
  taken = true;
  await list.loadWorks(true);
  await list.loadWorks(true);
  assert.deepEqual(structuredClone(listedWorks(session.works)), [{ ...remote, draft: local.draft, draft_revision: 3 }]);
});

test("117-5 coming back across midnight, the fourth hour or a failed request asks the Host again, staying put does not", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date("2026-12-30T15:55:00Z") });
  const document = Object.assign(new EventTarget(), { hidden: false }), at: number[] = [];
  const request = async (path: string) => {
    if (!path.endsWith("/arrive")) return { known: "a", suggestions: [] };
    at.push(Date.now());
    if (at.length === 4) return { look: false, hold: "looked" };
    if (at.length === 6) throw new Error("offline");
    return { look: true };
  };
  const { createSuggestions } = assistantModule("../suggestions/loader", { document, Date, setTimeout, clearTimeout, molisWorkRequest: request });
  createSuggestions({ route: (path: string) => path });
  const back = async (minutes: number) => {
    document.hidden = true; document.dispatchEvent(new Event("visibilitychange"));
    t.mock.timers.tick(minutes * 60_000);
    document.hidden = false; document.dispatchEvent(new Event("visibilitychange"));
    await flushed();
  };
  t.mock.timers.tick(1600); await flushed();
  await back(15); // 00:10 Shanghai
  await back(530); // 09:00
  await back(235); // 12:55, too soon
  await back(10); // 13:05
  await back(20); await back(1); // failed, then a new return
  t.mock.timers.tick(86_400_000); await flushed();
  assert.deepEqual(at.map(ms => new Date(ms + 8 * 3_600_000).toISOString().slice(11, 16)), ["23:55", "00:10", "09:00", "12:55", "13:05", "13:25", "13:26"]);
});

test("117-5 the queued banner waits through typing and a short pause before asking the Host", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const document = { hidden: false, hasFocus: () => true, querySelector: () => null };
  const { createSpeaker } = assistantModule("../suggestions/speak-up", { document, setInterval, clearInterval });
  const asked: string[] = [];
  const speaker = createSpeaker(async (lines: { id: string }[]) => { asked.push(...lines.map(x => x.id)); return []; });
  let typing = true;
  speaker.say([{ id: "waiting", words: "核对" }], { free: () => !typing });
  t.mock.timers.tick(3500);
  typing = false; t.mock.timers.tick(700);
  typing = true; t.mock.timers.tick(1400);
  assert.deepEqual(asked, []);
  typing = false; t.mock.timers.tick(2100);
  assert.deepEqual(asked, ["waiting"]);
});

test("117-5 before enabling, each language discloses model use, and only completed checks can report no suggestions", () => {
  for (const locale of ["zh", "en", "ja"] as const) {
    const packs = [...new Set(["zh", locale])].map(lang => shippedPagePack("workbench", lang)), text = pageTextForPacks(locale, packs);
    withPagePacks(locale, packs, () => {
      const status: ProactiveStatus = { today: { projects: 1, said: 0, tokens: 10, progress: "done", places: [] }, model: true, per_look: 10, kinds: [], places: [], paused_until: null, stopped: null };
      const off = renderProactiveSettings("") + renderProactiveBody(DEFAULT_ASSISTANT_PROACTIVE, status, "");
      const disclosure = off.indexOf(text("workbench.proactive.promise-model"));
      assert.ok(off.includes(text("workbench.proactive.about")) && disclosure >= 0 && disclosure < off.indexOf('data-proactive="on"'), locale);
      const empty = text("workbench.proactive.today-nothing", { projects: 1 });
      for (const [progress, key] of [["done", "workbench.proactive.today-nothing"], ["running", "workbench.proactive.today-running"],
        ["stopped", "workbench.proactive.today-stopped"], ["failed", "workbench.proactive.today-failed"], ["unknown", "workbench.proactive.today-unknown"]] as const) {
        const body = renderProactiveBody({ ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true }, { ...status, today: { ...status.today, progress } }, "");
        assert.equal(body.includes(empty), progress === "done", locale + " " + progress);
        if (progress !== "done") assert.ok(body.includes(text(key)), locale + " " + progress);
      }
    });
  }
});

test("117-5 returning while arrival is unresolved coalesces repeated returns without losing the last one", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const document = Object.assign(new EventTarget(), { hidden: false }), inFlight = Promise.withResolvers<void>();
  let asked = 0;
  const request = async (path: string) => {
    if (!path.endsWith("/arrive")) return { known: "a", suggestions: [] };
    if (++asked === 1) await inFlight.promise;
    return { look: false, hold: "looked" };
  };
  const { createSuggestions } = assistantModule("../suggestions/loader", { document, setTimeout, clearTimeout, molisWorkRequest: request });
  createSuggestions({ route: (path: string) => path });
  t.mock.timers.tick(1600);
  for (const hidden of [true, false, true, false]) {
    document.hidden = hidden; document.dispatchEvent(new Event("visibilitychange"));
  }
  assert.equal(asked, 1);
  inFlight.resolve(); await flushed();
  assert.equal(asked, 2);
});

test("117-5 a pending start offers the existing conversation without presenting a new task or old evidence", () => {
  const kind = { name: "核对", skill: { source: { kind: "plugin" as const, plugin_id: "pack" }, skill_id: "reconcile", install_id: "i" } };
  for (const locale of ["zh", "en", "ja"] as const) {
    const packs = [...new Set(["zh", locale])].map(lang => shippedPagePack("workbench", lang)), text = pageTextForPacks(locale, packs);
    withPagePacks(locale, packs, () => {
      for (const resume of ["started", "unconfirmed"] as const) {
        const card = renderSuggestion({ suggestion_id: "one", project_id: "project", said_at: new Date().toISOString(), kind,
          words: "核对入口", first_step: "修改旧通知", occasions: [], sources: [], resume, unspoken: false }, {});
        assert.equal(card.includes("修改旧通知"), false);
        assert.ok(card.includes(text("workbench.suggestions.resume")) && card.includes('data-suggestion="start"'));
        assert.equal(card.includes(text("workbench.assistant.error.pending-request")), resume === "unconfirmed");
      }
    });
  }
});

test("117-7 while the project stands open what changes is asked about once in a while, and again when the Host says it has settled", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date("2026-12-30T01:00:00Z") });
  const document = Object.assign(new EventTarget(), { hidden: false }), asked: [string, boolean][] = [], minute = 60_000;
  let answer: object = { look: true };
  const request = async (path: string, { body }: { body?: { opened?: boolean } } = {}) => {
    if (!path.endsWith("/arrive")) return { known: "a", suggestions: [] };
    asked.push([new Date().toISOString().slice(11, 16), body?.opened !== false]);
    return answer;
  };
  const { createSuggestions } = assistantModule("../suggestions/loader", { document, Date, setTimeout, clearTimeout, molisWorkRequest: request });
  createSuggestions({ route: (path: string) => path });
  const changes = async () => { document.dispatchEvent(new Event("molis-work:attention")); await flushed(); }, pass = async (minutes: number) => { for (let at = 0; at < minutes; at++) { t.mock.timers.tick(minute); await flushed(); } };
  await changes(); t.mock.timers.tick(1600); await flushed();
  assert.deepEqual(asked.splice(0), [["01:00", true]], "opened, and a change before that asks nothing");
  await pass(60);
  assert.deepEqual(asked.splice(0), [], "nothing changed, nothing is asked");
  answer = { look: false, hold: "settling", again_at: "2026-12-30T02:12:00.000Z" };
  for (let n = 0; n < 5; n++) await changes();
  await pass(1); assert.deepEqual(asked.splice(0), [["02:01", false]], "all that changed together is asked about once");
  await changes(); answer = { look: false, hold: "not_worth" }; await pass(20);
  assert.deepEqual(asked.splice(0), [["02:12", false]], "then when the Host said, however much changed meanwhile");
  answer = { look: false, hold: "said_enough" }; await changes(); await pass(1); asked.splice(0);
  for (let n = 0; n < 4; n++) { await changes(); await pass(10); }
  assert.equal(asked.length, 0, "a day that has said enough is not asked about at every change");
  document.hidden = true; await pass(30); await changes(); await pass(10);
  assert.equal(asked.length, 0, "nobody is there to tell");
  document.hidden = false; document.dispatchEvent(new Event("visibilitychange")); await flushed();
  assert.deepEqual(asked.map(([, opened]) => opened), [true]);
});

test("117-7 what changes while the Host is being asked, or in a project joined to the personal space, is asked about after", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date("2026-12-30T01:00:00Z") });
  const document = Object.assign(new EventTarget(), { hidden: false }), asked: string[] = [], waiting: ((answer: object) => void)[] = [];
  const request = async (path: string) => { if (!path.endsWith("/arrive")) return { known: "a", suggestions: [] }; asked.push(new Date().toISOString().slice(11, 16)); return await new Promise<object>(answer => waiting.push(answer)); };
  const { createSuggestions } = assistantModule("../suggestions/loader", { document, Date, setTimeout, clearTimeout, molisWorkRequest: request });
  let elsewhere = () => {};
  createSuggestions({ route: (path: string) => path, heardElsewhere: (run: () => void) => { elsewhere = run; } });
  const pass = async (minutes: number) => { for (let at = 0; at < minutes; at++) { t.mock.timers.tick(60_000); await flushed(); } }, answer = async () => { waiting.shift()!({ look: false, hold: "not_worth" }); await flushed(); await flushed(); };
  elsewhere(); t.mock.timers.tick(1600); await flushed();
  document.dispatchEvent(new Event("molis-work:attention")); await answer(); await pass(6);
  assert.deepEqual(asked.splice(0), ["01:00", "01:05"], "it came after the Host had read what changed");
  await answer(); await pass(20);
  assert.deepEqual(asked.splice(0), [], "and is asked about once");
  elsewhere(); await pass(1);
  assert.deepEqual(asked, ["01:27"]);
});

test("117-7 one put off, and one that reminds of something started, say so on the card in each language", () => {
  const kind = { name: "等待事项", skill: { source: { kind: "plugin" as const, plugin_id: "pack" }, skill_id: "follow-up", install_id: "i" } };
  const base = { suggestion_id: "one", project_id: "project", said_at: "2026-12-30T01:00:00.000Z", kind, words: "场地两天没回", first_step: "核对", occasions: [], sources: [], unspoken: false };
  for (const locale of ["zh", "en", "ja"] as const) {
    const packs = [...new Set(["zh", locale])].map(lang => shippedPagePack("workbench", lang)), text = pageTextForPacks(locale, packs);
    withPagePacks(locale, packs, () => {
      const plain = renderSuggestion(base, {}), back = renderSuggestion({ ...base, put_off: true }, {}), begun = renderSuggestion({ ...base, unfinished: { work_id: "w", title: "确认桌椅 <b>", state: "waiting", started_at: "2026-12-28T01:00:00.000Z" } }, {});
      assert.equal(plain.includes(text("workbench.suggestions.came-back")), false);
      assert.ok(back.includes(text("workbench.suggestions.came-back")) && back.includes(text("workbench.suggestions.start")), locale);
      assert.ok(begun.includes("确认桌椅 &lt;b&gt;") && begun.includes(text("workbench.suggestions.resume")) && begun.includes('data-suggestion="skip"'), locale);
      assert.equal(begun.includes(">" + text("workbench.suggestions.start") + "<"), false, "it is not begun a second time");
      const there = (over: object) => renderSuggestion({ ...base, sources: [{ subject: { kind: "event", id: "e" }, title: "主持彩排", elsewhere: { project_id: "p", title: "校庆 <b>", surface: "calendar", at: "2026-12-30T09:30:00.000Z", ...over } }] }, {});
      assert.ok(there({}).includes("校庆 &lt;b&gt;") && there({}).includes("30") && /\d:30/.test(there({})) && !/\d:30/.test(there({ all_day: true })), locale);
      assert.equal(there({}).includes(text("workbench.suggestions.source-unread")), false, "what its overview says was read");
    });
  }
});

test("117-7 the settings say project by project what came of the last look today", () => {
  const at = "2026-12-30T06:05:00.000Z", place = (title: string, over: object) => ({ project_id: title, title, at, said: 0, outcome: "done" as const, ...over });
  const status: ProactiveStatus = { today: { projects: 2, said: 0, tokens: 10, progress: "done", places: [place("甲 <i>", { quiet: "in_hand" }), place("乙", { quiet: "not_worth" }), place("丙", { said: 2 }), place("丁", { outcome: "running" }), place("戊", { outcome: "failed" }), place("己", { quiet: "too_little" })] }, model: true, per_look: 10, kinds: [], places: [], paused_until: null, stopped: null };
  for (const locale of ["zh", "en", "ja"] as const) {
    const packs = [...new Set(["zh", locale])].map(lang => shippedPagePack("workbench", lang));
    withPagePacks(locale, packs, () => {
      const body = renderProactiveBody({ ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true }, status, ""), lines = [...body.matchAll(/<span><b>(.*?)<\/b>(.*?)<\/span>/gu)].map(([, title, words]) => [title, words]);
      assert.deepEqual(lines.map(([title]) => title), ["甲 &lt;i&gt;", "乙", "丙", "丁", "戊", "己"]);
      assert.equal(new Set(lines.map(([, words]) => words)).size, 6, locale + ": each says something else");
      assert.ok(lines.every(([, words]) => words && !words.includes("{")), locale);
    });
  }
});

test("117-8 what was written ahead stands on the card with what is missing and what changed, as words and not as markup, in each language", () => {
  const kind = { name: "提前准备", skill: { source: { kind: "plugin" as const, plugin_id: "pack" }, skill_id: "prepare-ahead", install_id: "i" } };
  const base = { suggestion_id: "one", project_id: "project", said_at: "2026-12-30T01:00:00.000Z", kind, words: "周三例会没有议程", first_step: "起草议程", occasions: [], sources: [], unspoken: false };
  const draft = { title: "周三议程 <b>", text: "1. 入口", missing: ["预算 <i>"], next_step: "放进周三的例会", changed: ["名单 <u>", "来信"], written_at: "2026-12-30T01:00:00.000Z" };
  for (const locale of ["zh", "en", "ja"] as const) {
    const packs = [...new Set(["zh", locale])].map(lang => shippedPagePack("workbench", lang)), text = pageTextForPacks(locale, packs);
    withPagePacks(locale, packs, () => {
      const closed = renderSuggestion({ ...base, draft }, {}), open = renderSuggestion({ ...base, draft }, {}, true), whole = renderSuggestion({ ...base, draft: { ...draft, missing: [], changed: [] } }, {});
      for (const words of ["周三议程 &lt;b&gt;", "预算 &lt;i&gt;", "名单 &lt;u&gt;", "来信", "放进周三的例会", text("workbench.suggestions.draft-missing-n", { n: 1 })]) assert.ok(closed.includes(words), `${locale} ${words}`);
      assert.ok(!closed.includes("起草议程"), "it no longer says it will write what is written");
      assert.ok(!closed.includes("1. 入口"), "the text itself is set as a document once it is opened");
      assert.deepEqual([closed.includes(" inert"), open.includes(" inert"), open.includes('aria-expanded="true"')], [true, false, true]);
      assert.deepEqual([whole.includes("suggestion-draft-changed"), whole.includes("suggestion-draft-missing")], [false, false]);
      assert.ok(renderSuggestion(base, {}).includes("起草议程") && !renderSuggestion(base, {}).includes("suggestion-draft"));
      assert.ok(!/\{\w+\}/u.test(closed), locale);
    });
  }
});

test("117-8 who copies a correction gets the new wording as it was written, without the old one struck through above it", () => {
  const same = "# 议程\n\n1. 入口\n2. [名单](https://a.example)\n\n| 姓名 | 时间 |\n| --- | --- |\n| 王 | 17:30 |";
  for (const [text, copied] of [
    [same, same],
    ["~~17:30 在南门集合。~~\n\n17:30 在东门集合。", "17:30 在东门集合。"],
    ["## 提醒\n\n~~在南门集合。~~\n\n在东门集合。\n\n## 须知\n\n- ~~走南门~~\n- 走东门\n- 带手电", "## 提醒\n\n在东门集合。\n\n## 须知\n\n- 走东门\n- 带手电"],
    ["| 姓名 | 时间 |\n| --- | --- |\n| 王 | ~~17:00~~ 17:30 |", "| 姓名 | 时间 |\n| --- | --- |\n| 王 | 17:30 |"],
    ["~~旧~~ 新的写作 `~~原样~~`\n\n```\n~~代码~~\n```", "新的写作 `~~原样~~`\n\n```\n~~代码~~\n```"],
    ["约 3~~5 人", "约 3~~5 人"], ["~~只有旧的~~", "~~只有旧的~~"],
  ] as const) assert.equal(draftToCopy(text), copied);
});

test("117-8 what stands in the open list is told to have been seen, once", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const document = Object.assign(new EventTarget(), { hidden: false }), sent: { do: string; suggestion_ids: string[] }[] = [];
  const one = (id: string, over: object) => ({ suggestion_id: id, project_id: "p", said_at: "2026-12-30T01:00:00.000Z", kind: { name: "提前准备" }, words: id, first_step: "", occasions: [], sources: [], unspoken: false, ...over });
  const request = async (path: string, init?: { body?: { do: string; suggestion_ids: string[] } }) => {
    if (path.endsWith("/change")) { sent.push(init!.body!); return { ok: true }; }
    return path.endsWith("/arrive") ? { look: false, hold: "looked" } : { known: "a", suggestions: [one("a", { unseen: true }), one("b", {})] };
  };
  const { createSuggestions } = assistantModule("../suggestions/loader", { document, setTimeout, clearTimeout, molisWorkRequest: request });
  const list = createSuggestions({ route: (path: string) => path });
  t.mock.timers.tick(1600); await flushed(); await flushed();
  assert.deepEqual(sent, [], "one in a closed list was not before anybody");
  list.opened(); await flushed(); await flushed();
  list.closed(); list.opened(); await flushed(); await flushed();
  assert.deepEqual(structuredClone(sent), [{ do: "seen", suggestion_ids: ["a"] }]);
});
