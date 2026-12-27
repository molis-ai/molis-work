import { buildMolisWorkWebView } from "./fixtures/web-view.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { attentionIn, LocalProjectDatabase, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { attentionReader, attentionSurfaceEntries } from "@molis-ai/molis-work-service-attention";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { ATTENTION_TABLE_SQL } from "@molis-ai/molis-work-contracts/platform/plugin";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { ensureStorageSpace, LocalSqliteStorage } from "@molis-ai/molis-work-storage";
import { attentionEntries } from "@molis-ai/molis-work-plugin-sdk";
import { GOALS_PLUGIN_ID, goalsManifest, hostEventDecisionAuthority } from "@molis-ai/molis-work-plugin-goals";
import { feedFixture, goalFixture, renderMolisWorkWeb } from "./workbench-renderer-fixture.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { recordInstallation } from "./fixtures/plugin-installations.js";
import { inboxFixture } from "./fixtures/inbox-frame.js";
import { pageText } from "./fixtures/page-text.js";

const BOARD = "board";

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-goal-decision-attention-"));
  const store = new LocalProjectDatabase(join(directory, "project.db"));
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init" });
  // Goals runs over this library: a start would have left its build and installation here, which is where the Inbox reads its declaration.
  recordInstallation(store.db, goalsManifest, "running", { grants: ["attention:read", "attention:write"] });
  const root = app.goalEvents.createIntent({
    project_id: BOARD,
    goal_id: "root",
    title: "根目标",
    outcome: "保留待判断",
    actor_id: "web-user",
    actor_kind: "user",
    idempotency_key: "root-intent",
    source_kind: "web",
  });
  return { directory, store, app, rootId: root.goal.goal_id };
}

function propose(app: GoalProjectApplication, childId: string, key: string) {
  return app.goalTreeSubmission.submitGoalTreeProposal({
    project_id: BOARD,
    actor_id: "runtime:test:session",
    root_goal_id: "root",
    summary: `新增 ${childId}`,
    items: [{
      item_id: `${childId}-item`,
      kind: "goal",
      operation: "create",
      payload: { goal_id: childId, title: childId, outcome: `${childId} 结果` },
      source_refs: ["runtime"],
      reason: "用户确认后创建",
      confidence: 1,
    }],
    idempotency_key: key,
  }).proposal;
}

function decide(app: GoalProjectApplication, proposalId: string, key: string) {
  return app.goalTreeDecision.decideGoalTreeProposal({
    project_id: BOARD,
    proposal_id: proposalId,
    authority: {
      ...hostEventDecisionAuthority("web", BOARD, "web-user", key),
      whole_confirmation_prompted: true,
    },
    confirm_all_pending: true,
    reason: "采用",
    idempotency_key: key,
  });
}

