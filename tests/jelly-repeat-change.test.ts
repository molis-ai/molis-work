import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { JELLY_PLUGIN_ID, JellyStore, createJellyActionHandlers, jellyManifest, jellySearchActions, jellyActions as a } from "../plugins/native/jelly/src/index.js";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { jellyWorkEventsAction } from "../plugins/native/jelly/src/presentation.js";
import { pagePack } from "./fixtures/page-text.js";
import { createNotesController } from "../plugins/native/jelly/src/browser/notes.js";
import { bindSelectItem, createEntryOpener } from "../plugins/native/jelly/src/browser/client.js";
import { blankNote, type Draft, type JellyHost, type JellyState } from "../plugins/native/jelly/src/browser/util.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { openPartitionLibraryDatabase, transactionalStore } from "./fixtures/partition-library.js";

const openJellyStore = transactionalStore(JELLY_PLUGIN_ID, db => new JellyStore(db));

function calendar(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "jelly-repeat-"));
  let db = openJellyStore(home);
  t.after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });
  const handlers = createJellyActionHandlers({ read: work => db.read(work), write: async work => db.write(work) }, { invalidate() {} });
  const id = jellyManifest.plugin_uuid;
  const { boundActions: call } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "personal", audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: ["jelly:read", "jelly:write"] },
    plugins: [{ id, actions: jellyManifest.actions!.map(action => ({ ...action,
      provider: { kind: "plugin", title: "Jelly", provider_id: id }, availability: { available: true } })),
      invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input) }],
  });
  const reopen = async () => {
    db.close(); db = openJellyStore(home);
    return (await call.invoke(a.calendar, { start: "2027-07-01", end: "2027-07-31" })).items;
  };
  return { call, reopen, home };
}

const start = "2027-07-04", monday = "2027-07-05";
const daily = { unit: "day", every: 1, count: 3 } as const;

test("repeat uses the latest fields and first real date, and a lost reply can be retried after restart", async t => {
  const { call, reopen } = calendar(t);
  const { item } = await call.invoke(a.createItem, { item: { title: "复诊", start_date: start, completed: true, notes: "挂号" } });
  const save = { request_id: "one", id: item.id, patch: { title: "复查" }, rule: { unit: "week" as const, every: 1, weekdays: [1], count: 2 } };
  await call.invoke(a.updateItem, { id: item.id, patch: { notes: "挂号后带片子", time_zone: "Europe/Paris" } });
  await call.invoke(a.repeatItem, save);
  assert.deepEqual((await reopen()).map(row => [row.start_date, row.title, row.notes, row.completed_at]), [
    [monday, "复查", "挂号后带片子", item.completed_at], ["2027-07-12", "复查", "挂号后带片子", null],
  ]);
  const retry = await call.invoke(a.repeatItem, save);
  assert.equal(retry.series.id, item.id);
  assert.equal(retry.series.time_zone, "Europe/Paris");
  assert.equal((await reopen()).length, 2);
  await assert.rejects(call.invoke(a.repeatItem, { ...save, patch: { title: "其他" } }), { code: "actions.request_reused" });
});

test("a rejected series write rolls back deletion of the one-off entry and its creation token", async t => {
  const { call, reopen } = calendar(t);
  const { item, creation_token } = await call.invoke(a.createItem, { item: { title: "排班", start_date: start } });
  await assert.rejects(call.invoke(a.repeatItem, { request_id: "one", id: item.id, rule: daily, patch: { end_date: "2027-07-03" } }), { code: "jelly.invalid" });
  assert.deepEqual((await reopen()).map(row => row.id), [item.id]);
  await call.invoke(a.discardItem, { id: item.id, creation_token });
  assert.deepEqual(await reopen(), []);
});

async function stop(t: TestContext, date = monday) {
  const { call, reopen } = calendar(t);
  const { series } = await call.invoke(a.createSeries, { series: { title: "排班", start_date: start, rule: daily } });
  await call.invoke(a.updateSeries, { id: series.id, original_date: date, scope: "onlyThis", patch: { notes: "带工牌" } });
  const input = { request_id: "stop", id: series.id, original_date: date, patch: {} };
  const { item, undo } = await call.invoke(a.stopSeries, input);
  assert.ok(undo);
  assert.equal(item.notes, "带工牌");
  return { call, reopen, input, item, undo, series };
}

