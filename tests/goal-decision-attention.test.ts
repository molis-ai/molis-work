import { buildMolisWorkWebView } from "./fixtures/web-view.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { LocalProjectDatabase, attentionReader, attentionSurfaceEntries } from "@molis-ai/molis-work-app-local-host";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { AttentionModule } from "@molis-ai/molis-work-module-attention-resumption";
import { GOALS_PLUGIN_ID, goalsManifest, hostEventDecisionAuthority } from "@molis-ai/molis-work-plugin-goals";
import { renderMolisWorkWeb } from "./workbench-renderer-fixture.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { recordInstallation } from "./fixtures/plugin-installations.js";
import { pluginDocuments } from "./fixtures/plugin-documents.js";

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
function goalDecisionEntries(store: LocalProjectDatabase) {
  return store.db.prepare("SELECT entry_id, status, reason, revision, subject_id, owner_plugin_uuid, created_at FROM attention_entries WHERE project_id = ? AND subject_type = 'goal_decision' AND subject_id = 'root'")
    .all(BOARD) as Array<{ entry_id: string; status: string; reason: string; revision: number; subject_id: string; owner_plugin_uuid: string; created_at: string }>;
}

test("submitting a Goal proposal writes one open Attention row and keeps it for later proposals on the same Goal", () => {
  const data = fixture();
  try {
    propose(data.app, "child-a", "propose-a");
    let entries = goalDecisionEntries(data.store);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.status, "open");
    assert.equal(entries[0]?.reason, "goal_decision");
    assert.equal(entries[0]?.owner_plugin_uuid, GOALS_PLUGIN_ID, "the entry says Goals owns it, which is how the Inbox lists it");
    const entryId = entries[0]!.entry_id;
    propose(data.app, "child-b", "propose-b");
    entries = goalDecisionEntries(data.store);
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
    const surface = () => attentionSurfaceEntries(data.store.db, data.directory, BOARD);
    assert.deepEqual(surface(), [{ owner_plugin_id: GOALS_PLUGIN_ID, subject: { kind: "goal", id: data.rootId },
      reason: "goal_decision", attention: "needs_decision", revision: entry!.revision, entered_at: entry!.created_at }]);
    assert.deepEqual(attentionSurfaceEntries(data.store.db, data.directory, "other-project"), []);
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
    let entries = goalDecisionEntries(data.store);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.status, "done");
    propose(data.app, "child-reopen", "propose-reopen");
    entries = goalDecisionEntries(data.store);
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
    propose(data.app, "child-dismiss", "propose-dismiss");
    const open = goalDecisionEntries(data.store)[0];
    assert.ok(open);
    data.store.db.prepare("UPDATE attention_entries SET status = 'dismissed', revision = revision + 1, completed_at = updated_at WHERE entry_id = ?").run(open.entry_id);
    data.app.goalDecisionAttention.reconcile(BOARD);
    assert.equal(goalDecisionEntries(data.store)[0]?.status, "dismissed");
    propose(data.app, "child-after-dismiss", "propose-after-dismiss");
    assert.equal(goalDecisionEntries(data.store)[0]?.status, "open");
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("Goal pending decisions appear in Inbox and on the Goal document, not in Feed", () => {
  const data = fixture();
  try {
    propose(data.app, "child-ui", "propose-ui");
    const view = buildMolisWorkWebView(data.store, data.app, { projectId: BOARD });
    const home = renderMolisWorkWeb(view);
    const goalPage = renderMolisWorkWeb(view, "root");
    // T403's cold owner document is the HTML the bridge puts into the real opaque Inbox frame.
    const documents = pluginDocuments(home);
    const inbox = documents.filter(document => document.includes("data-inbox-workbench"));
    assert.equal(inbox.length, 1, "the rendered page carries one actual Inbox owner document");
    assert.match(home, /data-desktop-directory="root"/);
    assert.match(home, /data-inbox-directory/);
    assert.match(home, /data-inbox-workbench/);
    assert.match(inbox[0]!, /data-inbox-subject-type="goal_decision"/);
    assert.match(inbox[0]!, /data-inbox-subject-id="root"/);
    assert.match(inbox[0]!, /打开目标/);
    assert.doesNotMatch(documents.join("\n"), /data-feed-entry-id="decision:/);
    assert.doesNotMatch(documents.join("\n"), /data-feed-detail="decision:/);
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
    assert.equal(mine[0]?.owner_plugin_uuid, GOALS_PLUGIN_ID);
    // Another plugin may declare the same kind for the same bare id (S9-0b): the Inbox does not resolve it as a Goal's.
    const attention = new AttentionModule(data.store.db, { exists: () => true }, { eventSink: () => undefined });
    const other = attention.commands.create({ project_id: BOARD, owner_plugin_uuid: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb", subject_type: "goal_decision", subject_id: "root", reason: "goal_decision" }).entry;
    // The Inbox is the merged reader (RAC-808): Goals is an installed owner that declares the kind, the other plugin is no owner at all.
    const reader = attentionReader(data.store.db, data.directory, BOARD);
    assert.deepEqual(reader.page(undefined, (entry, owner) => reader.waiting(entry, owner)).items.map(entry => entry.entry_id), [mine[0]!.entry_id]);
    assert.throws(() => reader.getWaiting({ owner_plugin_uuid: other.owner_plugin_uuid, entry_id: other.entry_id }), { code: "attention.entry_not_found" });
    assert.equal(reader.getWaiting({ owner_plugin_uuid: GOALS_PLUGIN_ID, entry_id: mine[0]!.entry_id }).entry_id, mine[0]!.entry_id);
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("reconcile restores Attention for a historical pending Goal that has no row", () => {
  const data = fixture();
  try {
    propose(data.app, "child-history", "propose-history");
    assert.equal(goalDecisionEntries(data.store).length, 1);
    data.store.db.prepare("DELETE FROM attention_entries WHERE project_id = ? AND subject_type = 'goal_decision'").run(BOARD);
    assert.equal(goalDecisionEntries(data.store).length, 0);
    data.app.goalDecisionAttention.reconcile(BOARD);
    const restored = goalDecisionEntries(data.store);
    assert.equal(restored.length, 1);
    assert.equal(restored[0]?.status, "open");
    assert.equal(restored[0]?.subject_id, "root");
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("W2-18-ATTENTION-TX-01 independent Goal reconcile refuses a failing journal atomically and retries once", () => {
  const data = fixture();
  try {
    const proposal = propose(data.app, "child-atomic", "propose-atomic");
    data.store.db.prepare("DELETE FROM attention_entries WHERE project_id = ? AND subject_type = 'goal_decision'").run(BOARD);
    const snapshot = () => ({ entries: data.store.db.prepare("SELECT * FROM attention_entries ORDER BY entry_id").all(),
      attention: data.store.db.prepare("SELECT * FROM attention_events ORDER BY event_id").all(),
      journal: data.store.db.prepare("SELECT * FROM events ORDER BY seq").all() });
    const before = snapshot();
    data.store.db.exec("CREATE TRIGGER refuse_attention BEFORE INSERT ON events WHEN NEW.object_type = 'inbox_entry' BEGIN SELECT RAISE(ABORT, 'journal refused'); END;");
    assert.throws(() => data.app.goalDecisionAttention.reconcile(BOARD), /journal refused/);
    assert.deepEqual(snapshot(), before);
    assert.equal(data.app.goalTree.listGoalTreeProposals({ project_id: BOARD }).proposals.find(row => row.proposal_id === proposal.proposal_id)?.state, proposal.state);
    data.store.db.exec("DROP TRIGGER refuse_attention");
    data.app.goalDecisionAttention.reconcile(BOARD);
    data.app.goalDecisionAttention.reconcile(BOARD);
    assert.equal(goalDecisionEntries(data.store).length, 1);
    assert.equal(snapshot().attention.length - before.attention.length, 1);
    assert.equal(snapshot().journal.length - before.journal.length, 1);
  } finally { data.store.close(); rmSync(data.directory, { recursive: true, force: true }); }
});
