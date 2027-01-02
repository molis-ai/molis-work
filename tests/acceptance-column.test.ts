import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import type { AcceptanceDecideRequest, AcceptanceReadRequest, AcceptanceSetRequest } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { ACCEPTANCE_SCHEMA_SQL, openAcceptance } from "@molis-ai/molis-work-module-acceptance";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { MiniElement } from "./fixtures/mini-element.js";
import { pageRequest } from "./fixtures/page-request.js";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";
import { browserBundle } from "./fixtures/workbench-browser-module.js";

function acceptanceModule(globals: Record<string, unknown>) {
  return runInNewContext(pageTextScriptForPacks("zh", chinesePagePacks()) + "\n" + browserBundle("browser/work-acceptance"),
    { Element: MiniElement, CustomEvent, queueMicrotask, crypto, setTimeout, clearTimeout, AbortController, ...globals });
}

const subject = { provider_id: "fixture", subject: { kind: "task", id: "trip" } };
async function openColumn(t: TestContext) {
  const db = openSqliteConnection(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('p')");
  db.exec(ACCEPTANCE_SCHEMA_SQL);
  const service = openAcceptance(db, "p"), caller = { project_id: "p", actor_id: "owner", person: true, session: null };
  const view = () => service.read(caller, { subjects: [subject] }).views[0]!;
  const set = (requirements: AcceptanceSetRequest["requirements"]) => service.set(caller, { subject, requirements, merge: true });
  const deliver = (version: string) => service.deliver(caller, { subject, version, touches: ["route", "map"] },
    { artifactReadable: async () => true, stopped: () => false, checkRun: async () => "none" });
  set(["route", "map"].map(id => ({ id, statement: id, requires_person: true })));
  await deliver("edition-1");

  const column = new MiniElement("div"), document = Object.assign(new EventTarget(), { documentElement: {}, body: { dataset: {} }, querySelector: () => column });
  const { installAcceptance } = acceptanceModule({ document });
  const decisions: AcceptanceDecideRequest[] = [], errors: unknown[] = [], writes: AcceptanceSetRequest[] = [], reads: (string | null)[] = [];
  const lost = { reply: false, read: false, delay: undefined as Promise<void> | undefined };
  const request = async (path: string, { body }: { body: AcceptanceReadRequest | AcceptanceDecideRequest | AcceptanceSetRequest }) => {
    if ("subjects" in body) {
      assert.equal(path, "/api/acceptance/read");
      if (lost.read) throw new Error("offline");
      const delay = lost.delay, result = service.read(caller, body);
      lost.delay = undefined;
      reads.push(result.views[0]!.version);
      await delay;
      return result;
    }
    if ("requirements" in body) {
      assert.equal(path, "/api/acceptance/requirements");
      writes.push(structuredClone(body));
      const updated = service.set(caller, body);
      if (lost.reply) throw new Error("reply lost");
      return updated;
    }
    assert.equal(path, "/api/acceptance/decide");
    decisions.push(structuredClone(body));
    return service.decide(caller, body);
  };
  request.show = (_slot: unknown, error: unknown) => errors.push(error);
  const acceptance = installAcceptance((path: string) => path, request, () => {});
  const show = (id: string) => {
    document.dispatchEvent(new CustomEvent("molis:acceptance-review-requested", { detail: { subject: { ...subject, subject: { kind: "task", id } } } }));
    return settled();
  };
  await show("trip");
  const overview = acceptance.overview(new MiniElement("div"), () => [subject]);
  const click = (action: string, id?: string) => column.querySelector((id ? '[data-requirement="' + id + '"] ' : "") + "[data-acceptance-" + action + "]")!.click();
  return { column, field: () => column.querySelector("textarea"), show, click, decisions, errors, lost, writes, view, set,
    async updateCard() { await deliver("edition-2"); overview.update(); await settled(); assert.deepEqual(reads, ["edition-1", "edition-2"]); } };
}

test("an event card can learn of the next delivery before the open review column does", async t => {
  const { column, click, decisions, errors, updateCard } = await openColumn(t);
  await updateCard();
  assert.ok(column.textContent.includes("edition-1"));
  click("accept", "map");
  await settled();
  assert.deepEqual(decisions, [{ subject, version: "edition-1", accepts: [{ id: "map", version: 1 }], returns: [] }]);
  assert.equal(errors.length, 1);
  assert.ok(column.textContent.includes("edition-2"));
  click("accept", "map");
  await settled();
  assert.deepEqual(decisions.map(item => item.version), ["edition-1", "edition-2"]);
});

test("answering another requirement keeps the unfinished return, and only sending it records its words", async t => {
  const { field, click, decisions } = await openColumn(t);
  click("return", "route");
  const note = "  确认北门\n再看站名";
  field()!.value = note;
  click("accept", "map");
  await settled();
  assert.equal(field()?.value, note);
  assert.deepEqual(decisions[0]?.returns, []);
  click("note-send", "route");
  await settled();
  assert.deepEqual(decisions[1]?.returns, [{ id: "route", version: 1, note: note.trim() }]);
  assert.equal(field(), null);
});

test("switching forms preserves the original delivery and cancel discards just that note", async t => {
  const { field, click, decisions, errors, updateCard } = await openColumn(t);
  click("return", "route");
  field()!.value = "门牌号";
  await updateCard();
  click("return", "map");
  field()!.value = "方向";
  click("return", "route");
  assert.equal(field()?.value, "门牌号");
  click("note-send", "route");
  await settled();
  assert.equal(errors.length, 1);
  assert.equal(decisions.length, 0);
  click("cancel", "route");
  click("return", "map");
  assert.equal(field()?.value, "方向");
  click("return", "route");
  assert.equal(field()?.value, "");
});

for (const readFails of [false, true]) test("an added requirement survives a lost reply" + (readFails ? " and a later change while reviewing another task" : ""), async t => {
  const { field, click, lost, writes, view, set, errors, show } = await openColumn(t);
  const statement = "附打印版和地铁路线", later = "附无障碍路线和地图";
  click("add");
  field()!.value = statement;
  lost.reply = true;
  lost.read = readFails;
  click("new-send");
  await settled();
  assert.equal(errors.length, readFails ? 1 : 0);
  if (readFails) {
    assert.equal(field()?.value, statement);
    set([{ id: view().requirements.at(-1)!.id, statement: later, requires_person: false }]);
    const delayed = Promise.withResolvers<void>();
    lost.read = lost.reply = false;
    lost.delay = delayed.promise;
    click("new-send");
    await settled();
    await show("showcase");
    click("add");
    field()!.value = statement;
    click("new-send");
    await settled();
    delayed.resolve();
    await settled();
    await show("trip");
  }
  assert.equal(field(), null);
  assert.deepEqual(writes.map(one => one.subject.subject.id), readFails ? ["trip", "showcase"] : ["trip"]);
  assert.deepEqual(view().requirements.map(item => item.statement), ["route", "map", readFails ? later : statement]);
});

test("putting a finished result elsewhere retries just its destination even after reopening the card", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slot = new MiniElement("div"), body = new MiniElement("body"), toast = new MiniElement("div");
  let pending = Promise.withResolvers<void>();
  body.dataset.projectId = "p";
  toast.dataset.toast = "";
  body.append(slot, toast);
  const document = Object.assign(new EventTarget(), { documentElement: {}, body, querySelector: (query: string) => body.querySelector(query), createElement: (tag: string) => new MiniElement(tag) });
  const { subject: object } = subject, sent: { place: string; request_id: string }[] = [];
  let event = { subject: object, id: "v1", event_id: "v1", title: "地铁路线", content: "北门集合", wing: "done" };
  let reads = 0;
  const origin = "https://example.test";
  const molisWorkRequest = pageRequest({
    origin, token: () => "page", newKey: () => crypto.randomUUID(), readText: pageTextForPacks("zh", chinesePagePacks()),
    async fetch(url, init) {
      if (url === origin + "/api/mainline/receive/targets") {
        if (++reads === 1) throw new Error("offline");
        return Response.json({ targets: ["system.shelf", "todo", "notes"].map(place => ({ place, title: place, icon: "plus" })) });
      }
      assert.equal(url, origin + "/api/mainline/receive");
      sent.push(JSON.parse(String(init.body)));
      if (sent.length <= 2) throw new Error("reply lost");
      await pending.promise;
      return Response.json({});
    },
  }, document.createElement, { documentElement: { dataset: {} }, addEventListener: (type, run) => body.addEventListener(type, event => run({ target: event.target })) });
  const { installEventCards } = acceptanceModule({ document, molisWorkRequest, location: { origin } });
  const cards = installEventCards({ route: (path: string) => path }, {
    keyOf: () => "trip", event: () => event, facts: () => "", parts: () => ({ owner: "", state: "", glyph: "done" }), press: () => event,
    decisions: () => ({ html: "" }), rows: () => ({ html: "" }), acceptance: () => ({ update() {}, destroy() {} }),
  });
  const mount = () => cards.mount(slot, { subject: object, composed: true });
  const more = (from = slot) => from.querySelector("[data-event-receive-more]")!;
  const send = (place: string) => {
    more().click();
    slot.querySelector('[data-event-receive="' + place + '"]')!.click();
    return settled();
  };
  const first = mount();
  await settled();
  assert.ok(slot.querySelector("[data-event-receive]"), "the Shelf remains available during an outage");
  const again = toast.querySelector('[data-molis-failure-step="retry"]');
  assert.ok(again, "the offline list can be retried directly from its toast");
  again.click();
  await settled();
  assert.equal(sent.length, 0);
  for (const place of ["todo", "notes"]) {
    await send(place);
    assert.ok(toast.classList.contains("is-visible"));
    assert.equal(toast.querySelector("button"), null, "a lost write receipt is not a read retry");
    t.mock.timers.runAll();
  }
  first.destroy();
  const second = mount();
  await send("todo");
  assert.deepEqual(sent.map(call => call.place), ["todo", "notes", "todo"]);
  const [a, b, retry] = sent.map(call => call.request_id);
  assert.ok(a && b && a !== b);
  assert.equal(retry, a);
  const also = new MiniElement("div");
  const page = cards.page(also, { subject: object, composed: true });
  assert.equal(more(also).disabled, true, "the page shares the card's pending state");
  second.destroy();
  pending.resolve();
  await settled();
  const reopened = mount();
  for (const view of [slot, also]) {
    assert.equal(more(view).disabled, true);
    assert.ok(more(view).textContent.includes("todo"), "the destination is on both copies of the result");
    more(view).click();
    assert.equal(view.querySelector("[data-event-receive-menu]"), null);
  }
  assert.equal(sent.length, 3);
  assert.equal(reads, 2);
  page.destroy();
  pending = Promise.withResolvers<void>();
  event = { ...event, id: "v2", event_id: "v2" };
  cards.paint();
  await send("todo");
  assert.ok(sent[3]?.request_id && sent[3].request_id !== a);
  event = { ...event, id: "v3", event_id: "v3" };
  cards.paint();
  pending.resolve();
  await settled();
  assert.equal(more().disabled, false, "an older reply cannot lock a new delivery");
  reopened.destroy();
});
