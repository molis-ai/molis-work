import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { bindActions } from "../apps/workbench/src/browser/onboarding/actions.js";
import { askView } from "../apps/workbench/src/browser/onboarding/ask.js";
import { createFlow } from "../apps/workbench/src/browser/onboarding/flow.js";
import { materialsView } from "../apps/workbench/src/browser/onboarding/materials.js";
import { modelView, talkView } from "../apps/workbench/src/browser/onboarding/talk.js";
import { createSelection } from "../apps/workbench/src/browser/onboarding/selection.js";
import { Choices, createSaves, journeyRequests, Page, Progress, Selection, type Journey } from "../apps/workbench/src/browser/onboarding/state.js";
import { installPageClientText, pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const first = "Keep  these words\n原来的要求", later = "Still  writing\n未提交";
type Message = { text: string; request_id: string };

// The page's own inputs and presses, its real selection queue and conversation. Only the Host and the frame are stand-ins.
function round(t: TestContext, locale = "en", tidy = true) {
  const packs = [shippedPagePack("workbench", locale)], word = pageTextForPacks(locale, packs);
  t.after(installPageClientText(locale, packs));
  const original: Journey = { id: "round", project_id: tidy ? "p" : "", existing: tidy, project_title: "Example", phase: "selecting", sources: [], model: null, summary: null, error: null };
  const saved: (string | undefined)[] = [], sent: Message[] = [];
  const api = {
    save: async () => {}, reopen: async () => structuredClone(original),
    say: async (_body: Message): Promise<Journey> => ({ ...original, phase: "arranging" }),
  };
  const frame = new EventTarget();
  const globals = {
    document: { body: { dataset: { onboardingMode: "new-project" } }, addEventListener() {}, hidden: false },
    window: { addEventListener() {}, setTimeout: () => 1_000_001 },
    location: { search: "?journey=round" + (tidy ? "&project=p&tidy" : "") },
    molisWorkRequest: Object.assign(async (path: string, { body }: { body: Message & { wish?: string } }) => {
      if (path === "/api/onboarding/context/round/selection") {
        saved.push(body.wish); await api.save(); return { ...original, wish: body.wish };
      }
      if (path.endsWith("/say")) { sent.push(body); return api.say(body); }
      if (path === "/api/onboarding/context/round/reopen") return api.reopen();
      throw new Error("Unexpected request " + path);
    }, { text: (error: Error) => error.message }),
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  const selection = new Selection(), page = new Page(), saves = createSaves(selection);
  page.tidy = tidy;
  selection.journey = structuredClone(original);
  selection.config.ai_available = true;
  const base = { page, selection, saves, requests: journeyRequests(selection), progress: new Progress(), choices: new Choices(),
    sources: createSelection(selection, false), render() {}, firstRun: false, installWords: async () => false, sessions: {}, directories: {}, store: {} };
  const flow = createFlow(base as unknown as Parameters<typeof createFlow>[0]);
  const host = { ...base, ...flow, frame, app: frame, flow, welcome: { endTyping: () => false }, uploads: {} };
  bindActions(host as unknown as Parameters<typeof bindActions>[0]);
  const emit = (event: string, target: object) => frame.dispatchEvent(Object.defineProperty(new Event(event), "target", { value: target }));
  const type = (value: string) => emit("input", { id: "ob-wish", value, dataset: {} });
  const click = (dataset: { action: string } | { wish: string }) => {
    const button = { dataset, closest: (selector: string): object | null => selector === "button" ? button : null };
    emit("click", button);
  };
  return { api, word, selection, page, host, flow, saved, sent, type, click, begin: () => click({ action: "begin" }),
    html: () => askView(host, null).left, quick: word("workbench.arrange.tidy.finish"), other: word("workbench.arrange.tidy.slim") };
}

for (const locale of ["zh", "en", "ja"]) {
  test("tidying a project never replaces typed words with a suggestion in " + locale, async t => {
    const view = round(t, locale);
    assert.ok(view.html().includes(view.quick));
    view.type(first);
    assert.ok(!view.html().includes(view.quick));
    view.click({ wish: view.quick }); await setImmediate();
    assert.equal(view.selection.journey?.wish, first);
    assert.equal(view.sent.length, 0);
    view.begin(); await setImmediate();
    assert.deepEqual(view.sent.map(message => message.text), [first]);
  });

  test("only the first shortcut can start while its selection is saving in " + locale, async t => {
    const view = round(t, locale), wait = Promise.withResolvers<void>();
    view.api.save = () => wait.promise;
    view.type(first); view.type("");
    assert.ok(view.html().includes(view.quick) && view.html().includes(view.other));
    view.click({ wish: view.quick }); await setImmediate();
    view.click({ wish: view.other });
    wait.resolve(); await setImmediate();
    assert.deepEqual(view.saved, [view.quick]);
    assert.deepEqual(view.sent.map(message => message.text), [view.quick]);
    assert.equal(view.selection.journey?.wish, view.quick);
  });

  for (const revert of [false, true]) test("editing while Start is saving requires another press" + (revert ? " even after reverting" : "") + " in " + locale, async t => {
    const view = round(t, locale, false), wait = Promise.withResolvers<void>();
    view.api.save = () => wait.promise;
    view.type(first); view.begin(); await setImmediate();
    assert.deepEqual(view.saved, [first]);
    view.type(later); if (revert) view.type(first);
    wait.resolve(); await setImmediate();
    const latest = revert ? first : later;
    assert.equal(view.sent.length, 0);
    assert.equal(view.page.at, "ask");
    assert.equal(view.selection.journey?.wish, latest);
    assert.equal(view.saved.at(-1), latest);
    assert.ok(view.html().includes(view.word("workbench.arrange.ask.changed")));
    view.begin(); await setImmediate();
    assert.deepEqual(view.sent.map(message => message.text), [latest]);
  });
}

test("a selection failure leaves the latest wish in place for a deliberate next press", async t => {
  const view = round(t), wait = Promise.withResolvers<void>();
  view.api.save = () => wait.promise;
  view.type(first); view.begin(); await setImmediate();
  view.type(later); wait.reject(new Error("offline")); await setImmediate();
  assert.equal(view.sent.length, 0);
  assert.ok(view.html().includes(later));
  view.api.save = async () => {};
  view.begin(); await setImmediate();
  assert.deepEqual(view.sent.map(message => message.text), [later]);
});

test("reopening a failed selection cannot undo an edit while it was waiting", async t => {
  const view = round(t), wait = Promise.withResolvers<Journey>();
  const latest = view.selection.journey!;
  view.api.reopen = () => wait.promise;
  latest.phase = "failed";
  view.type(first); view.begin(); await setImmediate();
  view.type(later);
  wait.resolve({ ...latest, phase: "selecting", wish: first }); await setImmediate();
  assert.equal(view.sent.length, 0);
  assert.equal(view.page.at, "ask");
  assert.equal(view.selection.journey?.wish, later);
  assert.equal(view.saved.at(-1), later);
});

for (const change of [{ id: "next" }, { project_id: "q" }]) test("a selection receipt cannot submit in a different " + Object.keys(change)[0], async t => {
  const view = round(t), wait = Promise.withResolvers<void>();
  view.api.save = () => wait.promise;
  view.type(first); view.begin(); await setImmediate();
  view.selection.journey = { ...view.selection.journey!, ...change, wish: later };
  wait.resolve(); await setImmediate();
  assert.equal(view.sent.length, 0);
  assert.equal(view.page.at, "ask");
  assert.equal(view.selection.journey?.wish, later);
});

test("an edit made while entering the materials review keeps the wish and the chosen source on the first step", async t => {
  const view = round(t, "en", false), wait = Promise.withResolvers<void>();
  view.selection.journey!.sources = [{ kind: "browser", selected: true, text: "A local excerpt" }];
  view.api.save = async () => { if (view.saved.length === 2) await wait.promise; };
  view.type(first); view.begin(); await setImmediate();
  assert.equal(view.saved.length, 2);
  view.type(later);
  wait.resolve(); await setImmediate();
  assert.equal(view.sent.length, 0);
  assert.equal(view.page.at, "ask");
  assert.equal(view.selection.journey?.previewed, false);
  assert.equal(view.selection.source("browser")?.text, "A local excerpt");
  assert.equal(view.saved.at(-1), later);
  view.begin(); await setImmediate();
  assert.equal(view.page.at, "materials");
  assert.equal(view.sent.length, 0);
});

for (const locale of ["zh", "en", "ja"]) test("only Retry repeats the unconfirmed request with its original identity and exact words in " + locale, async t => {
  const view = round(t, locale), wait = Promise.withResolvers<Journey>();
  const opened = { ...view.selection.journey!, phase: "arranging" as const };
  view.api.say = async () => {
    if (view.sent.length === 1) throw new Error("Receipt lost");
    return wait.promise;
  };
  view.type(first); view.begin(); await setImmediate();
  assert.equal(view.page.at, "talk");
  assert.ok(view.page.error);
  assert.equal(view.sent.length, 1);
  assert.ok(view.sent[0]?.request_id);
  view.click({ action: "again" }); view.click({ action: "again" }); await setImmediate();
  assert.deepEqual(view.sent, Array(2).fill({ text: first, request_id: view.sent[0].request_id }));
  wait.resolve(opened); await setImmediate();
  assert.equal(view.page.error, "");
  assert.equal(view.selection.journey?.wish, first);
  await view.flow.tell(first);
  assert.notEqual(view.sent[2]?.request_id, view.sent[0].request_id);
});

test("the next explicit Start after editing back to the same words is a new request", async t => {
  const view = round(t);
  const say = view.api.say;
  view.api.say = async () => { throw new Error("Not started"); };
  view.type(first); view.begin(); await setImmediate();
  view.click({ action: "back" }); await setImmediate();
  view.type(later); view.type(first);
  assert.equal(view.sent.length, 1);
  view.api.say = say;
  view.begin(); await setImmediate();
  assert.deepEqual(view.sent.map(message => message.text), [first, first]);
  assert.notEqual(view.sent[0]?.request_id, view.sent[1]?.request_id);
});

for (const change of [{ id: "another" }, { project_id: "q" }]) {
  test("Retry cannot send a previous request into a new " + Object.keys(change)[0], async t => {
    const view = round(t);
    view.api.say = async () => { throw new Error("Receipt lost"); };
    view.type(first); view.begin(); await setImmediate();
    view.selection.journey = { ...view.selection.journey!, ...change, wish: later };
    view.click({ action: "again" }); await setImmediate();
    assert.equal(view.sent.length, 1);
    assert.equal(view.selection.journey?.wish, later);
  });

  test("a late conversation receipt cannot replace the current " + Object.keys(change)[0], async t => {
    const view = round(t), wait = Promise.withResolvers<Journey>(), previous = view.selection.journey!;
    view.api.say = () => wait.promise;
    view.type(first); view.begin(); await setImmediate();
    const next = { ...previous, ...change, wish: later };
    view.selection.journey = next;
    wait.resolve({ ...previous, phase: "arranging" }); await setImmediate();
    assert.equal(view.selection.journey, next);
    assert.equal(view.sent.length, 1);
  });
}

test("a retry of a follow-up in the existing conversation cannot land on a different conversation", async t => {
  const view = round(t);
  const current = view.selection.journey!;
  current.phase = "arranging";
  current.arrangement = { target: "project", work_id: "original", proposal: null };
  view.page.at = "talk";
  view.api.say = async () => { throw new Error("Receipt lost"); };
  await view.flow.tell(later);
  view.click({ action: "again" }); await setImmediate();
  assert.equal(view.sent[0]?.text, later);
  assert.deepEqual(view.sent[1], view.sent[0]);
  current.arrangement.work_id = "another";
  view.click({ action: "again" }); await setImmediate();
  assert.equal(view.sent.length, 2);
});

test("the original request survives a lost receipt even if the first press created the conversation", async t => {
  const view = round(t);
  const current = view.selection.journey!;
  view.api.say = async () => { throw new Error("Receipt lost"); };
  view.type(first); view.begin(); await setImmediate();
  current.arrangement = { target: "project", work_id: "created", proposal: null };
  current.phase = "arranging";
  view.api.say = async () => current;
  view.click({ action: "again" }); await setImmediate();
  assert.deepEqual(view.sent[1], view.sent[0]);
  assert.equal(view.selection.journey?.arrangement?.work_id, "created");
  assert.equal(view.page.error, "");
});

for (const locale of ["zh", "en", "ja"]) {
  test("the cost is visible before a tidy shortcut even with an empty field in " + locale, t => {
    const view = round(t, locale);
    assert.ok(view.html().includes(view.quick));
    assert.ok(view.html().includes(view.word("workbench.scene.cost")));
    assert.equal(view.sent.length, 0);
  });

  test("only model and service steps show the charge notice, before acting in " + locale, t => {
    const view = round(t, locale, false), { host, selection, page } = view;
    const cost = view.word("workbench.scene.cost");
    assert.ok(!view.html().includes(cost));
    view.type(first);
    assert.ok(view.html().includes(cost));
    selection.journey!.sources = [{ kind: "browser", selected: true, text: "Local sample" }];
    assert.ok(materialsView(host, "").left.includes(cost));
    selection.config.ai_available = false;
    assert.ok(!modelView(host).left.includes(cost));
    selection.config.ai_available = true;
    assert.ok(modelView(host).left.includes(cost));
    const talk = () => ({ work: { work_id: "work", state: "open" }, rounds: [{ run_id: "run", text: first, phase: "completed", turns: [], awaiting_input: [] }] });
    const reply = talkView({ ...host, talk });
    assert.equal(reply.view, "reply");
    assert.ok(reply.left.includes(cost));
    page.error = "Offline";
    const failed = talkView(host);
    assert.equal(failed.view, "failed");
    assert.ok(failed.left.includes(cost));
    page.error = "";
    const asking = () => ({ prompt: "Your choice", questions: [] });
    assert.ok(talkView({ ...host, asking }).left.includes(cost));
    selection.journey!.pick = { scene_id: "offline-template" };
    assert.ok(!talkView({ ...host, asking }).left.includes(cost));
    assert.equal(view.sent.length, 0);
    assert.equal(view.saved.length, 0);
  });
}