test("only resuming the series can use a stop receipt, and refusing a discard leaves the receipt usable", async t => {
  const { call, reopen, item, undo, series } = await stop(t);
  await assert.rejects(call.invoke(a.discardItem, { id: item.id, creation_token: undo.creation_token }), { code: "jelly.not_found" });
  assert.deepEqual((await reopen()).map(row => row.id), [series.id + "@" + start, item.id]);
  await call.invoke(a.resumeSeries, undo);
  assert.deepEqual((await reopen()).map(row => row.series_id), [series.id, series.id, series.id]);
});

test("undo after an earlier edit leaves both the earlier change and the single event intact", async t => {
  const { call, reopen, item, undo, series } = await stop(t);
  await call.invoke(a.updateSeries, { id: series.id, original_date: start, scope: "onlyThis", patch: { title: "早班" } });
  await assert.rejects(call.invoke(a.resumeSeries, undo), { code: "jelly.conflict" });
  assert.deepEqual((await reopen()).map(row => [row.title, row.start_date]), [["早班", start], ["排班", monday]]);
  assert.equal((await call.invoke(a.item, { id: item.id })).item?.notes, "带工牌");
});

test("stop is once only, and undo does not restore over an edited single entry", async t => {
  const { call, reopen, item, undo, input } = await stop(t);
  await call.invoke(a.updateItem, { id: item.id, patch: { title: "晚班" } });
  const replay = await call.invoke(a.stopSeries, input);
  assert.deepEqual([replay.item.id, replay.item.title, replay.undo], [item.id, "晚班", undefined]);
  await assert.rejects(call.invoke(a.resumeSeries, undo), { code: "jelly.conflict" });
  assert.deepEqual((await reopen()).map(row => row.title), ["排班", "晚班"]);
});

for (const date of [start, monday]) test("undo restores a stopped series exactly once from " + date, async t => {
  const { call, reopen, undo } = await stop(t, date);
  await reopen();
  await assert.rejects(call.invoke(a.resumeSeries, { ...undo, series: { ...undo.series, title: "另一份" } }), { code: "jelly.invalid" });
  await assert.rejects(call.invoke(a.resumeSeries, { ...undo, creation_token: "not-the-credential" }), { code: "jelly.not_found" });
  await call.invoke(a.resumeSeries, undo);
  await assert.rejects(call.invoke(a.resumeSeries, undo), { code: "jelly.conflict" });
  const rows = await reopen();
  assert.deepEqual(rows.map(row => row.start_date), [start, monday, "2027-07-06"]);
  assert.equal(rows.find(row => row.start_date === date)?.notes, "带工牌");
});

test("a failure to save the single occurrence also rolls back the earlier cut and the request", async t => {
  const { call, reopen } = calendar(t);
  const { series } = await call.invoke(a.createSeries, { series: { title: "复诊", start_date: start, rule: daily } });
  const request = { request_id: "stop", id: series.id, original_date: monday };
  await assert.rejects(call.invoke(a.stopSeries, { ...request, patch: { end_date: start } }), { code: "jelly.invalid" });
  assert.deepEqual((await reopen()).map(row => [row.series_id, row.start_date]), [
    [series.id, start], [series.id, monday], [series.id, "2027-07-06"],
  ]);
  const { item } = await call.invoke(a.stopSeries, { ...request, patch: {} });
  assert.deepEqual((await reopen()).map(row => row.id), [series.id + "@" + start, item.id]);
});

test("JRE-01 a pending or failed series read never makes an editable single entry, and a late read cannot replace another draft", async t => {
  const { call, reopen } = calendar(t);
  const { series } = await call.invoke(a.createSeries, { series: { title: "排班", start_date: start, time_zone: "Asia/Tokyo", rule: daily } });
  const occurrences = await reopen();
  const state = { tab: "calendar" as const, selected: start, occurrences: [...occurrences], draft: null as Draft | null };
  let gate = Promise.withResolvers<void>();
  const page = createEntryOpener(state, t.signal, async id => {
    await gate.promise;
    return call.invoke(a.item, { id });
  }, async () => false);
  const draft = () => state.draft;
  const first = page.openEntry(occurrences[0]!.id);
  gate.reject(new Error("read failed"));
  await assert.rejects(first, /read failed/);
  assert.equal(draft(), null, "repainting after failure cannot expose a form that stops the series");
  gate = Promise.withResolvers<void>();
  const late = gate, pending = page.openEntry(occurrences[0]!.id);
  assert.equal(draft(), null, "a refresh during the read cannot expose a half-loaded entry");
  gate = Promise.withResolvers<void>();
  gate.resolve();
  await page.openEntry(occurrences[1]!.id);
  const active = draft();
  assert.ok(active);
  assert.deepEqual(active.rule, series.rule);
  assert.equal(active.zone, "Asia/Tokyo");
  active.title = "未保存的标题";
  late.resolve();
  await pending;
  assert.equal(draft()?.title, "未保存的标题");
  await page.openEntry(occurrences[0]!.id);
  assert.equal(draft(), active, "declining to discard preserves the edited entry");
  assert.equal(draft()?.occurrence?.id, occurrences[1]!.id);
  assert.deepEqual(await reopen(), occurrences);
});

