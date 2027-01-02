import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { ActionError, bindActionClient, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION, appearanceSelectionActions as actions,
  type UiAppearanceApplyInput, type UiAppearanceSelection } from "@molis-ai/molis-work-contracts/platform/ui";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { APPEARANCE_HOME_TABLES, createAppearanceOwner, UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-service-appearance";
import { isSelection } from "../horizontal/appearance/dist/state.js";
import { ensureStorageSpace, personalStorageSpace, registerHomeTables, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

registerHomeTables(APPEARANCE_HOME_TABLES);

const person: ActionCallContext = { actor_id: "appearance-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null,
  permissions: [APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION] };
const font = { id: "system-sans", revision: 1 };
const baseline: UiAppearanceSelection = { skin: { id: "garden-pottery", revision: 1 }, font: { policy: "follow-skin" }, mono: null };
const pinned: UiAppearanceSelection = { skin: baseline.skin, font: { policy: "pinned", scheme: font }, mono: font };
const select = (selection = pinned): UiAppearanceApplyInput => ({ choice: { kind: "selection", selection } });
const restore: UiAppearanceApplyInput = { choice: { kind: "restore" } };

const isLocale = (value: unknown): value is "zh" | "en" => value === "zh" || value === "en";
const ignore = () => { /* These tests inspect state and notifications. */ };

function open(home: string) {
  const owner = createAppearanceOwner(home, { locale: {
    defaultLocale: "zh", isSupported: isLocale, readFailed: ignore, writeFailed: ignore, writeSucceeded: ignore,
  }, listenerFailed: ignore });
  const dispatcher = new ActionService();
  const unregister = dispatcher.registerProvider(owner.provider());
  const client = (caller: ActionCallContext = person) => bindActionClient(dispatcher, () => caller);
  return { owner, client, dispatcher, close: () => { owner.close(); unregister(); } };
}

async function isolatedHome(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "appearance-owner-")));
  t.after(() => { releaseHeldHomeSqlite(home); return rm(home, { recursive: true, force: true }); });
  const opened = open(home);
  t.after(opened.close);
  opened.owner.locale.remember("en");
  return { home, database: join(home, "home", "home.db"), localeFile: join(home, UI_LOCALE_RELATIVE_PATH), ...opened };
}

/** The stored row, read straight from `home.db` beside the owner's own connection. */
function storedRow(path: string): { selection_json: string | null; sync_json: string | null } | undefined {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT selection_json, sync_json FROM appearance_selection WHERE id = 1").get() as never;
  } finally { db.close(); }
}

function overwriteSelection(path: string, text: string | null): void {
  const db = new DatabaseSync(path);
  try { db.prepare("UPDATE appearance_selection SET selection_json = ? WHERE id = 1").run(text); } finally { db.close(); }
}

