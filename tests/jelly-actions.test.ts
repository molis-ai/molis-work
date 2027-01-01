import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { publishingProject } from "./fixtures/published-object.js";
import assert from "node:assert/strict";
import test from "node:test";
import { fakeFailureView } from "./fixtures/page-request.js";
import vm from "node:vm";
import { MiniElement, parseMiniHtml } from "./fixtures/mini-element.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginInvalidateTarget } from "@molis-ai/molis-work-contracts/platform/plugin";
import { actionInputSubject, actionReachesAudience, actionResultSubject, bindActionClient, type ActionCallContext, type ActionReference, type SearchEntriesPage, type WorkEventCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { JELLY_PLUGIN_ID, JellyStore, JELLY_ACTION_PERMISSIONS, JELLY_ACTIONS, createJellyActionHandlers, jellyActions as a, jellyContentActions, jellyManifest, jellySearchActions } from "../plugins/native/jelly/src/index.js";
import { PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { formatDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { createNotesController, type NotesDeps } from "../plugins/native/jelly/src/browser/notes.js";
import { blankNote, type JellyState } from "../plugins/native/jelly/src/browser/util.js";
import { transactionalStore, openPartitionLibraryDatabase } from "./fixtures/partition-library.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

const openJellyStore = transactionalStore(JELLY_PLUGIN_ID, db => new JellyStore(db));

const zone = "Asia/Shanghai";
function fixture(t: { after(fn: () => Promise<void>): void }) {
  const home = mkdtempSync(join(tmpdir(), "jelly-actions-"));
  // No model is configured: Jelly starts and works without one (batch 112-2, hand-off to batch 108).
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  // Jelly works in a partition (batch 108): these calls are made in project "a".
  const reference = molisWorkHostProjectReference({ databasePath: join(home, "project.sqlite"), projectId: "a" });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: JELLY_ACTION_PERMISSIONS };
  const service = host.actionClient(reference), bound = bindActionClient(service, () => caller);
  t.after(async () => { await host.close(); rmSync(home, { recursive: true, force: true }); });
  const month = () => bound.invoke(a.calendar, { start: "2026-09-01", end: "2026-09-30" });
  // The partition's overview rows Jelly keeps beside its entries, as the platform reads them.
  const events = () => {
    const db = openPartitionLibraryDatabase(home, "a", JELLY_PLUGIN_ID);
    try { return db.prepare("SELECT row_id, title, starts_at, ends_at, all_day, time_zone, remind_at FROM molis_overview_rows WHERE kind = 'event' ORDER BY row_id").all() as Array<{
      row_id: string; title: string; starts_at: string; ends_at: string; all_day: number; time_zone: string | null; remind_at: string | null;
    }>; }
    finally { db.close(); }
  };
  return { home, host, caller, service, bound, month, events };
}

test("UPP-15 Jelly is a partition plugin with no model, settings or routes; permissions and separate Homes hold", async t => {
  const f = fixture(t), other = fixture(t);
  assert.equal(jellyManifest.runtime, undefined, "no Home runtime: one instance per partition it is enabled in");
  assert.equal(typeof jellyManifest.databases?.partition?.schema, "string");
  assert.deepEqual(jellyManifest.overview_projection, { kinds: ["event"], rolling_window: true, event_window_days: 90, refresh: { revalidate_on_visible: true } });
  assert.equal(jellyManifest.routes, undefined); assert.equal(jellyManifest.settings_entries, undefined);
  assert.ok(!JELLY_ACTION_PERMISSIONS.includes("model:invoke"));
  const directory = await f.bound.discover();
  for (const definition of JELLY_ACTIONS) assert.ok(directory.some(row => row.capability_id === definition.capability_id), definition.capability_id);
  assert.deepEqual((await f.service.discover({ ...f.caller, permissions: ["pages:read"] })).filter(row => row.capability_id.startsWith("jelly.")), []);
  await assert.rejects(f.service.invoke({ ...f.caller, permissions: ["jelly:write"] }, a.saveNote, { title: "denied" }), { code: "actions.forbidden" });
  await assert.rejects(f.bound.invoke(a.createItem, { item: { title: "bad", start_date: "2026-02-30" } }), { code: "jelly.invalid" });
  // W1-b: an actor in the input is dropped before the handler, so the entry is the caller's own and names no "x".
  // 125-5: "at ten" says no end. It was refused, and whoever asked could not tell why.
  const at = async (start_time: number) => (await f.bound.invoke(a.createItem, { item: { title: "at", start_date: "2026-09-02", start_time } })).item;
  const ends = ({ end_date, end_time }: { end_date: string; end_time: number | null }) => [end_date, end_time];
  assert.deepEqual([ends(await at(600)), ends(await at(1410))], [["2026-09-02", 660], ["2026-09-03", 30]]);
  const named = await f.bound.invoke(a.createItem, { item: { title: "named", start_date: "2026-09-01" }, actor_id: "forged-actor" } as never);
  assert.doesNotMatch(JSON.stringify(named), /forged-actor/u);
  await f.bound.invoke(a.saveNote, { title: "Home A", body: "private" });
  assert.deepEqual(await other.bound.invoke(a.notes, {}), { items: [], next_cursor: null });
});

test("a single entry is created, moved as a whole, completed, changed on what it is now, deleted and put back", async t => {
  const f = fixture(t);
  const input = { item: { title: " 交稿 ", start_date: "2026-09-10", end_date: "2026-09-11", start_time: 540, end_time: 600, time_zone: zone } };
  const created = await f.bound.invoke(a.createItem, input), { item } = created;
  assert.equal(item.title, "交稿"); assert.equal(item.revision, 1); assert.equal(item.kind, "task"); assert.equal(item.category_id, "uncategorized");
  assert.deepEqual(actionResultSubject(a.createItem.action, input, created), { subject: { kind: "jelly_item", id: item.id }, revision: "1" });
  // Undoing a creation takes back only an entry no one has changed since, using the one-time creation_token (Decision 88 / Ruling 28 D1, C-08).
  assert.deepEqual(a.createItem.action.undo, { capability_id: "jelly.item.discard", input: { id: "item.id", creation_token: "creation_token" } });
  assert.deepEqual(inspectActionDeclarations([a.createItem, a.discardItem], undefined), []);
  assert.equal(a.discardItem.action.effect, "local_write", "Decision 88 / Ruling 28 D1: taking back an unchanged new entry with its one-time creation token is one-step local_write");
  assert.equal(typeof created.creation_token, "string");
  assert.ok(created.creation_token.length >= 32, "creation token carries cryptographic entropy");
  const readBack = await f.bound.invoke(a.item, { id: item.id });
  assert.equal(JSON.stringify(readBack).includes(created.creation_token), false, "jelly.item.get never leaks creation_token");
  const freshCreated = await f.bound.invoke(a.createItem, { item: { title: "刚建", start_date: "2026-09-12" } });
  const fresh = freshCreated.item;
  await f.bound.invoke(a.updateItem, { id: fresh.id, patch: { title: "刚建又改" } });
  await assert.rejects(f.bound.invoke(a.discardItem, { id: fresh.id, creation_token: freshCreated.creation_token }), { code: "jelly.conflict" });
  assert.equal((await f.bound.invoke(a.item, { id: fresh.id })).item?.title, "刚建又改");
  await f.bound.invoke(a.deleteItem, { id: fresh.id });
  const untouchedCreated = await f.bound.invoke(a.createItem, { item: { title: "撤回", start_date: "2026-09-12" } });
  const untouched = untouchedCreated.item;
  assert.ok(untouchedCreated.creation_token !== freshCreated.creation_token, "each creation issues a distinct token");
  assert.deepEqual(await f.bound.invoke(a.discardItem, { id: untouched.id, creation_token: untouchedCreated.creation_token }), { ok: true });
  await assert.rejects(f.bound.invoke(a.item, { id: untouched.id }), { code: "jelly.not_found" });
  await assert.rejects(f.bound.invoke(a.discardItem, { id: untouched.id, creation_token: untouchedCreated.creation_token }), { code: "jelly.not_found" });
  // UPP-35: an open entry is an `event` row of the partition's overview, its times read in its own zone, with no reminder.
  assert.deepEqual(f.events(), [{ row_id: item.id, title: "交稿", starts_at: "2026-09-10T01:00:00.000Z", ends_at: "2026-09-11T02:00:00.000Z", all_day: 0, time_zone: zone, remind_at: null }]);
  const moved = (await f.bound.invoke(a.updateItem, { id: item.id, patch: { start_date: "2026-09-15" } })).item;
  assert.deepEqual([moved.start_date, moved.end_date, moved.revision], ["2026-09-15", "2026-09-16", 2]);
  assert.deepEqual(f.events().map(row => row.starts_at), ["2026-09-15T01:00:00.000Z"], "the row moves with the entry, in the same write");
  const done = (await f.bound.invoke(a.updateItem, { id: item.id, patch: { completed: true } })).item;
  assert.ok(done.completed_at);
  assert.deepEqual(f.events(), [], "a done entry has no row");
  // A change lands on the entry as it is now, with no revision to compare (devices writing at once go to sync, C-12).
  const renamed = (await f.bound.invoke(a.updateItem, { id: item.id, patch: { title: "交稿（改）" } })).item;
  assert.deepEqual([renamed.title, renamed.revision, Boolean(renamed.completed_at)], ["交稿（改）", 4, true]);
  assert.deepEqual((await f.month()).items.map(entry => entry.id), [item.id]);
  await f.bound.invoke(a.updateItem, { id: item.id, patch: { completed: false } });
  assert.equal(f.events().length, 1, "opened again, it is back in the overview");
  const { restore } = await f.bound.invoke(a.deleteItem, { id: item.id });
  assert.equal((await f.month()).items.length, 0);
  assert.deepEqual(f.events(), [], "a deleted entry's row goes with it");
  assert.equal(a.deleteItem.action.undo?.capability_id, "jelly.restore");
  const back = (await f.bound.invoke(a.restore, { rows: restore })).rows.items[0]!;
  assert.deepEqual([back.title, back.start_date, back.revision], ["交稿（改）", "2026-09-15", 6]);
  assert.deepEqual(f.events().map(row => row.row_id), [item.id], "put back open, its row is written again");
  // Changed again after it came back: the old restore leaves that row as it is now and names it.
  await f.bound.invoke(a.updateItem, { id: item.id, patch: { title: "改过" } });
  const stale = await f.bound.invoke(a.restore, { rows: restore });
  assert.deepEqual([stale.skipped, stale.rows.items], [[item.id], []]);
  assert.equal((await f.month()).items[0]?.title, "改过");
  // A row put back keeps its title as it was stored; the next change, whatever it changes, trims the blanks around it.
  const { restore: last } = await f.bound.invoke(a.deleteItem, { id: item.id });
  await f.bound.invoke(a.restore, { rows: { items: last.items!.map(row => ({ ...row, title: "  改过  " })) } });
  assert.equal((await f.bound.invoke(a.updateItem, { id: item.id, patch: { completed: true } })).item.title, "改过");
});

test("C-08 jelly.item.discard refuses non-creators, cross-item tokens, and replayed tokens with zero rows deleted", async t => {
  const f = fixture(t);
  const victim = await f.bound.invoke(a.createItem, { item: { title: "重要日程", start_date: "2026-09-14" } });
  const decoy = await f.bound.invoke(a.createItem, { item: { title: "对照日程", start_date: "2026-09-15" } });
  assert.equal(JSON.stringify(await f.month()).includes(victim.creation_token), false, "calendar.list never leaks creation_token");

  // Non-creator agent, workflow, and MCP callers that only know (id, revision) cannot discard an existing entry.
  const attackers: readonly ActionCallContext[] = [
    { ...f.caller, actor_id: "assistant", audience: "agent", principal: simulatedPrincipal("agent", "assistant") },
    { ...f.caller, actor_id: "mcp-ext", audience: "mcp", principal: simulatedPrincipal("mcp", "mcp-ext") },
    { ...f.caller, actor_id: "wf-1", audience: "workflow", principal: simulatedPrincipal("workflow", "wf-1") },
  ];
  for (const attacker of attackers) {
    await assert.rejects(
      f.service.invoke(attacker, a.discardItem, { id: victim.item.id, expected_revision: victim.item.revision } as never),
      { code: "actions.input_invalid" },
    );
    await assert.rejects(
      f.service.invoke(attacker, a.discardItem, { id: victim.item.id, creation_token: "forged-token", expected_revision: victim.item.revision } as never),
      { code: "jelly.not_found" },
    );
    await assert.rejects(
      f.service.invoke(attacker, a.discardItem, { id: victim.item.id, creation_token: decoy.creation_token }),
      { code: "jelly.not_found" },
    );
  }
  await assert.rejects(f.bound.invoke(a.discardItem, { id: victim.item.id, creation_token: victim.item.id }), { code: "jelly.not_found" });
  await assert.rejects(f.bound.invoke(a.discardItem, { id: victim.item.id, creation_token: "   " }), { code: "actions.input_invalid" });
  assert.deepEqual((await f.month()).items.map(entry => entry.id).sort(), [decoy.item.id, victim.item.id].sort(), "0 rows deleted on every refused discard");

  // Deleting an entry via jelly.item.delete invalidates its creation token even if another entry reuses its id.
  await f.bound.invoke(a.deleteItem, { id: decoy.item.id });
  await f.bound.invoke(a.createItem, { item: { id: decoy.item.id, title: "重建同 ID", start_date: "2026-09-15" } });
  await assert.rejects(f.bound.invoke(a.discardItem, { id: decoy.item.id, creation_token: decoy.creation_token }), { code: "jelly.not_found" });
  assert.equal((await f.bound.invoke(a.item, { id: decoy.item.id })).item?.title, "重建同 ID");

  // Only the genuine token deletes the untouched victim once, clearing its overview row too.
  assert.deepEqual(await f.bound.invoke(a.discardItem, { id: victim.item.id, creation_token: victim.creation_token }), { ok: true });
  assert.equal(f.events().some(row => row.row_id === victim.item.id), false, "overview row removed alongside discarded entry");
  await assert.rejects(f.bound.invoke(a.discardItem, { id: victim.item.id, creation_token: victim.creation_token }), { code: "jelly.not_found" });

  // Notes and calendar entries have separate identities even when their stored IDs coincide.
  const { note, creation_token } = await f.bound.invoke(a.createNote, { body: "出发前核对车次", day: "2026-09-16" });
  const appointment = await f.bound.invoke(a.createItem, { item: { id: note.id, title: "出发", start_date: note.day! } });
  await assert.rejects(f.bound.invoke(a.discardItem, { id: note.id, creation_token }), { code: "jelly.not_found" });
  await assert.rejects(f.bound.invoke(a.discardNote, { id: note.id, creation_token: appointment.creation_token }), { code: "jelly.not_found" });
  assert.deepEqual((await f.bound.invoke(a.item, { id: note.id })).item, appointment.item);
  assert.deepEqual((await f.bound.invoke(a.note, { id: note.id })).note, note);
  await f.bound.invoke(a.discardNote, { id: note.id, creation_token });
  assert.deepEqual(await f.bound.invoke(a.discardItem, { id: note.id, creation_token: appointment.creation_token }), { ok: true });
});

test("Jelly keeps undo and the creation token distinct from deletion in a workflow", async t => {
  const f = fixture(t), start_date = "2026-09-07";
  const { item } = await f.bound.invoke(a.createItem, { item: { title: "日程", start_date } });
  const { note } = await f.bound.invoke(a.saveNote, { title: "笔记", body: "保留原文" });
  const { category } = await f.bound.invoke(a.saveCategory, { name: "项目" });
  const { series } = await f.bound.invoke(a.createSeries, { series: { title: "例会", start_date, rule: { unit: "day", every: 1 } } });
  const workflow: ActionCallContext = { ...f.caller, actor_id: "wf-1", audience: "workflow", principal: simulatedPrincipal("workflow", "wf-1") };
  const commands = bindActionClient(f.service, () => workflow);
  const entries = [item.id, `${series.id}@${start_date}`];
  const before = await f.month();
  for (const command of [a.deleteItem, a.deleteSeries, a.deleteNote, a.deleteCategory, a.deleteEntries]) {
    assert.equal(command.action.effect, "local_write");
    assert.equal(command.action.undo?.capability_id, "jelly.restore");
    for (const audience of ["user", "agent", "mcp", "plugin"] as const) assert.equal(actionReachesAudience(command.action, audience), true, audience);
  }
  await assert.rejects(commands.invoke(a.deleteItem, { id: item.id }), { code: "actions.forbidden" });
  await assert.rejects(commands.invoke(a.deleteNote, { id: note.id }), { code: "actions.forbidden" });
  await assert.rejects(commands.invoke(a.deleteCategory, { id: category.id }), { code: "actions.forbidden" });
  for (const scope of ["onlyThis", "thisAndFuture", "all"] as const) {
    await assert.rejects(commands.invoke(a.deleteSeries, { id: series.id, original_date: start_date, scope }), { code: "actions.forbidden" });
    if (scope !== "all") await assert.rejects(commands.invoke(a.deleteEntries, { entries, scope }), { code: "actions.forbidden" });
  }
  await assert.rejects(commands.invoke(a.changeEntries, { entries, change: "delete" } as never), { code: "actions.input_invalid" });
  assert.deepEqual(await f.month(), before);
  assert.deepEqual(await f.bound.invoke(a.note, { id: note.id }), { note });
  const assistant = bindActionClient(f.service, () => ({ ...f.caller, audience: "agent", principal: simulatedPrincipal("agent", "assistant") }));
  const { restore } = await assistant.invoke(a.deleteEntries, { entries });
  assert.ok(!(await f.month()).items.some(entry => entries.includes(entry.id)));
  assert.deepEqual((await assistant.invoke(a.restore, { rows: restore })).skipped, []);
  assert.deepEqual((await f.month()).items.map(entry => entry.id), before.items.map(entry => entry.id));
  const created = await commands.invoke(a.createItem, { item: { title: "由流程新建", start_date } });
  assert.deepEqual(await commands.invoke(a.discardItem, { id: created.item.id, creation_token: created.creation_token }), { ok: true });
  assert.deepEqual((await f.month()).items.map(entry => entry.id), before.items.map(entry => entry.id));
});

test("Jelly deletion keeps the request target and leaves no object to open", () => {
  for (const [definition, kind] of [[a.discardItem, "jelly_item"], [a.discardNote, "jelly_note"],
    [a.deleteItem, "jelly_item"], [a.deleteNote, "jelly_note"], [a.deleteCategory, "jelly_category"]] as const) {
    const input = { id: "removed" }, { action } = definition;
    assert.deepEqual(actionInputSubject(action, input), { kind, id: input.id });
    assert.equal(actionResultSubject(action, input, definition === a.discardItem || definition === a.discardNote ? { ok: true } : { restore: {} }), null, definition.capability_id);
    assert.equal(action.removes_subject, true, definition.capability_id);
  }
  for (const command of [a.changeEntries, a.deleteEntries, a.restore]) assert.equal(command.action.result_subject, false);
});

test("Jelly deletes the category but keeps its entries when reporting changes", async t => {
  const { home, caller, bound } = fixture(t);
  const categoryInput = { name: "Planning" }, saved = await bound.invoke(a.saveCategory, categoryInput);
  const category = { kind: "jelly_category", id: saved.category.id };
  assert.deepEqual(actionResultSubject(a.saveCategory.action, categoryInput, saved), { subject: category, revision: String(saved.category.revision) });
  const { item } = await bound.invoke(a.createItem, { item: { title: "Review", start_date: "2026-09-07", category_id: category.id } });
  const db = openJellyStore(home, "a");
  try {
    const notices: PluginInvalidateTarget[] = [];
    const ui = { invalidate(target?: PluginInvalidateTarget) { assert.ok(target); notices.push(target); } };
    const handlers = createJellyActionHandlers({ read: db.read, write: async work => {
      const { result, changes } = db.write(store => ({ result: work(store), changes: store.changes }));
      changes.tell(ui);
      return result;
    } }, ui);
    const deletion = handlers.find(handler => handler.capability_id === a.deleteCategory.capability_id);
    assert.ok(deletion);
    await deletion.handle({ ...caller, beforeEffect: async () => {} }, { id: category.id });
    const latest = new Map<string, string>();
    for (const notice of notices) if (notice.objects !== "same") {
      for (const { kind, id } of notice.subjects ?? []) latest.set(kind + "/" + id, notice.objects ?? "changed");
    }
    assert.equal(latest.get("jelly_item/" + item.id), "changed");
    assert.equal(latest.get("jelly_category/" + category.id), "gone");
    assert.ok(notices.some(n => n.topics?.includes("self") && n.subjects?.some(row => row.id === item.id)));
  } finally { db.close(); }
});

test("a weekly series answers each scope at one occurrence, and its occurrences come back with the series id", async t => {
  const f = fixture(t);
  const { series } = await f.bound.invoke(a.createSeries, { series: { title: "站会", start_date: "2026-09-07", start_time: 570, end_time: 585, rule: { unit: "week", every: 1, weekdays: [1, 3] }, time_zone: zone } });
  const ids = async () => (await f.month()).items.map(entry => entry.id);
  assert.equal((await ids()).length, 8);
  assert.deepEqual((await f.bound.invoke(a.item, { id: `${series.id}@2026-09-09` })).series?.id, series.id);
  await f.bound.invoke(a.updateSeries, { id: series.id, original_date: "2026-09-09", scope: "onlyThis", patch: { title: "改期站会", start_date: "2026-09-10", end_date: "2026-09-10" } });
  assert.equal((await f.month()).items.find(entry => entry.id === `${series.id}@2026-09-09`)?.start_date, "2026-09-10");
  await f.bound.invoke(a.updateSeries, { id: series.id, original_date: "2026-09-14", scope: "onlyThis", patch: { completed: true } });
  const split = await f.bound.invoke(a.updateSeries, { id: series.id, original_date: "2026-09-21", scope: "thisAndFuture", patch: { title: "新站会" } });
  assert.equal(split.ended?.rule.until, "2026-09-20"); assert.notEqual(split.series.id, series.id);
  assert.deepEqual((await f.month()).items.filter(entry => entry.title === "新站会").map(entry => entry.start_date), ["2026-09-21", "2026-09-23", "2026-09-28", "2026-09-30"]);
  const { series: left, restore } = await f.bound.invoke(a.deleteSeries, { id: series.id, original_date: "2026-09-07", scope: "all" });
  assert.equal(left, null);
  assert.equal(a.deleteSeries.action.removes_subject, undefined);
  assert.equal(actionResultSubject(a.deleteSeries.action, { id: series.id }, { series: left, restore }), null);
  assert.equal((await ids()).filter(id => id.startsWith(series.id)).length, 0);
  await f.bound.invoke(a.restore, { rows: restore });
  assert.equal((await ids()).filter(id => id.startsWith(series.id)).length, 4);
  await assert.rejects(f.bound.invoke(a.updateSeries, { id: split.series.id, original_date: "2026-09-22", scope: "onlyThis", patch: { title: "周二" } }), { code: "jelly.invalid" });
  // B112-02: undo of a partial deletion leaves a subsequently deleted series gone.
  const future = split.series;
  const partial = await f.bound.invoke(a.deleteSeries, { id: future.id, original_date: future.start_date, scope: "onlyThis" });
  assert.ok(partial.series);
  assert.deepEqual(actionResultSubject(a.deleteSeries.action, { id: future.id }, partial), { subject: { kind: "jelly_item", id: future.id }, revision: String(partial.series.revision) });
  await f.bound.invoke(a.deleteSeries, { id: future.id, original_date: "2026-09-23", scope: "all" });
  assert.deepEqual((await f.bound.invoke(a.restore, { rows: partial.restore })).skipped, [future.id]);
  // B112-14: a replacement can reach the old receipt's exact revision.
  const replacement = (await f.bound.invoke(a.createSeries, { series: { id: future.id, title: "新的系列",
    start_date: future.start_date, rule: future.rule } })).series;
  const revised = (await f.bound.invoke(a.updateSeries, { id: replacement.id,
    original_date: replacement.start_date, scope: "all", patch: { title: "保留新的系列" } })).series;
  assert.equal(revised.revision, partial.series.revision);
  assert.deepEqual((await f.bound.invoke(a.restore, { rows: partial.restore })).skipped, [future.id]);
  assert.deepEqual((await f.bound.invoke(a.item, { id: future.id })).series, revised);
  const currentDelete = await f.bound.invoke(a.deleteSeries, { id: revised.id,
    original_date: revised.start_date, scope: "onlyThis" });
  const currentUndo = await f.bound.invoke(a.restore, { rows: currentDelete.restore });
  assert.deepEqual(currentUndo.skipped, []);
  assert.deepEqual(currentUndo.rows.series[0], { ...revised, revision: revised.revision + 2 });
});

test("SLIM-20 calendar pages interleave single and recurring entries and resume after a deleted occurrence", async t => {
  const { bound } = fixture(t);
  const range = { start: "2026-09-07", end: "2026-09-08", page_size: 2 };
  await bound.invoke(a.createItem, { item: { id: "trip", title: "Trip", start_date: "2026-09-06", end_date: range.end } });
  await bound.invoke(a.createItem, { item: { id: "call", title: "Call", start_date: range.start, start_time: 600, end_time: 630 } });
  await bound.invoke(a.createSeries, { series: { id: "standup", title: "Standup", start_date: range.start, rule: { unit: "week", every: 1, weekdays: [1, 2], until: range.end } } });
  const first = await bound.invoke(a.calendar, range);
  assert.deepEqual(first.items.map(row => row.id), ["trip", "standup@2026-09-07"]);
  assert.ok(first.next_cursor);
  await bound.invoke(a.deleteSeries, { id: "standup", original_date: range.start, scope: "onlyThis" });
  const rest = await bound.invoke(a.calendar, { ...range, cursor: first.next_cursor });
  assert.deepEqual(rest.items.map(row => row.id), ["standup@2026-09-08", "call"]);
  assert.equal(rest.next_cursor, null);
});

test("SLIM-20 a note cursor keeps its date and text filters when the previous row is deleted", async t => {
  const { bound, home } = fixture(t), day = "2026-09-07", nextDay = "2026-09-08";
  const store = openJellyStore(home, "a");
  try {
    store.write(rows => {
      const stamp = "2026-09-07T08:30:00.000Z";
      for (const [id, title, date] of [["a", "Find A", day], ["b", "Find B", day], ["c", "Other", day], ["d", "Find D", nextDay]] as const) {
        rows.insert("note", { id, day: date, title, body: "", body_marks: [], other_title: null, revision: 1, created_at: stamp, updated_at: stamp });
      }
    });
  } finally { store.close(); }
  const filter = { day, query: "find", page_size: 1 };
  const first = await bound.invoke(a.notes, filter);
  assert.deepEqual(first.items.map(row => row.id), ["a"]);
  assert.ok(first.next_cursor);
  await bound.invoke(a.deleteNote, { id: "a" });
  const rest = await bound.invoke(a.notes, { ...filter, cursor: first.next_cursor });
  assert.deepEqual(rest.items.map(row => row.id), ["b"]);
  assert.equal(rest.next_cursor, null);
  const range = { start: day, end: nextDay, page_size: 1 };
  const firstDay = await bound.invoke(a.noteDays, range);
  assert.deepEqual(firstDay.items, [day]);
  assert.ok(firstDay.next_cursor);
  assert.deepEqual(await bound.invoke(a.noteDays, { ...range, cursor: firstDay.next_cursor }), { items: [nextDay], next_cursor: null });
});

test("SLIM-20 search and workflow callers can reach older records in a large Jelly library", async t => {
  const { bound, home } = fixture(t);
  const store = openJellyStore(home, "a");
  const old = "2000-01-03T00:00:00.000Z", recent = "2026-09-01T00:00:00.000Z";
  try {
    store.write(rows => {
      for (let i = 0; i <= 2000; i++) {
        const entry = { title: "Meeting", kind: "event" as const, category_id: "uncategorized", start_date: "2000-01-03", end_date: "2000-01-03",
          start_time: null, end_time: null, time_zone: "UTC", notes: "", reminder_minutes: null, revision: 1, created_at: old, updated_at: i ? recent : old };
        rows.insert("item", { ...entry, id: `event-${i}`, completed_at: old });
        if (i <= 500) {
          rows.insert("series", { ...entry, id: `weekly-${i}`, rule: { unit: "week", every: 1, weekdays: [1], until: entry.end_date }, exceptions: {}, completions: {} });
          rows.insert("note", { id: `note-${i}`, title: `Diary ${i}`, body: "", day: null, other_title: null, body_marks: [],
            revision: 1, created_at: old, updated_at: entry.updated_at });
        }
      }
    });
  } finally { store.close(); }
  const remaining = new Set(["event-0", "weekly-0", "note-0"]);
  let cursor: string | null = null;
  do {
    const page: SearchEntriesPage = await bound.invoke(jellySearchActions.entries, { cursor, limit: 100 });
    for (const row of page.entries) remaining.delete(row.subject.id);
    cursor = page.next_cursor;
  } while (cursor !== null && remaining.size);
  assert.deepEqual([...remaining], []);
  let reached = false;
  cursor = null;
  do {
    const page: { items: readonly { item_id: string; title: string }[]; next_cursor: string | null } = await bound.invoke(jellyContentActions.list, { cursor });
    reached ||= page.items.some(row => row.item_id === "note-0" && row.title === "Diary 0");
    cursor = page.next_cursor;
  } while (cursor !== null && !reached);
  assert.ok(reached);
});

test("SLIM-20 Jelly invalidates only committed changes on redelivery, undo and a series split", async t => {
  const { home, caller, bound } = fixture(t);
  const db = openJellyStore(home, "a");
  try {
    const notices: InvalidateTarget[] = [];
    const handlers = createJellyActionHandlers({
      read: db.read,
      write: async run => db.write(run),
    }, { invalidate(target) { assert.ok(target); notices.push(target); } });
    const run = (action: ActionReference, input: unknown) => {
      const handler = handlers.find(entry => entry.capability_id === action.capability_id);
      assert.ok(handler);
      return handler.handle({ ...caller, beforeEffect: async () => {} }, input);
    };
    const delivery = { request_id: "same-delivery", title: "Meeting notes", body: "Decisions" };
    const receipt = await run(jellyContentActions.receive, delivery);
    const [note] = db.read(store => store.notes());
    assert.ok(note);
    const noteTarget = { topics: ["self", "search"], subjects: [{ kind: "jelly_note", id: note.id }] };
    assert.deepEqual(notices.splice(0), [noteTarget]);
    assert.deepEqual(await run(jellyContentActions.receive, delivery), receipt);
    assert.deepEqual(notices, []);

    const { restore } = await bound.invoke(a.deleteNote, { id: note.id });
    await run(a.restore, { rows: restore });
    assert.deepEqual(notices.splice(0), [noteTarget]);
    await run(a.restore, { rows: restore });
    assert.deepEqual(notices, []);

    const { series } = await bound.invoke(a.createSeries, { series: { title: "Weekly", start_date: "2026-09-07", rule: { unit: "week", every: 1, weekdays: [1] } } });
    await run(a.updateSeries, { id: series.id, original_date: "2026-09-14", scope: "thisAndFuture", patch: { title: "Later" } });
    const occurrences = (await bound.invoke(a.calendar, { start: "2026-09-14", end: "2026-09-14" })).items;
    const newId = occurrences.find(entry => entry.title === "Later")?.series_id;
    assert.ok(newId && newId !== series.id);
    assert.deepEqual(notices, [{ topics: ["self", "overview", "search", "home", "mainline"], subjects: [
      { kind: "jelly_item", id: series.id }, { kind: "jelly_item", id: newId },
    ] }]);
    for (const action of [jellyContentActions.receive, a.restore, a.updateSeries]) assert.deepEqual(action.action.invalidates, []);
  } finally { db.close(); }
});

test("deleting a category moves its entries, including a single date's change, to uncategorized, and undo moves them back", async t => {
  const f = fixture(t);
  const { category } = await f.bound.invoke(a.saveCategory, { name: "工作", color: "#3366CC" });
  await assert.rejects(f.bound.invoke(a.saveCategory, { name: " 工作 " }), { code: "jelly.invalid" });
  await assert.rejects(f.bound.invoke(a.saveCategory, { id: "uncategorized", read_revision: 0, name: "别的" }), { code: "jelly.invalid" });
  const recolored = (await f.bound.invoke(a.saveCategory, { id: "uncategorized", read_revision: 0, color: "#123456" })).category;
  assert.equal(recolored.revision, 1);
  // #75 (was: refused as jelly.conflict / jelly.invalid): a save on an older read lands; a name both sides changed differently
  // keeps the person's and puts the other beside it, colour and order are written as given.
  await f.service.invoke({ ...f.caller, audience: "agent" }, a.saveCategory, { id: category.id, read_revision: 1, read_name: "工作", name: "公司" });
  const merged = (await f.bound.invoke(a.saveCategory, { id: category.id, read_revision: 1, read_name: "工作", name: "工作室", color: "#000000" })).category;
  assert.deepEqual([merged.name, merged.other_name, merged.color, merged.revision], ["工作室", "公司", "#000000", 3]);
  assert.equal((await f.bound.invoke(a.saveCategory, { id: category.id, read_revision: 1, color: "#3366CC" })).category.other_name, "公司", "a save that leaves the name keeps the other one shown");
  // No read revision is an intended whole replacement: written as given, and a name save clears what was shown.
  const whole = (await f.bound.invoke(a.saveCategory, { id: category.id, name: "工作" })).category;
  assert.deepEqual([whole.name, whole.other_name, whole.revision], ["工作", null, 5]);
  // The person kept the name they read while it was renamed elsewhere: the other name is taken, nothing to show.
  await f.service.invoke({ ...f.caller, audience: "agent" }, a.saveCategory, { id: category.id, name: "公司" });
  const unchanged = (await f.bound.invoke(a.saveCategory, { id: category.id, read_revision: 5, read_name: "工作", name: "工作" })).category;
  assert.deepEqual([unchanged.name, unchanged.other_name], ["公司", null]);
  const { item } = await f.bound.invoke(a.createItem, { item: { title: "评审", start_date: "2026-09-02", category_id: category.id } });
  const { series } = await f.bound.invoke(a.createSeries, { series: { title: "周会", start_date: "2026-09-07", rule: { unit: "week", every: 1, weekdays: [1] } } });
  await f.bound.invoke(a.updateSeries, { id: series.id, original_date: "2026-09-14", scope: "onlyThis", patch: { category_id: category.id } });
  const later = (await f.bound.invoke(a.createItem, { item: { title: "随后删除", start_date: "2026-09-03", category_id: category.id } })).item;
  const changed = (await f.bound.invoke(a.createItem, { item: { title: "另一件", start_date: "2026-09-03", category_id: category.id } })).item;
  const reused = (await f.bound.invoke(a.createItem, { item: { title: "原来的事项", start_date: "2026-09-04", category_id: category.id } })).item;
  const { restore } = await f.bound.invoke(a.deleteCategory, { id: category.id });
  const after = await f.month();
  assert.deepEqual(after.categories.map(row => row.id), ["uncategorized"]);
  assert.ok(after.items.every(entry => entry.category_id === "uncategorized"));
  // One moved entry since the delete stays where it is; the category and the rest still come back.
  // B112-02: one untouched item, one revised item, and one removed through another call.
  const other = (await f.bound.invoke(a.updateItem, { id: changed.id, patch: { title: "另一件（改过）" } })).item;
  await f.bound.invoke(a.deleteItem, { id: later.id });
  await f.bound.invoke(a.deleteItem, { id: reused.id });
  const replacement = (await f.bound.invoke(a.createItem, { item: { id: reused.id, title: "同 ID 新事项", start_date: "2026-09-04" } })).item;
  const kept = (await f.bound.invoke(a.updateItem, { id: replacement.id, patch: { title: "保留新事项" } })).item;
  const after2 = await f.bound.invoke(a.restore, { rows: restore });
  assert.deepEqual(after2.skipped.sort(), [other.id, later.id, reused.id].sort());
  assert.deepEqual((await f.bound.invoke(a.item, { id: reused.id })).item, kept);
  assert.deepEqual(after2.rows.items.map(row => row.id), [item.id]);
  await assert.rejects(f.bound.invoke(a.item, { id: later.id }), { code: "jelly.not_found" });
  const back = await f.month();
  assert.equal(back.items.find(entry => entry.id === item.id)?.category_id, category.id);
  assert.equal(back.items.find(entry => entry.id === `${series.id}@2026-09-14`)?.category_id, category.id);
  assert.deepEqual(back.items.filter(entry => entry.id === other.id).map(entry => [entry.category_id, entry.title]), [["uncategorized", "另一件（改过）"]]);
  // A category deleted and then made again under the same name: the old one stays out, as saving it would.
  const { category: again } = await f.bound.invoke(a.saveCategory, { name: "家里" });
  const { restore: home } = await f.bound.invoke(a.deleteCategory, { id: again.id });
  await f.bound.invoke(a.saveCategory, { name: "家里" });
  assert.deepEqual((await f.bound.invoke(a.restore, { rows: home })).skipped, [again.id]);
  // Reusing the category's ID must not attach the old appointments to an unrelated category.
  const old = (await f.bound.invoke(a.saveCategory, { name: "项目 A" })).category;
  const meeting = (await f.bound.invoke(a.createItem, { item: { title: "项目 A 评审", category_id: old.id, start_date: "2026-09-05" } })).item;
  const removed = await f.bound.invoke(a.deleteCategory, { id: old.id });
  await f.bound.invoke(a.saveCategory, { id: old.id, name: "项目 B" });
  assert.deepEqual((await f.bound.invoke(a.restore, { rows: removed.restore })).skipped.sort(), [old.id, meeting.id].sort());
  assert.equal((await f.bound.invoke(a.item, { id: meeting.id })).item?.category_id, "uncategorized");
  // 「未分类」 is never put back through restore, so it cannot be renamed that way.
  const renamed = await f.bound.invoke(a.restore, { rows: { categories: [{ ...recolored, name: "别的", revision: recolored.revision - 1 }] } });
  assert.deepEqual(renamed.skipped, ["uncategorized"]);
  await assert.rejects(f.bound.invoke(a.deleteCategory, { id: "uncategorized" }), { code: "jelly.invalid" });
});

test("an occurrence moved before its series' first date still shows in the range it moved to", async t => {
  const f = fixture(t);
  const { series } = await f.bound.invoke(a.createSeries, { series: { title: "周会", start_date: "2026-10-05", rule: { unit: "week", every: 1, weekdays: [1] } } });
  await f.bound.invoke(a.updateSeries, { id: series.id, original_date: "2026-10-05", scope: "onlyThis", patch: { start_date: "2026-09-25" } });
  assert.deepEqual((await f.month()).items.map(entry => [entry.id, entry.start_date, entry.end_date]), [[`${series.id}@2026-10-05`, "2026-09-25", "2026-09-25"]]);
});

test("JPRV-02 editing a note in one window preserves its new date in another, including a detached day note", async t => {
  const { bound, caller, service } = fixture(t);
  const day = "2026-09-03", moved = "2026-09-05";
  const { note } = await bound.invoke(a.saveNote, { body: "讨论时间", day });
  const state: JellyState = { tab: "notes", selected: day, anchor: day, mode: "month", dayNote: blankNote(day), note: blankNote(), quickDrafts: new Map(),
    notes: [], noteQuery: "", notesCursor: null, noteRead: false, notesRead: false, categoriesOpen: false, notice: null,
    categories: [], occurrences: [], loaded: null, filter: new Set(), query: "", load: "ready", error: null, draft: null, picked: new Set() };
  let onSave: (() => Promise<void>) | undefined;
  const view = Object.assign(new EventTarget() as HTMLElement, { querySelector: () => null, querySelectorAll: () => [] });
  const unexpected = () => assert.fail("Editing a note should need only the note actions");
  const host: NotesDeps["host"] = {
    root: view, scope: { signal: t.signal, own(cleanup) { t.after(cleanup); return cleanup; } } as NotesDeps["host"]["scope"],
    readRefusal: () => "", onRefresh: () => () => {}, actionAvailability: unexpected, confirmBox: unexpected, showToast: unexpected,
    async invokeAction<T>(ref: ActionReference, input: unknown) {
      const result = await service.invoke(caller, ref, input);
      if (ref.capability_id === a.saveNote.capability_id) await onSave?.();
      return result as T;
    },
  };
  const page = createNotesController({ host, state, view, composing: new WeakSet(),
    paint() {}, fail(error) { throw error; }, toast: unexpected, undo: unexpected });
  const read = async () => (await bound.invoke(a.note, { id: note.id })).note;
  assert.ok(await page.openNote(note.id));
  await bound.invoke(a.saveNote, { id: note.id, day: moved, body: "另一处的想法" });
  Object.assign(state.note, { body: "这边的想法", dirty: true });
  await page.saveNote(state.note);
  const merged = await read();
  assert.equal(merged.day, moved);
  assert.equal(state.note.day, moved);
  assert.equal(merged.body, "这边的想法\n另一处的想法");
  assert.equal(merged.body_marks[0]?.text, "另一处的想法");
  await bound.invoke(a.saveNote, { id: note.id, day: null });
  Object.assign(state.note, { body: merged.body + "\n确认", dirty: true });
  await page.saveNote(state.note);
  assert.equal((await read()).day, null);
  assert.ok(await page.openNote(note.id));
  assert.equal(state.note.day, null);

  // Both changed the date. A later, explicit choice still lands, including a change while the first reply is pending.
  await bound.invoke(a.saveNote, { id: note.id, day: moved });
  Object.assign(state.note, { day, dayEdited: true, dirty: true });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  onSave = async () => { entered.resolve(); await release.promise; };
  const saving = page.saveNote(state.note);
  await entered.promise;
  assert.equal((await read()).day, day);
  Object.assign(state.note, { day: "2026-09-12", dayEdited: true, dirty: true });
  release.resolve();
  await saving;
  assert.equal((await read()).day, "2026-09-12");

  state.tab = "calendar";
  const { note: other } = await bound.invoke(a.saveNote, { day, body: "当天的另一篇" });
  const current = (await bound.invoke(a.saveNote, { id: note.id, day })).note;
  state.dayNote = { ...blankNote(day), note: current, body: "在日历里继续写", dirty: true };
  await bound.invoke(a.saveNote, { id: note.id, day: moved });
  await page.saveNote(state.dayNote);
  assert.equal((await read()).day, moved);
  assert.equal((await read()).body, "在日历里继续写");
  await t.waitFor(() => assert.equal(state.dayNote.note?.id, other.id));
  assert.equal(state.dayNote.body, other.body);
});

test("an agent changing a line retains a concurrent append without reviving the replaced line", async t => {
  const f = fixture(t);
  const base = "# 要点\n\n- 订会议室";
  const { note } = await f.bound.invoke(a.saveNote, { title: "会议", body: base });
  const read = { id: note.id, read_title: note.title, read_revision: note.revision, read_body: base };
  await f.bound.invoke(a.saveNote, { ...read, body: base + "\n- 带投影" });
  await f.service.invoke({ ...f.caller, audience: "agent" }, a.saveNote, { ...read, body: "# 要点（周一）\n\n- 订大会议室" });
  const { note: merged } = await f.bound.invoke(a.note, { id: note.id });
  assert.equal(merged.body, "# 要点（周一）\n\n- 订大会议室\n- 带投影");
  assert.deepEqual(merged.body_marks, []);
});

test("notes keep plain text or Markdown, pin to a day, list by day or words, merge a stale save by line and come back after delete", async t => {
  const f = fixture(t);
  const calendarBeforeNotes = await f.month();
  const { note } = await f.bound.invoke(a.saveNote, { title: "周一", body: "# 要点\n\n- 订会议室", day: "2026-09-07" });
  await f.service.invoke({ ...f.caller, audience: "agent" }, a.saveNote, { read_revision: 0, title: "随想", body: "没有日期" });
  assert.deepEqual((await f.bound.invoke(a.notes, { day: "2026-09-07" })).items.map(row => row.id), [note.id]);
  assert.deepEqual((await f.bound.invoke(a.notes, { day: null })).items.map(row => row.title), ["随想"]);
  assert.deepEqual((await f.bound.invoke(a.notes, { query: "会议室" })).items.map(row => [row.id, row.excerpt]), [[note.id, "# 要点 - 订会议室"]]);
  // B112-13: the calendar-only response has the same contents whether the person has pinned notes or not.
  assert.deepEqual(await f.month(), calendarBeforeNotes);
  assert.deepEqual(Object.keys(calendarBeforeNotes).sort(), ["categories", "items", "next_cursor"]);
  assert.deepEqual(await f.bound.invoke(a.noteDays, { start: "2026-09-01", end: "2026-09-30" }), { items: ["2026-09-07"], next_cursor: null });
  assert.deepEqual(await f.bound.invoke(a.noteDays, { start: "2026-09-08", end: "2026-09-30" }), { items: [], next_cursor: null });
  await assert.rejects(f.bound.invoke(a.noteDays, { start: "2026-09-08", end: "2026-09-07" }), { code: "jelly.invalid" });
  const first = await f.bound.invoke(a.notes, { page_size: 1 });
  assert.ok(first.next_cursor);
  const next = await f.bound.invoke(a.notes, { cursor: first.next_cursor, page_size: 1 });
  assert.deepEqual([...first.items, ...next.items].map(row => row.title).sort(), ["周一", "随想"]);
  assert.equal(next.next_cursor, null);
  const read = note.body;
  const saved = (await f.bound.invoke(a.saveNote, { id: note.id, read_revision: 1, read_body: read, body: "# 要点\n\n- 订会议室\n- 带投影" })).note;
  assert.deepEqual([saved.title, saved.body, saved.day, saved.revision, saved.body_marks], ["周一", "# 要点\n\n- 订会议室\n- 带投影", "2026-09-07", 2, []]);
  // #75: appending a line after the room did not change the room. Keep the new wording and the addition once each.
  const merged = (await f.bound.invoke(a.saveNote, { id: note.id, read_revision: 1, read_body: read, body: "# 要点（周一）\n\n- 订大会议室" })).note;
  assert.equal(merged.body, "# 要点（周一）\n\n- 订大会议室\n- 带投影");
  assert.deepEqual([merged.revision, merged.body_marks, merged.other_title], [3, [], null]);
  // A second editor of revision 2 really did change the same line. Only the other version of that line is marked.
  const conflict = (await f.bound.invoke(a.saveNote, { id: note.id, read_revision: saved.revision, read_body: saved.body, body: "# 要点\n\n- 订小会议室\n- 带投影" })).note;
  assert.equal(conflict.body, "# 要点（周一）\n\n- 订小会议室\n- 订大会议室\n- 带投影");
  assert.deepEqual([conflict.revision, conflict.body_marks, conflict.other_title], [4, [{ start: 3, text: "- 订大会议室\n" }], null]);
  // Without the read text the lines both share stand in for it: nothing either side holds is lost.
  const unread = (await f.bound.invoke(a.saveNote, { id: note.id, read_revision: merged.revision, body: "# 要点（周一）\n\n- 另起一行" })).note;
  assert.equal(unread.body, "# 要点（周一）\n\n- 另起一行\n- 订小会议室\n- 订大会议室\n- 带投影");
  assert.deepEqual(unread.body_marks, [{ start: 3, text: "- 订小会议室\n- 订大会议室\n- 带投影" }]);
  // A title both sides changed differently keeps the person's and shows the other beside it until the next title save.
  await f.service.invoke({ ...f.caller, audience: "agent" }, a.saveNote, { id: note.id, read_revision: unread.revision, read_title: "周一", title: "周一例会" });
  const titled = (await f.bound.invoke(a.saveNote, { id: note.id, read_revision: unread.revision, read_title: "周一", title: "周一晨会" })).note;
  assert.deepEqual([titled.title, titled.other_title, titled.body], ["周一晨会", "周一例会", unread.body]);
  // Marks follow the text: lines the person later changes or deletes are no longer marked.
  const edited = (await f.bound.invoke(a.saveNote, { id: note.id, read_revision: titled.revision, read_body: titled.body, body: "前言\n" + titled.body.replace("- 订大会议室\n", "") })).note;
  assert.equal(edited.body, "前言\n# 要点（周一）\n\n- 另起一行\n- 订小会议室\n- 带投影");
  assert.deepEqual(edited.body_marks, [], "the marked run lost a line, so it is no longer the other side's text");
  assert.equal(edited.other_title, "周一例会", "a save that leaves the title keeps the other one shown");
  // No read revision is an intended whole replacement: written as given, no merge.
  const whole = (await f.bound.invoke(a.saveNote, { id: note.id, title: "周一", body: "改过" })).note;
  assert.deepEqual([whole.title, whole.other_title, whole.body, whole.body_marks], ["周一", null, "改过", []]);
  const { restore } = await f.bound.invoke(a.deleteNote, { id: note.id });
  await assert.rejects(f.bound.invoke(a.note, { id: note.id }), { code: "jelly.not_found" });
  // A stale whole save of a note deleted elsewhere does not create it again.
  await assert.rejects(f.bound.invoke(a.saveNote, { id: note.id, read_revision: 2, body: "删了还写" }), { code: "jelly.not_found" });
  await f.bound.invoke(a.restore, { rows: restore });
  assert.equal((await f.bound.invoke(a.note, { id: note.id })).note.body, "改过");
});

test("decision 91: a note handed in or saved keeps its title and body whole, and an untitled note is named by its whole first line", async t => {
  const { home, caller, bound } = fixture(t);
  const db = openJellyStore(home, "a");
  try {
    const handlers = createJellyActionHandlers({ read: db.read, write: async run => db.write(run) }, { invalidate() {} });
    const run = (action: ActionReference, input: unknown) => handlers.find(entry => entry.capability_id === action.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input);
    // Far past the old 500 / 200000 cuts, in emoji (two UTF-16 units each) and over several lines.
    const title = "交接标题 " + "😀".repeat(1_000), body = "第一行\n" + "😀".repeat(210_000) + "\n尾";
    await run(jellyContentActions.receive, { request_id: "long-delivery", title, body });
    const [received] = db.read(store => store.notes());
    assert.ok(received);
    assert.equal(received.title, title, "the handed title is stored whole");
    assert.equal(received.body, body, "the handed body is stored whole");
    const saved = (await bound.invoke(a.saveNote, { title, body })).note;
    assert.deepEqual([saved.title === title, saved.body === body], [true, true], "a save keeps both whole");
    const firstLine = "# 标题 " + "长".repeat(300);
    const untitled = (await bound.invoke(a.saveNote, { title: "", body: firstLine + "\n正文" })).note;
    assert.equal((await run(jellyContentActions.read, { item_id: untitled.id }) as { title: string }).title, firstLine, "the whole first line, as written");
  } finally { db.close(); }
});

test("SLIM-20 the calendar keeps past one-offs when a new reminder is added", { timeout: 90_000 }, async t => {
  const f = fixture(t);
  const past = { start_date: "2000-01-01", end_date: "2000-01-01", time_zone: "UTC" };
  const pastTitles = Array.from({ length: 500 }, (_, i) => "Past " + i);
  for (const title of pastTitles) await f.bound.invoke(a.createItem, { item: { ...past, title } });
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const result = await f.bound.invoke(a.createItem, { item: { title: "Tomorrow", start_date: day, end_date: day,
    start_time: 600, end_time: 660, time_zone: "UTC", reminder_minutes: 5 } });
  assert.deepEqual(new Set(f.events().map(row => row.title)), new Set([...pastTitles, "Tomorrow"]));
  assert.deepEqual(f.events().find(row => row.row_id === result.item.id), { row_id: result.item.id, title: "Tomorrow",
    starts_at: day + "T10:00:00.000Z", ends_at: day + "T11:00:00.000Z", time_zone: "UTC", all_day: 0, remind_at: day + "T09:55:00.000Z" });
});

test("one permission check of a plugin asks the project's supervisors about that plugin only", async t => {
  const f = fixture(t);
  await f.bound.invoke(a.createItem, { item: { title: "started", start_date: "2026-09-01" } });
  const state = PluginSupervisor.prototype.state, asked = new Set<string>(), principal = { kind: "plugin", plugin_uuid: JELLY_PLUGIN_ID } as const;
  t.mock.method(PluginSupervisor.prototype, "state", function(this: PluginSupervisor, pluginId: string) { asked.add(pluginId); return state.call(this, pluginId); });
  const { verdict } = f.host.permissions!.service.check({ scope: { kind: "partition", partitionId: "a" }, subject: { kind: "plugin", pluginUuid: JELLY_PLUGIN_ID },
    caller: { principal, project_id: "a" }, capability: capability.action(a.createItem.capability_id), effect: "local_write" });
  assert.equal(verdict, "allow");
  assert.deepEqual([...asked], [JELLY_PLUGIN_ID], "never about every plugin the project runs, which made each write cost plugins times plugins");
});

test("SLIM-20 B2R-04 every one-off reminder is visible before and after a different item completes", { timeout: 180_000 }, async t => {
  const f = fixture(t), day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const entry = { start_date: day, end_date: day, start_time: 600, end_time: 660, time_zone: "UTC", reminder_minutes: 5 };
  const first = (await f.bound.invoke(a.createItem, { item: { ...entry, title: "First" } })).item;
  for (let i = 1; i < 500; i++) await f.bound.invoke(a.createItem, { item: { ...entry, title: "Busy " + i } });
  const last = (await f.bound.invoke(a.createItem, { item: { ...entry, start_time: 601, title: "Next reminder" } })).item;
  assert.ok(f.events().some(row => row.row_id === last.id && row.remind_at === day + "T09:56:00.000Z"));
  await f.bound.invoke(a.updateItem, { id: first.id, patch: { completed: true } });
  assert.ok(!f.events().some(row => row.row_id === first.id));
  assert.deepEqual(f.events().find(row => row.row_id === last.id), { row_id: last.id, title: "Next reminder", starts_at: day + "T10:01:00.000Z",
    ends_at: day + "T11:00:00.000Z", time_zone: "UTC", all_day: 0, remind_at: day + "T09:56:00.000Z" });
});

test("deleting a category matches exact category_id without LIKE wildcard or exception notes false positives", async t => {
  const f = fixture(t);
  const catWild = (await f.bound.invoke(a.saveCategory, { name: "Wild", color: "#111111" })).category;
  const catOther = (await f.bound.invoke(a.saveCategory, { name: "Other", color: "#222222" })).category;
  const unrelated = (await f.bound.invoke(a.createSeries, { series: { title: "无关重复", start_date: "2026-09-07", rule: { unit: "week", every: 1, weekdays: [1] }, category_id: catOther.id, time_zone: zone } })).series;
  // Add an occurrence exception whose notes text mentions the deleted category's JSON pattern without targeting its category_id.
  const withNotes = (await f.bound.invoke(a.updateSeries, {
    id: unrelated.id, original_date: "2026-09-07", scope: "onlyThis",
    patch: { notes: `mentions "category_id":"${catWild.id}" inside notes` },
  })).series!;
  const matching = (await f.bound.invoke(a.createSeries, { series: { title: "真匹配", start_date: "2026-09-07", rule: { unit: "week", every: 1, weekdays: [1] }, category_id: catOther.id, time_zone: zone } })).series;
  const withCatException = (await f.bound.invoke(a.updateSeries, {
    id: matching.id, original_date: "2026-09-07", scope: "onlyThis",
    patch: { category_id: catWild.id },
  })).series!;
  const deleted = await f.bound.invoke(a.deleteCategory, { id: catWild.id });
  assert.deepEqual(deleted.restore.modified?.map(item => item.id), [withCatException.id], "only genuinely matching series are modified and recorded in restore");
  const list = (await f.month()).items;
  assert.equal(list.find(entry => entry.series_id === unrelated.id)?.revision, withNotes.revision, "unrelated series revision stays unchanged");
  assert.equal(list.find(entry => entry.series_id === matching.id)?.category_id, "uncategorized", "matching exception category_id is reassigned");
});

/** The page's parts as the client finds and draws them: each is one box, and `drawn` hears the markup put in it. */
function fakeParts(drawn: (name: string, markup: string) => void) {
  const boxes = new Map<string, unknown>();
  // The question which dates of a repeating entry are meant: the second answer, this one and those after it.
  const heard = new Map<string, () => void>();
  const asking = { returnValue: "", addEventListener(type: string, fn: () => void) { heard.set(type, fn); }, removeEventListener() {},
    querySelector: () => ({ innerHTML: "", querySelectorAll: () => [], addEventListener() {} }), showModal() { this.returnValue = "1"; heard.get("close")!(); } };
  return (selector: string): unknown => {
    if (selector === "[data-jelly-ask]") return asking;
    const name = /^\[data-jelly-part="([\w-]+)"\]$/u.exec(selector)?.[1];
    if (!name) return null;
    if (!boxes.has(name)) boxes.set(name, { contains: () => false, querySelector: () => null, querySelectorAll: () => [], set innerHTML(markup: string) { drawn(name, markup); } });
    return boxes.get(name);
  };
}

/** Use the shipped client, real entry actions and rendered controls for both editing and navigation. */
async function entryPage({ bound }: ReturnType<typeof fixture>) {
  class Element extends MiniElement {
    get ownerDocument() { return document; }
    get elements() { return { namedItem: (name: string) => this.querySelector('[name="' + name + '"]') }; }
    override get innerHTML() { return super.innerHTML; }
    override set innerHTML(markup: string) {
      // HTML parsing drops the first newline inside textarea, text inputs strip all line breaks.
      const fragment = parseMiniHtml(markup.replace(/\r\n?/gu, "\n"), tag => new Element(tag));
      for (const input of fragment.querySelectorAll("input[name]")) input.value = input.value.replaceAll("\n", "");
      for (const area of fragment.querySelectorAll("textarea[name]")) area.value = area.textContent.replace(/^\n/u, "");
      this.replaceChildren(...fragment.childNodes);
    }
  }
  const document = { documentElement: { lang: "zh" }, activeElement: null, addEventListener() {}, createElement: (tag: string) => new Element(tag) };
  const root = new Element("body"), pending = new Set<Promise<unknown>>();
  const get = (selector: string) => { const node = root.querySelector(selector); assert.ok(node, selector); return node; };
  const updates: { scope?: string; patch: unknown }[] = [];
  const confirm = { answer: false, count: 0 };
  const host = {
    root, scope: { signal: new AbortController().signal, own() {} },
    invokeAction(ref: { capability_id: string }, input: unknown) {
      const action = JELLY_ACTIONS.find(def => def.capability_id === ref.capability_id);
      assert.ok(action, ref.capability_id);
      if (action.capability_id === "jelly.series.update" || action.capability_id === "jelly.item.update")
        updates.push(structuredClone(input) as typeof updates[number]);
      const call = bound.invoke(action as never, input as never);
      pending.add(call);
      return call.finally(() => pending.delete(call));
    },
    confirmBox: async () => { confirm.count++; return confirm.answer; },
    onRefresh: () => () => {}, showToast() {}, readRefusal: () => null,
  };
  const ctx = vm.createContext({
    document, window: new EventTarget(), HTMLElement: MiniElement, HTMLInputElement: MiniElement, HTMLTextAreaElement: MiniElement,
    CustomEvent, Event, AbortController, Intl, Date, setTimeout, clearTimeout, console,
  });
  vm.runInContext(pageTextScript("zh", "jelly"), ctx);
  (vm.runInContext(pageClientScript("jelly"), ctx) as (h: typeof host) => void)(host);
  const settle = async () => {
    // A selection without a view can miss the note before finding its calendar entry. The client handles each response.
    do { await Promise.allSettled(pending); await new Promise<void>(resolve => setImmediate(resolve)); } while (pending.size);
  };
  await settle();
  const ask = get("[data-jelly-ask]");
  ask.showModal = () => ask.close("1"); // This date and those after it.
  const field = (name: string) => get('[data-jelly-form] [name="' + name + '"]');
  return {
    get, field, confirm, updates,
    async click(selector: string) { get(selector).click(); await settle(); },
    async selectItem(detail: Record<string, unknown>) { root.dispatchEvent({ type: "molis-work:select-item", detail }); await settle(); },
    write(name: string, value: string) {
      const input = field(name);
      assert.equal(input.disabled, false);
      input.value = value;
      input.dispatchEvent({ type: "input" });
    },
    async submit() { get("[data-jelly-form]").dispatchEvent({ type: "submit" }); await settle(); },
  };
}

test("Jelly editing a reminder leaves the original multiline title and notes intact", async t => {
  const f = fixture(t), title = "复盘\r\n与后续\n安排", notes = "\r\n样品  A\r\n再寄一份\r待确认";
  const { item } = await f.bound.invoke(a.createItem, { item: { title, notes, start_date: "2026-09-20" } });
  const page = await entryPage(f);
  await page.selectItem({ itemId: item.id, view: "calendar" });
  page.write("reminder_minutes", "10");
  await page.submit();
  const saved = (await f.bound.invoke(a.item, { id: item.id })).item!;
  assert.deepEqual([saved.title, saved.notes, saved.reminder_minutes], [title, notes, 10]);
  assert.deepEqual(page.updates.map(update => update.patch), [{ reminder_minutes: 10 }]);
  await page.selectItem({ itemId: item.id, view: "calendar" });
  assert.equal(page.field("notes").value, "\n样品  A\n再寄一份\n待确认");
  page.write("notes", "已确认\n保留一份");
  await page.submit();
  assert.deepEqual(page.updates[1]?.patch, { notes: "已确认\n保留一份" });
});

test("B112-01 editing a recurring series from an exception only propagates fields changed in the form", async t => {
  const f = fixture(t);
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const dates = ["01", "08", "15", "22"].map(day => `${month}-${day}`);
  const [first, exception, completed, last] = dates as [string, string, string, string];
  const { series } = await f.bound.invoke(a.createSeries, {
    series: {
      title: "周会",
      notes: "系列备注",
      start_date: first,
      rule: { unit: "week", every: 1, weekdays: [new Date(`${first}T12:00:00Z`).getUTCDay() || 7], until: last },
    },
  });
  await f.bound.invoke(a.updateSeries, { id: series.id, scope: "onlyThis", original_date: exception, patch: { notes: "仅此日\r\n客户参加" } });
  await f.bound.invoke(a.updateSeries, { id: series.id, scope: "onlyThis", original_date: completed, patch: { completed: true } });

  const page = await entryPage(f), scope = "thisAndFuture";
  await page.click('[data-jelly-open="' + series.id + "@" + exception + '"]');
  assert.equal(page.field("notes").value, "仅此日\n客户参加", "opening the exception shows its exception notes in the form");
  page.write("title", "周会改期");
  await page.submit();
  assert.equal(page.updates.length, 1);
  assert.equal(page.updates[0]!.scope, scope);
  assert.deepEqual(page.updates[0]!.patch, { title: "周会改期" }, "only the changed title is sent in the series patch, never untouched exception notes");
  const { items } = await f.bound.invoke(a.calendar, { start: first, end: last });
  assert.deepEqual(items.map(item => item.notes), ["系列备注", "仅此日\r\n客户参加", "系列备注", "系列备注"]);
  assert.deepEqual(items.map(item => item.title), ["周会", "周会改期", "周会改期", "周会改期"]);
  assert.deepEqual(items.filter(item => item.completed_at).map(item => item.start_date), [completed]);
});

test("published notes and calendar entries are independent, including a series with a private override", async t => {
  const { personal, project, publish, me } = await publishingProject(t, jellyManifest);
  const { note } = await personal.invoke(a.saveNote, { title: "Trip", day: "2026-09-07", body: "**train**" });
  const copy = await (await publish("jelly_note", note.id)).save();
  assert.equal((await project.invoke(a.note, { id: copy })).note.body, "**train**");
  await project.invoke(a.saveNote, { id: copy, title: "Schedule", body: "new" });
  assert.equal((await personal.invoke(a.note, { id: note.id })).note.title, "Trip");
  const { category } = await personal.invoke(a.saveCategory, { name: "Home", color: "#3366CC" });
  const event = { title: "Meet", start_date: "2026-09-07", category_id: category.id, start_time: 570, end_time: 585, reminder_minutes: 10 };
  const { item } = await personal.invoke(a.createItem, { item: event });
  await assert.rejects(personal.invoke(a.createSeries, { series: { ...event, id: item.id, rule: { unit: "week", every: 1, weekdays: [1] } } }), { code: "jelly.invalid" });
  // JPRV-04 The reader sees the same clock times as the calendar, while copies keep the minute values.
  const single = await publish("jelly_item", item.id);
  const date = (day: string, locale = "zh") => formatDate(day, "date", locale);
  for (const locale of ["zh", "en", "ja"] as const) {
    const { file } = await runWithLocale(locale, () => me.invoke(publishingActions.open, single.here));
    const start = date(event.start_date, locale);
    assert.ok(file.data.includes(start + " 09:30–09:45"), file.data);
    assert.equal(file.data.split(start).length, 2, "the same day is not printed twice");
  }
  const one = await single.save();
  const saved = (await project.invoke(a.item, { id: one })).item!;
  assert.deepEqual([saved.category_id, saved.reminder_minutes, saved.start_time], ["uncategorized", null, 570]);
  const end = "2026-09-08";
  const night = await personal.invoke(a.createItem, { item: { ...event, end_date: end, start_time: 1380, end_time: 30, time_zone: zone } });
  const overnight = await publish("jelly_item", night.item.id);
  assert.ok(overnight.file.data.includes(date(event.start_date) + " 23:00 – " + date(end) + " 00:30"), overnight.file.data);
  assert.ok(overnight.file.data.includes(zone));
  const savedNight = (await project.invoke(a.item, { id: await overnight.save() })).item!;
  assert.deepEqual([savedNight.start_date, savedNight.start_time, savedNight.end_date, savedNight.end_time], [event.start_date, 1380, end, 30]);
  const { series } = await personal.invoke(a.createSeries, { series: { ...event, rule: { unit: "week", every: 1, weekdays: [1, 3] } } });
  await assert.rejects(personal.invoke(a.createItem, { item: { ...event, id: series.id } }), { code: "jelly.invalid" });
  const day = "2026-09-09";
  await personal.invoke(a.updateSeries, { id: series.id, original_date: day, scope: "onlyThis",
    patch: { title: "Remote", category_id: category.id, reminder_minutes: 15 } });
  const moved = "2026-09-16", newDay = "2026-09-17", allDay = "2026-09-21";
  await personal.invoke(a.updateSeries, { id: series.id, original_date: moved, scope: "onlyThis",
    patch: { start_date: newDay, start_time: 600, end_time: 675, notes: "A > B" } });
  await personal.invoke(a.updateSeries, { id: series.id, original_date: allDay, scope: "onlyThis", patch: { start_time: null, end_time: null } });
  const weekly = await publish("jelly_item", series.id);
  assert.ok(weekly.file.data.includes(date(day) + " Remote"), weekly.file.data);
  assert.ok(weekly.file.data.includes(date(moved) + " → " + date(newDay) + " 10:00–11:15 A > B"), weekly.file.data);
  assert.ok(weekly.file.data.includes(date(allDay) + " " + pageText("zh", "jelly")("jelly.item.all-day")), weekly.file.data);
  assert.ok(!weekly.file.data.includes(category.id));
  const repeated = (await project.invoke(a.item, { id: await weekly.save() })).series!;
  assert.deepEqual(repeated.rule, { unit: "week", every: 1, weekdays: [1, 3] });
  assert.deepEqual(repeated.exceptions[day]?.patch, { title: "Remote" });
  assert.deepEqual(repeated.exceptions[moved]?.patch, { start_date: newDay, end_date: newDay, start_time: 600, end_time: 675, notes: "A > B" });
  assert.deepEqual(repeated.exceptions[allDay]?.patch, { start_time: null, end_time: null });

  const completed = "2026-09-14";
  await personal.invoke(a.updateSeries, { id: series.id, original_date: completed, scope: "onlyThis", patch: { completed: true } });
  const { here, version_uuid } = await publish("jelly_item", series.id);
  const latest = await me.invoke(publishingActions.open, { ...here, version_uuid });
  assert.ok(latest.file.data.includes("✓ " + date(completed)), latest.file.data);
  assert.equal((await me.invoke(publishingActions.open, here)).file.data, weekly.file.data);
  assert.ok(!weekly.file.data.includes(date(completed)));
  const { object } = await me.invoke(publishingActions.saveCopy, { ...here, version_uuid, request_id: "series-with-completion" });
  const updated = (await project.invoke(a.item, { id: object.id })).series!;
  assert.ok(updated.completions[completed]);
  assert.ok(latest.file.data.includes(formatDate(updated.completions[completed], "datetime", "zh")));
  assert.deepEqual(repeated.completions, {});
});

test("Wave 2C Jelly quickAdd ignores IME composition Enter and preserves typed text when creation fails", async () => {
  const createdTitles: string[] = [];
  let failCreate = false;
  let pending = 0;
  let idleResolve: (() => void) | null = null;
  const waitIdle = async () => {
    for (let i = 0; i < 40; i++) {
      await new Promise<void>(resolve => setImmediate(resolve));
      if (pending === 0) return;
      await new Promise<void>(resolve => { idleResolve = resolve; });
    }
  };
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const drawn = new Map<string, string>(), parts = fakeParts((name, markup) => { drawn.set(name, markup); });
  const view = {
    innerHTML: "",
    addEventListener(type: string, fn: (event: unknown) => void) { (listeners.get(type) ?? listeners.set(type, []).get(type)!).push(fn); },
    contains: () => false,
    querySelector: parts,
    querySelectorAll: () => [],
  };
  const failures = fakeFailureView();
  const root = {
    dataset: {} as Record<string, string>,
    append() {},
    attributes: new Map<string, string>(),
    querySelector: (selector: string) => selector === "[data-jelly-page]" ? view : null,
    getAttribute(name: string) { return this.attributes.get(name) ?? null; },
    setAttribute(name: string, value: string) { this.attributes.set(name, value); },
    removeAttribute(name: string) { this.attributes.delete(name); },
    addEventListener() {},
    dispatchEvent() { return true; },
  };
  const host = {
    root,
    scope: { signal: new AbortController().signal, own() {} },
    invokeAction: async (ref: { capability_id: string }, input: unknown) => {
      pending++;
      try {
        if (ref.capability_id === "jelly.calendar.list") return { items: [], categories: [], next_cursor: null };
        if (ref.capability_id === "jelly.note.days" || ref.capability_id === "jelly.note.list") return { items: [], next_cursor: null };
        if (ref.capability_id === "jelly.item.create") {
          if (failCreate) throw Object.assign(new Error("Storage offline"), { code: "jelly.unavailable" });
          createdTitles.push((input as { item: { title: string } }).item.title);
          return { item: { id: "j1", title: createdTitles.at(-1) } };
        }
        return {};
      } finally {
        pending--;
        if (pending === 0 && idleResolve) { const fn = idleResolve; idleResolve = null; fn(); }
      }
    },
    onRefresh: () => () => {},
    showToast: () => {},
    readRefusal: () => null,
  };
  class FakeElement {}
  class FakeInput extends FakeElement {
    value = "";
    disabled = false;
    matches(selector: string) { return selector === "[data-jelly-quick]"; }
  }
  class FakeTextarea extends FakeElement {}
  const ctx = vm.createContext({
    document: { documentElement: { lang: "en" }, activeElement: null, createElement: failures.element, addEventListener() {} },
    molisWorkRequest: failures.view,
    window: new EventTarget(),
    HTMLElement: FakeElement, HTMLInputElement: FakeInput, HTMLTextAreaElement: FakeTextarea,
    CustomEvent, Event, AbortController, Intl, Date, setTimeout, clearTimeout, console,
  });
  vm.runInContext(pageTextScript("en", "jelly"), ctx);
  (vm.runInContext(pageClientScript("jelly"), ctx) as (h: typeof host) => void)(host);
  assert.match(drawn.get("main") ?? "", /jelly-month/, "the month stands before its entries are read");
  assert.ok(!(drawn.get("day") ?? "").includes(pageText("en", "jelly")("jelly.empty.hint")), "and does not say it is empty yet");
  await waitIdle();
  assert.ok(drawn.get("day")?.includes(pageText("en", "jelly")("jelly.empty.hint")), "the empty day is confirmed after the calendar responds");

  const quickInput = new FakeInput();
  const pressEnter = (extra: Record<string, unknown> = {}) => {
    let prevented = false;
    for (const fn of listeners.get("keydown") ?? []) {
      fn({ key: "Enter", isComposing: false, keyCode: 13, target: quickInput, preventDefault() { prevented = true; }, ...extra });
    }
    return prevented;
  };

  // 1. IME composing Enter (isComposing: true or keyCode: 229) must not submit or clear the input.
  quickInput.value = "开会";
  assert.equal(pressEnter({ isComposing: true }), false);
  assert.equal(pressEnter({ keyCode: 229 }), false);
  await waitIdle();
  assert.deepEqual(createdTitles, []);
  assert.equal(quickInput.value, "开会");

  // 2. Failed jelly.item.create keeps typed text intact and restores input.disabled = false.
  failCreate = true;
  assert.equal(pressEnter(), true);
  await waitIdle();
  assert.deepEqual(createdTitles, []);
  assert.equal(quickInput.value, "开会", "failed quickAdd must never wipe user input");
  assert.equal(quickInput.disabled, false);

  // 3. Successful jelly.item.create clears the input and restores input.disabled = false.
  failCreate = false;
  assert.equal(pressEnter(), true);
  await waitIdle();
  assert.deepEqual(createdTitles, ["开会"]);
  assert.equal(quickInput.value, "");
  assert.equal(quickInput.disabled, false);
});

test("P1-67 Jelly localized patching preserves search/note DOM, IME composition, undo stack and scrollTop, and wires saveOnDraftFlush", async () => {
  const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link", "path", "circle", "line", "rect", "polyline", "polygon"]);
  const decodeHtml = (raw: string) =>
    raw.replaceAll("&quot;", "\"").replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  const encodeAttr = (raw: string) =>
    raw.replaceAll("&", "&amp;").replaceAll("\"", "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

  const matchSingle = (el: MiniEl, rawSelector: string): boolean => {
    const sel = rawSelector.trim();
    if (!sel) return false;
    if (sel.includes(" ")) {
      const parts = sel.split(/\s+/u);
      if (!matchSingle(el, parts.at(-1)!)) return false;
      let cur = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (cur && !matchSingle(cur, parts[i]!)) cur = cur.parentElement;
        if (!cur) return false;
        cur = cur.parentElement;
      }
      return true;
    }
    let rest = sel;
    if (rest.endsWith(":focus")) {
      if (doc.activeElement !== el) return false;
      rest = rest.slice(0, -6);
    }
    const attrs: Array<[string, string | undefined]> = [];
    rest = rest.replace(/\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/gu, (_, name: string, val?: string) => {
      attrs.push([name, val]);
      return "";
    });
    const classes: string[] = [];
    rest = rest.replace(/\.([a-zA-Z0-9_-]+)/gu, (_, cls: string) => {
      classes.push(cls);
      return "";
    });
    if (rest && el.tagName.toLowerCase() !== rest.toLowerCase()) return false;
    for (const cls of classes) if (!el.classList.contains(cls)) return false;
    for (const [name, val] of attrs) {
      if (!el.hasAttribute(name)) return false;
      if (val !== undefined && el.getAttribute(name) !== val) return false;
    }
    return true;
  };

  const toDataAttr = (prop: string) => `data-${prop.replace(/[A-Z]/gu, c => `-${c.toLowerCase()}`)}`;

  class MiniNode {
    parentNode: MiniNode | null = null;
    childNodes: MiniNode[] = [];
    get parentElement(): MiniEl | null { return this.parentNode instanceof MiniEl ? this.parentNode : null; }
    get isConnected(): boolean {
      let cur: MiniNode | null = this;
      while (cur) { if (cur === docRoot) return true; cur = cur.parentNode; }
      return false;
    }
    remove(): void {
      if (!this.parentNode) return;
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
      this.parentNode = null;
    }
    replaceWith(...nodes: MiniNode[]): void {
      const parent = this.parentNode;
      if (!parent) return;
      const idx = parent.childNodes.indexOf(this);
      if (idx < 0) return;
      const expanded: MiniNode[] = [];
      for (const n of nodes) expanded.push(...(n instanceof MiniFragment ? [...n.childNodes] : [n]));
      for (const n of expanded) { n.remove(); n.parentNode = parent; }
      parent.childNodes.splice(idx, 1, ...expanded);
      this.parentNode = null;
    }
  }
  class MiniText extends MiniNode {
    constructor(public textContent: string) { super(); }
  }
  class MiniFragment extends MiniNode {
    get firstElementChild(): MiniEl | null { return this.childNodes.find((n): n is MiniEl => n instanceof MiniEl) ?? null; }
    querySelector(selector: string): MiniEl | null { return findFirst(this, selector); }
    querySelectorAll(selector: string): MiniEl[] { return findAll(this, selector); }
  }
  const collectText = (node: MiniNode): string =>
    node instanceof MiniText ? node.textContent : node.childNodes.map(collectText).join("");
  const findAll = (root: MiniNode, selector: string, out: MiniEl[] = []): MiniEl[] => {
    const parts = selector.split(",").map(s => s.trim()).filter(Boolean);
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniEl) {
          if (parts.some(p => matchSingle(child, p))) out.push(child);
          walk(child);
        }
      }
    };
    walk(root);
    return out;
  };
  const findFirst = (root: MiniNode, selector: string): MiniEl | null => findAll(root, selector)[0] ?? null;

  class MiniEl extends MiniNode {
    attributes = new Map<string, string>();
    dataset: Record<string, string>;
    listeners = new Map<string, Array<(event: unknown) => void>>();
    scrollTop = 0;
    selectionStart = 0;
    selectionEnd = 0;
    focusCalls = 0;
    selectionCalls = 0;
    valueWrites = 0;
    open = false;
    private _value = "";
    private _explicitValue = false;
    ownerDocument: typeof doc;
    classList: { contains(c: string): boolean; toggle(c: string, force?: boolean): boolean };
    constructor(public tagName: string) {
      super();
      this.ownerDocument = doc;
      this.dataset = new Proxy({}, {
        get: (_, prop: string) => this.attributes.get(toDataAttr(prop)),
        set: (_, prop: string, val: string) => { this.attributes.set(toDataAttr(prop), String(val)); return true; },
        deleteProperty: (_, prop: string) => { this.attributes.delete(toDataAttr(prop)); return true; },
      });
      this.classList = {
        contains: (c: string) => (this.getAttribute("class") ?? "").split(/\s+/u).filter(Boolean).includes(c),
        toggle: (c: string, force?: boolean) => {
          const set = new Set((this.getAttribute("class") ?? "").split(/\s+/u).filter(Boolean));
          const add = force ?? !set.has(c);
          if (add) set.add(c); else set.delete(c);
          if (set.size) this.attributes.set("class", [...set].join(" ")); else this.attributes.delete("class");
          return add;
        },
      };
    }
    get type(): string { return this.getAttribute("type") ?? (this.tagName === "INPUT" ? "text" : ""); }
    get value(): string { return this._explicitValue ? this._value : (this.tagName === "TEXTAREA" ? collectText(this) : (this.getAttribute("value") ?? "")); }
    set value(v: string) { this.valueWrites += 1; this._explicitValue = true; this._value = String(v); }
    hidePopover(): void {}
    setUserValue(v: string): void { this._explicitValue = true; this._value = String(v); }
    get firstElementChild(): MiniEl | null { return this.childNodes.find((n): n is MiniEl => n instanceof MiniEl) ?? null; }
    getAttribute(name: string): string | null { return this.attributes.get(name.toLowerCase()) ?? null; }
    setAttribute(name: string, val: string): void { this.attributes.set(name.toLowerCase(), String(val)); }
    removeAttribute(name: string): void { this.attributes.delete(name.toLowerCase()); }
    hasAttribute(name: string): boolean { return this.attributes.has(name.toLowerCase()); }
    toggleAttribute(name: string, force?: boolean): boolean {
      const add = force ?? !this.hasAttribute(name);
      if (add) this.setAttribute(name, ""); else this.removeAttribute(name);
      return add;
    }
    get textContent(): string { return collectText(this); }
    set textContent(val: string) { this.childNodes = val ? [new MiniText(String(val))] : []; if (this.childNodes[0]) this.childNodes[0].parentNode = this; }
    get innerHTML(): string {
      return this.childNodes.map(serializeNode).join("");
    }
    set innerHTML(markup: string) {
      this.childNodes = [];
      for (const n of parseHtml(markup).childNodes) { n.parentNode = this; this.childNodes.push(n); }
    }
    append(...nodes: MiniNode[]): void {
      for (const n of nodes) {
        const items = n instanceof MiniFragment ? [...n.childNodes] : [n];
        for (const item of items) { item.remove(); item.parentNode = this; this.childNodes.push(item); }
      }
    }
    replaceChildren(...nodes: MiniNode[]): void {
      for (const old of this.childNodes) old.parentNode = null;
      this.childNodes = [];
      this.append(...nodes);
    }
    matches(selector: string): boolean { return selector.split(",").some(s => matchSingle(this, s)); }
    closest(selector: string): MiniEl | null {
      let cur: MiniEl | null = this;
      while (cur) { if (cur.matches(selector)) return cur; cur = cur.parentElement; }
      return null;
    }
    contains(other: unknown): boolean {
      let cur: MiniNode | null = other instanceof MiniNode ? other : null;
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
      return false;
    }
    querySelector(selector: string): MiniEl | null { return findFirst(this, selector); }
    querySelectorAll(selector: string): MiniEl[] { return findAll(this, selector); }
    focus(): void { this.focusCalls += 1; doc.activeElement = this; }
    showModal(): void { this.open = true; }
    close(): void { this.open = false; }
    setSelectionRange(start: number, end: number): void { this.selectionCalls += 1; this.selectionStart = start; this.selectionEnd = end; }
    addEventListener(type: string, fn: (event: unknown) => void): void {
      (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)!).push(fn);
    }
    dispatch(type: string, extra: Record<string, unknown> = {}): boolean {
      let prevented = false;
      const event = { type, target: this, timeStamp: fakeNow, isComposing: false, keyCode: 0, preventDefault() { prevented = true; }, ...extra };
      let cur: MiniEl | null = this;
      while (cur) {
        for (const fn of cur.listeners.get(type) ?? []) fn(event);
        cur = cur.parentElement;
      }
      return prevented;
    }
  }
  class MiniInput extends MiniEl { constructor() { super("INPUT"); } }
  class MiniTextarea extends MiniEl { constructor() { super("TEXTAREA"); } }
  class MiniTemplate extends MiniEl {
    private _markup = "";
    constructor() { super("TEMPLATE"); }
    get innerHTML(): string { return this._markup; }
    set innerHTML(markup: string) { this._markup = markup; }
    get content(): MiniFragment { return parseHtml(this._markup); }
  }

  const serializeNode = (node: MiniNode): string => {
    if (node instanceof MiniText) return node.textContent.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    if (!(node instanceof MiniEl)) return "";
    const tag = node.tagName.toLowerCase();
    const attrs = [...node.attributes.entries()].map(([k, v]) => ` ${k}="${encodeAttr(v)}"`).join("");
    if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
    return `<${tag}${attrs}>${node.childNodes.map(serializeNode).join("")}</${tag}>`;
  };
  const parseHtml = (markup: string): MiniFragment => {
    const frag = new MiniFragment();
    const stack: MiniNode[] = [frag];
    const tokenRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/gu;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(markup)) !== null) {
      const parent = stack.at(-1)!;
      if (m[5] !== undefined) {
        if (m[5]) { const t = new MiniText(decodeHtml(m[5])); t.parentNode = parent; parent.childNodes.push(t); }
        continue;
      }
      const closing = m[1] === "/", tag = m[2]!.toLowerCase(), rawAttrs = m[3] ?? "", selfClose = m[4] === "/";
      if (closing) {
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i] instanceof MiniEl && (stack[i] as MiniEl).tagName.toLowerCase() === tag) { stack.length = i; break; }
        }
        continue;
      }
      const el = tag === "input" ? new MiniInput() : tag === "textarea" ? new MiniTextarea() : new MiniEl(tag.toUpperCase());
      for (const am of rawAttrs.matchAll(/([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu)) {
        el.setAttribute(am[1]!, decodeHtml(am[2] ?? am[3] ?? am[4] ?? ""));
      }
      el.parentNode = parent;
      parent.childNodes.push(el);
      if (tag === "textarea") {
        const end = markup.indexOf("</textarea>", tokenRe.lastIndex);
        if (end >= 0) {
          const text = decodeHtml(markup.slice(tokenRe.lastIndex, end));
          if (text) { const t = new MiniText(text); t.parentNode = el; el.childNodes.push(t); }
          tokenRe.lastIndex = end + "</textarea>".length;
        }
        continue;
      }
      if (!VOID_TAGS.has(tag) && !selfClose) stack.push(el);
    }
    return frag;
  };

  let fakeNow = 1000;
  let nextTimerId = 1;
  const timers = new Map<number, { fn: () => void; at: number }>();
  const fakeSetTimeout = (fn: () => void, ms = 0) => {
    const id = nextTimerId++;
    timers.set(id, { fn, at: fakeNow + ms });
    return id;
  };
  const fakeClearTimeout = (id?: number) => { if (id !== undefined) timers.delete(id); };
  const advanceTimers = (ms: number) => {
    fakeNow += ms;
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.at <= fakeNow) { timers.delete(id); entry.fn(); }
    }
  };

  const docListeners = new EventTarget();
  const doc = {
    documentElement: { lang: "zh" },
    activeElement: null as MiniEl | null,
    createElement(tag: string) { return tag === "template" ? new MiniTemplate() : new MiniEl(tag.toUpperCase()); },
    addEventListener: docListeners.addEventListener.bind(docListeners),
    removeEventListener: docListeners.removeEventListener.bind(docListeners),
    dispatchEvent: docListeners.dispatchEvent.bind(docListeners),
  };
  const docRoot = new MiniEl("DIV");
  const root = docRoot;

  let pending = 0;
  let idleResolve: (() => void) | null = null;
  const waitIdle = async () => {
    for (let i = 0; i < 60; i++) {
      await new Promise<void>(resolve => setImmediate(resolve));
      if (pending === 0) return;
      await new Promise<void>(resolve => { idleResolve = resolve; });
    }
  };
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const notes = [
    { id: "n1", title: "会议纪要", day: today, revision: 1, updated_at: `${today}T01:00:00.000Z`, body: "会议纪要\n内容一", body_marks: [], other_title: null },
    { id: "n2", title: "周报", day: null, revision: 1, updated_at: `${today}T01:00:00.000Z`, body: "周报\n内容二", body_marks: [], other_title: null },
  ];
  const deletedBodies: string[] = [];
  let conflictOnSave = false, failRead = false;
  const noteQueries: Array<string | undefined> = [];
  const noteSaves: Array<{ id?: string; body: string; day?: string | null; title?: unknown; read_title?: unknown }> = [];
  const createdItems: string[] = [];
  let failSave: "before" | "after" | null = null;
  let mergeNextSave: string | null = null;
  let refreshListener: ((event: unknown) => Promise<void> | void) | null = null;
  const failures = fakeFailureView();
  const host = {
    root,
    scope: { signal: new AbortController().signal, own() {} },
    invokeAction: async (ref: { capability_id: string }, input: Record<string, unknown>) => {
      pending++;
      try {
        switch (ref.capability_id) {
          case "jelly.calendar.list":
            return {
              categories: [{ id: "uncategorized", name: "未分类", color: "#888888", revision: 0 }],
              items: [
                { id: "e1", series_id: null, original_date: null, title: "评审会", kind: "event", category_id: "uncategorized", start_date: today, end_date: today, start_time: 600, end_time: 660, notes: "", completed_at: null, revision: 1 },
                { id: "e2", series_id: null, original_date: null, title: "Buy milk", kind: "task", category_id: "uncategorized", start_date: today, end_date: today, start_time: null, end_time: null, notes: "", completed_at: null, revision: 1 },
              ],
              next_cursor: null,
            };
          case "jelly.note.days":
            return { items: notes.filter(n => n.day).map(n => n.day!), next_cursor: null };
          case "jelly.note.list": {
            const q = input.query as string | undefined;
            const day = input.day as string | null | undefined;
            if (day === undefined) noteQueries.push(q);
            const needle = (q ?? "").trim().toLowerCase();
            const items = notes
              .filter(n => (day === undefined || n.day === day) && (!needle || n.title.toLowerCase().includes(needle) || n.body.toLowerCase().includes(needle)))
              .map(n => ({ id: n.id, name: n.title, title: n.title, day: n.day, revision: n.revision, updated_at: n.updated_at, excerpt: n.body }));
            return { items, next_cursor: null };
          }
          case "jelly.note.get": {
            if (failRead) throw Object.assign(new Error("disk offline"), { code: "jelly.unavailable", status: 503 });
            const found = notes.find(n => n.id === input.id);
            if (!found) throw Object.assign(new Error("not found"), { code: "jelly.not_found", status: 404 });
            return { note: structuredClone(found) };
          }
          case "jelly.note.delete": {
            const index = notes.findIndex(n => n.id === input.id);
            assert.ok(index >= 0);
            const [deleted] = notes.splice(index, 1);
            deletedBodies.push(deleted!.body);
            return { restore: { notes: [deleted] } };
          }
          case "jelly.note.save": {
            const body = String(input.body ?? "");
            noteSaves.push({ id: input.id as string | undefined, body, title: input.title, read_title: input.read_title, day: input.day as string | null | undefined });
            if (failSave === "before") throw Object.assign(new Error("disk offline"), { code: "jelly.unavailable", status: 503 });
            if (conflictOnSave) throw Object.assign(new Error("conflict"), { code: "jelly.conflict", status: 409 });
            const merged = mergeNextSave ?? body;
            mergeNextSave = null;
            if (input.id) {
              const existing = notes.find(n => n.id === input.id)!;
              existing.body = merged;
              if (typeof input.title === "string") existing.title = input.title;
              // jelly.note.save patches the date only when supplied. Null explicitly detaches it.
              if (input.day !== undefined) existing.day = input.day as string | null;
              existing.revision += 1;
              if (failSave === "after") throw new Error("reply lost");
              return { note: structuredClone(existing) };
            }
            const created = {
              id: `n-${notes.length + 1}`,
              title: String(input.title ?? ""),
              day: (input.day as string | null) ?? null,
              revision: 1,
              updated_at: `${today}T02:00:00.000Z`,
              body: merged,
              body_marks: [],
              other_title: null,
            };
            notes.unshift(created);
            return { note: structuredClone(created) };
          }
          case "jelly.item.create": {
            const title = String((input.item as { title: string }).title);
            createdItems.push(title);
            return { item: { id: `j-${createdItems.length}`, title } };
          }
          default:
            return {};
        }
      } finally {
        pending--;
        if (pending === 0 && idleResolve) { const fn = idleResolve; idleResolve = null; fn(); }
      }
    },
    onRefresh: (cb: (event: unknown) => Promise<void> | void) => { refreshListener = cb; return () => {}; },
    showToast: () => {},
    readRefusal: () => null,
  };
  const win = Object.assign(new EventTarget(), {
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    molisAutosave: (_line: unknown, save: () => Promise<unknown>, { onStateChange }: { onStateChange(state: string): void }) => ({
      markDirty: () => onStateChange("dirty"),
      dispose() {},
      flush: () => save().then(() => onStateChange("saved"), () => onStateChange("error")),
    }),
  });
  const ctx = vm.createContext({
    document: doc,
    window: win,
    molisWorkRequest: failures.view,
    HTMLElement: MiniEl,
    HTMLInputElement: MiniInput,
    HTMLTextAreaElement: MiniTextarea,
    CSS: { escape: (s: string) => s },
    CustomEvent,
    Event,
    AbortController,
    Intl,
    Date,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    console,
  });
  vm.runInContext(pageTextScript("zh", "jelly"), ctx);
  (vm.runInContext(pageClientScript("jelly"), ctx) as (h: typeof host) => void)(host);
  await waitIdle();

  const view = root.querySelector("[data-jelly-page]")!;
  assert.ok(view);

  // 1. Calendar search IME composition + committed input never replaces [data-jelly-search].
  const calSearch = view.querySelector("[data-jelly-search]")!;
  calSearch.focus();
  calSearch.focusCalls = 0;
  calSearch.valueWrites = 0;
  calSearch.dispatch("compositionstart");
  calSearch.setUserValue("pin");
  calSearch.dispatch("input", { isComposing: true });
  assert.ok(view.innerHTML.includes("评审会"), "mid-composition calendar search must not filter out items");
  assert.strictEqual(view.querySelector("[data-jelly-search]"), calSearch);
  calSearch.setUserValue("评审");
  calSearch.dispatch("compositionend");
  assert.strictEqual(view.querySelector("[data-jelly-search]"), calSearch, "search input DOM node survives commit");
  assert.equal(calSearch.isConnected, true);
  assert.equal(calSearch.focusCalls, 0);
  assert.equal(calSearch.valueWrites, 0);
  assert.ok(view.innerHTML.includes("评审会"));
  assert.ok(!view.innerHTML.includes("Buy milk"));

  // 2. Day note autosave + onRefresh preserves both day-note textarea and quick-add input.
  const quickEl = view.querySelector("[data-jelly-quick]")!;
  const dayArea = view.querySelector("[data-jelly-day-note] [data-jelly-note-body]")!;
  dayArea.focus();
  dayArea.focusCalls = 0;
  dayArea.selectionCalls = 0;
  dayArea.valueWrites = 0;
  dayArea.scrollTop = 42;
  dayArea.selectionStart = 4;
  dayArea.selectionEnd = 4;
  dayArea.setUserValue("日程备注");
  dayArea.dispatch("input");
  advanceTimers(800);
  await waitIdle();
  assert.equal(noteSaves.at(-1)?.body, "日程备注");
  assert.equal(noteSaves.at(-1)?.day, undefined, "a calendar body edit cannot override the date");
  assert.equal(notes[0]!.day, today);
  await (refreshListener as ((event: unknown) => Promise<void> | void) | null)?.({ target: { topics: ["self"] }, signal: new AbortController().signal });
  await waitIdle();
  assert.strictEqual(view.querySelector("[data-jelly-day-note] [data-jelly-note-body]"), dayArea);
  assert.strictEqual(view.querySelector("[data-jelly-quick]"), quickEl);
  assert.equal(dayArea.valueWrites, 0);
  assert.equal(dayArea.scrollTop, 42);
  assert.equal(dayArea.focusCalls, 0);
  assert.equal(dayArea.selectionCalls, 0);

  // The note moved while today's editor was still open. Save to it, then show today's empty page.
  const daily = notes[0]!;
  daily.day = null;
  daily.revision++;
  dayArea.setUserValue("带上展板");
  dayArea.dispatch("input");
  dayArea.dispatch("compositionstart");
  advanceTimers(800);
  await waitIdle();
  dayArea.setUserValue("带上展板和海报");
  dayArea.dispatch("compositionend");
  advanceTimers(800);
  await waitIdle();
  assert.deepEqual([daily.day, daily.body, dayArea.value], [null, "带上展板和海报", ""]);

  // 3. quickAdd ignores WebKit candidate-confirming Enter within 500ms after compositionend.
  quickEl.setUserValue("开会");
  quickEl.dispatch("compositionstart");
  quickEl.dispatch("compositionend", { timeStamp: fakeNow });
  assert.equal(quickEl.dispatch("keydown", { key: "Enter", isComposing: false, keyCode: 13, timeStamp: fakeNow + 200 }), false);
  await waitIdle();
  assert.deepEqual(createdItems, []);
  assert.equal(quickEl.dispatch("keydown", { key: "Enter", isComposing: false, keyCode: 13, timeStamp: fakeNow + 600 }), true);
  await waitIdle();
  assert.deepEqual(createdItems, ["开会"]);

  // 4. Notes search IME + scrollTop preservation.
  view.querySelector('[data-jelly-tab="notes"]')!.dispatch("click");
  await waitIdle();
  noteQueries.length = 0;
  const nlist = view.querySelector(".jelly-nlist")!;
  nlist.scrollTop = 180;
  const noteSearch = view.querySelector("[data-jelly-note-search]")!;
  noteSearch.focus();
  noteSearch.focusCalls = 0;
  noteSearch.valueWrites = 0;
  noteSearch.dispatch("compositionstart");
  noteSearch.setUserValue("hui");
  noteSearch.dispatch("input", { isComposing: true });
  await waitIdle();
  assert.deepEqual(noteQueries, [], "mid-composition note search must not query");
  noteSearch.setUserValue("会议");
  noteSearch.dispatch("compositionend");
  await waitIdle();
  assert.deepEqual(noteQueries, ["会议"]);
  assert.strictEqual(view.querySelector("[data-jelly-note-search]"), noteSearch);
  assert.strictEqual(view.querySelector(".jelly-nlist"), nlist);
  assert.equal(nlist.scrollTop, 180);
  assert.equal(noteSearch.focusCalls, 0);
  assert.equal(noteSearch.valueWrites, 0);

  // Clear search and open new note; verify first autosave + onRefresh preserve textarea node, undo stack, selection & scrollTop.
  noteSearch.setUserValue("");
  noteSearch.dispatch("input");
  await waitIdle();
  view.querySelector('[data-jelly-act="new-note"]')!.dispatch("click");
  await waitIdle();
  const noteArea = view.querySelector("[data-jelly-notes-editor] [data-jelly-note-body]")!;
  assert.equal(noteArea.hasAttribute("data-draft-kept"), true);
  noteArea.focus();
  noteArea.focusCalls = 0;
  noteArea.selectionCalls = 0;
  noteArea.valueWrites = 0;
  noteArea.scrollTop = 95;
  noteArea.selectionStart = 2;
  noteArea.selectionEnd = 2;
  noteSaves.length = 0;
  noteArea.dispatch("compositionstart");
  noteArea.setUserValue("ni");
  noteArea.dispatch("input", { isComposing: true });
  advanceTimers(1000);
  await waitIdle();
  assert.equal(noteSaves.length, 0, "autosave must wait until IME composition ends");
  noteArea.setUserValue("你好");
  noteArea.dispatch("compositionend");
  advanceTimers(800);
  await waitIdle();
  assert.equal(noteSaves.length, 1);
  assert.equal(noteSaves[0]?.body, "你好");
  assert.ok(view.querySelector('[data-jelly-act="delete-note"]'), "delete button appears in toolbar after first save");
  await (refreshListener as ((event: unknown) => Promise<void> | void) | null)?.({ target: { topics: ["self"] }, signal: new AbortController().signal });
  await waitIdle();
  assert.strictEqual(view.querySelector("[data-jelly-notes-editor] [data-jelly-note-body]"), noteArea);
  assert.equal(noteArea.isConnected, true);
  assert.equal(noteArea.valueWrites, 0);
  assert.equal(noteArea.scrollTop, 95);
  assert.equal(noteArea.selectionStart, 2);
  assert.equal(noteArea.selectionEnd, 2);
  assert.equal(noteArea.focusCalls, 0);
  assert.equal(noteArea.selectionCalls, 0);
  assert.equal(view.querySelector("[data-jelly-notes-editor] [data-jelly-note-status]")?.dataset.mwState, "saved");

  // The title is a separate draft. Only an explicit rename sends the title and its read value.
  const noteTitle = view.querySelector("[data-jelly-notes-editor] [data-jelly-note-title]")!;
  noteTitle.dispatch("compositionstart");
  noteTitle.setUserValue("bu");
  noteTitle.dispatch("input", { isComposing: true });
  advanceTimers(1000);
  await waitIdle();
  assert.equal(noteSaves.length, 1);
  noteTitle.setUserValue("布展记录");
  noteTitle.dispatch("compositionend");
  advanceTimers(800);
  await waitIdle();
  assert.equal(noteSaves.at(-1)?.title, "布展记录");
  assert.equal(noteSaves.at(-1)?.read_title, "");
  assert.equal(noteSaves.at(-1)?.body, "你好");
  assert.equal(noteArea.valueWrites, 0);

  // 5. Merged server body must not overwrite textarea while IME composition is active.
  const moved = notes.find(row => row.id === noteSaves.at(-1)?.id)!;
  moved.day = today;
  moved.revision++;
  mergeNextSave = "你好\n远程合并";
  noteArea.setUserValue("你好世界");
  noteArea.dispatch("input");
  noteArea.dispatch("compositionstart");
  advanceTimers(800);
  await waitIdle();
  assert.equal(moved.day, today, "editing the text keeps the date assigned in another window");
  const date = view.querySelector("[data-jelly-note-day]")!;
  assert.equal(date.value, today);
  assert.equal(noteArea.valueWrites, 0, "merged response must defer rewriting textarea during IME composition");
  noteArea.dispatch("compositionend");

  // A lost reply cannot turn an explicit choice back into an untouched date.
  const pickDate = async (value: string) => {
    date.setUserValue(value);
    date.dispatch("change");
    advanceTimers(800);
    await waitIdle();
  };
  failSave = "after";
  await pickDate("");
  assert.deepEqual([moved.day, date.value], [null, ""]);
  failSave = null;
  await pickDate(today);
  assert.deepEqual([moved.day, date.value], [today, today]);

  // 6. saveOnDraftFlush immediately saves within debounce window and strips data-draft-kept on failure.
  noteSaves.length = 0;
  noteArea.setUserValue("切语言前草稿");
  noteArea.dispatch("input");
  const flushWait: Promise<unknown>[] = [];
  doc.dispatchEvent(new CustomEvent("molis-work:draft-flush", { detail: { waitUntil: (p: Promise<unknown>) => flushWait.push(p) } }));
  assert.equal(flushWait.length, 1);
  await Promise.all(flushWait);
  assert.equal(noteSaves.at(-1)?.body, "切语言前草稿");
  assert.equal(noteSaves.at(-1)?.title, undefined);
  assert.equal(noteSaves.at(-1)?.read_title, undefined);
  assert.equal(noteTitle.value, "布展记录");
  assert.equal(noteArea.hasAttribute("data-draft-kept"), true);

  failSave = "before";
  noteArea.setUserValue("会失败的草稿");
  noteArea.dispatch("input");
  const failWait: Promise<unknown>[] = [];
  doc.dispatchEvent(new CustomEvent("molis-work:draft-flush", { detail: { waitUntil: (p: Promise<unknown>) => failWait.push(p) } }));
  await Promise.all(failWait);
  assert.equal(noteArea.hasAttribute("data-draft-kept"), false, "failed draft save strips data-draft-kept");
  assert.equal(noteTitle.hasAttribute("data-draft-kept"), false);
  assert.equal(view.querySelector("[data-jelly-notes-editor] [data-jelly-note-status]")?.dataset.mwState, "failed");

  failSave = null;
  noteArea.setUserValue("恢复保存");
  noteArea.dispatch("input");
  assert.equal(noteArea.hasAttribute("data-draft-kept"), true);

  // Deleting inside the debounce window must put the latest body in the undo receipt.
  view.querySelector('[data-jelly-act="delete-note"]')!.dispatch("click");
  await waitIdle();
  assert.deepEqual(deletedBodies, ["恢复保存"]);
  assert.equal(view.querySelector("[data-jelly-notes-editor] [data-jelly-note-body]"), null);

  // A failed attempt to load the latest version keeps the local text available to copy.
  view.querySelector('[data-jelly-note="n2"]')!.dispatch("click");
  await waitIdle();
  view.querySelector('[data-jelly-note-mode="write"]')!.dispatch("click");
  await waitIdle();
  const openBody = () => view.querySelector("[data-jelly-notes-editor] [data-jelly-note-body]")!;
  conflictOnSave = true;
  openBody().setUserValue("保留未提交修改");
  openBody().dispatch("input");
  advanceTimers(800);
  await waitIdle();
  failRead = true;
  view.querySelector('[data-jelly-act="reload-note"]')!.dispatch("click");
  await waitIdle();
  assert.equal(openBody().value, "保留未提交修改");
  failRead = false;
  view.querySelector('[data-jelly-act="reload-note"]')!.dispatch("click");
  await waitIdle();
  assert.equal(openBody().value, "周报\n内容二");
});

