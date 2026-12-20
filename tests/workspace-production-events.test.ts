import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchSelfRefresh } from "./fixtures/home-runtime.js";
import { AgentReviewQueue, createPrologueNodeAdapter, reviewProposalVersion } from "@molis-ai/molis-work-service-agent-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard, pluginPagesFor, observeReviewSettlements, openProjectVersionStores, type ReviewSettlement } from "@molis-ai/molis-work-app-local-host";
import { ensureProjectPlugins, releaseProjectPlugins } from "../apps/local-host/dist/project-plugins.js";
import { projectPluginPlatform } from "../apps/local-host/dist/project-plugin-state.js";
import { pluginActions, projectDirectories, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import { projectDirectoryActions, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { gitAuthority, gitIntent } from "./fixtures/plugin-operation-intents.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const GIT = "920e5488-c8d1-41dc-a336-5bcfd3581a69", EVENT = `${GIT}.operation-updated`;
// Another installation on the same project platform: Schedule, whose readiness read asks the Host for the project's folders. (Coding, which
// played this part, keeps a library in each partition and runs on its own per-partition platform.)
const OTHER = "4bf2ba62-9fbf-4992-afb8-a439d8224336";

/**
 * The project's folders as the Host's own action answers them (`projects.directories.get@1`; Git asks it through `services.actions`
 * whenever the workspace changes, Schedule when its page reads its readiness); `answer` stands in for the project's output, by default none.
 */
function projectOutput(actions: ReturnType<typeof pluginActions>, answer: () => ProjectWorkspaceRef | null = () => null) {
  actions.registry.registerProvider({ provider: { provider_id: "project-settings-fixture", title: "项目设置", kind: "system" },
    definitions: [projectDirectoryActions.get], handlers: [{ ...projectDirectoryActions.get, handle: () => { const output = answer(); return projectDirectories(DEMO_PROJECT_ID, output ? [output] : []); } }] });
  return actions;
}
// G2b (PG-044): the Host sends a settled review to the installation that asked for it as `host.review.settled@1` (S-54); Git
// subscribes, publishes its own `operation-updated` and reads again (Files, its other reader, retired in batch 06).
test("committed SDK receipts notify real project consumers once; history, other projects, other installations and stopped plugins do not", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "workspace-notifications-")), file = join(root, "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  let queue = new AgentReviewQueue({ permissions: testPermissionService() });
  queue.observeSettlement(() => { throw new Error("broken unrelated projection"); });
  const makeAdapter = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.events.test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => { throw new Error("manual Effects must not request a model"); } });
  let adapter = await makeAdapter();
  const base = { homeDirectory: root, membersWithoutCatalog: "every shipped plugin" as const, store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actions: projectOutput(pluginActions(store, DEMO_PROJECT_ID)), actorId: "web-user" };
  const ports = { ...base, observeReviewSettlements: (listener: (settlement: ReviewSettlement) => void) => observeReviewSettlements(queue, DEMO_PROJECT_ID, listener),
    escapeHtml: String, translate: (value: string) => value };
  const revision = watchSelfRefresh(t, root, DEMO_PROJECT_ID);
  try {
    // Discovery may precede the web/Agent adapter. Late wiring must connect without restarting the plugin.
    const state = await ensureProjectPlugins(base);
    const platform = projectPluginPlatform(state, GIT)!, otherPlatform = projectPluginPlatform(state, OTHER)!;
    await ensureProjectPlugins(ports);await platform.wiring.drain();
    const log = () => platform.events.log(DEMO_PROJECT_ID).filter(event => event.event_type_id === EVENT);
    const drain = async () => { await platform.hostEvents.drain(); await platform.events.drain(); };
    let gitRevision = await revision(GIT);
    // The installation that asked, as the Host records it when the review is requested: Git's own unless a test says otherwise, holding
    // the staging kind it declares (batch 109-2: a plugin's reviewed operation goes through the platform's plugin-operation port).
    const asking = (plugin_id = GIT) => gitAuthority("git-index", (plugin_id === GIT ? platform : otherPlatform).supervisor.state(plugin_id)!.install_id!, () => true, plugin_id);
    const prepare = async (id: string, outcome: "succeeded" | "failed" | "unknown", board = DEMO_PROJECT_ID, authority = asking()) => adapter.pluginOperations!.prepare(
      gitIntent({ project_id: board, workspace_id: id, operation_id: id, proposal_fingerprint: reviewProposalVersion({ root, id, path: "note", before: "before", after: "after" }), directory: root }),
      { authority, check: async () => {}, execute: async () => {
        await writeFile(join(root, id), "executed once");
        if (outcome !== "succeeded") throw Object.assign(new Error(outcome), outcome === "unknown" ? { code: "EFFECT_RECONCILE_REQUIRED" } : {});
      } });
    for (const outcome of ["succeeded", "failed", "unknown"] as const) {
      const request = await prepare(`operation-${outcome}`, outcome), before = log().length;
      assert.equal(log().length, before, "preparation is not execution");
      await queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "tester" });
      await drain();
      assert.equal(await readFile(join(root, `operation-${outcome}`), "utf8"), "executed once");
      assert.equal(log().length, before + 1);
      assert.deepEqual(log().at(-1)!.payload, { workspace_id: `operation-${outcome}`, operation_id: `operation-${outcome}`, outcome });
      assert.notEqual(await revision(GIT), gitRevision);
      gitRevision = await revision(GIT);
      await queue.refresh(DEMO_PROJECT_ID);await platform.events.resume(DEMO_PROJECT_ID);await drain();
      const receipt = queue.receipt(request.review_id)!;
      // The receipt reads its recorded notices as words; the queue keeps them as facts (code and key), so a repeat names the same facts.
      if (receipt.effect_uncertain) queue.uncertain(request.review_id, { code: "actions.outcome_unknown", text_key: "workbench.assistant-card-view.status-unknown" });
      else queue.settle(request.review_id, { ok: receipt.effect_settled, ...(receipt.effect_error ? { error: { code: "actions.execution_failed", text_key: "workbench.prologue.error.operation-failed" } } : {}) });
      assert.deepEqual(queue.receipt(request.review_id), receipt, "a repeat of the recorded outcome changes nothing");
      assert.equal(log().length, before + 1, "ordinary reads and repeat receipts never manufacture another operation");
      assert.equal(await revision(GIT), gitRevision);
    }
    const rejected = await prepare("operation-rejected", "succeeded");
    await queue.respond({ review_id: rejected.review_id, version: rejected.reference.version, decision: "reject", actor_id: "tester" });
    const foreign = await prepare("operation-foreign", "succeeded", "other-board");
    await queue.respond({ review_id: foreign.review_id, version: foreign.reference.version, decision: "approve", actor_id: "tester" });
    // Another installation's review goes to that installation, never to Git, even though it settled in Git's project (S-54).
    const others = await prepare("operation-other", "succeeded", DEMO_PROJECT_ID, asking(OTHER));
    await queue.respond({ review_id: others.review_id, version: others.reference.version, decision: "approve", actor_id: "tester" });
    const forged = await prepare("operation-forged", "succeeded", DEMO_PROJECT_ID, { ...asking(), install_id: "another-install" });
    await queue.respond({ review_id: forged.review_id, version: forged.reference.version, decision: "approve", actor_id: "tester" });
    await drain();
    assert.equal(await readFile(join(root, "operation-other"), "utf8"), "executed once");
    assert.equal(log().length, 3, "a rejected review, another project's, another plugin's and another installation's settlements reach no Git publication");
    const install = platform.supervisor.state(GIT)!.install_id!;
    platform.supervisor.revoke(GIT);await platform.runtime.stop(install);
    const stopped = await prepare("operation-stopped", "succeeded", DEMO_PROJECT_ID, gitAuthority("git-index", install));
    await queue.respond({ review_id: stopped.review_id, version: stopped.reference.version, decision: "approve", actor_id: "tester" });
    await drain();
    assert.equal(log().length, 3, "a stopped activation has no publication authority");
    const oldOwner = pluginPagesFor(root).refreshOwner(GIT, DEMO_PROJECT_ID)?.owner;
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);await adapter.close();
    queue = new AgentReviewQueue({ permissions: testPermissionService() });adapter = await makeAdapter();
    const restored = projectPluginPlatform(await ensureProjectPlugins(ports), GIT)!;
    await queue.refresh(DEMO_PROJECT_ID);await restored.hostEvents.drain();await restored.events.drain();
    assert.equal(restored.events.log(DEMO_PROJECT_ID).filter(event => event.event_type_id === EVENT).length, 3, "SDK recovery restores receipts without producing new notifications");
    const currentOwner = pluginPagesFor(root).refreshOwner(GIT, DEMO_PROJECT_ID)?.owner;
    assert.ok(currentOwner?.current() && currentOwner !== oldOwner, "a reopened installation has fresh page authority");
  } finally {
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);await adapter.close();store.close();await rm(root, { recursive: true, force: true });
  }
});