/** The settings page sends its choices to the real owner here. Hold each reply independently. */
async function settings(t: TestContext, locale = "en") {
  const setup = await isolatedHome(t), client = setup.client();
  const { builtins } = await client.invoke(actions.get, {});
  const read = () => ({ ...setup.owner.current({ tag: "en", source: "explicit" }), stylesheet: null });
  const initial = read(), choices = { ...builtins, baseline: { skin: baseline.skin, font } };
  const data = { dataset: { selection: JSON.stringify(initial.selection) }, textContent: JSON.stringify(initial.snapshot) };
  class Button {
    constructor(readonly dataset: Record<string, string>) {}
    classList = { contains: (name: string) => name === "mw-look-card__pick" };
    closest(selector: string) { return selector === "button" || this.dataset.lookCard ? this : null; }
  }
  let click!: (event: { target: Button }) => void;
  const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  const message = { textContent: "" }, retry = Object.assign(new EventTarget(), { hidden: true });
  function querySelector(key: string): unknown {
    if (key === "[data-appearance-choices]") return { textContent: JSON.stringify(choices) };
    if (key === "[data-appearance-message]") return message;
    if (key === "[data-appearance-read]") return retry;
    return key === "[data-appearance-settings]" ? root : node;
  }
  const node = { querySelector, hidden: true, addEventListener() {}, classList: { toggle() {} }, dataset: {}, setAttribute() {} };
  const root = { querySelector, querySelectorAll: () => [], addEventListener(_name: string, fn: typeof click) { click = fn; } };
  const document = { querySelector, getElementById: () => data, documentElement: { dataset: {} }, addEventListener() {} };
  const Observer = class { observe() {} };
  const requests: { body?: UiAppearanceApplyInput; reply: PromiseWithResolvers<unknown> }[] = [];
  const notices: { undo?: () => void }[] = [];
  const page = {
    document, window: Object.assign(new EventTarget(), { top: {}, molisToast: (_message: string, notice: typeof notices[number]) => notices.push(notice) }),
    Element: Button, CustomEvent, AbortController, matchMedia: () => ({ addEventListener() {} }), MutationObserver: Observer, IntersectionObserver: Observer,
    t: { text }, say: { text: (value: unknown) => value }, molisWorkLookFade: (run: () => void) => run(),
    molisWorkRequest(path: string, { body }: { body?: UiAppearanceApplyInput }) {
      assert.equal(path, "/api/ui/appearance");
      const reply = Promise.withResolvers<unknown>();
      requests.push({ body: structuredClone(body), reply });
      return reply.promise;
    },
  };
  browserModule("appearance-entry", page);
  return {
    requests, notices, read, text, retry, message: () => node.hidden ? "" : message.textContent,
    pick: (data: Record<string, string>) => click({ target: new Button(data) }),
    reset: () => (page as typeof page & { molisWorkRestoreAppearance(): void }).molisWorkRestoreAppearance(),
    shown: () => JSON.parse(data.dataset.selection),
    saved: () => read().selection,
    reopen() {
      setup.close();
      const reopened = open(setup.home);
      t.after(reopened.close);
      return reopened.owner.current({ tag: "en", source: "explicit" }).selection;
    },
    async answer(index: number, result: "ok" | "lost" | "failed" = "ok") {
      const request = requests[index];
      assert.ok(request, "expected request " + index);
      if (request.body && result !== "failed") await client.invoke(actions.apply, request.body);
      if (result === "ok") request.reply.resolve({ current: read() });
      else request.reply.reject(new Error("offline"));
      await setImmediate();
    },
  };
}

const studio = { id: "pure-studio", revision: 1 };
const menlo = { id: "system-menlo", revision: 1 };
test("FSS-68 a second skin press can select the original while the first is still saving", async t => {
  const ui = await settings(t);
  ui.pick({ lookCard: studio.id });
  ui.pick({ lookCard: baseline.skin.id });
  assert.equal(ui.requests.length, 1);
  await ui.answer(0);
  assert.deepEqual(ui.saved().skin, studio);
  assert.deepEqual(ui.requests[1]?.body, select(baseline));
  await ui.answer(1);
  assert.deepEqual(ui.shown(), baseline);
  assert.deepEqual(ui.reopen(), baseline);
});

test("FSS-68 quick skin and font changes keep each choice, and undo returns to the preceding saved set", async t => {
  const ui = await settings(t);
  const expected = { ...pinned, skin: studio, mono: menlo };
  ui.pick({ lookCard: studio.id });
  ui.pick({ appearanceFont: font.id });
  ui.pick({ appearanceMono: menlo.id });
  await ui.answer(0);
  assert.deepEqual(ui.requests[1]?.body, select(expected));
  await ui.answer(1);
  assert.deepEqual(ui.saved(), expected);
  assert.deepEqual(ui.shown(), expected);
  assert.equal(ui.notices.length, 1);
  ui.notices[0]!.undo!();
  await ui.answer(2);
  assert.deepEqual(ui.reopen(), { ...baseline, skin: studio });
});

test("FSS-68 choosing follow again before a reply does not pin the font or save the same combination twice", async t => {
  const ui = await settings(t);
  ui.pick({ lookCard: studio.id });
  ui.pick({ appearanceFont: font.id });
  ui.pick({ appearanceFont: "follow" });
  await ui.answer(0);
  assert.equal(ui.requests.length, 1);
  assert.deepEqual(ui.reopen(), { ...baseline, skin: studio });
});

test("FSS-68 a new font choice can follow an outstanding restore without bringing back the old skin", async t => {
  const ui = await settings(t);
  ui.pick({ lookCard: studio.id });
  await ui.answer(0);
  ui.reset();
  ui.pick({ appearanceMono: menlo.id });
  await ui.answer(1);
  await ui.answer(2);
  assert.deepEqual(ui.reopen(), { ...baseline, mono: menlo });
});