test("P2-10 Jelly concurrent toggleDone guards per-entry inFlight and defers refresh inside work.inTurn until all queued toggles settle", async () => {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const serverItems = [
    { id: "t1", series_id: null, original_date: null, title: "Task A", kind: "task", category_id: "uncategorized", start_date: today, end_date: today, start_time: null, end_time: null, notes: "", completed_at: null as string | null, revision: 1 },
    { id: "t2", series_id: null, original_date: null, title: "Task B", kind: "task", category_id: "uncategorized", start_date: today, end_date: today, start_time: null, end_time: null, notes: "", completed_at: null as string | null, revision: 1 },
  ];
  const updateCalls: Array<{ id: string; completed: boolean; gate: PromiseWithResolvers<void> }> = [];
  let calendarListCalls = 0;
  const drawn = new Map<string, string>();
  const dayStates: Array<{ t1: boolean; t2: boolean }> = [];
  const checkState = (markup: string, id: string) => {
    const tag = new RegExp(`<button[^>]*\\bdata-jelly-toggle="${id}"[^>]*>`).exec(markup)?.[0];
    assert.ok(tag, `toggle button for ${id} should be rendered`);
    const checked = /\baria-checked="(true|false)"/.exec(tag)?.[1];
    assert.ok(checked === "true" || checked === "false", `aria-checked should be present on ${id}`);
    return checked === "true";
  };
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const parts = fakeParts((name, markup) => {
    drawn.set(name, markup);
    if (name === "day" && markup.includes('data-jelly-toggle="t1"') && markup.includes('data-jelly-toggle="t2"')) {
      dayStates.push({ t1: checkState(markup, "t1"), t2: checkState(markup, "t2") });
    }
  });
  const view = {
    innerHTML: "",
    addEventListener(type: string, fn: (event: unknown) => void) { (listeners.get(type) ?? listeners.set(type, []).get(type)!).push(fn); },
    contains: () => false,
    querySelector: parts,
    querySelectorAll: () => [],
  };
  const failures = fakeFailureView();
  const root = {
    dataset: {} as Record<string, string>,
    append() {},
    attributes: new Map<string, string>(),
    querySelector: (selector: string) => selector === "[data-jelly-page]" ? view : null,
    getAttribute(name: string) { return this.attributes.get(name) ?? null; },
    setAttribute(name: string, value: string) { this.attributes.set(name, value); },
    removeAttribute(name: string) { this.attributes.delete(name); },
    addEventListener() {},
    dispatchEvent() { return true; },
  };
  const host = {
    root,
    scope: { signal: new AbortController().signal, own() {} },
    invokeAction: async (ref: { capability_id: string }, input: Record<string, unknown>) => {
      if (ref.capability_id === "jelly.calendar.list") {
        calendarListCalls += 1;
        return {
          categories: [{ id: "uncategorized", name: "Uncategorized", color: "#888888", revision: 0 }],
          items: structuredClone(serverItems),
          next_cursor: null,
        };
      }
      if (ref.capability_id === "jelly.note.days" || ref.capability_id === "jelly.note.list") return { items: [], next_cursor: null };
      if (ref.capability_id === "jelly.item.update") {
        const id = String(input.id);
        const completed = Boolean((input.patch as { completed?: boolean }).completed);
        const gate = Promise.withResolvers<void>();
        updateCalls.push({ id, completed, gate });
        await gate.promise;
        const item = serverItems.find(entry => entry.id === id);
        if (item) item.completed_at = completed ? `${today}T12:00:00.000Z` : null;
        return { item: structuredClone(item) };
      }
      return {};
    },
    onRefresh: () => () => {},
    showToast: () => {},
    readRefusal: () => null,
  };
  class FakeElement {}
  class FakeInput extends FakeElement {}
  class FakeTextarea extends FakeElement {}
  const ctx = vm.createContext({
    document: { documentElement: { lang: "en" }, activeElement: null, createElement: failures.element, addEventListener() {} },
    molisWorkRequest: failures.view,
    window: new EventTarget(),
    HTMLElement: FakeElement, HTMLInputElement: FakeInput, HTMLTextAreaElement: FakeTextarea,
    CustomEvent, Event, AbortController, Intl, Date, setTimeout, clearTimeout, console,
  });
  vm.runInContext(pageTextScript("en", "jelly"), ctx);
  (vm.runInContext(pageClientScript("jelly"), ctx) as (h: typeof host) => void)(host);
  const tick = async () => { for (let i = 0; i < 6; i++) await new Promise<void>(resolve => setImmediate(resolve)); };
  await tick();

  assert.equal(calendarListCalls, 1);
  const clickToggle = (id: string) => {
    const button = {
      dataset: { jellyToggle: id },
      closest(selector: string) { return selector === "[data-jelly-toggle]" ? button : null; },
    };
    for (const fn of listeners.get("click") ?? []) fn({ target: button });
  };

  // 1. Toggle A, duplicate-click A while in flight, then toggle B while A is still in flight.
  dayStates.length = 0;
  clickToggle("t1");
  await tick();
  assert.equal(updateCalls.length, 1);
  assert.deepEqual({ id: updateCalls[0]!.id, completed: updateCalls[0]!.completed }, { id: "t1", completed: true });

  // Duplicate click on A while A is in flight must be ignored (no second update, no revert).
  clickToggle("t1");
  // Concurrent click on B while A is in flight marks B done immediately and queues behind A.
  clickToggle("t2");
  await tick();
  assert.equal(updateCalls.length, 1, "B waits in work.inTurn behind A and duplicate A click is dropped");
  assert.deepEqual(dayStates.at(-1), { t1: true, t2: true });

  // Finish A: must NOT refresh before B settles, so B never flickers back to unchecked.
  dayStates.length = 0;
  updateCalls[0]!.gate.resolve();
  await tick();
  assert.equal(calendarListCalls, 1, "no premature calendar refresh while B is still pending");
  assert.equal(updateCalls.length, 2);
  assert.deepEqual({ id: updateCalls[1]!.id, completed: updateCalls[1]!.completed }, { id: "t2", completed: true });
  assert.equal(dayStates.some(s => !s.t2), false, "task B must never flicker back to unchecked");

  // Finish B: single refresh runs once final queued toggle settles, keeping both checked.
  updateCalls[1]!.gate.resolve();
  await tick();
  assert.equal(calendarListCalls, 2);
  assert.equal(dayStates.some(s => !s.t1 || !s.t2), false, "neither task ever flickered unchecked during final refresh");
  const currentDay = () => ({ t1: checkState(drawn.get("day") ?? "", "t1"), t2: checkState(drawn.get("day") ?? "", "t2") });
  assert.deepEqual(currentDay(), { t1: true, t2: true });

  // 2. Concurrent toggle where first write fails and second succeeds: first reverts without flickering the second.
  updateCalls.length = 0;
  dayStates.length = 0;
  clickToggle("t1");
  await tick();
  clickToggle("t2");
  await tick();
  assert.deepEqual(currentDay(), { t1: false, t2: false });

  dayStates.length = 0;
  updateCalls[0]!.gate.reject(Object.assign(new Error("storage offline"), { code: "jelly.unavailable", status: 503 }));
  await tick();
  assert.equal(calendarListCalls, 2, "failed first toggle must not trigger refresh while second toggle is queued");
  assert.equal(updateCalls.length, 2);
  assert.deepEqual(currentDay(), { t1: true, t2: false }, "t1 reverts on failure while t2 keeps its optimistic state");

  updateCalls[1]!.gate.resolve();
  await tick();
  assert.equal(calendarListCalls, 3);
  assert.equal(dayStates.some(s => s.t2), false, "t2 must never flicker back to checked during refresh");
  assert.deepEqual(currentDay(), { t1: true, t2: false });
});

