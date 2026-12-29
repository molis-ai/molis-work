import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { INTERACTION_CLIENT_SCRIPT, INTERACTION_CLIENT_SCRIPT_TYPED_DATES, renderInteractionQuestion, type createInteractionClient } from "@molis-ai/molis-work-design-system";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { questionAnswer, questionProblems } from "@molis-ai/molis-work-plugin-sdk";
import { agentQuestionHtml } from "../apps/local-host/src/agent-question-card.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const question: AgentPendingQuestion = { pending_id: "ask", kind: "questionnaire", prompt: "When?", options: [], allows_free_text: false,
  questions: [{ index: 0, type: "datetime", prompt: "Start", required: true, options: [], multiple: false, allow_other: false, default: "2026-03-08T05:30Z" }] };

function localClock(t: TestContext, tz = "America/New_York") {
  const saved = process.env.TZ;
  process.env.TZ = tz;
  t.after(() => { if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved; });
}
function draw(draft?: { date: string; time: string }, locale = "en") {
  const packs = [shippedPagePack("workbench", locale)];
  return runWithLocale(locale, () => withPagePacks(locale, packs, () => agentQuestionHtml(question, pageTextForPacks(locale, packs), draft ? { w0: draft } : {})));
}
function zoneIn(html: string) {
  const labels = [...html.matchAll(/<span class="mw-ix-zone">([^<]*)<\/span>/g)];
  assert.equal(labels.length, 1);
  return labels[0]![1]!;
}

// Keep the renderer's own time inputs and label. Drive the same embedded client as the workbench without a browser.
function mount(html: string, script = INTERACTION_CLIENT_SCRIPT_TYPED_DATES, lang = "en") {
  const listeners = new Map<string, (event: { target: object }) => void>();
  const document = { documentElement: { lang }, activeElement: null as object | null };
  const zone = { textContent: zoneIn(html) }, weekday = { textContent: "" };
  class Input {
    value: string;
    dataset: { ixPart: string; ixLocalZone?: string };
    constructor(part: string) {
      const tag = new RegExp('<input[^>]*data-ix-part="' + part + '"[^>]*>').exec(html)?.[0];
      assert.ok(tag);
      this.value = /value="([^"]*)"/.exec(tag)![1]!;
      this.dataset = { ixPart: part, ixLocalZone: /data-ix-local-zone="([^"]*)"/.exec(tag)?.[1] };
    }
    closest(selector: string): object | null {
      return selector === "[data-ix-field]" ? field : selector === "[data-ix-date]" && this === date ? dateBox : null;
    }
    matches() { return false; }
  }
  const date = new Input("date"), time = new Input("time");
  const dateBox = { querySelector: (key: string) => key === "input" ? date : key === "[data-ix-weekday]" ? weekday : null };
  const nodes: Record<string, object> = { "[data-ix-date]": dateBox, '[data-ix-part="date"]': date, '[data-ix-part="time"]': time, ".mw-ix-zone": zone };
  const field = { dataset: { ixField: "w0" }, querySelector: (key: string) => nodes[key] ?? null, querySelectorAll: () => [] };
  const root = { ownerDocument: document, querySelectorAll: (key: string) => key === "[data-ix-field]" ? [field] : [],
    addEventListener: (name: string, listen: (event: { target: object }) => void) => listeners.set(name, listen) };
  const create = runInNewContext(script, { document, HTMLInputElement: Input }) as typeof createInteractionClient;
  const client = create(root as never, {});
  const type = (target: Input, value: string) => { target.value = value; listeners.get("input")!({ target }); };
  return { zone, date, time, type, document, client, answer: () => questionAnswer(client.read()) };
}