type Hold = { id: string; held(): void; wait: Promise<void> };
function itemPage(t: TestContext, call: ReturnType<typeof calendar>["call"]) {
  const root = new EventTarget(), unreadable: string[] = [], reads: string[] = [];
  root.addEventListener("molis-work:item-unreadable", event => unreadable.push((event as CustomEvent).detail.itemId));
  let delay: Hold | undefined;
  const host = {
    root, scope: { signal: t.signal, own: (close: () => void) => t.after(close) }, readRefusal: () => null,
    async invokeAction(ref: { capability_id: string }, input: { id: string }) {
      reads.push(ref.capability_id);
      assert.ok(["jelly.note.get", "jelly.item.get"].includes(ref.capability_id));
      const answer = ref.capability_id === "jelly.note.get" ? await call.invoke(a.note, input) : await call.invoke(a.item, input);
      if (delay?.id === input.id) { delay.held(); await delay.wait; }
      return answer;
    },
  } as unknown as JellyHost;
  const state = { tab: "calendar", selected: start, anchor: start, load: "ready", occurrences: [], draft: null,
    note: blankNote(), dayNote: blankNote(), notes: [], noteQuery: "" } as unknown as JellyState;
  const leaveOverlays = async () => { state.draft = null; return true; };
  const page = createEntryOpener(state, t.signal, key => call.invoke(a.item, { id: key }), leaveOverlays);
  const notes = createNotesController({ host, state, view: root as HTMLElement, composing: new WeakSet(), paint() {},
    fail(error) { throw error; }, toast() {}, async undo() {} });
  let pending: Promise<unknown>;
  bindSelectItem(host, state, {
    run: work => { pending = Promise.resolve(work()); },
    async show(change) {
      change();
      state.occurrences = [...(await call.invoke(a.calendar, { start: state.selected, end: state.selected })).items];
    },
    leaveOverlays, saveNote: notes.saveNote, paint() {}, openNote: notes.openNote, async loadNotes() {}, openEntry: page.openEntry,
  });
  return { root, state, reads, unreadable, pending: () => pending, delay: (hold?: Hold) => { delay = hold; } };
}