test("a settled operation reaches Git even when another installation's action settled it: the Host delivers it outside every action", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-notifications-scope-")), file = join(root, "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const listeners = new Set<(settlement: ReviewSettlement) => void>();
  const settle = (event: ReviewSettlement) => { for (const hear of listeners) hear(event); };
  let armed = false, gitInstall = "";
  const failures: unknown[] = [], update = { workspace_id: "inside", operation_id: "inside-other", outcome: "succeeded" } as const;
  // The agent Host's actions and the project's folders, answered by one table (Schedule's readiness reads the project's folders); the
  // folder read is the Host work another installation's action sets off.
  const agentHost = { async invoke(definition: { capability_id: string }): Promise<unknown> {
    if (definition.capability_id === projectDirectoryActions.get.capability_id) {
      // Host work another installation's action set off settles a Git operation while that action is still running.
      if (armed) {
        armed = false;
        try { settle({ recipient: { plugin_id: GIT, install_id: gitInstall }, payload: { review_id: "review-inside", kind: "git-operation", ...update }, changed: { workspace_id: update.workspace_id, cause: "plugin-operation" } }); } catch (error) { failures.push(error); }
      }
      return [{ workspace_id: "one", display_name: "One", canonical_path: "/one", realpath_verified: true, access: "read_write", default: true }];
    }
    return [];
  } };
  const ports = { ...withFakeAgentHost({ homeDirectory: root, membersWithoutCatalog: "every shipped plugin" as const, store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actions: pluginActions(store, DEMO_PROJECT_ID), actorId: "web-user", agentHost }),
    observeReviewSettlements: (listener: (settlement: ReviewSettlement) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
  try {
    const state = await ensureProjectPlugins(ports);
    const platform = projectPluginPlatform(state, GIT)!, otherPlatform = projectPluginPlatform(state, OTHER)!;
    await platform.wiring.drain();
    gitInstall = platform.supervisor.state(GIT)!.install_id!;
    armed = true;
    // The Host hands the router what the installation holds now (`plugin-route-operations.ts`); Schedule's readiness route asks for `schedule:read`.
    const otherInstall = otherPlatform.supervisor.state(OTHER)!.install_id!;
    const read = await otherPlatform.router().dispatch({ method: "GET", pathname: `/api/plugins/${OTHER}/readiness`, actor_id: "web-user", query: {},
      holds: permission => otherPlatform.runtime.holds(otherInstall, permission) });
    assert.equal(read?.status, 200, JSON.stringify(read?.body));
    assert.equal(armed, false, "the other installation's action asked the Host for its workspace");
    await platform.hostEvents.drain(); await platform.events.drain();
    assert.deepEqual(failures, [], "Git's publication answers to Git's installation, not to the other installation's action it landed in");
    assert.deepEqual(platform.events.log(DEMO_PROJECT_ID).filter(event => event.event_type_id === EVENT).map(event => event.payload), [update]);
  } finally {
    await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); await rm(root, { recursive: true, force: true });
  }
});