/** The Goal's decision entries as the Inbox lists them: every explicitly owned entry, here Goals' own. */
function partitionFixture() {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-goal-decision-attention-"));
  ensureStorageSpace(directory);
  const dbPath = partitionDatabasePath(directory, BOARD);
  mkdirSync(dirname(dbPath), { recursive: true });
  const store = new LocalProjectDatabase(dbPath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init" });
  recordInstallation(store.db, goalsManifest, "running", { grants: ["attention:read", "attention:write"] });
  const root = app.goalEvents.createIntent({
    project_id: BOARD,
    goal_id: "root",
    title: "根目标",
    outcome: "保留待判断",
    actor_id: "web-user",
    actor_kind: "user",
    idempotency_key: "root-intent",
    source_kind: "web",
  });
  return { directory, store, app, rootId: root.goal.goal_id };
}
function ownedGoalDecisionEntries(app: GoalProjectApplication) {
  return app.goalsStore.db.prepare("SELECT entry_id, status, reason, revision, subject_id, created_at FROM molis_attention_entries WHERE subject_type = 'goal_decision' AND subject_id = 'root'")
    .all().map(row => ({ ...(row as { entry_id: string; status: string; reason: string; revision: number; subject_id: string; created_at: string }), owner_plugin_uuid: GOALS_PLUGIN_ID }));
}

/** The Goal's decision entries as the Inbox lists them: every explicitly owned entry, here Goals' own. */
function goalDecisionEntries(app: GoalProjectApplication) {
  return ownedGoalDecisionEntries(app);
}

test("submitting a Goal proposal writes one open Attention row and keeps it for later proposals on the same Goal", () => {
  const data = partitionFixture();
  try {
    propose(data.app, "child-a", "propose-a");
    let entries = goalDecisionEntries(data.app);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.status, "open");
    assert.equal(entries[0]?.reason, "goal_decision");
    const reader = attentionReader(attentionIn(data.store.db, data.directory, BOARD));
    assert.equal(reader.getWaiting(entries[0]!).owner_plugin_uuid, GOALS_PLUGIN_ID);
    const entryId = entries[0]!.entry_id;
    propose(data.app, "child-b", "propose-b");
    entries = goalDecisionEntries(data.app);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.entry_id, entryId);
    assert.equal(entries[0]?.status, "open");
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("SCS-17 Attention projects an active Goal decision as the owner's Goal reference without its detail", () => {
  const data = partitionFixture();
  try {
    const proposal = propose(data.app, "child-a", "propose-a");
    // The merged reader reads Goals' entries from Goals' own partition library (`molis_attention_entries`, batch 113 item 20 / 113-4).
    const [entry] = ownedGoalDecisionEntries(data.app);
    const surface = () => attentionSurfaceEntries(attentionIn(data.store.db, data.directory, BOARD));
    assert.deepEqual(surface(), [{ owner_plugin_id: GOALS_PLUGIN_ID, subject: { kind: "goal", id: data.rootId },
      reason: "goal_decision", attention: "needs_decision", revision: entry!.revision, entered_at: entry!.created_at }]);
    assert.deepEqual(attentionSurfaceEntries(attentionIn(data.store.db, data.directory, "other-project")), []);
    decide(data.app, proposal.proposal_id, "decide-a");
    assert.deepEqual(surface(), []);
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("deciding the last pending proposal marks Attention done; a new submit reopens it", () => {
  const data = fixture();
  try {
    const first = propose(data.app, "child-done", "propose-done");
    decide(data.app, first.proposal_id, "decide-done");
    let entries = goalDecisionEntries(data.app);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.status, "done");
    propose(data.app, "child-reopen", "propose-reopen");
    entries = goalDecisionEntries(data.app);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.status, "open");
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("reconcile does not reopen a dismissed Goal decision; a new submit does", () => {
  const data = fixture();
  try {
    const earlier = propose(data.app, "earlier", "propose-earlier");
    decide(data.app, earlier.proposal_id, "decide-earlier");
    propose(data.app, "child-dismiss", "propose-dismiss");
    const open = goalDecisionEntries(data.app)[0];
    assert.ok(open);
    data.app.goalsStore.db.prepare("UPDATE molis_attention_entries SET status = 'dismissed', revision = revision + 1, completed_at = updated_at WHERE entry_id = ?").run(open.entry_id);
    data.app.goalDecisionAttention.reconcile(BOARD);
    assert.equal(goalDecisionEntries(data.app)[0]?.status, "dismissed");
    assert.equal(decide(data.app, earlier.proposal_id, "decide-earlier").replayed, true);
    propose(data.app, "child-dismiss", "propose-dismiss");
    assert.equal(goalDecisionEntries(data.app)[0]?.status, "dismissed");
    propose(data.app, "child-after-dismiss", "propose-after-dismiss");
    assert.equal(goalDecisionEntries(data.app)[0]?.status, "open");
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("Goal pending decisions appear in Inbox and on the Goal document, not in Feed", () => {
  // Inbox identifies the owner by its library. A shared test database would attribute this entry to Feed.
  const data = partitionFixture();
  try {
    propose(data.app, "child-ui", "propose-ui");
    const [entry] = ownedGoalDecisionEntries(data.app);
    assert.ok(entry);
    const view = buildMolisWorkWebView(data.store, data.app, { projectId: BOARD });
    const home = renderMolisWorkWeb(view);
    const goalPage = goalFixture(view, "root");
    const feed = feedFixture(view);
    const inbox = inboxFixture(view);
    assert.match(home, /data-desktop-directory="root"/);
    assert.doesNotMatch(home, /data-inbox-(directory|workbench)/);
    assert.match(inbox, /data-inbox-subject-type="goal_decision"/);
    assert.match(inbox, /data-inbox-subject-id="root"/);
    assert.ok(inbox.includes(`data-inbox-entry-key="${attentionEntryKey(entry)}"`));
    const link = inbox.match(/<a\b[^>]*href="\/goals\/root"[^>]*>([\s\S]*?)<\/a>/u);
    assert.ok(link, "the decision opens its own Goal");
    assert.ok(link[1]!.includes(pageText("zh", "inbox")("inbox.ui.open-goal")));
    assert.doesNotMatch(feed, /data-feed-entry-id="decision:/);
    assert.doesNotMatch(feed, /data-feed-detail="decision:/);
    assert.match(goalPage, /data-goal-decision-panel/);
    assert.match(goalPage, /data-goal-tree-decision-form/);
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("RAC-806 the Inbox lists the decision reminder Goals keeps under its own id, and no other plugin's entry of the same kind", () => {
  const data = partitionFixture();
  try {
    propose(data.app, "child-owner", "propose-owner");
    const mine = ownedGoalDecisionEntries(data.app);
    assert.equal(mine.length, 1);
    // Another plugin may declare the same kind for the same bare id (S9-0b): the Inbox does not resolve it as a Goal's.
    const otherOwner = "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb";
    const otherLibPath = partitionPluginScope(data.directory, BOARD, otherOwner, otherOwner).libraryPath();
    mkdirSync(dirname(otherLibPath), { recursive: true });
    const otherLib = new LocalSqliteStorage(otherLibPath);
    let otherEntryId = "";
    try {
      otherLib.db.exec(ATTENTION_TABLE_SQL);
      otherEntryId = attentionEntries({
        get: (sql, params = []) => otherLib.db.prepare(sql).get(...(params as never[])) as never,
        all: (sql, params = []) => otherLib.db.prepare(sql).all(...(params as never[])) as never,
        run: (sql, params = []) => otherLib.db.prepare(sql).run(...(params as never[])) as never,
      }, goalsManifest.attention).create({ subject_type: "goal_decision", subject_id: "root", reason: "goal_decision" }).entry.entry_id;
    } finally { otherLib.close(); }
    // The Inbox is the merged reader (RAC-808): Goals is an installed owner that declares the kind, the other plugin is no owner at all.
    const reader = attentionReader(attentionIn(data.store.db, data.directory, BOARD));
    assert.deepEqual(reader.page(undefined, (entry, owner) => reader.waiting(entry, owner)).items.map(entry => entry.entry_id), [mine[0]!.entry_id]);
    assert.throws(() => reader.getWaiting({ owner_plugin_uuid: otherOwner, entry_id: otherEntryId }), { code: "attention.entry_not_found" });
    const entry = reader.getWaiting({ owner_plugin_uuid: GOALS_PLUGIN_ID, entry_id: mine[0]!.entry_id });
    assert.equal(entry.owner_plugin_uuid, GOALS_PLUGIN_ID);
    assert.equal(entry.entry_id, mine[0]!.entry_id);
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("reconcile restores Attention for a historical pending Goal that has no row", () => {
  const data = fixture();
  try {
    propose(data.app, "child-history", "propose-history");
    assert.equal(goalDecisionEntries(data.app).length, 1);
    data.app.goalsStore.db.prepare("DELETE FROM molis_attention_entries WHERE subject_type = 'goal_decision'").run();
    assert.equal(goalDecisionEntries(data.app).length, 0);
    data.app.goalDecisionAttention.reconcile(BOARD);
    const restored = goalDecisionEntries(data.app);
    assert.equal(restored.length, 1);
    assert.equal(restored[0]?.status, "open");
    assert.equal(restored[0]?.subject_id, "root");
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("W2-18-ATTENTION-TX-01 independent Goal reconcile refuses a failing write atomically and retries once", () => {
  const data = fixture();
  try {
    const proposal = propose(data.app, "child-atomic", "propose-atomic");
    data.app.goalsStore.db.prepare("DELETE FROM molis_attention_entries WHERE subject_type = 'goal_decision'").run();
    const snapshot = () => ({ entries: data.app.goalsStore.db.prepare("SELECT * FROM molis_attention_entries ORDER BY entry_id").all(),
      journal: data.app.goalsStore.db.prepare("SELECT * FROM events ORDER BY seq").all() });
    const before = snapshot();
    data.app.goalsStore.db.exec("CREATE TRIGGER refuse_attention BEFORE INSERT ON molis_attention_entries BEGIN SELECT RAISE(ABORT, 'attention refused'); END;");
    assert.throws(() => data.app.goalDecisionAttention.reconcile(BOARD), /attention refused/);
    assert.deepEqual(snapshot(), before);
    assert.equal(data.app.goalTree.listGoalTreeProposals({ project_id: BOARD }).proposals.find(row => row.proposal_id === proposal.proposal_id)?.state, proposal.state);
    data.app.goalsStore.db.exec("DROP TRIGGER refuse_attention");
    data.app.goalDecisionAttention.reconcile(BOARD);
    data.app.goalDecisionAttention.reconcile(BOARD);
    assert.equal(goalDecisionEntries(data.app).length, 1);
  } finally { data.store.close(); rmSync(data.directory, { recursive: true, force: true }); }
});