test("FSS-68 going back to default monospace during restore saves the default only once", async t => {
  const ui = await settings(t);
  ui.pick({ lookCard: studio.id });
  await ui.answer(0);
  ui.reset();
  ui.pick({ appearanceMono: menlo.id });
  ui.pick({ appearanceMono: "" });
  await ui.answer(1);
  assert.equal(ui.requests.length, 2);
  assert.deepEqual(ui.reopen(), baseline);
});

for (const locale of ["zh", "en", "ja"]) {
  test("FSS-68 a missing appearance reply checks what was saved and retries only the read in " + locale, async t => {
    const ui = await settings(t, locale);
    const checking = ui.text("workbench.appearance-entry.checking-save");
    ui.pick({ lookCard: studio.id });
    await ui.answer(0, "lost");
    assert.deepEqual(ui.saved().skin, studio);
    assert.equal(ui.message(), checking);
    assert.ok(ui.retry.hidden);
    await ui.answer(1, "failed");
    assert.equal(ui.message(), ui.text("workbench.appearance-entry.appearance-settings-unreadable"));
    assert.ok(!ui.retry.hidden);
    ui.retry.dispatchEvent(new Event("click"));
    assert.equal(ui.message(), checking);
    await ui.answer(2);
    assert.deepEqual(ui.shown().skin, studio);
    assert.equal(ui.message(), "");
    assert.ok(ui.retry.hidden);
    ui.pick({ lookCard: baseline.skin.id });
    await ui.answer(3, "failed");
    assert.equal(ui.message(), checking);
    await ui.answer(4);
    assert.equal(ui.message(), ui.text("workbench.appearance-entry.save-failed"));
    assert.deepEqual(ui.requests.map(request => request.body), [select({ ...baseline, skin: studio }), undefined, undefined, select(baseline), undefined]);
    assert.deepEqual(ui.reopen().skin, studio);
  });
}

for (const result of ["lost", "failed"] as const) {
  test("FSS-68 a late reread after a " + result + " write cannot overwrite the new selection", async t => {
    const ui = await settings(t);
    ui.pick({ lookCard: studio.id });
    await ui.answer(0, result);
    assert.equal(ui.requests.length, 2);
    assert.equal(ui.requests[1]!.body, undefined);
    const stale = ui.read();
    ui.pick({ lookCard: baseline.skin.id });
    ui.pick({ appearanceFont: font.id });
    const expected = { ...baseline, font: pinned.font };
    await ui.answer(2);
    await ui.answer(3);
    assert.deepEqual(ui.shown(), expected);
    ui.requests[1]!.reply.resolve({ current: stale });
    await setImmediate();
    assert.equal(ui.message(), "");
    assert.ok(ui.retry.hidden);
    assert.deepEqual(ui.shown(), expected);
    assert.deepEqual(ui.reopen(), expected);
  });
}

test("a stored Pure Studio choice survives reopening until the person restores Garden & Pottery", async t => {
  const setup = await isolatedHome(t);
  const previous = { ...baseline, skin: { id: "pure-studio", revision: 1 } };
  await setup.client().invoke(actions.apply, select(previous));
  setup.close();
  const reopened = open(setup.home);
  t.after(reopened.close);
  const client = reopened.client();
  const saved = await client.invoke(actions.get, {});
  assert.deepEqual(saved.selection, previous);
  assert.deepEqual(saved.effective_selection, previous);
  await client.invoke(actions.apply, restore);
  assert.deepEqual((await client.invoke(actions.get, {})).effective_selection, baseline);
});