test("JPRV-06 Jelly accepts the full occurrence id of a series with the longest allowed id", async t => {
  const f = fixture(t), start = "2026-09-14";
  const input = { title: "例会", start_date: start, rule: { unit: "week" as const, every: 1, weekdays: [1] } };
  for (const id of ["会".repeat(200), "会".repeat(199) + "𠮷"]) {
    const { series } = await f.bound.invoke(a.createSeries, { series: { ...input, id } });
    const occurrence = `${series.id}@${start}`;
    assert.ok((await f.bound.invoke(a.calendar, { start, end: start })).items.some(item => item.id === occurrence));
    assert.equal((await f.bound.invoke(a.item, { id: occurrence })).series?.id, series.id);
    assert.equal((await f.bound.invoke(a.changeEntries, { entries: [occurrence], change: "complete" })).changed, 1);
    await assert.rejects(f.bound.invoke(a.createSeries, { series: { ...input, id: series.id + "会" } }), { code: "actions.input_invalid" });
  }
});

test("125-4 several entries are changed together or not at all, a repeating one by its date, and undone together", async t => {
  const f = fixture(t), day = (n: number) => `2026-09-${String(n).padStart(2, "0")}`;
  const add = async (title: string, date: string) => (await f.bound.invoke(a.createItem, { item: { title, start_date: date, start_time: 600, end_time: 660 } })).item;
  const one = await add("One", day(8)), two = await add("Two", day(9));
  const { series } = await f.bound.invoke(a.createSeries, { series: { title: "Weekly", start_date: day(7), rule: { unit: "week", every: 1, weekdays: [1] } } });
  const listed = async () => (await f.bound.invoke(a.calendar, { start: day(1), end: day(30) })).items.map(item => [item.title, item.start_date, item.completed_at !== null] as const)
    .sort((x, y) => x[1].localeCompare(y[1]));
  const before = await listed();
  // An entry that is no longer there stops the whole change.
  await assert.rejects(f.bound.invoke(a.deleteEntries, { entries: [one.id, "gone"] }), { code: "jelly.not_found" });
  assert.deepEqual(await listed(), before);
  const monday = `${series.id}@${day(14)}`, tuesday = `${series.id}@${day(15)}`;
  await assert.rejects(f.bound.invoke(a.deleteEntries, { entries: [one.id, monday + "@extra"] }), { code: "actions.input_invalid" });
  await assert.rejects(f.bound.invoke(a.item, { id: `${one.id}@${day(8)}` }), { code: "jelly.not_found" });
  assert.deepEqual(await listed(), before);
  for (const act of [
    () => f.bound.invoke(a.deleteEntries, { entries: [one.id, monday, tuesday], scope: "thisAndFuture" }),
    () => f.bound.invoke(a.changeEntries, { change: "reopen", entries: [one.id, tuesday] }),
  ]) {
    await assert.rejects(act(), { code: "jelly.invalid" });
    assert.deepEqual(await listed(), before, "every selected date must exist, even a later one or a change that would be a no-op");
  }
  const done = await f.bound.invoke(a.changeEntries, { entries: [one.id, `${series!.id}@${day(14)}`], change: "complete" });
  assert.equal(done.changed, 2);
  assert.deepEqual((await listed()).filter(row => row[2]).map(row => row.slice(0, 2)), [["One", day(8)], ["Weekly", day(14)]]);
  await f.bound.invoke(a.restore, { rows: done.restore });
  assert.deepEqual(await listed(), before);
  // Deleting names which of the repeating one's times go: this one, or this one and those after it.
  const only = await f.bound.invoke(a.deleteEntries, { entries: [two.id, `${series!.id}@${day(14)}`] });
  assert.deepEqual((await listed()).map(row => row.slice(0, 2)), [["Weekly", day(7)], ["One", day(8)], ["Weekly", day(21)], ["Weekly", day(28)]]);
  await f.bound.invoke(a.restore, { rows: only.restore });
  const rest = await f.bound.invoke(a.deleteEntries, { entries: [`${series!.id}@${day(14)}`], scope: "thisAndFuture" });
  assert.deepEqual((await listed()).map(row => row.slice(0, 2)), [["Weekly", day(7)], ["One", day(8)], ["Two", day(9)]]);
  await f.bound.invoke(a.restore, { rows: rest.restore });
  assert.deepEqual(await listed(), before);
  await assert.rejects(f.bound.invoke(a.changeEntries, { entries: [one.id], change: "move" }), { code: "jelly.invalid" });
  await f.bound.invoke(a.changeEntries, { entries: [one.id, two.id], change: "move", start_date: day(25) });
  assert.deepEqual((await listed()).filter(row => row[1] === day(25)).map(row => row[0]).sort(), ["One", "Two"]);
  await f.bound.invoke(a.changeEntries, { entries: [one.id, `${series!.id}@${day(14)}`], change: "complete" });
  const more = await f.bound.invoke(a.changeEntries, { entries: [one.id, two.id, `${series!.id}@${day(14)}`, `${series!.id}@${day(21)}`], change: "complete" });
  assert.equal(more.changed, 2, "those already done are not counted");
});