// BL-379 (PG-044): a settlement goes as `host.review.settled@1` only to the installation that asked (S-54), so another installation's
// reviewed operation never reaches Git as its own. The Host also broadcasts `host.workspace.changed@1` for every one whose kind declared it
// writes the workspace (batch 109-2, `writes_workspace`), whoever asked and whatever the outcome; a derived folder (a separate worktree) never.
test("BL-379 a settled workspace operation another installation asked for makes Git's pages read again, whatever the outcome", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "workspace-changed-")), file = join(root, "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const listeners = new Set<(settlement: ReviewSettlement) => void>();
  const settle = (event: ReviewSettlement) => { for (const hear of listeners) hear(event); };
  const ports = { homeDirectory: root, membersWithoutCatalog: "every shipped plugin" as const, store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actions: projectOutput(pluginActions(store, DEMO_PROJECT_ID)), actorId: "web-user",
    observeReviewSettlements: (listener: (settlement: ReviewSettlement) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
  try {
    const state = await ensureProjectPlugins(ports);
    const platform = projectPluginPlatform(state, GIT)!, otherPlatform = projectPluginPlatform(state, OTHER)!;
    await platform.wiring.drain();
    assert.ok(listeners.size, "the Host forwards this project's settlements");
    const other = otherPlatform.supervisor.state(OTHER)?.install_id;
    assert.ok(other, "another installation runs on the project platform");
    const count = watchSelfRefresh(t, root, DEMO_PROJECT_ID);
    const changed = { workspace_id: "one", cause: "plugin-operation" } as const;
    const cases: { kind: string; outcome: "succeeded" | "failed" | "unknown"; recipient: ReviewSettlement["recipient"] }[] = [
      { kind: "git-integration", outcome: "succeeded", recipient: { plugin_id: OTHER, install_id: other } },
      // The activation that asked has stopped: the operation ran all the same.
      { kind: "git-index", outcome: "failed", recipient: null },
      { kind: "git-operation", outcome: "unknown", recipient: null },
    ];
    for (const [index, { kind, outcome, recipient }] of cases.entries()) {
      const before = await count(GIT);
      settle!({ recipient, payload: { review_id: `review-${index}`, kind, operation_id: `operation-${index}`, workspace_id: "one", outcome }, changed });
      await platform.hostEvents.drain(); await platform.events.drain();
      const after = await count(GIT);
      assert.notEqual(after, before, `${kind} ${outcome}: Git's pages read again`);
    }
    // An Agent's own write has nobody to answer and still changed the workspace (BL-366).
    { const before = await count(GIT);
      settle!({ recipient: null, changed: { workspace_id: "one", cause: "agent-change" } });
      await platform.hostEvents.drain(); await platform.events.drain();
      assert.notEqual(await count(GIT), before, "an Agent's write: Git's pages read again"); }
    // A kind that declared it does not write the workspace (a separate worktree) is broadcast to nobody, and no one else's reaches Git.
    { const before = await count(GIT);
      settle!({ recipient: null, payload: { review_id: "review-worktree", kind: "git-worktree", operation_id: "operation-worktree", workspace_id: "one", outcome: "succeeded" }, changed: null });
      await platform.hostEvents.drain(); await platform.events.drain();
      assert.equal(await count(GIT), before, "a derived folder is never broadcast (S-54)"); }
    assert.deepEqual(platform.events.log(DEMO_PROJECT_ID).filter(event => event.event_type_id === EVENT), [],
      "Git publishes `operation-updated` only for operations it asked for");
  } finally {
    await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); await rm(root, { recursive: true, force: true });
  }
});