test("JPRV-05 work events point at the upcoming occurrence, including a moved one with a same-ID note", async t => {
  const { call } = calendar(t);
  t.after(installTextForTest({ locale: "zh", packs: [pagePack("workbench", "zh"), pagePack("jelly", "zh")] }));
  const id = "meet", occurrence = id + "@" + monday, moved = "2027-07-07", later = "2027-07-08";
  const long = "会".repeat(200), one = "one";
  await call.invoke(a.createSeries, { series: { id, title: "周会", start_date: start, time_zone: "UTC",
    rule: { unit: "week", every: 1, weekdays: [1, 7] } } });
  await call.invoke(a.updateSeries, { id, scope: "onlyThis", original_date: monday, patch: { start_date: moved, title: "改期" } });
  await call.invoke(a.createSeries, { series: { id: long, title: "长编号", start_date: later, time_zone: "UTC", rule: daily } });
  await call.invoke(a.createItem, { item: { id: one, title: "单次", start_date: later, time_zone: "UTC" } });
  for (const key of [id, occurrence, one]) await call.invoke(a.saveNote, { id: key, body: "随手记 " + key });
  const { events } = await call.invoke(jellyWorkEventsAction, {
    from: "2027-07-05T00:00:00Z", now: "2027-07-06T12:00:00Z", to: "2027-07-13T00:00:00Z",
  });
  assert.equal(events.length, 3, "each series appears once");
  const target = (key: string) => {
    const event = events.find(event => event.subject.id === key);
    assert.ok(event?.open);
    return event.open;
  };
  assert.equal(target(id).id, occurrence);
  assert.equal(target(id).title, "改期");
  assert.equal(target(long).id, long + "@" + later);

  const { root, state, reads, unreadable, pending, delay } = itemPage(t, call);
  const click = (to: { id: string | null; view?: string }) => {
    root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: to.id, view: to.view } }));
    return pending();
  };
  const draft = () => state.draft;
  await click(target(id));
  assert.deepEqual([state.selected, draft()?.occurrence?.id, draft()?.title], [moved, occurrence, "改期"]);
  assert.deepEqual(reads, ["jelly.item.get"], "the calendar link never reads the same-ID note");
  state.draft = null;
  await click(target(long));
  assert.equal(draft()?.occurrence?.id, long + "@" + later);
  state.draft = null;
  const selectInstead = async (first: { id: string | null; view?: string }) => {
    const gate = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
    delay({ id: occurrence, held: held.resolve, wait: gate.promise });
    const delayed = click(first);
    await held.promise;
    await click(target(one));
    gate.resolve();
    await delayed;
    delay();
    assert.deepEqual([state.tab, state.selected, draft()?.occurrence?.id], ["calendar", later, one]);
    state.draft = null;
  };
  await selectInstead(target(id));
  assert.ok(!reads.includes("jelly.note.get"));
  await selectInstead({ id: occurrence });
  assert.equal(state.note.note, null, "a late generic note read cannot reopen after selecting a calendar item");
  reads.length = 0;
  await call.invoke(a.deleteSeries, { id, scope: "onlyThis", original_date: monday });
  await click(target(id));
  await call.invoke(a.deleteItem, { id: one });
  await click(target(one));
  assert.deepEqual(unreadable, [occurrence, one]);
  assert.equal(draft(), null);
  assert.ok(!reads.includes("jelly.note.get"));
  await click({ id: occurrence });
  assert.equal(state.tab, "notes");
  assert.equal(state.note.body, "随手记 " + occurrence, "an unqualified note link still opens the note");
});

async function sameIdPage(t: TestContext, eventTitle?: string) {
  const { call } = calendar(t);
  t.after(installTextForTest({ locale: "zh", packs: [pagePack("workbench", "zh"), pagePack("jelly", "zh")] }));
  const id = "repeat", same = id + "@" + monday, moved = "2027-07-07";
  await call.invoke(a.createSeries, { series: { id, title: "周会", start_date: start, time_zone: "UTC", rule: daily } });
  await call.invoke(a.updateSeries, { id, scope: "onlyThis", original_date: monday, patch: { start_date: moved, title: eventTitle ?? "改期" } });
  await call.invoke(a.saveNote, { id: same, title: "纪要", body: "确认议题" });
  const { events } = await call.invoke(jellyWorkEventsAction, {
    from: "2027-07-07T00:00:00Z", now: "2027-07-07T00:00:00Z", to: "2027-07-08T00:00:00Z",
  });
  const event = events[0]?.open;
  assert.equal(event?.id, same);
  const list = await call.invoke(jellySearchActions.directoryList, { limit: 1 });
  const note = list.sections[0]!.rows[0]!;
  const { root, state, reads, unreadable, pending } = itemPage(t, call);
  const plugin = JELLY_PLUGIN_ID;
  const dataset = { workSurface: plugin, pluginOwner: plugin, paneTab: "", paneView: "" };
  Object.assign(root, { dataset, querySelector: () => null, hasAttribute: () => true });
  let mounted = false;
  const side = {
    isConnected: true, dataset: {}, hasAttribute: () => false,
    querySelector: () => mounted ? root : null,
    append: (node: EventTarget) => { assert.equal(node, root); mounted = true; },
  };
  const document = Object.assign(new EventTarget(), {
    querySelectorAll: () => [],
    querySelector: (selector: string) => mounted && selector.includes('data-side-pane-tab="' + dataset.paneTab + '"') ? root : null,
  });
  const realm = { CustomEvent, document, CSS: { escape: String } };
  const tabs = browserModule("../tab-workspace-ops", realm);
  const ops = tabs.withLayout(tabs.withSidePane(tabs.withPluginGroups(tabs.createTabWorkspaceOps({}), tabs.settlePluginTabs, tabs.isLoosePluginTab)));
  let saved: string;
  const workspace = {
    ops, state: ops.create(), openInSide: () => false, openItemInSide: () => false, recordRowOf: () => null,
    panesEl: { querySelector: () => ({ children: [root] }) }, lastSelection: new WeakMap(), host: { async prepareSurface() {} }, setMobileView() {},
    goneRecord: () => false, removedPlugin: () => false, showGone() {}, showRemoved() {},
    sidePane: {
      open(key: string) {
        const tab = ops.openSide(workspace.state, key);
        openings.showSideObject(side, tab, true);
        workspace.panes.persist();
        return true;
      },
      shows: (id: string) => mounted && dataset.paneTab === id,
    },
    panes: {
      paneFrameKey: () => "",
      apply() {
        const tab = ops.activeTab(workspace.state);
        dataset.paneTab = tab.id;
        dataset.paneView = tab.view;
        openings.selectItem(root, tab.itemId, ops.readView(workspace.state, workspace.state.focusedPaneId, tab.id));
      },
      persist() { saved = JSON.stringify(workspace.state); },
    },
  };
  const openings = browserModule("shell/tab-workspace-plugins", realm).createOpenings(workspace);
  const clones = browserModule("shell/pane-clones", realm).createClones({ ...workspace, plugins: openings });
  clones.surfaceTemplates.set(plugin, { dataset, cloneNode: () => root });
  Object.assign(workspace, { clones });
  const { openEventTarget } = browserModule("work-acceptance", realm);
  const openEvent = () => { openEventTarget(openings, event); return pending(); };
  const openNote = () => { openings.openItem(plugin, note.id, note.title, note.view); return pending(); };
  const loaded = () => tabs.readTabWorkspace(JSON.parse(saved));
  const draft = () => state.draft;
  return { state, ops, workspace, moved, same, draft, reads, loaded, openNote, openEvent, unreadable, call, dataset,
    recall: () => { assert.ok(event); assert.ok(openings.recall(plugin, event.id, event.view, event.title)); return pending(); },
    mount: (visible: boolean) => { mounted = visible; } };
}