test("122-2 the calendar tells the line what is not over yet and starts inside the window, a repeating entry once by its next date; an item becomes an entry only on a day", async t => {
  const f = fixture(t), action = (id: string) => jellyManifest.actions!.find(one => one.capability_id === id)! as never;
  const make = (input: object) => f.bound.invoke(action("jelly.work-item.create"), input as never) as Promise<{ subject: { kind: string; id: string } }>;
  const made = await make({ name: "开放日", request_id: "r-1", date: "2026-09-20" });
  assert.deepEqual(await make({ name: "开放日", request_id: "r-1", date: "2026-09-20" }), { subject: made.subject }, "the same request, the same entry, and nothing new to take back");
  await assert.rejects(make({ name: "没有日子", request_id: "r-2" }), { code: "actions.input_invalid" });
  await make({ name: "已经过了", request_id: "r-3", date: "2026-09-10" });
  await make({ name: "太远了", request_id: "r-4", date: "2026-11-01" });
  const { series } = await f.bound.invoke(a.createSeries, { series: { title: "每周核对", start_date: "2026-09-07", start_time: 540, end_time: 600, time_zone: zone, rule: { unit: "week", every: 1, weekdays: [1] } } });
  await f.bound.invoke(a.updateSeries, { id: series.id, original_date: "2026-09-14", scope: "onlyThis", patch: { title: "改到周三核对场地", start_date: "2026-09-16", end_date: "2026-09-16" } });
  const { events } = await f.bound.invoke(action("jelly.events"), { from: "2026-09-15T00:00:00.000Z", to: "2026-09-29T00:00:00.000Z", now: "2026-09-15T04:00:00.000Z" } as never) as WorkEventCollection;
  assert.deepEqual(events.map(event => [event.title, event.needs_attention, event.subject, event.open?.id]), [
    ["改到周三核对场地", false, { kind: "jelly_item", id: series.id }, series.id + "@2026-09-14"],
    ["开放日", false, made.subject, made.subject.id],
  ]);
  assert.equal(events[0]!.scheduled_at, "2026-09-16T01:00:00.000Z");
  const other = await make({ name: "另一个工作项", request_id: "r@1", date: "2026-09-20" });
  assert.notEqual(other.subject.id, made.subject.id);
  assert.equal((await f.bound.invoke(a.item, { id: other.subject.id })).item?.title, "另一个工作项");
  const long = await make({ name: "长编号", request_id: "r".repeat(210), date: "2026-09-21" });
  assert.equal((await f.bound.invoke(a.item, { id: long.subject.id })).item?.title, "长编号");
  const meeting = { title: "明天的会议", start_date: "2026-09-16", start_time: 30, end_time: 45, time_zone: "Pacific/Kiritimati" };
  await f.bound.invoke(a.createItem, { item: meeting });
  await f.bound.invoke(a.createItem, { item: { ...meeting, title: "窗口之外", start_time: 120, end_time: 135 } });
  await f.bound.invoke(a.createSeries, { series: { title: "夜班", start_date: "2026-09-14", start_time: 1410, end_time: 1425, time_zone: "Etc/GMT+12", rule: { unit: "day", every: 1 } } });
  const across = await f.bound.invoke(action("jelly.events"), { from: "2026-09-15T00:00:00.000Z", to: "2026-09-15T12:00:00.000Z", now: "2026-09-15T10:00:00.000Z" } as never) as { events: Array<{ title: string; scheduled_at: string }> };
  assert.deepEqual(across.events.map(event => [event.title, event.scheduled_at]), [["明天的会议", "2026-09-15T10:30:00.000Z"], ["夜班", "2026-09-15T11:30:00.000Z"]]);
});