test("FSS-01 FSS-14 FSS-19 FSS-32 set a precise choice idempotently, reopen it, and restore the built-in look", async t => {
  const setup = await isolatedHome(t);
  const client = setup.client();
  let notified = 0;
  setup.owner.subscribe(() => { notified++; });
  const initial = await client.invoke(actions.get, {});
  assert.equal(initial.selection, null, "a Home that never chose has no stored choice");
  assert.deepEqual(initial.effective_selection, baseline);
  assert.deepEqual(initial.builtins.skins.find(row => row.ref.id === baseline.skin.id)?.ref, baseline.skin);
  assert.deepEqual(initial.builtins.fonts.find(row => row.ref.id === font.id)?.ref, font);
  assert.deepEqual(initial.problems, []);

  assert.deepEqual(await client.invoke(actions.apply, select()), { selection: pinned });
  // An identity named in the input is dropped before the owner sees the call, and the name is saved nowhere.
  assert.deepEqual(await client.invoke(actions.apply, { ...select(), actor_id: "someone-else" } as never), { selection: pinned });
  // Setting the same value again (keys in another order) is the same value.
  assert.deepEqual(await client.invoke(actions.apply, select({ mono: font, font: { scheme: font, policy: "pinned" }, skin: baseline.skin })), { selection: pinned });
  assert.deepEqual(JSON.parse(storedRow(setup.database)!.selection_json!), pinned);
  assert.doesNotMatch(JSON.stringify(storedRow(setup.database)), /someone-else/u);
  assert.equal(notified, 3, "every committed write tells the Home's pages to read again");

  assert.deepEqual(await client.invoke(actions.apply, restore), { selection: baseline });
  // Going back is setting the earlier value again: no ledger, no revision.
  assert.deepEqual(await client.invoke(actions.apply, select()), { selection: pinned });
  assert.deepEqual(JSON.parse(fs.readFileSync(setup.localeFile, "utf8")), { schema_version: 1, locale: "en" });
  setup.close();

  const restarted = open(setup.home);
  t.after(restarted.close);
  const view = await restarted.client({ ...person, actor_id: "another-person" }).invoke(actions.get, {});
  assert.deepEqual(view.selection, pinned);
  assert.deepEqual(view.effective_selection, pinned);
  assert.deepEqual(restarted.owner.snapshot({ tag: "zh", source: "explicit" }).font, { scheme: font, policy: "pinned", mono: font });
  assert.equal(restarted.owner.locale.lastUsed(), "en", "the last-used language is independent from the page snapshot and the restore");
});

test("FSS-19 FSS-24 FSS-27 refuse a caller without the write permission and an unavailable definition; concurrent writers each land and the last one wins", { timeout: 10_000 }, async t => {
  const setup = await isolatedHome(t);
  let notified = 0;
  setup.owner.subscribe(() => { notified++; });
  const client = setup.client();
  await assert.rejects(setup.client({ ...person, permissions: [APPEARANCE_READ_PERMISSION] }).invoke(actions.apply, restore), { code: "actions.forbidden" });
  await assert.rejects(client.invoke(actions.apply, select({ ...pinned, skin: { ...pinned.skin, revision: 2 } })), { code: "appearance.selection_unavailable", text_key: "workbench.appearance.error.selection-unavailable" });
  assert.equal(fs.existsSync(setup.database) ? storedRow(setup.database) : undefined, undefined);
  assert.equal(notified, 0);

  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let checks = 0;
  const first = setup.client({ ...person, validate_authority: async () => {
    if (++checks === 2) { entered.resolve(); await release.promise; }
  } }).invoke(actions.apply, select());
  t.after(() => release.resolve());
  await Promise.race([entered.promise, first.then(() => { throw new Error("first action did not wait at beforeEffect"); })]);
  await client.invoke(actions.apply, restore);
  release.resolve();
  assert.deepEqual(await first, { selection: pinned });
  assert.deepEqual((await client.invoke(actions.get, {})).selection, pinned, "the write that commits last is the Home's choice");
  assert.equal(notified, 2);
});

for (const stop of ["cancel", "revoke", "close"] as const) {
  test(`FSS-27 C-09 ${stop} before the commit leaves the existing choice and sends no notification`, { timeout: 10_000 }, async t => {
    const setup = await isolatedHome(t), client = setup.client();
    await client.invoke(actions.apply, select());
    const saved = storedRow(setup.database);
    let notified = 0;
    setup.owner.subscribe(() => { notified++; });
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), abort = new AbortController();
    let checks = 0, revoked = false;
    const delayed = setup.client({ ...person, signal: abort.signal, validate_authority: async () => {
      if (++checks !== 2) return;
      entered.resolve();
      await release.promise;
      if (revoked) throw new ActionError("actions.forbidden", "Revoked", { text_key: "" });
    } }).invoke(actions.apply, restore);
    t.after(() => release.resolve());
    await Promise.race([entered.promise, delayed.then(() => { throw new Error("action did not wait at beforeEffect"); })]);
    const refusal = assert.rejects(delayed, { code: { cancel: "actions.cancelled", revoke: "actions.forbidden", close: "actions.host_closed" }[stop] });
    if (stop === "cancel") abort.abort(new ActionError("actions.cancelled", "Cancelled", { text_key: "" }));
    if (stop === "revoke") revoked = true;
    if (stop === "close") setup.owner.close();
    release.resolve();
    await refusal;
    assert.deepEqual(storedRow(setup.database), saved);
    assert.equal(notified, 0);
  });
}