test("JPRV-09 an explicit event title equal to its ID replaces the note title in the saved tab", async t => {
  const title = "repeat@" + monday;
  const { ops, loaded, openNote, openEvent, draft } = await sameIdPage(t, title);
  await openNote();
  const before = ops.activeTab(loaded());
  assert.equal(before.title, "纪要");
  await openEvent();
  const after = ops.activeTab(loaded());
  assert.equal(draft()?.occurrence?.id, title);
  assert.deepEqual([after.id, after.title, after.view], [before.id, title, "calendar"]);
});

test("JPRV-07 a directory note and a same-ID work event reuse the tab without borrowing each other's view", async t => {
  const { state, ops, workspace, moved, same, draft, reads, loaded, openNote, openEvent, unreadable, call } = await sameIdPage(t);
  await openEvent();
  const tabId = ops.activeTab(loaded()).id;
  assert.equal(draft()?.occurrence?.id, same);
  workspace.state = loaded();
  await openNote();
  assert.deepEqual([state.tab, state.note.body, draft()], ["notes", "确认议题", null]);
  assert.deepEqual([ops.activeTab(loaded()).id, ops.activeTab(loaded()).title, ops.activeTab(loaded()).view], [tabId, "纪要", "notes"]);
  await openEvent();
  assert.deepEqual([state.tab, state.selected, draft()?.occurrence?.id, ops.activeTab(loaded()).view], ["calendar", moved, same, "calendar"]);
  assert.deepEqual(reads, ["jelly.item.get", "jelly.note.get", "jelly.item.get"]);
  state.draft = null;
  await call.invoke(a.deleteNote, { id: same });
  await openNote();
  assert.deepEqual(unreadable, [same]);
  assert.equal(reads.at(-1), "jelly.note.get", "a deleted note never falls through to the event");
  assert.equal(draft(), null);
});

test("JPRV-09 the project link reopens the date in a restored side pane that last showed the same-ID note", async t => {
  const { state, ops, workspace, moved, same, draft, reads, loaded, openNote, recall, mount } = await sameIdPage(t);
  await openNote();
  const tab = ops.activeTab(workspace.state);
  assert.ok(ops.moveToSide(workspace.state, workspace.state.focusedPaneId, tab.id));
  ops.setSideOpen(workspace.state, false);
  workspace.panes.persist();
  workspace.state = loaded();
  mount(false);
  await recall();
  assert.deepEqual([state.tab, state.selected, draft()?.occurrence?.id], ["calendar", moved, same]);
  assert.equal(loaded().side.open, true);
  const shown = ops.sideFront(loaded());
  assert.deepEqual([shown.id, shown.title, shown.view], [tab.id, "改期", "calendar"]);
  assert.deepEqual(reads, ["jelly.note.get", "jelly.item.get"]);
});