test("P2-9 Jelly UI: molis-work:select-item guards unsaved entry draft modal and closes categories modal before switching", async t => {
  const f = fixture(t);
  const { item: created } = await f.bound.invoke(a.createItem, { item: { title: "原有日程", start_date: "2026-09-20", start_time: 540, end_time: 600 } });
  const { note: savedNote } = await f.bound.invoke(a.saveNote, { title: "切换目标笔记", body: "目标正文" });
  const { get, field, click, selectItem, write, confirm } = await entryPage(f);
  const rootNoteVisible = () => get("[data-jelly-page]").querySelector("[data-jelly-part=note]")?.textContent.includes("目标正文") ?? false;
  const panel = get("[data-jelly-panel]"), categories = get("[data-jelly-categories]");
  await click("[data-jelly-act=new]");
  assert.equal(panel.open, true);
  write("title", "未保存的日程标题");

  await selectItem({ itemId: savedNote.id, quiet: true });
  assert.equal(confirm.count, 0);
  assert.equal(panel.open, true);
  await selectItem({ itemId: savedNote.id });
  assert.equal(confirm.count, 1);
  assert.equal(panel.open, true, "cancelling confirm keeps unsaved entry modal open");
  assert.equal(rootNoteVisible(), false);

  await selectItem({ directory: { search: "目标" } });
  assert.equal(confirm.count, 2);
  assert.equal(panel.open, true, "cancelling confirm on directory switch keeps entry modal open");
  assert.equal(field("title").value, "未保存的日程标题");

  confirm.answer = true;
  await selectItem({ itemId: savedNote.id });
  assert.equal(confirm.count, 3);
  assert.equal(panel.open, false);
  assert.equal(rootNoteVisible(), true);

  await click("[data-jelly-tab=calendar]");
  await click("[data-jelly-act=categories]");
  assert.equal(categories.open, true);
  await selectItem({ itemId: created.id });
  assert.equal(categories.open, false, "categories modal closes on select-item");
  assert.equal(panel.open, true, "selected calendar entry opens after closing categories modal");
  assert.equal(field("title").value, "原有日程");
});