test("FSS-19 FSS-24 show the baseline for a superseded definition without touching the stored choice, and let a new choice replace it", async t => {
  const setup = await isolatedHome(t), client = setup.client();
  await client.invoke(actions.apply, select());
  // Simulate a once-shipped definition that no longer has an exact resource in this release.
  const superseded = JSON.stringify({ ...pinned, skin: { ...pinned.skin, revision: 2 } });
  overwriteSelection(setup.database, superseded);
  setup.close();
  const reopened = open(setup.home);
  t.after(reopened.close);
  const read = await reopened.client().invoke(actions.get, {});
  assert.equal(read.selection?.skin.revision, 2);
  assert.deepEqual(read.effective_selection, baseline);
  assert.ok(read.problems.some(problem => problem.code === "appearance.skin_unavailable"));
  assert.equal(storedRow(setup.database)!.selection_json, superseded, "a read never changes the stored choice");
  assert.deepEqual(await reopened.client().invoke(actions.apply, restore), { selection: baseline });
  assert.deepEqual(JSON.parse(storedRow(setup.database)!.selection_json!), baseline);
});

test("FSS-27 an unreadable stored value shows the baseline with a problem, is left as it is by reads, and is replaced by the next choice", async t => {
  const setup = await isolatedHome(t), client = setup.client();
  let notified = 0;
  setup.owner.subscribe(() => { notified++; });
  await client.invoke(actions.apply, select());
  for (const content of ['{"skin":"soft-workbench"}', "{incomplete"]) {
    overwriteSelection(setup.database, content);
    setup.close();
    const reopened = open(setup.home);
    const read = await reopened.client().invoke(actions.get, {});
    assert.equal(read.selection, null);
    assert.deepEqual(read.effective_selection, baseline);
    assert.ok(read.problems.some(problem => problem.code === "appearance.state_unreadable"));
    assert.equal(storedRow(setup.database)!.selection_json, content);
    reopened.close();
  }
  const repaired = open(setup.home);
  t.after(repaired.close);
  assert.deepEqual(await repaired.client().invoke(actions.apply, select()), { selection: pinned });
  assert.deepEqual((await repaired.client().invoke(actions.get, {})).problems, []);
  assert.equal(notified, 1, "only the first owner's committed write notified its listener");
});

test("FSS-27 in a personal space an unreadable stored value and an unreadable sync journal are replaced by the next choice, and sync goes on", async t => {
  const setup = await isolatedHome(t);
  const space = personalStorageSpace("https://auth.example.test", "work", person.actor_id);
  ensureStorageSpace(setup.home, space);
  await setup.client().invoke(actions.apply, select());
  const replica = () => setup.owner.replica(space.spaceId, person.actor_id, () => {});
  for (const [selection, sync] of [['{"skin":"soft-workbench"}', "{incomplete"], ["{incomplete", '{"version":1}'], [JSON.stringify(pinned), "{incomplete"], ["{incomplete", null]] as const) {
    const db = new DatabaseSync(setup.database);
    try { db.prepare("UPDATE appearance_selection SET selection_json = ?, sync_json = COALESCE(?, sync_json) WHERE id = 1").run(selection, sync); } finally { db.close(); }
    assert.doesNotThrow(() => replica().next({}), "sync keeps running over a journal it cannot read");
    assert.deepEqual(await setup.client().invoke(actions.apply, restore), { selection: baseline });
    const after = storedRow(setup.database)!;
    assert.deepEqual(JSON.parse(after.selection_json!), baseline);
    assert.equal(JSON.parse(after.sync_json!).spaceId, space.spaceId, "the journal is readable again after the choice");
    assert.equal(replica().next({})?.key, "appearance", "the repaired choice is queued for sync");
    assert.deepEqual((await setup.client().invoke(actions.get, {})).problems, []);
  }
});