test("JPRV-08 opening a work event and its same-ID note updates an existing side pane or mounts the right view once", async t => {
  const { state, ops, workspace, moved, same, draft, reads, loaded, openNote, openEvent, mount, dataset } = await sameIdPage(t);
  await openNote();
  const tab = ops.activeTab(workspace.state);
  assert.ok(ops.moveToSide(workspace.state, workspace.state.focusedPaneId, tab.id));
  mount(true);
  ops.setSideOpen(workspace.state, false);
  await openEvent();
  assert.deepEqual([state.tab, state.selected, draft()?.occurrence?.id], ["calendar", moved, same]);
  assert.deepEqual([ops.sideFront(loaded()).id, ops.sideFront(loaded()).title, dataset.paneView], [tab.id, "改期", "calendar"]);
  assert.equal(loaded().side.open, true);
  state.draft = null;
  await openEvent();
  assert.equal(draft()?.occurrence?.id, same, "an explicit click reopens a closed editor");
  state.draft = null;
  await openNote();
  assert.deepEqual([state.tab, state.note.body, ops.sideFront(loaded()).view, ops.sideFront(loaded()).title], ["notes", "确认议题", "notes", "纪要"]);
  assert.equal(ops.activeTab(loaded()), null, "the existing side pane is reused");
  workspace.state = loaded();
  mount(false);
  await openEvent();
  assert.deepEqual([state.tab, draft()?.occurrence?.id, dataset.paneView], ["calendar", same, "calendar"]);
  assert.deepEqual(reads, ["jelly.note.get", "jelly.item.get", "jelly.item.get", "jelly.note.get", "jelly.item.get"]);
  const back = ops.moveToMain(workspace.state, tab.id);
  assert.deepEqual([back.id, back.itemId, back.title, back.view], [tab.id, same, "改期", "calendar"]);
});

test("P2-8: repeatItem validates dates before nextRecurrenceDates so invalid calendar dates on completed items return jelly.invalid", async t => {
  const { call, reopen } = calendar(t);
  const { item } = await call.invoke(a.createItem, { item: { title: "复诊", start_date: start, completed: true } });
  await assert.rejects(
    call.invoke(a.repeatItem, { request_id: "bad-date", id: item.id, rule: daily, patch: { start_date: "2027-02-30", end_date: "2027-02-30" } }),
    { code: "jelly.invalid" },
  );
  assert.deepEqual((await reopen()).map(row => [row.id, row.start_date]), [[item.id, start]]);
});

test("P2-8: repeat, stop, resume and split preserve a synced missing category_id while still rejecting a brand-new unknown category_id", async t => {
  const { call, reopen, home } = calendar(t);
  const { category } = await call.invoke(a.saveCategory, { name: "SyncedCat", color: "#3366CC" });
  const { item } = await call.invoke(a.createItem, { item: { title: "同步日程", start_date: start, category_id: category.id } });
  // Simulate a synced item whose category has not arrived locally yet.
  const raw = openPartitionLibraryDatabase(home, "personal", JELLY_PLUGIN_ID);
  try { raw.prepare("DELETE FROM jelly_categories WHERE id = ?").run(category.id); } finally { raw.close(); }

  // Brand-new bogus category is still refused.
  await assert.rejects(
    call.invoke(a.repeatItem, { request_id: "bogus-cat", id: item.id, rule: daily, patch: { category_id: "never-existed" } }),
    { code: "jelly.invalid" },
  );
  // Existing synced category_id is preserved across repeatItem -> updateSeries (thisAndFuture split) -> stopSeries -> resumeSeries.
  const { series } = await call.invoke(a.repeatItem, { request_id: "keep-cat", id: item.id, rule: daily, patch: {} });
  assert.equal(series.category_id, category.id);

  const split = await call.invoke(a.updateSeries, { id: series.id, original_date: monday, scope: "thisAndFuture", patch: { title: "同步日程（后段）" } });
  assert.equal(split.series.category_id, category.id);

  const stopped = await call.invoke(a.stopSeries, { request_id: "stop-keep-cat", id: split.series.id, original_date: monday, patch: {} });
  assert.equal(stopped.item.category_id, category.id);
  assert.ok(stopped.undo);

  const resumed = await call.invoke(a.resumeSeries, stopped.undo);
  assert.equal(resumed.series.category_id, category.id);
  assert.equal((await reopen()).every(row => row.category_id === category.id), true);
});
