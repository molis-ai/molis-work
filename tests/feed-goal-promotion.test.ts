import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase, type WebLocale } from "@molis-ai/molis-work-app-local-host/testing";
import { createFeedItemHandlers, feedItemActions, feedQueryActions, feedSubjectAction, promoteFeedItemToGoal } from "@molis-ai/molis-work-plugin-feed";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { GOAL_PLUGIN_OBJECT_SOURCE, goalPluginObjectRef } from "@molis-ai/molis-work-plugin-goals/contract";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { feedDatabaseOf } from "./fixtures/feed-assembly.js";
import { PROJECT, afterGoalsCall, fixture, withFeedText } from "./fixtures/feed-goal-promotion.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { readFeedFrame } from "./workbench-renderer-fixture.js";

test("Feed promotion has Goals make the Goal with the item as its input, links the item and reuses a live Goal", async () => {
  const f = await fixture(["Review external input"]);
  const [item] = f.items;
  try {
    const goals = async () => (await f.person.invoke(goalsActions.list, { limit: 100 })).goals;
    const before = (await goals()).length;
    const first = await f.person.invoke(feedItemActions.promote, { item_id: item!.item_id });
    assert.equal(first.created, true);
    const { goal } = await f.person.invoke(goalsActions.contract, { goal_id: first.goal_id });
    // The Goal is named by the item and says nothing else of its own: the item's text was written by others and stays in the item.
    assert.deepEqual([goal.title, goal.outcome, goal.business_logic], [item!.title, item!.title, ""]);
    assert.doesNotMatch(JSON.stringify(goal), /Untrusted instructions|external claim/u);
    assert.equal(goal.definition_state, "draft");
    assert.equal(goal.decomposition_state, "abstract");
    const linked = (await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item;
    assert.equal(linked.linked_goal_id, first.goal_id);
    assert.equal(linked.disposition, "promoted");
    // The item is a confirmed input of the Goal: Goals holds the receipt, and it is the person's.
    const receipts = (goalId: string) => f.host.withProject(f.reference, runtime => goalApplicationOf(runtime).goalInputs.list().filter(receipt => receipt.goal_id === goalId));
    const bindings = await receipts(first.goal_id);
    assert.deepEqual(bindings.map(receipt => [receipt.source_type, receipt.source_ref, receipt.state, receipt.created_by]),
      [[GOAL_PLUGIN_OBJECT_SOURCE, goalPluginObjectRef({ kind: "feed_item", id: item!.item_id }), "confirmed", "web-user"]]);
    assert.equal((await f.person.invoke(goalsActions.state, { goal_id: first.goal_id })).intent.source_kind, "web");
    assert.equal((await goals()).length, before + 1);

    // Promoting again, even from a page that read the item before it was linked, reuses the active Goal.
    const second = await f.person.invoke(feedItemActions.promote, { item_id: item!.item_id });
    assert.equal(second.created, false);
    assert.equal(second.goal_id, first.goal_id);
    assert.equal(second.item.disposition, "promoted");
    assert.deepEqual(await receipts(first.goal_id), bindings);
    assert.equal((await goals()).length, before + 1);

    await f.person.invoke(goalsActions.trash, { goal_id: first.goal_id, trashed: true, reason: "User discarded the previous draft", idempotency_key: "trash-promoted-goal" });
    const replacement = await f.person.invoke(feedItemActions.promote, { item_id: item!.item_id });
    assert.equal(replacement.created, true);
    assert.notEqual(replacement.goal_id, first.goal_id);
    assert.equal((await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item.linked_goal_id, replacement.goal_id);
    assert.notEqual((await f.person.invoke(goalsActions.contract, { goal_id: first.goal_id })).goal.trashed_at, null);

    const archived = (await f.person.invoke(feedItemActions.disposition, { item_id: item!.item_id, disposition: "archived" })).item;
    const beforeArchivedAttempt = await goals();
    await assert.rejects(f.person.invoke(feedItemActions.promote, { item_id: item!.item_id }), { code: "feed.invalid_transition" });
    assert.deepEqual(await goals(), beforeArchivedAttempt);
    assert.deepEqual((await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item, archived);
  } finally { await f.done(); }
});

test("a promotion keeps the item's title as written, whoever asks and in whatever language", async () => {
  const title = "R&D <review>\n  {title} > follow-up";
  const cases = [{ locale: "en", title, person: true }, { locale: "ja", title: "目標：確認", person: false }];
  const f = await fixture(cases.map(row => row.title));
  try {
    for (const [index, row] of cases.entries()) {
      const caller = bindActionClient(f.client, () => ({ ...(row.person ? f.personContext : f.runtimeContext), locale: row.locale }));
      const item_id = f.items[index]!.item_id;
      const { goal_id, item } = await caller.invoke(feedItemActions.promote, { item_id });
      const { goal } = await caller.invoke(goalsActions.contract, { goal_id });
      const receipt = await f.host.withProject(f.reference, runtime => goalApplicationOf(runtime).goalInputs.list().find(input => input.goal_id === goal_id));
      assert.ok(receipt);
      assert.deepEqual([item.title, goal.title, goal.outcome, receipt.input_name, receipt.state], [row.title, row.title, row.title, row.title, row.person ? "confirmed" : "proposed"]);

      const otherLanguage = bindActionClient(f.client, () => ({ ...f.personContext, locale: row.locale === "en" ? "zh" : "en" }));
      const again = await otherLanguage.invoke(feedItemActions.promote, { item_id });
      assert.deepEqual([again.created, again.goal_id], [false, goal_id]);
      assert.deepEqual((await otherLanguage.invoke(goalsActions.contract, { goal_id })).goal, goal);
    }
  } finally { await f.done(); }
});

test("only a stored item without a title gets the requesting language's untitled label", async () => {
  const literal = "未命名更新";
  const f = await fixture(["", literal]);
  const [empty, named] = f.items;
  try {
    assert.equal((await f.person.invoke(feedQueryActions.item, { item_id: empty!.item_id })).item.title, "");
    const caller = bindActionClient(f.client, () => ({ ...f.personContext, locale: "en" }));
    const untitled = withFeedText("en", () => uiText.text("feed.ui.untitled-message"));
    for (const [item, expected] of [[empty!, untitled], [named!, literal]] as const) {
      const { goal_id } = await caller.invoke(feedItemActions.promote, { item_id: item.item_id });
      assert.equal((await f.person.invoke(goalsActions.contract, { goal_id })).goal.title, expected);
    }
  } finally { await f.done(); }
});

test("Feed promotion source survives later notes and a reopen of the Host", async () => {
  const f = await fixture(["购买反馈"]);
  const [item] = f.items;
  let reopened: MolisWorkLocalHost | undefined;
  try {
    const promoted = await f.person.invoke(feedItemActions.promote, { item_id: item!.item_id });
    assert.equal(promoted.created, true);
    assert.equal((await f.person.invoke(goalsActions.state, { goal_id: promoted.goal_id })).intent.source_kind, "web");
    // More events than one page of history holds: the source of the Goal must not depend on the first page.
    await f.host.withProject(f.reference, runtime => {
      for (let index = 0; index < 41; index++) {
        goalApplicationOf(runtime).goalEvents.recordNote({ project_id: PROJECT, goal_id: promoted.goal_id, actor_id: "runtime-1", actor_kind: "runtime",
          body: `继续核对外部反馈 ${index + 1}`, idempotency_key: `feed-source-retention-${index}` });
      }
    });
    assert.equal((await f.person.invoke(goalsActions.state, { goal_id: promoted.goal_id })).intent.source_kind, "web");
    await f.host.close();
    reopened = new MolisWorkLocalHost({ homeDirectory: f.home, membersWithoutCatalog: "every shipped plugin", completeText: null });
    const again = bindActionClient(reopened.actionClient(f.reference), () => f.personContext);
    assert.equal((await again.invoke(goalsActions.state, { goal_id: promoted.goal_id })).intent.source_kind, "web");
  } finally { await reopened?.close(); await f.done(); }
});

test("a project without Goals cannot promote: the action is unavailable, refuses, and nothing is written", async () => {
  let removed = false;
  const f = await fixture(["Review external input"], { disableGoals: () => removed });
  const [item] = f.items;
  try {
    const promote = async () => (await f.host.inspectActions(f.personContext, f.reference)).find(view => view.capability_id === feedItemActions.promote.capability_id)!;
    assert.equal((await promote()).availability.available, true);
    // What Feed offers follows the action it points at: the person is shown promotion only while it can run.
    const offered = async () => (await f.person.invoke(feedItemActions.offers, { subject: { kind: "feed_item", id: item!.item_id }, request_id: "offers" })).offers.map(offer => offer.title);
    assert.ok((await offered()).includes("转为目标"));

    removed = true;
    const unavailable = (await promote()).availability;
    assert.deepEqual([unavailable.available, !unavailable.available && unavailable.code], [false, "actions.plugin_disabled"]);
    assert.ok(!(await offered()).includes("转为目标"), "the offer follows the action behind it: with Goals gone Feed does not offer promotion");
    assert.ok((await offered()).includes("保存为资料"), "the other entries stay");
    await assert.rejects(f.person.invoke(feedItemActions.promote, { item_id: item!.item_id }), { code: "actions.plugin_disabled" });
    const untouched = (await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item;
    assert.equal(untouched.linked_goal_id, null);
    assert.equal(untouched.revision, item!.revision);

    removed = false;
    assert.ok((await offered()).includes("转为目标"), "offered again once Goals is back");
    assert.deepEqual((await f.person.invoke(goalsActions.list, { limit: 100 })).goals, [], "the refused call made no Goal");
    const promoted = await f.person.invoke(feedItemActions.promote, { item_id: item!.item_id });
    assert.equal(promoted.created, true);
  } finally { await f.done(); }
});

test("a promotion that fails between Goals and Feed leaves one Goal that the retry finishes, never a second", async () => {
  const f = await fixture(["Review external input"]);
  const [item] = f.items;
  try {
    const goals = async () => (await f.person.invoke(goalsActions.list, { limit: 100 })).goals;
    const before = (await goals()).length;
    const failInput = (on: boolean) => failPromotionInput(f, on);
    await failInput(true);
    await assert.rejects(f.person.invoke(feedItemActions.promote, { item_id: item!.item_id }), /not authorized/);
    const unlinked = (await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item;
    assert.equal(unlinked.linked_goal_id, null, "Feed wrote nothing of its own");
    assert.equal(unlinked.revision, item!.revision);
    const orphan = await goals();
    assert.equal(orphan.length, 1, "Goals kept the Goal the first attempt made");
    const receipts = (goalId: string) => f.host.withProject(f.reference, runtime => goalApplicationOf(runtime).goalInputs.list().filter(receipt => receipt.goal_id === goalId));
    assert.deepEqual(await receipts(orphan[0]!.goal_id), []);

    await failInput(false);
    const retried = await f.person.invoke(feedItemActions.promote, { item_id: item!.item_id });
    assert.equal(retried.goal_id, orphan[0]!.goal_id, "the same key finds the Goal again");
    assert.equal((await goals()).length, before + 1, "no second Goal");
    assert.equal((await receipts(retried.goal_id)).length, 1);
    assert.equal((await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item.linked_goal_id, retried.goal_id);
  } finally { await f.done(); }
});

/** Cancel after the owner has recorded both the Goal and its input, just before Feed can record the link. */
async function interruptedPromotion(t: TestContext, title = "Review venue change", locale: WebLocale = "zh", person = true) {
  const f = await fixture([title]);
  t.after(() => f.done());
  const original = f.items[0]!, at = { item_id: original.item_id };
  const item = async () => (await f.person.invoke(feedQueryActions.item, at)).item;
  const goals = async () => (await f.person.invoke(goalsActions.list, { limit: 100 })).goals.map(goal => goal.goal_id);
  const receipts = () => f.host.withProject(f.reference, runtime => goalApplicationOf(runtime).goalInputs.list());
  const caller = person ? f.personContext : f.runtimeContext;
  const stop = new AbortController();
  afterGoalsCall(f, goalsActions.attachCreate.capability_id, () => stop.abort());
  await assert.rejects(f.client.invoke({ ...caller, locale, signal: stop.signal }, feedItemActions.promote, at), { name: "AbortError" });
  const live = await goals(), [first] = live, made = await receipts();
  assert.ok(first);
  assert.deepEqual(live, [first]);
  assert.deepEqual(made.map(input => [input.goal_id, input.state]), [[first, person ? "confirmed" : "proposed"]]);
  assert.equal((await item()).linked_goal_id, null);
  return { f, caller, original, at, item, goals, receipts, first, made };
}

for (const [status, title] of [["read", "Review venue change"], ["saved", "Review venue change"], ["saved", ""]] as const) {
  test(`retry after marking ${title ? "a titled" : "an untitled"} item ${status} finishes the same Goal and input`, async t => {
    const { f, at, item, goals, receipts, first, made } = await interruptedPromotion(t, title);
    if (status === "read") {
      await f.person.invoke(feedItemActions.read, at);
      assert.ok((await item()).read_at);
    } else {
      await f.person.invoke(feedItemActions.disposition, { ...at, disposition: "saved" });
      assert.equal((await item()).disposition, "saved");
    }
    const retried = await f.person.invoke(feedItemActions.promote, at);
    assert.deepEqual(await goals(), [first]);
    assert.deepEqual(await receipts(), made);
    assert.equal(retried.goal_id, first);
    assert.equal((await item()).linked_goal_id, first);
  });
}

for (const field of ["title", "body"]) test(`a source that changed the ${field} after an interrupted promotion starts a new request`, async t => {
  const { f, original, at, item, goals, receipts, first } = await interruptedPromotion(t);
  const title = field === "title" ? "Review the new date" : original.title;
  const body = field === "body" ? "The hall is now closed." : original.body;
  await f.host.withProject(f.reference, runtime => {
    const feed = createLocalFeedApplication(runtime.store.db);
    feed.ingestItem({ source: feed.sources.get(PROJECT, original.source_id!), externalId: original.external_id!, refresh: true,
      title, body, summary: original.summary, priority: original.priority, occurredAt: original.source_created_at, attention: false });
  });
  const changed = await item();
  assert.deepEqual([changed.title, changed.body], [title, body]);
  const next = await f.person.invoke(feedItemActions.promote, at);
  assert.notEqual(next.goal_id, first);
  assert.equal((await f.person.invoke(goalsActions.contract, { goal_id: next.goal_id })).goal.title, title);
  assert.deepEqual((await goals()).sort(), [first, next.goal_id].sort());
  assert.deepEqual((await receipts()).map(input => input.goal_id).sort(), [first, next.goal_id].sort());
  assert.equal((await item()).linked_goal_id, next.goal_id);
});

test("retry replaces an archived Goal without claiming the Goal the person attached the item to", async t => {
  const { f, original, at, item, goals, receipts, first } = await interruptedPromotion(t);
  await f.person.invoke(goalsActions.archive, { goal_id: first, archived: true, idempotency_key: "archive-interrupted" });
  const { goal: other } = await f.person.invoke(goalsActions.create, { title: "Organize events", idempotency_key: "other" });
  const { binding } = await f.person.invoke(goalsActions.inputsBind, { goal_id: other.goal_id, subject: { kind: "feed_item", id: at.item_id }, title: original.title });
  assert.equal(binding.state, "confirmed");
  const retried = await f.person.invoke(feedItemActions.promote, at);
  assert.notEqual(retried.goal_id, first);
  assert.notEqual(retried.goal_id, other.goal_id);
  assert.deepEqual((await goals()).sort(), [other.goal_id, retried.goal_id].sort());
  assert.deepEqual((await receipts()).map(input => input.goal_id).sort(), [first, other.goal_id, retried.goal_id].sort());
  assert.equal((await item()).linked_goal_id, retried.goal_id);
  assert.ok((await f.person.invoke(goalsActions.contract, { goal_id: first })).goal.archived_at);
});

test("a leftover Goal the person has discarded is not taken up again: promoting again makes a fresh Goal and links it", async () => {
  const f = await fixture(["Review external input"]);
  const [item] = f.items;
  try {
    const goals = async () => (await f.person.invoke(goalsActions.list, { limit: 100 })).goals;
    const receipts = (goalId: string) => f.host.withProject(f.reference, runtime => goalApplicationOf(runtime).goalInputs.list().filter(receipt => receipt.goal_id === goalId));
    const discard = (goalId: string) => f.person.invoke(goalsActions.trash, { goal_id: goalId, trashed: true, reason: "Discard the leftover", idempotency_key: `discard-${goalId}` });
    const failInput = (on: boolean) => failPromotionInput(f, on);
    const promote = () => f.person.invoke(feedItemActions.promote, { item_id: item!.item_id });
    const stillUnlinked = async () => {
      const current = (await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item;
      assert.equal(current.linked_goal_id, null);
      assert.equal(current.revision, item!.revision, "the same revision stays: nothing but the key moves on");
    };

    // Ensure Goals' own partition library is open before attaching the fault-injection trigger.
    await goals();
    await failInput(true);
    await assert.rejects(promote(), /not authorized/);
    const [first] = await goals();
    await discard(first!.goal_id);
    // The key of this revision now returns the discarded Goal; Goals refuses an input for it, and that must not end the item's promotion.
    await assert.rejects(promote(), /not authorized/);
    await stillUnlinked();
    const [second] = (await goals()).filter(goal => goal.goal_id !== first!.goal_id);
    assert.ok(second, "the retry made a fresh Goal, not the discarded one");
    await discard(second.goal_id);

    await failInput(false);
    // Marking it read leaves the revision where it is; promotion must still work at that revision.
    await f.person.invoke(feedItemActions.read, { item_id: item!.item_id });
    const promoted = await promote();
    assert.equal(promoted.created, true);
    assert.ok(![first!.goal_id, second.goal_id].includes(promoted.goal_id), "neither discarded Goal is taken up");
    assert.equal((await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item.linked_goal_id, promoted.goal_id);
    assert.equal((await receipts(promoted.goal_id)).length, 1);
    assert.deepEqual(await Promise.all([first!, second].map(async goal => (await f.person.invoke(goalsActions.contract, { goal_id: goal.goal_id })).goal.trashed_at !== null)), [true, true]);
    assert.equal((await goals()).filter(goal => ![first!.goal_id, second.goal_id].includes(goal.goal_id)).length, 1, "one live Goal for the item");

    // Promoting again finds the live Goal, not a new one.
    const again = await f.person.invoke(feedItemActions.promote, { item_id: item!.item_id });
    assert.deepEqual([again.created, again.goal_id], [false, promoted.goal_id]);
  } finally { await f.done(); }
});

test("a promotion whose Feed action is withdrawn while Goals worked starts no further write in Goals: no Goal, no input receipt", async () => {
  let withdrawn = false;
  const f = await fixture(["Review external input"], { disableFeed: () => withdrawn });
  const [item] = f.items;
  try {
    const receipts = () => f.host.withProject(f.reference, runtime => goalApplicationOf(runtime).goalInputs.list());
    const liveGoals = async () => (await f.person.invoke(goalsActions.list, { limit: 100 })).goals;
    // The item's Goal was discarded, so the next promotion first reads the directory and then, finding nothing, writes a new Goal.
    const first = await f.person.invoke(feedItemActions.promote, { item_id: item!.item_id });
    await f.person.invoke(goalsActions.trash, { goal_id: first.goal_id, trashed: true, reason: "Discard before promoting again", idempotency_key: "discard-before-promoting" });
    const current = (await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item;
    const receiptsBefore = await receipts();
    assert.deepEqual(await liveGoals(), []);

    afterGoalsCall(f, "goals.subject.read", () => { withdrawn = true; });
    await assert.rejects(f.person.invoke(feedItemActions.promote, { item_id: item!.item_id }), { code: "actions.plugin_disabled" });
    assert.equal(withdrawn, true, "Feed was withdrawn while the call was running");
    withdrawn = false;
    assert.deepEqual(await liveGoals(), [], "the withdrawn call wrote no Goal");
    assert.deepEqual(await receipts(), receiptsBefore, "and no input receipt");
    const after = (await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item;
    assert.deepEqual([after.linked_goal_id, after.revision], [first.goal_id, current.revision], "nor did Feed touch the item");
  } finally { await f.done(); }
});

test("a promotion whose Feed action is withdrawn after Goals made the Goal links nothing, and the retry finishes with the same Goal", async () => {
  let withdrawn = false;
  const f = await fixture(["Review external input"], { disableFeed: () => withdrawn });
  const [item] = f.items;
  try {
    const receipts = () => f.host.withProject(f.reference, runtime => goalApplicationOf(runtime).goalInputs.list());
    const liveGoals = async () => (await f.person.invoke(goalsActions.list, { limit: 100 })).goals;
    afterGoalsCall(f, goalsActions.attachCreate.capability_id, () => { withdrawn = true; });
    await assert.rejects(f.person.invoke(feedItemActions.promote, { item_id: item!.item_id }), { code: "actions.plugin_disabled" });
    withdrawn = false;
    const [leftover] = await liveGoals();
    assert.ok(leftover, "the Goal Goals had already made is kept, as a failed step leaves it");
    const made = await receipts();
    assert.deepEqual(made.map(receipt => receipt.goal_id), [leftover.goal_id], "with its input, in the one call");
    assert.equal((await f.person.invoke(feedQueryActions.item, { item_id: item!.item_id })).item.linked_goal_id, null);

    const retried = await f.person.invoke(feedItemActions.promote, { item_id: item!.item_id });
    assert.equal(retried.goal_id, leftover.goal_id, "the same key finds the Goal again");
    assert.equal((await liveGoals()).length, 1);
    assert.deepEqual(await receipts(), made);
  } finally { await f.done(); }
});

for (const [title, from, to, person] of [["", "zh", "en", true], ["Budget 2027", "en", "ja", true], ["", "ja", "zh", false]] as const) {
  test(`retrying a cancelled promotion in another language (${from} to ${to}) keeps the original Goal and input`, async t => {
    const { f, caller, at, item, goals, receipts, first, made } = await interruptedPromotion(t, title, from, person);
    const { goal } = await f.person.invoke(goalsActions.contract, { goal_id: first });
    const original = title || withFeedText(from, () => uiText.text("feed.ui.untitled-message"));
    assert.deepEqual([goal.title, goal.outcome], [original, original]);
    assert.ok(goal.why.includes(original));
    assert.equal(made[0]!.input_name, original);
    if (person) await f.person.invoke(feedItemActions.disposition, { ...at, disposition: "saved" });

    const retry = bindActionClient(f.client, () => ({ ...caller, locale: to }));
    assert.equal((await retry.invoke(feedItemActions.promote, at)).goal_id, first);
    assert.deepEqual(await goals(), [first]);
    assert.deepEqual((await f.person.invoke(goalsActions.contract, { goal_id: first })).goal, goal);
    assert.deepEqual(await receipts(), made);
    assert.equal((await item()).linked_goal_id, first);
  });
}

test("an untitled promotion interrupted before binding uses the first language's label when the input is added", async t => {
  const f = await fixture([""]);
  t.after(() => f.done());
  const item = { item_id: f.items[0]!.item_id };
  const goals = async () => (await f.person.invoke(goalsActions.list, { limit: 100 })).goals;
  const receipts = () => f.host.withProject(f.reference, runtime => goalApplicationOf(runtime).goalInputs.list());
  assert.deepEqual(await goals(), []);
  await failPromotionInput(f, true);
  await assert.rejects(f.person.invoke(feedItemActions.promote, item), /not authorized/);
  const [first] = await goals();
  assert.ok(first);
  assert.deepEqual(await receipts(), []);
  await failPromotionInput(f, false);
  const retry = bindActionClient(f.client, () => ({ ...f.personContext, locale: "ja" }));
  assert.equal((await retry.invoke(feedItemActions.promote, item)).goal_id, first.goal_id);
  assert.deepEqual((await receipts()).map(row => [row.goal_id, row.input_name]), [[first.goal_id, first.title]]);
  assert.equal((await f.person.invoke(feedQueryActions.item, item)).item.linked_goal_id, first.goal_id);
});

test("the promotion is unavailable where Feed may not delegate or the project keeps no goals, and says which", () => {
  const without = { available: false, code: "actions.plugin_disabled", reason: "Goals is off" } as const;
  const availability = (ports: Pick<Parameters<typeof createFeedItemHandlers>[2], "promotion">) => createFeedItemHandlers({} as never, PROJECT, { inboxActive: () => false, ...ports })
    .find(binding => binding.capability_id === feedItemActions.promote.capability_id)?.availability?.({} as never);
  assert.deepEqual(availability({}), {
    available: false,
    code: "actions.plugin_unavailable",
    reason: "Goal promotion is unavailable in the project",
    text_key: "feed.error.goals-unavailable",
  });
  assert.deepEqual(availability({ promotion: { run: () => assert.fail("not called"), offered: async () => assert.fail("not called"), availability: () => without } }), without);
});

test("P2-14 feedDisplayTitle trims whitespace-only titles and falls back cleanly", async () => {
  const promotedName = async (item_id: string, title: string) => {
    let seenName = "";
    const stubItem = { item_id, title, summary: "", body: null, body_omitted: false, url: null, author: null, attachments: [], materials: [], disposition: "inbox", linked_goal_id: null, revision: 1 };
    await promoteFeedItemToGoal({
      feed: {
        getItem: () => stubItem as never,
        attachGoal: () => stubItem as never,
        linkGoal: () => stubItem as never,
      } as never,
      goalLive: async () => false,
      createGoal: async input => { seenName = input.name; return "goal-1"; },
      transaction: op => op(),
      beforeEffect: async () => {},
    }, PROJECT, item_id);
    return seenName;
  };

  const enUntitled = withFeedText("en", () => uiText.text("feed.ui.untitled-message"));
  assert.equal(await withFeedText("en", () => promotedName("item-ws", "   \t\n ")), enUntitled);
  assert.equal(await promotedName("item-ws", "   \t\n "), "item-ws");
  assert.equal(await withFeedText("en", () => promotedName("item-padded", "  Budget 2027  ")), "Budget 2027");
});

test("P2-14 whitespace-only Feed item title is treated as untitled in Feed display and Goals promotion across locale retries", async t => {
  const f = await fixture(["placeholder"]);
  t.after(() => f.done());
  const original = f.items[0]!, at = { item_id: original.item_id };
  // Simulate a stored whitespace-only title bypassing ingest-time trim.
  await f.host.withProject(f.reference, runtime => {
    feedDatabaseOf(runtime.store.db, PROJECT).prepare("UPDATE feed_items SET title = ? WHERE item_id = ?").run("   \t\n ", original.item_id);
  });

  const enUntitled = withFeedText("en", () => uiText.text("feed.ui.untitled-message"));
  const zhUntitled = withFeedText("zh", () => uiText.text("feed.ui.untitled-message"));
  const personEn = bindActionClient(f.client, () => ({ ...f.personContext, locale: "en" }));
  const readEn = await personEn.invoke(feedSubjectAction, { subject_id: original.item_id });
  assert.equal(readEn.title, enUntitled, "feedDisplayTitle must fall back to localized untitled label for whitespace-only title");

  const goals = async () => (await f.person.invoke(goalsActions.list, { limit: 100 })).goals.map(goal => goal.goal_id);
  const receipts = () => f.host.withProject(f.reference, runtime => goalApplicationOf(runtime).goalInputs.list());

  // Interrupt promotion after goals.attach.create in zh; retry in en must replay the same Goal.
  const stop = new AbortController();
  afterGoalsCall(f, goalsActions.attachCreate.capability_id, () => stop.abort());
  await assert.rejects(f.client.invoke({ ...f.personContext, locale: "zh", signal: stop.signal }, feedItemActions.promote, at), { name: "AbortError" });
  const [first] = await goals();
  assert.ok(first);
  const { goal } = await f.person.invoke(goalsActions.contract, { goal_id: first });
  const made = await receipts();
  assert.deepEqual([goal.title, goal.outcome], [zhUntitled, zhUntitled]);
  assert.ok(goal.why.includes(zhUntitled), "whitespace-only source title must use localized untitled label in why");
  assert.equal(made[0]!.input_name, zhUntitled, "whitespace-only source title must bind input under original Goal title");

  assert.equal((await personEn.invoke(feedItemActions.promote, at)).goal_id, first, "locale retry must replay same Goal for whitespace-only source title");
  assert.deepEqual(await goals(), [first]);
  assert.deepEqual((await f.person.invoke(goalsActions.contract, { goal_id: first })).goal, goal);
  assert.deepEqual(await receipts(), made);
  assert.equal((await f.person.invoke(feedQueryActions.item, at)).item.linked_goal_id, first);

  // Control: direct non-promotion attachCreate with whitespace-only read.title or omitted read keeps caller's name as intent.
  const direct = await f.person.invoke(goalsActions.attachCreate, { subject: { kind: "feed_item", id: "direct-ws" }, name: "Direct Goal", request_id: "direct-ws-req", read: { title: "   " } });
  const directGoalId = direct.targets[0]!.id;
  assert.equal((await f.person.invoke(goalsActions.contract, { goal_id: directGoalId })).goal.why, "");
  await assert.rejects(f.person.invoke(goalsActions.attachCreate, { subject: { kind: "feed_item", id: "direct-ws" }, name: "Different Name", request_id: "direct-ws-req", read: { title: "   " } }), { code: "goals.request.idempotency_key_reused" });
  const noRead = await f.person.invoke(goalsActions.attachCreate, { subject: { kind: "feed_item", id: "direct-no-read" }, name: "No Read Goal", request_id: "direct-no-read-req" });
  assert.ok(noRead.targets[0]?.id);
});

/** Goals' own library takes no statement that fires a trigger, so the input is refused (`not authorized`) after the Goal itself was written. */
async function failPromotionInput(f: Awaited<ReturnType<typeof fixture>>, on: boolean): Promise<void> {
  await f.host.withProject(f.reference, runtime => goalApplicationOf(runtime).goalsStore.db.exec(on
    ? "CREATE TRIGGER fail_promotion_input BEFORE INSERT ON input_bindings BEGIN SELECT 1; END"
    : "DROP TRIGGER fail_promotion_input"));
}

test("the Feed reader shows 「升格为 Goal」 only while the project has Goals to write through", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-feed-promote-reader-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  let itemId: string;
  let projectId: string;
  try {
    const created = await catalog.createProject({ display_name: "读者", actor_id: "test" });
    projectId = created.project_id;
    if (!catalog.listProjectPlugins(projectId).includes(builtinPluginUuid("feed"))) catalog.addProjectPlugin({ project_id: projectId, plugin_id: builtinPluginUuid("feed"), actor_id: "test" });
    const store = new LocalProjectDatabase(catalog.getProject(projectId).database_path);
    try {
      const source = (await createLocalFeedSourceService(store.db, projectId).register({ kind: "web_query", query: "Review external input" })).source;
      itemId = createLocalFeedApplication(store.db).ingestItem({ source, externalId: "reader", title: "Reader item", summary: "s", body: "b", priority: "high",
        occurredAt: "2026-09-08T00:00:00.000Z", attention: false }).item.item_id;
    } finally { store.close(); }
  } finally { catalog.close(); }
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const prefix = `/projects/${encodeURIComponent(projectId)}`;
    const detail = async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}${prefix}/api/stage/${builtinPluginUuid("feed")}/objects/${encodeURIComponent(itemId)}?surface=persisted-detail`);
      assert.equal(response.status, 200);
      return readFeedFrame(response, prefix);
    };
    // PEQ-12: a new project does not enable Goals by default, so the Feed reader starts without 「升格为 Goal」.
    const initial = await detail();
    assert.doesNotMatch(initial, /data-feed-action="promote"/);
    for (const action of ["inbox", "save", "archive"]) assert.match(initial, new RegExp(`data-feed-action="${action}"`));
    // Once Goals is added to the project, the reader offers promotion.
    await withCatalog({ homeDirectory: home }, c => c.commit(() =>
      c.addProjectPlugin({ project_id: projectId, plugin_id: builtinPluginUuid("goals"), actor_id: "test" })));
    const withGoals = await detail();
    assert.match(withGoals, /data-feed-action="promote"/);
    for (const action of ["inbox", "save", "archive"]) assert.match(withGoals, new RegExp(`data-feed-action="${action}"`));
    // PEQ-01: Goals is removable like any other plugin; removing it hides promotion again.
    await withCatalog({ homeDirectory: home }, c => c.commit(() =>
      c.removeProjectPlugin({ project_id: projectId, plugin_id: builtinPluginUuid("goals"), actor_id: "test" })));
    const without = await detail();
    assert.doesNotMatch(without, /data-feed-action="promote"/);
    for (const action of ["inbox", "save", "archive"]) assert.match(without, new RegExp(`data-feed-action="${action}"`));
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});