test("FSS-27 a Home block that cannot be opened reads as the baseline and refuses to save without a notification", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "appearance-broken-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  fs.mkdirSync(join(home, "home"));
  const broken = join(home, "home", "home.db");
  fs.writeFileSync(broken, "this is not a database");
  const setup = open(home);
  t.after(setup.close);
  let notified = 0;
  setup.owner.subscribe(() => { notified++; });
  const read = await setup.client().invoke(actions.get, {});
  assert.deepEqual(read.effective_selection, baseline);
  assert.ok(read.problems.some(problem => problem.code === "appearance.state_unreadable"));
  await assert.rejects(setup.client().invoke(actions.apply, select()), { code: "appearance.write_failed", text_key: "workbench.appearance-entry.save-failed" });
  assert.equal(fs.readFileSync(broken, "utf8"), "this is not a database");
  assert.equal(notified, 0);
});

test("FSS-71 read the existing locale format, retain cached success, and tolerate a newer schema_version record", async t => {
  const setup = await isolatedHome(t);
  const { locale } = setup.owner;
  fs.writeFileSync(setup.localeFile, '{"schema_version":1,"locale":"zh"}');
  assert.equal(locale.read(), "en", "the owner retains its last successful read or write");
  locale.remember("en");
  assert.equal(fs.readFileSync(setup.localeFile, "utf8"), '{"schema_version":1,"locale":"zh"}', "a repeated choice does not rewrite");
  setup.close();

  const newer = '{"schema_version":2,"locale":"en","extra":"preserve"}';
  fs.writeFileSync(setup.localeFile, newer);
  const restarted = open(setup.home);
  t.after(restarted.close);
  assert.equal(restarted.owner.locale.read(), "en");
  assert.equal(restarted.owner.locale.lastUsed(), "en");
  restarted.owner.locale.remember("en");
  assert.equal(fs.readFileSync(setup.localeFile, "utf8"), newer);
});

test("F-horiz-runtime-33 C-09 a personal-space write keeps ActionError and AbortError and writes nothing once refused", async t => {
  const setup = await isolatedHome(t);
  const applyHandler = setup.owner.provider().handlers.find(handler => handler.capability_id === actions.apply.capability_id)!;
  const invokeApply = (caller: ActionExecutionContext, input: UiAppearanceApplyInput) => applyHandler.handle(caller, input) as Promise<unknown>;
  const baseCaller = (extra: Partial<ActionExecutionContext> = {}): ActionExecutionContext => ({
    ...person, beforeEffect: async () => {}, assert_authority_current: () => {}, ...extra,
  });

  // A choice the personal space has not synced yet (no journal), so the next write in it first joins that choice to the sync document.
  const space = personalStorageSpace("https://auth.example.test", "work", person.actor_id);
  ensureStorageSpace(setup.home, space);
  await setup.client().invoke(actions.get, {});
  const db = new DatabaseSync(setup.database);
  try {
    db.prepare("INSERT INTO appearance_selection (id, selection_json, sync_json, updated_at) VALUES (1, ?, NULL, ?)").run(JSON.stringify(pinned), new Date().toISOString());
  } finally { db.close(); }
  const before = storedRow(setup.database);

  // Revoked inside the personal-space write: stays actions.forbidden, nothing written.
  let revokeChecks = 0;
  await assert.rejects(invokeApply(baseCaller({
    assert_authority_current() {
      if (++revokeChecks >= 2) throw new ActionError("actions.forbidden", "授权已撤销", { text_key: "" });
    },
  }), restore), { code: "actions.forbidden" });
  assert.deepEqual(JSON.parse(storedRow(setup.database)!.selection_json!), pinned);

  // Aborted inside the personal-space write: propagates as AbortError.
  const abort = new AbortController();
  let abortChecks = 0;
  await assert.rejects(invokeApply(baseCaller({
    signal: abort.signal,
    assert_authority_current() {
      if (++abortChecks >= 2) abort.abort();
    },
  }), restore), (error: unknown) => error instanceof Error && error.name === "AbortError");
  assert.deepEqual(JSON.parse(storedRow(setup.database)!.selection_json!), pinned);

  assert.deepEqual(await invokeApply(baseCaller(), restore), { selection: baseline });
  const after = storedRow(setup.database)!;
  assert.deepEqual(JSON.parse(after.selection_json!), baseline);
  assert.equal(before?.sync_json, null);
  assert.notEqual(after.sync_json, null, "the personal space's journal is written in the same transaction as the value");
});

test("appearance isSelection tolerates unknown extension fields", () => {
  assert.equal(isSelection({
    skin: { id: "paper", revision: 1, future_skin_hint: "x" },
    font: { policy: "follow-skin", future_font_hint: 2 },
    mono: null,
    future_root_field: true,
  }), true);
});