test("AC-27-7: the initial local label and the draft follow the entered minute on each clock-change day", t => {
  localClock(t);
  for (const locale of ["en", "zh", "ja"]) {
    const label = (iso: string, offset: string) => {
      const name = new Intl.DateTimeFormat(locale, { timeZoneName: "long" }).formatToParts(new Date(iso)).find(part => part.type === "timeZoneName")!.value;
      return locale === "en" ? `${name} (UTC${offset})` : `${name}（UTC${offset}）`;
    };
    const initial = draw(undefined, locale);
    assert.equal(zoneIn(initial), label("2026-03-08T05:30Z", "-5"));
    const live = mount(initial, INTERACTION_CLIENT_SCRIPT_TYPED_DATES, locale);
    live.type(live.time, "03:30");
    assert.equal(live.zone.textContent, label("2026-03-08T07:30Z", "-4"));
    assert.equal(zoneIn(draw({ date: "2026-11-01", time: "0:30" }, locale)), label("2026-11-01T04:30Z", "-4"));
    assert.equal(zoneIn(draw({ date: "2026-11-01", time: "02:30" }, locale)), label("2026-11-01T07:30Z", "-5"));
  }
});

test("AC-27-7: date, time and draft writes use the actual controls and agree with the local answer", t => {
  localClock(t);
  const { zone, date, time, type, document, client, answer } = mount(draw({ date: "2026-01-12", time: "0:30" }));
  const check = (value: string, offset: string) => {
    assert.deepEqual(answer(), { answers: [{ question: 0, value }] });
    assert.ok(zone.textContent.endsWith(`(UTC${offset})`), zone.textContent);
  };
  check("2026-01-12T00:30-05:00", "-5");
  type(date, "2026-07-12");
  check("2026-07-12T00:30-04:00", "-4");
  type(date, "2026-03-08");
  check("2026-03-08T00:30-05:00", "-5");
  type(time, "02:30");
  const gap = answer();
  assert.ok(gap && "answers" in gap);
  assert.deepEqual(questionProblems(question.questions!, gap.answers), [{ question: 0, reason: "bad-date" }]);
  assert.equal(time.value, "02:30");
  assert.equal(zone.textContent.includes("UTC"), false);
  type(time, " 3:00 ");
  check("2026-03-08T03:00-04:00", "-4");
  assert.equal(time.value, " 3:00 ");
  document.activeElement = time;
  client.write({ w0: { date: "2026-11-01", time: "00:30" } });
  check("2026-11-01T03:00-05:00", "-5");
  document.activeElement = null;
  client.write({ w0: { date: "2026-11-01", time: "00:30" } });
  check("2026-11-01T00:30-04:00", "-4");
  type(time, "01:30");
  check("2026-11-01T01:30-04:00", "-4");
  type(time, "02:00");
  check("2026-11-01T02:00-05:00", "-5");
  type(date, "2026-13-");
  assert.equal(zone.textContent.includes("UTC"), false);
  assert.equal(zoneIn(draw({ date: "2026-13-12", time: "09:00" })).includes("UTC"), false);
});

test("AC-27-7: fractional local offsets stay accurate and fixed labels on another card never change", t => {
  localClock(t, "Asia/Kathmandu");
  assert.ok(zoneIn(draw({ date: "", time: "" })).endsWith("(UTC+5:45)"));
  const here = mount(draw(), INTERACTION_CLIENT_SCRIPT);
  here.type(here.time, "10:00");
  assert.ok(here.zone.textContent.endsWith("(UTC+5:45)"));
  assert.deepEqual(here.answer(), { answers: [{ question: 0, value: "2026-03-08T10:00+05:45" }] });
  const fixed = mount(renderInteractionQuestion({ id: "fixed", kicker: "Confirm", title: "When?", fields: [
    { id: "w0", label: "Start", control: { kind: "datetime", date: "2026-03-08", time: "10:00", zone: "UTC−07:00" } }], footer: { note: "", actions: [] } }));
  fixed.type(fixed.date, "2026-07-01");
  fixed.type(fixed.time, "07:15");
  assert.equal(fixed.zone.textContent, "UTC−07:00");
  fixed.client.write({ w0: { date: "2026-01-01", time: "11:00" } });
  assert.equal(fixed.zone.textContent, "UTC−07:00");
});