test("S-agent-undo an edit or a creation is taken back whole from its receipt, the later one first, and refused once a row changed since", async t => {
  const { bound, month } = fixture(t), conflict = { code: "jelly.conflict" };
  const { item } = await bound.invoke(a.createItem, { item: { title: "交稿", start_date: "2026-09-10" } });
  const first = await bound.invoke(a.updateItem, { id: item.id, patch: { title: "交初稿" } });
  const second = await bound.invoke(a.updateItem, { id: item.id, patch: { completed: true } });
  await assert.rejects(bound.invoke(a.revert, { changes: first.undo }), conflict);
  await bound.invoke(a.revert, { changes: second.undo });
  await bound.invoke(a.revert, { changes: first.undo });
  const back = (await bound.invoke(a.item, { id: item.id })).item!;
  assert.deepEqual([back.title, back.completed_at, back.revision], ["交稿", null, 5]);

  const made = await bound.invoke(a.createSeries, { series: { title: "站会", start_date: "2026-09-01", rule: { unit: "day", every: 1 } } });
  const split = await bound.invoke(a.updateSeries, { id: made.series.id, original_date: "2026-09-05", scope: "thisAndFuture", patch: { title: "晨会" } });
  assert.notEqual(split.series.id, made.series.id);
  await assert.rejects(bound.invoke(a.revert, { changes: made.undo }), conflict);
  await bound.invoke(a.revert, { changes: split.undo });
  assert.deepEqual([...new Set((await month()).items.map(entry => entry.title))].sort(), ["交稿", "站会"].sort());
  await bound.invoke(a.revert, { changes: made.undo });
  assert.deepEqual((await month()).items.map(entry => entry.title), ["交稿"]);

  const category = await bound.invoke(a.saveCategory, { name: "写作" });
  await bound.invoke(a.updateItem, { id: item.id, patch: { category_id: category.category.id } });
  await assert.rejects(bound.invoke(a.revert, { changes: category.undo }), conflict, "an entry was filed under it");

  const note = await bound.invoke(a.saveNote, { title: "一", body: "原文" }), edited = await bound.invoke(a.saveNote, { id: note.note.id, body: "改过" });
  await bound.invoke(a.revert, { changes: edited.undo });
  assert.equal((await bound.invoke(a.note, { id: note.note.id })).note.body, "原文");
  await bound.invoke(a.revert, { changes: note.undo });
  await assert.rejects(bound.invoke(a.note, { id: note.note.id }), { code: "jelly.not_found" });

  const kept = await bound.invoke(jellyContentActions.receive, { title: "交来的", body: "一", request_id: "undo-1" }), taken = await bound.invoke(jellyContentActions.receive, { title: "交来的", body: "二", request_id: "undo-2" });
  await bound.invoke(a.saveNote, { id: kept.subject.id, body: "接着写" });
  await assert.rejects(bound.invoke(a.discardReceived, { id: kept.subject.id }), conflict);
  assert.deepEqual(await bound.invoke(a.discardReceived, { id: taken.subject.id }), { ok: true });
});
