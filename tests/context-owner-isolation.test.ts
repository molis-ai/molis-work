import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { FeedModule } from "@molis-ai/molis-work-plugin-feed/store";
import { fromProjectConnection } from "./fixtures/feed-sql.js";
import { feedLedgerPort } from "./fixtures/feed-ledger.js";
import { feedDatabaseOf, ownedFeedPartitionAttention } from "./fixtures/feed-assembly.js";
import { installProducers } from "./fixtures/installed-producers.js";
import { openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";

test("losing the Ledger does not delete Goal, Artifact or Feed content or recreate links from old columns", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-owner-isolation-"));
  const databasePath = join(directory, "fixture.db");
  let store = new LocalProjectDatabase(databasePath);
  const compose = () => {
    const coordinator = new GoalProjectApplication(store), library = openProjectVersionStores(store);
    installProducers(store.db, { plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4", artifact_types: ["d91a8c21-a846-4afb-8463-25cf375569c2"] });
    const ledger = createContextLedger(store.db, { authorize: () => true });
    const feedDb = feedDatabaseOf(store.db);
    const attention = ownedFeedPartitionAttention(feedDb);
    const feed = new FeedModule(fromProjectConnection(feedDb), attention, { ledger: feedLedgerPort(ledger) });
    return { coordinator, library, ledger, feed, attention };
  };
  try {
    const first = compose();
    first.coordinator.initializeBoard({ project_id: "project", actor_id: "user", idempotency_key: "board" });
    first.coordinator.goals.commands.createGoal("project", { goal_id: "goal", title: "Original goal", outcome: "Report",
      why: "User requirement", business_logic: "Preserve content", acceptance_criteria: [] }, { actor_id: "user", idempotency_key: "goal" });
    const goal = first.coordinator.goalQueries.readGoalContract("project", "goal").goal;
    // The project database is outside a Home's layout, so its own directory keeps the 成果库's body (batch 111-3b).
    const artifact = (await keepLibraryVersion(directory, first.library.artifacts, { ...pinnedArtifact("Original report"), project_id: "project", artifact_id: "report", version: 1,
      actor_id: "user", artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1,
      producer: { plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4" },
      payload: { text: "Original report", custom: [1, 2] }, metadata: {} })).artifact;
    const item = first.feed.commands.ingest({ project_id: "project", source_id: "source", source_kind: "github",
      source_label: "GitHub", external_id: "issue", title: "Original issue", summary: "Original summary",
      occurred_at: "2026-09-05T00:00:00Z", attention: { reason: "source_rule", detail: {} } }).item;
    const linked = first.feed.commands.linkGoal("project", item.item_id, "goal", "promoted");
    const scope = { kind: "personal" as const, id: "project" };
    first.ledger.commands.put({ actor_id: "user", scope }, { key: "output", type: "goal.output", cause: "confirmed",
      source: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "goal", version: null, scope },
      target: { module: "artifacts", id: artifact.version_uuid, version: null, scope } });
    const attention = first.attention.query.list("project");
    const events = first.feed.events.list("project");
    // Only the new isolated fixture loses its relationship records, never user data.
    store.db.exec("DELETE FROM context_edges");
    store.close();
    store = new LocalProjectDatabase(databasePath);
    const reopened = compose();
    assert.deepEqual(reopened.coordinator.goalQueries.readGoalContract("project", "goal").goal, goal);
    assert.deepEqual(reopened.library.artifacts.query.getArtifactVersion("project", { version_uuid: artifact.version_uuid }), artifact);
    assert.deepEqual(reopened.feed.query.get("project", item.item_id), { ...linked, linked_goal_id: null });
    assert.deepEqual(reopened.attention.query.list("project"), attention);
    assert.deepEqual(reopened.feed.events.list("project"), events);
    assert.deepEqual(reopened.ledger.query.list({ actor_id: "user", scope }), []);
  } finally { store.close(); await rm(directory, { recursive: true, force: true }); }
});

