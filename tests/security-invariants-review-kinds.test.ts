import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { writeFile, readFile, access } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { isPluginRaised, platformRefusal, pluginRaised, PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { postChunkedJson } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { gitActions, type PreparedWriterDirectory, type WriterIntegrationView } from "@molis-ai/molis-work-plugin-git";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReviewReceipt, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { gitManifest } from "@molis-ai/molis-work-plugin-git";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { reviewProposalVersion } from "@molis-ai/molis-work-service-agent-host";
import { pageText } from "./fixtures/page-text.js";
import { renderAgentReviewSurface } from "@molis-ai/molis-work-app-workbench";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { declaredReviews, reviewPlugins, type ProvidedActions } from "./fixtures/review-plugins.js";
import { callAs, callerPlugin, issuedCaller, registerProbe, startPlugin } from "./fixtures/plugin-callers.js";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";

import { simulatedPrincipal, UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { readReviewNotice, type ReviewNotice } from "@molis-ai/molis-work-contracts/services/agent-host";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
// S-50 (PG-009, specs/coding-migration C5; batch 109-2, specs/unified-partition-plugins/git-plugin-contract-design.md §2(b)): a
// person-reviewed operation is started only by the installation that declared its kind in its own Manifest (`reviews.kinds`) and holds
// `review:<kind>`, and is approved and run only while that same activation still holds it. The Git plugin declares and holds the four
// Git kinds and starts those reviews itself (`services.reviews`); a caller such as Coding calls Git's actions (`git.writers.*` are offered
// to plugins only) and needs what those actions declare, never a review kind. The kind checks are the platform's, the same for every
// plugin, so the generic proofs ask through a plugin's own `services.reviews`; the Git proofs ask through Git's actions.

const GIT = "920e5488-c8d1-41dc-a336-5bcfd3581a69";
const refused = { code: "agent.review_not_permitted" }, WITHDRAWN = { code: "agent.review_already_decided" };
// Host `assertActive` refusals are vouched (`platformRefusal`), so stopping the plugin preserves `common.error.plugin-unavailable` across its door.
const STOPPED_WHILE_ASKED = { code: "actions.forbidden", text_key: "common.error.plugin-unavailable", message: /Plugin instance stopped/u };
const CALLER_STOPPED = { code: "actions.forbidden", text_key: "common.error.plugin-unavailable", message: /Plugin instance stopped/u };
const READ = "workspace:read", VCS = "vcs:run";
const pluginId = (name: string) => testPluginUuid(`com.example.${name}`);
/** PW-4: the person denies a plugin one action in the project's space, through the Host's permission service (batch 113 P 0a). */
const denyAction = (host: MolisWorkLocalHost, projectId: string, plugin_uuid: string, capability_id: string) => host.permissions!.service.recordGrant(
  { principal: { kind: "human", entry: "workbench" }, project_id: projectId },
  { scope: { kind: "partition", partitionId: projectId }, subjectKey: `plugin:${plugin_uuid}`, capability: capability.action(capability_id), origin: "explicit_grant", effect: "deny" });

/** A Manifest declaring each kind its `review:` permissions name, unless `declare` is false. */
function kindManifest(name: string, permissions: PluginManifest["permissions"], declare = true): PluginManifest {
  return { plugin_uuid: pluginId(name), name,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions, capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...(declare ? declaredReviews(name, permissions) : {}) };
}

/** A Host with the Agent service and Git on in a project whose output is one clean repository, and plugins started the way the Host starts them. */
async function openHost(t: TestContext, { served = false }: { /** Serve the plugins from the Home, as the product does. */ served?: boolean } = {}) {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("this test sends nothing"); });
  let reads = 0, revokeAt = 0, revoke = async () => {};
  const f = await gitHomeHost(t, { readWorkspaces: async read => { if (++reads === revokeAt) await revoke(); return read(); } });
  const { host, reference, projectId, workspaceId, agent: composition } = f;
  const plugins = reviewPlugins(host, reference, join(f.root, "plugins.sqlite"), { reviewPorts: () => composition.pluginReviews, ...(served ? { home: f.home } : {}) });
  return {
    runtime: plugins.runtime, projectId, workspaceId,
    reviews: composition.agentHost.reviews, permissions: host.permissions!.service,
    operations: () => composition.pluginReviews.operations(),
    start(name: string, permissions: PluginManifest["permissions"], grants: string[], provided?: ProvidedActions) {
      return plugins.start(pluginId(name), permissions, grants, provided);
    },
    /** The person calling a plugin's own command in the project, as the workbench does. */
    asPerson: <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input, permissions: readonly string[]): Promise<Output> => host.actionClient(reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID,
      project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...permissions] }, definition, input) as Promise<Output>,
    /** What `name`'s current session calls actions with, as its SDK does. */
    asPlugin: (name: string) => plugins.actions(pluginId(name)),
    /** A plugin-audience call into the project that no plugin made: it carries no caller the Host issued. */
    noPlugin: { invoke: <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input) => host.actionClient(reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID,
      project_id: projectId, audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, permissions: [READ, "review:git-integration"] }, definition, input) },
    /** A project session owned by `owner`. The model is never asked. */
    async session(owner: { project_id: string; plugin_id: string; install_id: string; actor_id: string }) {
      await composition.ready;
      return composition.agentHost.adapter("prologue").createSession({ ...owner, title: "owned session" });
    },
    /** PW-4: the person denies `name` one action in the project. */
    deny: (name: string, capability_id: string) => denyAction(host, projectId, pluginId(name), capability_id),
    /** `name` asks Git for a writer's worktree through Git's plugin-only action, as Coding does. */
    prepare(name: string, operation_id: string) {
      return plugins.actions(pluginId(name)).invoke(gitActions.writersPrepare, { workspace_id: workspaceId, operation_id });
    },
    /** Runs `action` inside the `after`-th read of the project's folders from now. */
    duringRead(after: number, action: () => Promise<unknown>) {
      revokeAt = reads + after;
      revoke = async () => { await action(); };
    },
    worktrees: f.worktrees,
    async close() {
      await plugins.close();
    },
  };
}

/** What a writer's caller declares and is granted: Git's writer actions declare only the folder read. */
const reader: PluginManifest["permissions"] = [{ permission: READ, reason: "Reads the project's folders through Git" }, { permission: VCS, reason: "Drives Git's reads, which run git" }];

test("S-50 PG-009 a review: permission without its declared kind, a declared kind without its permission, or a malformed kind is refused when the Manifest is read and when it is installed", () => {
  // W5-01-CODING-40, batch 109-2: a kind exists only as the plugin's own declaration (`reviews.kinds`) together with its permission.
  const undeclared = kindManifest("undeclared-kind", [{ permission: "review:git-reset", reason: "A kind nobody declared" }], false);
  assert.throws(() => parsePluginManifest(undeclared), { code: "plugin.manifest_invalid" });
  assert.throws(() => parsePluginManifest(kindManifest("bare", [{ permission: "review:", reason: "No kind" }])), { code: "plugin.manifest_invalid" });
  const withoutPermission = { ...kindManifest("no-permission", []), reviews: { kinds: [{ kind: "git-reset", document: "operation" as const, title_text: { key: "x.title" }, writes_workspace: true }] } };
  assert.throws(() => parsePluginManifest(withoutPermission), { code: "plugin.manifest_invalid" });
  const malformed = kindManifest("malformed", [{ permission: "review:Git_Reset", reason: "Not a kind name" }]);
  assert.throws(() => parsePluginManifest(malformed), { code: "plugin.manifest_invalid" });
  assert.throws(() => new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }).install({ definition: { manifest: undeclared, async start() { return {}; } }, deployment: "local", grants: ["review:git-reset"] }),
    { code: "plugin.manifest_invalid" });
  // Any plugin's own declared kind is read the same way: the platform keeps no list (plugin equal standing).
  for (const kind of ["git-index", "git-operation", "git-worktree", "git-integration", "notes-publish"]) {
    parsePluginManifest(kindManifest(kind, [{ permission: `review:${kind}`, reason: "A declared review" }]));
  }
});

test("S-50 PG-009 Git declares exactly review:git-index, review:git-operation, review:git-commit-push, review:git-worktree and review:git-integration, Coding none, all required", () => {
  // W5-01-CODING-47: the built-in plugins are declared like any other; the Host no longer knows them by name. Batch 109-2: a review is
  // asked for by the plugin that writes (services.reviews), so Git declares every kind, including the worktree and integration
  // reviews Coding asks Git for through Git's actions; Coding declares none. Install means grant, so declaring a kind is holding it.
  const reviews = (manifest: PluginManifest) => manifest.permissions.filter(declared => declared.permission.startsWith("review:"));
  const git = reviews(gitManifest), coding = reviews(codingManifest);
  assert.deepEqual(git.map(declared => declared.permission).sort(), ["review:git-commit-push", "review:git-index", "review:git-integration", "review:git-operation", "review:git-worktree", "review:git-worktree-remove"]);
  assert.deepEqual(coding.map(declared => declared.permission).sort(), []);
  assert.ok([...git, ...coding].every(declared => declared.reason.trim() !== "" && !Object.hasOwn(declared, "required")), "each with a reason, none marked required");
  // Each declares exactly the kinds its permissions name (batch 109-2), with a title from its own language files.
  assert.deepEqual(gitManifest.reviews?.kinds.map(declared => declared.kind).sort(), reviews(gitManifest).map(declared => declared.permission.slice("review:".length)).sort());
  assert.ok(gitManifest.reviews!.kinds.every(declared => declared.title_text.key.startsWith("git.")));
  assert.equal(codingManifest.reviews, undefined, "Coding asks for no review of its own");
  parsePluginManifest(gitManifest);
  parsePluginManifest(codingManifest);
});

test("S-50 PG-009 W5-01-CODING-46 the integration entry refuses a session another installation or another plugin owns, and a call no plugin made", { timeout: 60_000 }, async t => {
  // Git's integration actions (read and prepare) read a finished run of the calling plugin's session (`{ source_run }`): the platform answers
  // whose session it is from the call, before it reads any run, so no repository is needed. It is the plugin and the
  // installation the Host recorded as the session's owner that may integrate it, never a plugin's name, and never Git's own installation.
  const host = await openHost(t);
  try {
    const install_id = await host.start("integrator", reader, [READ, VCS]);
    await host.start("neighbour", reader, [READ, VCS]);
    const owner = { project_id: host.projectId, plugin_id: pluginId("integrator"), actor_id: "user" };
    const mine = await host.session({ ...owner, install_id });
    const another = await host.session({ ...owner, install_id: "another-installation-of-integrator" });
    // Each call is started only when it is awaited, so a refusal is never left waiting for its handler.
    const asks = (caller: Pick<typeof host.noPlugin, "invoke">, session_id: string) => {
      const source = { session_id, run_id: "no-such-run" };
      return [() => caller.invoke(gitActions.integrationRead, source), () => caller.invoke(gitActions.integrationPrepare, { ...source, files: [{ path: ["note.txt"], revision: "fixture" }], operation_id: randomUUID() })];
    };
    // Git's words for each refusal, kept as the sentence's key (`details.text`), the same in every language.
    const notYours = { code: "git.writer.session_foreign", details: { text: "git.error.writer.foreign-installation" } };
    // The control: the installation that owns the session gets past the owner check, so it is the next check (the run) that stops it.
    for (const ask of asks(host.asPlugin("integrator"), mine.session_id)) await assert.rejects(ask(), { code: "git.writer.source_missing", details: { text: "git.error.writer.run-missing" } });
    // (a) Another installation of the same plugin: the session records the installation that opened it.
    for (const ask of asks(host.asPlugin("integrator"), another.session_id)) await assert.rejects(ask(), notYours);
    // (b) Another plugin that holds what the actions declare too: holding the read is not owning the session.
    for (const ask of asks(host.asPlugin("neighbour"), mine.session_id)) await assert.rejects(ask(), notYours);
    // (c) A call into the project that no plugin made has no caller to compare with.
    for (const ask of asks(host.noPlugin, mine.session_id)) await assert.rejects(ask(), { code: "host.plugin_caller_invalid" });
    assert.deepEqual(host.reviews.list(host.projectId), [], "none of those refusals left a review");
  } finally {
    await host.close();
  }
});

test("S-50 PG-009 PW-6 PW-4 a writer's worktree review is Git's: a caller the permission service lets through reaches git.writers.prepare whatever review kind it holds, one that was not given the folder read does not, the review names Git's installation, nothing is made before a person approves, and a caller the person denied is refused", { timeout: 60_000 }, async t => {
  const host = await openHost(t);
  try {
    // W5-01-CODING-41/42 since batch 109-2, batch 113 P 0a: whether a plugin may call Git's action is the Host's permission service's,
    // never a review kind nor the permission strings the action lists. PW-4: the person denied this caller the action, so Git never runs.
    await host.start("denied", reader, [READ, VCS]);
    await host.deny("denied", gitActions.writersPrepare.capability_id);
    await assert.rejects(host.prepare("denied", "operation-denied"), { code: "actions.plugin_permission" });
    assert.deepEqual(host.reviews.list(host.projectId), [], "the refused call left no review");
    // Decision 127: the project's folders are the person's, so a caller that does not declare the folder read, or was not given it, is
    // refused before Git runs. Each holds vcs:run, which every caller of Git's actions holds itself since batch 113 #2627.
    const runs = { permission: VCS, reason: "Drives Git's reads, which run git" };
    await host.start("undeclared", [runs], [VCS]);
    await host.start("ungranted", reader, [VCS]);
    for (const name of ["undeclared", "ungranted"]) await assert.rejects(host.prepare(name, `operation-${name}`), { code: "actions.plugin_permission" }, name);
    assert.deepEqual(host.reviews.list(host.projectId), [], "no refused call left a review");
    // PW-6: one that claims Git's review kind reaches the action like any other; Git asks for the review as itself, and the person rejects it.
    await host.start("claims-kind", [...reader, { permission: "review:git-worktree", reason: "A kind the caller does not start" }], ["review:git-worktree", READ, VCS]);
    const asked = await host.prepare("claims-kind", "operation-claims-kind"), waiting = host.reviews.get(asked.review_id)!;
    assert.equal(waiting.plugin_id, GIT, "the review is Git's");
    assert.equal(host.worktrees(), 1, "nothing is created before a person approves");
    assert.equal((await host.reviews.respond({ review_id: asked.review_id, version: waiting.reference.version, decision: "reject", actor_id: "web-user" })).status, "rejected");
    assert.equal(host.worktrees(), 1, "nothing was made for a rejected review");
    // The same call from a caller holding the read: Git asks for the review as itself, and nothing is created before a person approves.
    const caller = await host.start("caller", reader, [READ, VCS]);
    const prepared = await host.prepare("caller", "operation-held");
    const review = host.reviews.get(prepared.review_id)!;
    assert.equal(review.plugin_id, GIT, "the review names the installation that holds the kind: Git's");
    assert.notEqual(review.reference.owner.install_id, caller, "never the caller's installation");
    assert.equal(host.worktrees(), 1, "nothing is created before a person approves");
    assert.throws(() => host.reviews.consumeApproval(prepared.review_id), { code: "agent.review_not_approved" }, "a waiting review is not an approval");
    // Approved: Git's check and execution run with the executor bound to that execution, and the worktree is made.
    const receipt = await host.reviews.respond({ review_id: prepared.review_id, version: review.reference.version, decision: "approve", actor_id: "web-user" });
    assert.equal(receipt.status, "approved");
    assert.equal(receipt.effect_error, null);
    assert.equal(host.worktrees(), 2);
    // The worktree is Git's own, named by its id: it is not linked to the project as a folder (plan A, coordinator 2026-11-08).
    assert.equal("workspace_id" in prepared.directory, false);
    assert.match(prepared.directory.worktree_id, /^writer-[0-9a-f]{24}$/u);
  } finally {
    await host.close();
  }
});

test("S-50 PG-009 a review whose installation stopped while it was asked, or stopped, restarted or lost its kind while it waited, is never created or approved, only rejected, and nothing runs without a person's approval", { timeout: 60_000 }, async t => {
  // The platform's checks are the same for every plugin's kinds, Git's included: asked through the plugin's own services.reviews.
  const host = await openHost(t);
  try {
    const executed: string[] = [];
    const own = askerActions("holder", executed, host.workspaceId);
    const holder = await host.start("holder", asker("holder", "holder-op"), ["holder:ask", "review:holder-op"], own);
    const ask = (operation_id: string) => host.asPerson(own.ask, { kind: "holder-op", operation_id }, ["holder:ask"]);
    const respond = (review_id: string, decision: "approve" | "reject") =>
      host.reviews.respond({ review_id, version: host.reviews.get(review_id)!.reference.version, decision, actor_id: "web-user" });
    // W5-01-CODING-43: held when it asked, stopped while the platform prepared the review. The service reads the project's folders once
    // when the review is asked; the second read is the check right before the review is published, after the kind was found held.
    host.duringRead(2, () => host.runtime.stop(holder, { preserve_enabled: true }));
    await assert.rejects(ask("operation-stopped-while-asked"), STOPPED_WHILE_ASKED);
    assert.deepEqual(host.reviews.list(host.projectId), [], "no review is published for an installation that stopped holding its kind");
    await host.runtime.start(holder);
    const first = await ask("operation-stopped");
    // W5-01-CODING-45: a review waiting for a person is not an approval, and the operation has not run.
    assert.throws(() => host.reviews.consumeApproval(first.review_id), { code: "agent.review_not_approved" });
    // W5-01-CODING-44: the installation stops; what it asked for can no longer be approved, not even once it runs again, since the new
    // activation is not the one that asked. Batch 113 P1 (coordinator ruling, C-09): the stop withdraws the waiting review at once, so
    // neither decision stays open and the folder it held is free for a new request.
    await host.runtime.stop(holder, { preserve_enabled: true });
    assert.equal(host.reviews.receipt(first.review_id)?.status, "cancelled");
    await assert.rejects(respond(first.review_id, "approve"), WITHDRAWN);
    await host.runtime.start(holder);
    await assert.rejects(respond(first.review_id, "approve"), WITHDRAWN);
    await assert.rejects(respond(first.review_id, "reject"), WITHDRAWN);
    // The grant taken back: the person stops the plugin, switches review:holder-op off in the permission service and starts it again.
    const second = await ask("operation-withdrawn");
    await host.runtime.stop(holder, { preserve_enabled: true });
    await setServiceSwitch(host.permissions, pluginId("holder"), host.projectId, "review:holder-op", false);
    await host.runtime.start(holder);
    await assert.rejects(respond(second.review_id, "approve"), WITHDRAWN);
    await assert.rejects(ask("operation-after-withdrawal"), refused);
    assert.equal(host.reviews.receipt(second.review_id)?.status, "cancelled");
    assert.deepEqual(executed, [], "nothing ran");
  } finally {
    await host.close();
  }
});

/** What Git's staging, operation and result actions declare (`git.prepare-index@1` the most): its callers hold them, never a review kind. */
// What Git's actions name besides the folder read; vcs:run since batch 113 #2627, which every caller of them now holds itself (a "lacking" caller
// below lacks the others, not vcs:run, so it still reaches the step its case is about).
const GIT_ACTION_GRANTS = ["artifact:read", "artifact:write", "storage:private", VCS];
const INDEX = "review:git-index", OPERATION = "review:git-operation", WORKTREE = "review:git-worktree", INTEGRATION = "review:git-integration";
const gitReviewActions = [gitActions.prepareIndex, gitActions.prepareOperation, gitActions.prepareRemoteOperation, gitActions.operations, gitActions.results];
const writerActions = [gitActions.writersList, gitActions.writersPrepare, gitActions.integrationRead, gitActions.integrationPrepare];

/**
 * Git's actions as a caller such as Coding reaches them (batch 109-2): a Host with Git on in a project whose output is one repository (with
 * a changed file unless `clean`, since a writer's worktree forks only a clean one), and plugins started on the Host's action gateway, each
 * calling through its SDK with the caller the Host issued it. Each calls Git's review-starting actions, the writers' actions and the
 * repository read, declares what they need as optional, and is granted what the test says.
 */
async function openGitHost(t: TestContext, clean = false) {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("this test sends nothing"); });
  let reads = 0, hookAt = 0, hook = async () => {};
  const f = await gitHomeHost(t, { readWorkspaces: async read => { if (++reads === hookAt) await hook(); return read(); } });
  const { host, reference, git, projectId, workspaceId } = f;
  if (!clean) await writeFile(join(f.repo, "README.md"), "changed\n");
  const store = new LocalProjectDatabase(join(f.root, "plugins.sqlite"));
  const probe = registerProbe(host.actionRegistry(reference), "project");
  t.after(() => store.close());
  return {
    host, reference, probe, git, projectId, workspaceId, root: f.root, reviewRuntime: () => f.agent.pluginReviews.runtime(), reviews: f.agent.agentHost.reviews, worktrees: f.worktrees, repo: f.repo,
    stage: (revision: string, operation_id: string) => ({ workspace_id: workspaceId, files: [{ path: ["README.md"], revision }], action: "stage" as const, operation_id }),
    branch: (revision: string, operation_id: string) => ({ workspace_id: workspaceId, operation_id, revision, operation: { action: "branch-create" as const, name: "fixture-branch", checkout: false } }),
    worktree: (operation_id: string) => ({ workspace_id: workspaceId, operation_id }),
    async start(name: string, grants: readonly string[]) {
      const plugin = callerPlugin(name, { "artifact:read": false, "artifact:write": false, "storage:private": false, [READ]: false, [VCS]: false });
      const started = await startPlugin(host, reference, store, plugin, { grants, dependencies: host.client(reference) });
      return { ...started, plugin, actions: plugin.actions(projectId), services: plugin.context(projectId).services! };
    },
    /** What a staging review is prepared against, and what a Git operation is: the changed file's diff, the repository's summary. */
    async revisions(actions: ReturnType<ReturnType<typeof callerPlugin>["actions"]>) {
      const diff = await actions.invoke(gitActions.inspect, { workspace_id: workspaceId, kind: "diff", path: ["README.md"], side: "worktree" });
      const summary = await actions.invoke(gitActions.inspect, { workspace_id: workspaceId, kind: "summary" });
      assert.ok(diff.outcome === "diff" && summary.outcome === "summary", "the fixture repository reads");
      return { index: diff.revision, operation: summary.revision };
    },
    /** Runs `action` inside the `after`-th read of the project's folders from now. */
    duringRead(after: number, action: () => Promise<unknown>) { hookAt = reads + after; hook = async () => { await action(); }; },
    /** PW-4: the person denies `plugin` each of `actions` in the project. */
    async deny(plugin: { readonly id: string }, ...actions: readonly { readonly capability_id: string }[]) {
      for (const action of actions) await denyAction(host, projectId, plugin.id, action.capability_id);
    },
    /** The person rejects a waiting review, so the folder's next Git review may be asked for. */
    async reject(review_id: string) {
      const reviews = f.agent.agentHost.reviews;
      assert.equal((await reviews.respond({ review_id, version: reviews.get(review_id)!.reference.version, decision: "reject", actor_id: "web-user" })).status, "rejected");
    },
  };
}

test("S-50 S-15 PG035-GIT-01 PW-6 PW-4 a staging or Git operation review is started by Git for a caller the permission service lets through, whatever it holds: one the person denied is refused before Git runs, whatever it claims", { timeout: 60_000 }, async t => {
  const h = await openGitHost(t);
  const holder = await h.start("holder", [...GIT_ACTION_GRANTS, READ]), lacking = await h.start("lacking", [READ, VCS]), denied = await h.start("denied", [...GIT_ACTION_GRANTS, READ]);
  const revision = await h.revisions(holder.actions);
  // PW-4 (batch 113 P 0a): the person denied this caller both review-starting actions; its own client is refused before Git is asked.
  await h.deny(denied.plugin, gitActions.prepareIndex, gitActions.prepareOperation);
  await assert.rejects(denied.actions.invoke(gitActions.prepareIndex, h.stage(revision.index, "index-denied")), { code: "actions.plugin_permission" });
  await assert.rejects(denied.actions.invoke(gitActions.prepareOperation, h.branch(revision.operation, "operation-denied")), { code: "actions.plugin_permission" });
  // Its issued caller presented at the gateway, claiming nothing, Git's review kinds, or what the actions list: no claim outweighs the deny.
  const issued = await issuedCaller(h.probe, denied.plugin, h.projectId);
  const gateway = h.host.actionClient(h.reference);
  for (const claimed of [[], [INDEX, OPERATION], GIT_ACTION_GRANTS]) {
    await assert.rejects(gateway.invoke(callAs(issued, claimed), gitActions.prepareIndex, h.stage(revision.index, "index-claimed")), { code: "actions.plugin_permission" });
    await assert.rejects(gateway.invoke(callAs(issued, claimed), gitActions.prepareOperation, h.branch(revision.operation, "operation-claimed")), { code: "actions.plugin_permission" });
  }
  assert.deepEqual(h.reviews.list(h.projectId), [], "no refused call left a review");
  // PW-6: the permission strings Git's actions list no longer decide a plugin's call. A caller holding only the folder read reaches both by
  // the scope default, and Git starts each review as itself; a folder has one Git review waiting at a time, so the person rejects each.
  const lackingStaged = await lacking.actions.invoke(gitActions.prepareIndex, h.stage(revision.index, "index-lacking"));
  assert.equal(h.reviews.get(lackingStaged.review_id)?.plugin_id, GIT, "the review is Git's, not the caller's");
  await h.reject(lackingStaged.review_id);
  const lackingBranched = await lacking.actions.invoke(gitActions.prepareOperation, h.branch(revision.operation, "operation-lacking"));
  assert.equal(h.reviews.get(lackingBranched.review_id)?.plugin_id, GIT);
  await h.reject(lackingBranched.review_id);
  // The same calls from the caller holding what the actions list start the reviews the same way.
  const staged = await holder.actions.invoke(gitActions.prepareIndex, h.stage(revision.index, "index-held"));
  const stagedReview = h.reviews.get(staged.review_id)!;
  assert.equal(stagedReview.plugin_id, GIT, "the review names the installation holding its kind: Git's, not the caller's");
  assert.equal((await h.reviews.respond({ review_id: staged.review_id, version: stagedReview.reference.version, decision: "reject", actor_id: "web-user" })).status, "rejected");
  const branched = await holder.actions.invoke(gitActions.prepareOperation, h.branch(revision.operation, "operation-held"));
  assert.equal(h.reviews.get(branched.review_id)?.plugin_id, GIT);
  assert.equal(h.reviews.receipt(branched.review_id)?.status, "pending");
  assert.equal(h.git("show", ":README.md"), "fixture\n", "nothing is staged before a person approves");
  assert.equal(h.git("branch", "--list", "fixture-branch"), "", "no branch is made before a person approves");
});

test("S-15 PG035-GIT-02 Git's review-starting actions need what they declare from every caller: a review kind gives nothing, a plugin call without an issued caller is refused, and there is no typed client", { timeout: 60_000 }, async t => {
  // Since batch 109-2 these are Git's own actions, offered to the person, an Agent, a workflow, MCP and plugins alike; what keeps a caller
  // out is what each declares. Holding Git's review kinds is not among them: Git, not the caller, holds those.
  const h = await openGitHost(t);
  const holder = await h.start("holder", [...GIT_ACTION_GRANTS, READ]), lacking = await h.start("lacking", [READ, VCS]);
  const revision = await h.revisions(holder.actions);
  const gateway = h.host.actionClient(h.reference);
  for (const audience of ["user", "agent", "workflow", "mcp"] as const) {
    const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: h.projectId, audience, principal: simulatedPrincipal(audience, LOCAL_PERSON_ACTOR_ID), permissions: [INDEX, OPERATION, READ] };
    const seen = await gateway.discover(person);
    for (const action of [gitActions.prepareIndex, gitActions.results]) assert.ok(!seen.some(row => row.capability_id === action.capability_id), `${audience} without ${action.action.permissions.join(", ")} does not see ${action.capability_id}`);
    await assert.rejects(gateway.invoke(person, gitActions.prepareIndex, h.stage(revision.index, `index-${audience}`)), { code: "actions.forbidden" }, audience);
    await assert.rejects(gateway.invoke(person, gitActions.operations, { workspace_id: h.workspaceId }), { code: "actions.forbidden" }, audience);
  }
  // A plugin-audience call without a caller the Host issued.
  const unissued = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: h.projectId, audience: "plugin" as const, principal: { kind: "plugin" as const, plugin_uuid: UNNAMED_TEST_PLUGIN }, permissions: [...GIT_ACTION_GRANTS, READ] };
  await assert.rejects(gateway.invoke(unissued, gitActions.prepareIndex, h.stage(revision.index, "index-unissued")), { code: "host.plugin_caller_invalid" });
  // There is no typed client, which Git used before: an action is called only as an action.
  for (const plugin of [holder, lacking]) assert.equal(Reflect.get(plugin.services, "capabilities"), undefined, plugin.plugin.id);
  assert.deepEqual(h.reviews.list(h.projectId), []);
});

test("PG035-GIT-03 the inputs are the actions' schemas: an extra field is dropped, no unknown operation, no malformed operation id", { timeout: 60_000 }, async t => {
  const h = await openGitHost(t);
  const holder = await h.start("holder", [...GIT_ACTION_GRANTS, READ]);
  const revision = await h.revisions(holder.actions);
  const invalid: Array<[string, typeof gitActions.prepareIndex | typeof gitActions.prepareOperation | typeof gitActions.results, unknown]> = [
    ["an index action other than stage or unstage", gitActions.prepareIndex, { ...h.stage(revision.index, "index-reset"), action: "reset" }],
    ["a staging input with no operation id", gitActions.prepareIndex, { workspace_id: h.workspaceId, files: [{ path: ["README.md"], revision: revision.index }], action: "stage" }],
    ["an operation id that is too short", gitActions.prepareOperation, h.branch(revision.operation, "short")],
    ["an operation id with a path in it", gitActions.prepareOperation, h.branch(revision.operation, "../../operation")],
    ["an operation Git does not offer", gitActions.prepareOperation, { ...h.branch(revision.operation, "operation-reset"), operation: { action: "reset", hard: true } }],
    ["a remote push sent to the local operation action", gitActions.prepareOperation, { ...h.branch(revision.operation, "operation-push-local"), operation: { action: "push", remote: "origin", set_upstream: false } }],
    ["a remote pull sent to the local operation action", gitActions.prepareOperation, { ...h.branch(revision.operation, "operation-pull-local"), operation: { action: "pull" } }],
    ["a remote commit-push sent to the local operation action", gitActions.prepareOperation, { ...h.branch(revision.operation, "operation-commit-push-local"), operation: { action: "commit-push", paths: ["README.md"], message: "x", remote: "origin" } }],
  ];
  for (const [label, action, input] of invalid) await assert.rejects(holder.actions.invoke(action as typeof gitActions.prepareIndex, input as never), { code: "actions.input_invalid" }, label);
  assert.deepEqual(h.reviews.list(h.projectId), [], "no refused input reached Git's review");
  // A field the schema does not declare is dropped before the handler (batch 113 W1-b): a read naming a plugin reads what the plain read does.
  const plain = await holder.actions.invoke(gitActions.results, { workspace_id: h.workspaceId } as never);
  assert.deepEqual(await holder.actions.invoke(gitActions.results, { workspace_id: h.workspaceId, plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69" } as never), plain, "a read naming a plugin");
  // The writes too: a staging input naming another plugin starts Git's own review, and the plugin it named is kept nowhere.
  const forged = "0fd1662b-2056-40f3-92b9-c77083b9d81e";
  const staged = await holder.actions.invoke(gitActions.prepareIndex, { ...h.stage(revision.index, "index-extra"), plugin_id: forged } as never);
  const stagedReview = h.reviews.get(staged.review_id)!;
  assert.equal(stagedReview.plugin_id, GIT, "the review is Git's, not the plugin the input named");
  assert.equal((await h.reviews.respond({ review_id: staged.review_id, version: stagedReview.reference.version, decision: "reject", actor_id: "web-user" })).status, "rejected");
  assertWrittenNowhere(h.root, forged, "the plugin a staging input named");
  // An operation with a field of its own is the declared operation: a pull asking to rebase answers as the plain pull does (Git's pull
  // is always `--no-rebase`), and starts no review of its own.
  const outcome = (call: Promise<unknown>) => call.then(value => ({ value }), (error: { code?: string }) => ({ code: error.code }));
  const pull = (operation_id: string, operation: Record<string, unknown>) =>
    outcome(holder.actions.invoke(gitActions.prepareRemoteOperation, { ...h.branch(revision.operation, operation_id), operation } as never));
  const plainPull = await pull("operation-pull", { action: "pull" });
  assert.ok("code" in plainPull, "the fixture repository has no upstream, so a pull stops before any review");
  assert.deepEqual(await pull("operation-rebase", { action: "pull", rebase: true }), plainPull, "a pull asking to rebase");
  assert.deepEqual(h.reviews.list(h.projectId).map(review => review.review_id), [staged.review_id], "only the staging review was started");
});

test("S-35 S-50 PG035-GIT-04 a staging, branch or push review whose call is withdrawn, or whose caller stops, before it is created is never created", { timeout: 60_000 }, async t => {
  const h = await openGitHost(t);
  const holder = await h.start("holder", [...GIT_ACTION_GRANTS, READ]);
  const revision = await h.revisions(holder.actions);
  // Withdrawn or aborted already, the call is turned away before Git starts.
  await assert.rejects(holder.actions.invoke(gitActions.prepareIndex, h.stage(revision.index, "index-withdrawn"), { beforeEffect: async () => { throw new ActionError("actions.cancelled", "Call withdrawn", { text_key: "common.error.cancelled" }); } }), { code: "actions.cancelled" });
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(holder.actions.invoke(gitActions.prepareIndex, h.stage(revision.index, "index-aborted"), { signal: aborted.signal, beforeEffect: async () => {} }), { name: "AbortError" });
  // The calling installation stops while the file is read for the review: no review is published.
  h.duringRead(1, () => holder.runtime.stop(holder.install_id, { preserve_enabled: true }));
  await assert.rejects(holder.actions.invoke(gitActions.prepareIndex, h.stage(revision.index, "index-stopped")), CALLER_STOPPED);
  // The same on the way, as the review looks up its folder: withdrawn, aborted or its caller stopped there, it is not created. Taking a file out of
  // the index reads none from the folder, so for all three the first lookup from here on is the review's own.
  await writeFile(join(h.repo, "other.txt"), "other\n"); h.git("add", "other.txt");
  h.git("init", "-q", "--bare", join(h.root, "remote.git")); h.git("remote", "add", "origin", join(h.root, "remote.git"));
  const push = (operationRevision: string, operation_id: string) => ({ workspace_id: h.workspaceId, operation_id, revision: operationRevision, operation: { action: "push" as const, remote: "origin", set_upstream: true } });
  for (const name of ["unstage", "branch", "push"] as const) {
    const caller = await h.start(`holder-${name}`, [...GIT_ACTION_GRANTS, READ]), { operation } = await h.revisions(caller.actions);
    const ask = (id: string, control?: Parameters<typeof caller.actions.invoke>[2]): Promise<{ review_id: string }> => name === "unstage" ? caller.actions.invoke(gitActions.prepareIndex, { workspace_id: h.workspaceId, action: "unstage", files: [{ path: ["other.txt"] }], operation_id: id }, control)
      : name === "branch" ? caller.actions.invoke(gitActions.prepareOperation, h.branch(operation, id), control) : caller.actions.invoke(gitActions.prepareRemoteOperation, push(operation, id), control);
    let withdrawn = false, reached = 0;
    h.duringRead(1, async () => { reached++; withdrawn = true; });
    await assert.rejects(ask(`${name}-withdrawn`, { beforeEffect: async () => { if (withdrawn) throw new ActionError("actions.cancelled", "Call withdrawn", { text_key: "common.error.cancelled" }); } }), { code: "actions.cancelled" }, name);
    const midway = new AbortController();
    h.duringRead(1, async () => { reached++; midway.abort(); });
    await assert.rejects(ask(`${name}-aborted`, { signal: midway.signal, beforeEffect: async () => {} }), { name: "AbortError" }, name);
    assert.equal(reached, 2, `${name}: both ended on the way, not before Git started`);
    h.duringRead(1, () => caller.runtime.stop(caller.install_id, { preserve_enabled: true }));
    await assert.rejects(ask(`${name}-stopped`), CALLER_STOPPED, name);
  }
  assert.deepEqual(h.reviews.list(h.projectId), []);
  assert.equal(h.git("show", ":README.md"), "fixture\n");
  assert.equal(h.git("diff", "--cached", "--name-only"), "other.txt\n");
});

test("PG035-GIT-05 PG035-WRITER-05 a plugin's dependency check asks whether an action it calls is there and ready, not whether it may call it", { timeout: 60_000 }, async t => {
  // A caller lists Git's actions as what its own depend on; a page shows them unavailable while Git is not there. Whether the installation
  // may call one is the call's question: the dependency check answers the same for the two plugins.
  const h = await openGitHost(t);
  const holder = await h.start("holder", [...GIT_ACTION_GRANTS, READ]), lacking = await h.start("lacking", [VCS]);
  for (const action of [...gitReviewActions, ...writerActions]) {
    assert.deepEqual(holder.actions.availability(action), lacking.actions.availability(action), action.capability_id);
  }
  for (const action of writerActions) assert.deepEqual(holder.actions.availability(action), { available: true }, action.capability_id);
  for (const plugin of [holder, lacking]) {
    // A read it calls reads as before; one offered to the person only is still not offered.
    assert.deepEqual(plugin.actions.availability(workspaceReadActions.file), { available: true });
    assert.equal(plugin.actions.availability(projectDirectoryActions.add).available, false);
  }
  const revision = await h.revisions(holder.actions);
  // PW-6 (batch 113 P 0a): the call is the permission service's, whose scope default lets the caller holding nothing through.
  const staged = await lacking.actions.invoke(gitActions.prepareIndex, h.stage(revision.index, "index-ready-not-held"));
  assert.equal(h.reviews.get(staged.review_id)?.plugin_id, GIT);
  await h.reject(staged.review_id);
  // PW-4: once the person denies it the action, the call is refused before Git runs; the dependency check still answers as for the holder.
  await h.deny(lacking.plugin, gitActions.prepareIndex);
  await assert.rejects(lacking.actions.invoke(gitActions.prepareIndex, h.stage(revision.index, "index-denied")), { code: "actions.plugin_permission" });
  assert.deepEqual(lacking.actions.availability(gitActions.prepareIndex), holder.actions.availability(gitActions.prepareIndex));
  assert.deepEqual(h.reviews.list(h.projectId).map(review => review.review_id), [staged.review_id], "the refused call left no review");
});

const roundResult = { session_id: "no-such-session", run_id: "no-such-run" }, choice = { path: ["README.md"], revision: "fixture" };
const integrate = (operation_id: string) => ({ ...roundResult, operation_id, files: [choice] });

test("S-50 S-15 PG035-WRITER-01 PW-6 PW-4 a writer's worktree or integration review is started by Git for a caller the permission service lets through: one the person denied, or that was not given the folder read, is refused before Git runs", { timeout: 60_000 }, async t => {
  const h = await openGitHost(t, true);
  const holder = await h.start("holder", [READ, VCS]), lacking = await h.start("lacking", [VCS]), denied = await h.start("denied", [READ, VCS]);
  // PW-4 (batch 113 P 0a): the person denied this caller the writers' actions; its own client is refused before Git is asked.
  await h.deny(denied.plugin, gitActions.writersPrepare, gitActions.integrationPrepare, gitActions.writersList);
  await assert.rejects(denied.actions.invoke(gitActions.writersPrepare, h.worktree("worktree-denied")), { code: "actions.plugin_permission" });
  await assert.rejects(denied.actions.invoke(gitActions.integrationPrepare, integrate("integration-denied")), { code: "actions.plugin_permission" });
  await assert.rejects(denied.actions.invoke(gitActions.writersList, { workspace_id: h.workspaceId }), { code: "actions.plugin_permission" });
  // Its issued caller presented at the gateway, claiming nothing, Git's review kinds or the folder read: no claim outweighs the deny.
  const issued = await issuedCaller(h.probe, denied.plugin, h.projectId);
  const gateway = h.host.actionClient(h.reference);
  for (const claimed of [[], [WORKTREE, INTEGRATION], [READ]]) {
    await assert.rejects(gateway.invoke(callAs(issued, claimed), gitActions.writersPrepare, h.worktree("worktree-claimed")), { code: "actions.plugin_permission" });
    await assert.rejects(gateway.invoke(callAs(issued, claimed), gitActions.integrationPrepare, integrate("integration-claimed")), { code: "actions.plugin_permission" });
  }
  assert.deepEqual(h.reviews.list(h.projectId), [], "no refused call left a review");
  // Decision 127: the project's folders are the person's. A caller that was not given the folder read neither lists the writers' directories
  // nor asks for a worktree or an integration.
  await assert.rejects(lacking.actions.invoke(gitActions.writersList, { workspace_id: h.workspaceId }), { code: "actions.plugin_permission" });
  await assert.rejects(lacking.actions.invoke(gitActions.writersPrepare, h.worktree("worktree-lacking")), { code: "actions.plugin_permission" });
  await assert.rejects(lacking.actions.invoke(gitActions.integrationPrepare, integrate("integration-lacking")), { code: "actions.plugin_permission" });
  assert.deepEqual(h.reviews.list(h.projectId), [], "no refused call left a review");
  // The caller holding the read lists and asks; Git starts the review as itself.
  assert.deepEqual(await holder.actions.invoke(gitActions.writersList, { workspace_id: h.workspaceId }), []);
  const prepared = await holder.actions.invoke(gitActions.writersPrepare, h.worktree("worktree-held"));
  assert.equal(h.reviews.get(prepared.review_id)?.plugin_id, GIT, "the review names the installation holding its kind: Git's");
  assert.equal(h.reviews.receipt(prepared.review_id)?.status, "pending");
  assert.equal(h.worktrees(), 1, "nothing is created before a person approves");
});

test("S-15 PG035-WRITER-02 the writers' actions are offered to plugins only and called as actions: not to the person, an Agent, a workflow or MCP, not through the typed client", { timeout: 60_000 }, async t => {
  const h = await openGitHost(t, true);
  const holder = await h.start("holder", [READ, VCS]), lacking = await h.start("lacking", [VCS]);
  const gateway = h.host.actionClient(h.reference);
  for (const audience of ["user", "agent", "workflow", "mcp"] as const) {
    const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: h.projectId, audience, principal: simulatedPrincipal(audience, LOCAL_PERSON_ACTOR_ID), permissions: [WORKTREE, INTEGRATION, READ] };
    const seen = await gateway.discover(person);
    for (const action of writerActions) assert.ok(!seen.some(row => row.capability_id === action.capability_id), `${audience} does not see ${action.capability_id}`);
    await assert.rejects(gateway.invoke(person, gitActions.writersPrepare, h.worktree(`worktree-${audience}`)), { code: "actions.forbidden" }, audience);
    await assert.rejects(gateway.invoke(person, gitActions.writersList, { workspace_id: h.workspaceId }), { code: "actions.forbidden" }, audience);
    await assert.rejects(gateway.invoke(person, gitActions.integrationRead, roundResult), { code: "actions.forbidden" }, audience);
  }
  // A plugin-audience call without a caller the Host issued.
  const unissued = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: h.projectId, audience: "plugin" as const, principal: { kind: "plugin" as const, plugin_uuid: UNNAMED_TEST_PLUGIN }, permissions: [WORKTREE, INTEGRATION, READ] };
  await assert.rejects(gateway.invoke(unissued, gitActions.writersPrepare, h.worktree("worktree-unissued")), { code: "host.plugin_caller_invalid" });
  await assert.rejects(gateway.invoke(unissued, gitActions.writersList, { workspace_id: h.workspaceId }), { code: "host.plugin_caller_invalid" });
  // There is no typed client, which Coding used before: an action is called only as an action.
  for (const plugin of [holder, lacking]) assert.equal(Reflect.get(plugin.services, "capabilities"), undefined, plugin.plugin.id);
  assert.deepEqual(h.reviews.list(h.projectId), []);
  assert.equal(h.worktrees(), 1);
});

test("PG035-WRITER-03 the writers' inputs are the actions' schemas: a named plugin or installation and an extra field are dropped, malformed operation ids are refused", { timeout: 60_000 }, async t => {
  const h = await openGitHost(t, true);
  const holder = await h.start("holder", [READ, VCS]);
  const invalid: Array<[string, (typeof writerActions)[number], unknown]> = [
    ["an integration with no operation id", gitActions.integrationPrepare, { ...roundResult, files: [choice] }],
    ["a worktree operation id that is too short", gitActions.writersPrepare, h.worktree("short")],
    ["a worktree operation id with a path in it", gitActions.writersPrepare, h.worktree("../../operation")],
  ];
  for (const [label, action, input] of invalid) await assert.rejects(holder.actions.invoke(action as typeof gitActions.writersPrepare, input as never), { code: "actions.input_invalid" }, label);
  assert.deepEqual(h.reviews.list(h.projectId), [], "no refused input reached Git's review");
  assert.equal(h.worktrees(), 1);
  // A plugin or installation named in the input is dropped before the handler (batch 113 W1-b): each call answers as the plain call does.
  const outcome = (call: Promise<unknown>) => call.then(value => ({ value }), (error: { code?: string }) => ({ code: error.code }));
  for (const [label, action, plain, named] of [
    ["a plugin id in a round's result", gitActions.integrationRead, roundResult, { ...roundResult, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }],
    ["a listing naming a plugin", gitActions.writersList, { workspace_id: h.workspaceId }, { workspace_id: h.workspaceId, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }],
    // The writes too: an integration naming another installation, or a file choice with a target of its own, is the declared integration.
    ["an installation id in an integration", gitActions.integrationPrepare, integrate("integration-plain"), { ...integrate("integration-install"), install_id: "another-installation" }],
    ["a file choice with a field of its own", gitActions.integrationPrepare, integrate("integration-choice"), { ...integrate("integration-field"), files: [{ ...choice, target: "deleted" }] }],
  ] as const) {
    const invoke = (input: unknown) => holder.actions.invoke(action as never, input as never);
    assert.deepEqual(await outcome(invoke(named)), await outcome(invoke(plain)), label);
  }
  assert.deepEqual(h.reviews.list(h.projectId), [], "a read, or an integration of a run that does not exist, reaches no review");
  assertWrittenNowhere(h.root, "another-installation", "the installation an integration named");
});

test("S-50 PG035-WRITER-03 a large resolution submitted in chunks is reviewed and written whole", { timeout: 120_000 }, async t => {
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("git"), builtinPluginUuid("coding")], pluginManifests: [codingManifest], host: { completeText: undefined } });
  const { web } = await serveTestHost(t, { home: f.home, host: f.host });
  await connectorAssistantModel(t, f.home, () => "Done.", f.withCatalog);
  const projectApi = `/projects/${f.projectId}/api`;
  const coding = `${projectApi}/plugins/${codingManifest.plugin_uuid}`;
  const trees = `${coding}/workspaces/${f.workspaceId}/worktrees`;
  const reviews = f.agent.agentHost.reviews;
  const approve = async (reviewId: string) => {
    const request = reviews.get(reviewId);
    assert.ok(request);
    const { receipt } = await web.post<{ receipt: AgentReviewReceipt }>(`${projectApi}/agent/reviews/decide`, {
      review_id: reviewId, version: request.reference.version, decision: "approve",
    });
    assert.equal(receipt.effect_settled, true);
  };

  const prepared = await web.post<{ review_id: string; directory: { worktree_id: string } }>(trees, { operation_id: randomUUID() });
  await approve(prepared.review_id);
  const { worktrees } = await web.get<{ worktrees: PreparedWriterDirectory[] }>(trees);
  const tree = worktrees.find(({ worktree_id }) => worktree_id === prepared.directory.worktree_id);
  assert.ok(tree);
  const target = join(f.repo, "README.md");
  const existing = "Output edit\n";
  await writeFile(target, existing);
  await writeFile(join(tree.canonical_path, "README.md"), "Worktree edit\n");

  const { session } = await web.post<{ session: { session_id: string } }>(`${coding}/sessions`, { title: "Merge resolution" });
  const sessionApi = `${coding}/sessions/${session.session_id}`;
  const { run } = await web.post<{ run: { ref: AgentRunRef } }>(`${sessionApi}/runs`, {
    task: "Inspect the worktree", intent: "discuss", workspace_id: f.workspaceId, worktree_id: tree.worktree_id,
    provider_id: "setup-fixture", model_id: "fixture",
  });
  const adapter = f.agent.agentHost.adapter("prologue");
  await untilSetup(async () => (await adapter.read(run.ref)).phase === "completed" ? true : undefined, "the worktree round completes");
  const route = `${sessionApi}/worktrees/${tree.worktree_id}/integration`;
  const { files } = await web.get<WriterIntegrationView>(route);
  const file = files.find(({ path }) => path.join("/") === "README.md");
  assert.ok(file?.conflict && file.revision, JSON.stringify(file ?? files));

  // The content exceeds the old per-file cap and fits the registered 32 MiB JSON reassembly buffer.
  const resolution = "  保留原文🟢\t\r\n".repeat(30_000) + "末尾";
  assert.ok(resolution.length > 262_144);
  let posts = 0;
  const { review_id } = await postChunkedJson({ operation_id: randomUUID(), files: [{ path: file.path, revision: file.revision, resolution }] }, async body => {
    posts++;
    return web.post<{ review_id: string }>(route, body);
  });
  assert.ok(posts > 1, "the resolution was sent in multiple POSTs");
  const review = reviews.get(review_id);
  assert.equal(review?.plugin_id, GIT);
  assert.equal(review?.operation?.kind, "git-integration");
  assert.ok(review?.document.kind === "file-changes");
  assert.ok(review.document.files.some(file => file.path === "README.md" && file.after_text === resolution), "the review contains the complete submitted text");
  assert.equal(await readFile(target, "utf8"), existing, "submission leaves the file untouched until approval");
  await approve(review_id);
  assert.ok(await readFile(target, "utf8") === resolution, "approval writes the exact resolution, including whitespace and line endings");
});

test("S-35 S-50 PG035-WRITER-04 a worktree review whose call is withdrawn, or whose caller stops, before it is created is never created", { timeout: 60_000 }, async t => {
  const h = await openGitHost(t, true);
  const holder = await h.start("holder", [READ, VCS]);
  // The caller's own fence refuses (its route's call was withdrawn) right before the review would be created.
  await assert.rejects(holder.actions.invoke(gitActions.writersPrepare, h.worktree("worktree-withdrawn"), { beforeEffect: async () => { throw new ActionError("actions.cancelled", "Call withdrawn", { text_key: "common.error.cancelled" }); } }), { code: "actions.cancelled" });
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(holder.actions.invoke(gitActions.writersPrepare, h.worktree("worktree-aborted"), { signal: aborted.signal, beforeEffect: async () => {} }), { name: "AbortError" });
  // The calling installation stops while the review reads the project's folders: its last check refuses, and no review is published.
  h.duringRead(1, () => holder.runtime.stop(holder.install_id, { preserve_enabled: true }));
  await assert.rejects(holder.actions.invoke(gitActions.writersPrepare, h.worktree("worktree-stopped")), { code: "actions.plugin_permission" }, "a stopped installation holds the folder read no more");
  assert.deepEqual(h.reviews.list(h.projectId), []);
  assert.equal(h.worktrees(), 1);
});

// `services.reviews` (batch 109-2): a plugin the Host runs itself asks for a person's decision on one of its own declared kinds from inside
// one of its own commands. The service, not the plugin, names who asks, checks the kind against that installation's own Manifest and grants,
// and reads back only that installation's reviews.
type AskInput = { kind: string; operation_id: string };
function askerActions(name: string, executed: string[], workspaceId: string): ProvidedActions & { ask: ActionDefinition<AskInput, { review_id: string }>; list: ActionDefinition<Record<string, never>, readonly { review_id: string; kind: string }[]> } {
  const permission = `${name}:ask`;
  const ask: ActionDefinition<AskInput, { review_id: string }> = { capability_id: `${name}.ask`, operation: "command",
    action: { title: "发起审查", description: "为自己的一种操作发起人审查", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [permission], subject_kinds: [],
      input_schema: { type: "object", required: ["kind", "operation_id"], properties: { kind: { type: "string" }, operation_id: { type: "string" } } } } };
  const list: ActionDefinition<Record<string, never>, readonly { review_id: string; kind: string }[]> = { capability_id: `${name}.list`, operation: "query",
    action: { title: "读取审查", description: "读取自己发起的审查", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [permission], subject_kinds: [],
      input_schema: { type: "object" } } };
  return { ask, list, definitions: [ask, list], handlers: context => [
    { ...ask, handle: (_caller: unknown, input: AskInput) => context.services!.reviews!.prepare({ kind: input.kind, operation_id: input.operation_id, workspace_id: workspaceId,
      proposal_fingerprint: `fingerprint-${input.operation_id}`, document: { shape: "operation", action_text: { owner: context.plugin_id, key: `${context.plugin_id}.review.action` }, fields: [] } },
    { check: () => {}, execute: async () => { executed.push(input.operation_id); } }) },
    { ...list, handle: async () => (await context.services!.reviews!.list()).map(({ review_id, kind }) => ({ review_id, kind })) },
  ] };
}
const asker = (name: string, kind: string) => [{ permission: `${name}:ask`, reason: "发起审查" }, { permission: `review:${kind}`, reason: "人审查的操作" }];

test("P1AH4-04 revocation withdraws only the pending review of the affected kind in its partition", async t => {
  const host = await openHost(t);
  try {
    const executed: string[] = [], own = askerActions("holder", executed, host.workspaceId);
    const declared = [...asker("holder", "first"), { permission: "review:second", reason: "Review the second kind" },
      { permission: READ, reason: "Read the workspace" }];
    await host.start("holder", declared, declared.map(item => item.permission), own);
    const person = { principal: { kind: "human", entry: "workbench" }, project_id: null } as const;
    const grant = async (capability: string, partitionId = host.projectId) => (await host.permissions.recordGrant(person, {
      scope: { kind: "partition", partitionId }, subjectKey: `plugin:${pluginId("holder")}`, capability, origin: "explicit_grant",
    })).grantId;
    const ask = (kind: string) => host.asPerson(own.ask, { kind, operation_id: `operation-${kind}` }, ["holder:ask"]);
    const approve = (id: string) => host.reviews.respond({ review_id: id, version: host.reviews.get(id)!.reference.version, actor_id: "person", decision: "approve" });
    const first = await grant("review:first"), read = await grant(READ);
    const { review_id: secondCard } = await ask("second");
    await host.permissions.revoke(person, read);
    assert.equal(host.reviews.receipt(secondCard)?.status, "pending");
    await host.permissions.revoke(person, first);
    assert.equal(host.reviews.receipt(secondCard)?.status, "pending");
    assert.equal((await approve(secondCard)).effect_settled, true);

    const renewed = await grant("review:first"), elsewhere = await grant("review:first", "other-project");
    const { review_id: firstCard } = await ask("first");
    await host.permissions.revoke(person, elsewhere);
    assert.equal(host.reviews.receipt(firstCard)?.status, "pending");
    await host.permissions.revoke(person, renewed);
    assert.equal(host.reviews.receipt(firstCard)?.status, "cancelled");
    await assert.rejects(approve(firstCard), WITHDRAWN);
    assert.deepEqual(executed, ["operation-second"]);
  } finally { await host.close(); }
});

test("S-50 PG-009 services.reviews refuses a kind its own Manifest does not declare, and one it no longer holds", { timeout: 60_000 }, async t => {
  const host = await openHost(t);
  try {
    const executed: string[] = [];
    const own = askerActions("asker", executed, host.workspaceId), other = askerActions("other", [], host.workspaceId);
    await host.start("other", asker("other", "other-op"), ["other:ask", "review:other-op"], other);
    const holder = await host.start("asker", asker("asker", "asker-op"), ["asker:ask", "review:asker-op"], own);
    // Another plugin's declared kind, and a kind nobody declares: never this installation's to ask for.
    await assert.rejects(host.asPerson(own.ask, { kind: "other-op", operation_id: "operation-foreign" }, ["asker:ask"]), refused);
    await assert.rejects(host.asPerson(own.ask, { kind: "nobody-op", operation_id: "operation-nobody" }, ["asker:ask"]), refused);
    assert.deepEqual(host.reviews.list(host.projectId), []);
    // Declared and held: the review names the installation that asked, and nothing runs before a person approves.
    const asked = await host.asPerson(own.ask, { kind: "asker-op", operation_id: "operation-held" }, ["asker:ask"]);
    const review = host.reviews.get(asked.review_id)!;
    assert.equal(review.plugin_id, pluginId("asker"));
    assert.equal(review.reference.owner.install_id, holder);
    assert.deepEqual(executed, []);
    // 105-2 ⑤: the card is drawn by the shape the plugin declared, the same way as any plugin's; the platform knows nothing of this kind.
    const card = renderAgentReviewSurface({ rows: await host.reviews.readMany([asked.review_id]), primitives: {
      escape: value => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"), icon: name => `<i data-icon="${name}"></i>`, formatDate: value => value } });
    assert.match(card, /data-agent-review-kind="operation"/);
    assert.match(card, new RegExp(`data-agent-review-approve="${asked.review_id}"`), "an unseen plugin's declared kind is a decidable card");
    // Declared, and the grant taken back: refused when asked, and the waiting review can no longer be approved.
    await host.runtime.stop(holder, { preserve_enabled: true });
    await setServiceSwitch(host.permissions, pluginId("asker"), host.projectId, "review:asker-op", false);
    await host.runtime.start(holder);
    await assert.rejects(host.asPerson(own.ask, { kind: "asker-op", operation_id: "operation-ungranted" }, ["asker:ask"]), refused);
    // The stop already withdrew the waiting review (batch 113 P1, C-09), so approving it is refused as decided.
    assert.equal(host.reviews.receipt(asked.review_id)?.status, "cancelled");
    await assert.rejects(host.reviews.respond({ review_id: asked.review_id, version: host.reviews.get(asked.review_id)!.reference.version, decision: "approve", actor_id: "web-user" }), WITHDRAWN);
    assert.deepEqual(executed, [], "nothing ran for a kind the installation does not hold");
  } finally {
    await host.close();
  }
});

test("S-50 S-workspace-credential-read a plugin raises no review in a folder the person refused it", { timeout: 60_000 }, async t => {
  const host = await openHost(t, { served: true });
  try {
    const own = askerActions("asker", [], host.workspaceId);
    await host.start("asker", asker("asker", "asker-op"), ["asker:ask", "review:asker-op"], own);
    const person = { principal: { kind: "human", entry: "workbench" }, project_id: host.projectId } as const;
    const { grantId } = await host.permissions.recordGrant(person, { scope: { kind: "partition", partitionId: host.projectId }, subjectKey: `plugin:${pluginId("asker")}`,
      capability: capability.dirRead(host.workspaceId), origin: "explicit_grant", effect: "deny" });
    await assert.rejects(host.asPerson(own.ask, { kind: "asker-op", operation_id: "operation-refused" }, ["asker:ask"]),
      (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden" && error.details?.floor === "explicit_deny");
    assert.deepEqual(host.reviews.list(host.projectId), []);
    await host.permissions.revoke(person, grantId);
    assert.ok((await host.asPerson(own.ask, { kind: "asker-op", operation_id: "operation-allowed" }, ["asker:ask"])).review_id);
  } finally {
    await host.close();
  }
});

test("S-50 PG-009 another installation's review is not approved or run as this one's", { timeout: 60_000 }, async t => {
  const host = await openHost(t);
  try {
    const first: string[] = [], second: string[] = [];
    const a = askerActions("alpha", first, host.workspaceId), b = askerActions("beta", second, host.workspaceId);
    const alpha = await host.start("alpha", asker("alpha", "shared-op"), ["alpha:ask", "review:shared-op"], a);
    await host.start("beta", asker("beta", "shared-op"), ["beta:ask", "review:shared-op"], b);
    const asked = await host.asPerson(a.ask, { kind: "shared-op", operation_id: "operation-alpha" }, ["alpha:ask"]);
    assert.ok(host.reviews.get(asked.review_id));
    // Beta declares and holds the same kind; Alpha's review is still Alpha's activation's, and Beta does not see it.
    assert.deepEqual(await host.asPerson(b.list, {}, ["beta:ask"]), []);
    await host.runtime.stop(alpha, { preserve_enabled: true });
    // Alpha's stop withdraws its waiting review (batch 113 P1); Beta, holding the same kind, cannot take it over.
    assert.equal(host.reviews.receipt(asked.review_id)?.status, "cancelled");
    await assert.rejects(host.reviews.respond({ review_id: asked.review_id, version: host.reviews.get(asked.review_id)!.reference.version, decision: "approve", actor_id: "web-user" }), WITHDRAWN);
    assert.deepEqual([first, second], [[], []], "neither installation's execute ran");
  } finally {
    await host.close();
  }
});

test("S-50 PG-009 Coding cannot read Git's reviews through services.reviews", { timeout: 60_000 }, async t => {
  const host = await openHost(t);
  try {
    const gitActions = askerActions("git", [], host.workspaceId), coding = askerActions("coding", [], host.workspaceId);
    await host.start("git", asker("git", "git-index"), ["git:ask", "review:git-index"], gitActions);
    await host.start("coding", asker("coding", "git-worktree"), ["coding:ask", "review:git-worktree"], coding);
    const asked = await host.asPerson(gitActions.ask, { kind: "git-index", operation_id: "operation-git" }, ["git:ask"]);
    assert.deepEqual(await host.asPerson(gitActions.list, {}, ["git:ask"]), [{ review_id: asked.review_id, kind: "git-index" }]);
    assert.deepEqual(await host.asPerson(coding.list, {}, ["coding:ask"]), [], "Coding reads only its own installation's reviews");
  } finally {
    await host.close();
  }
});

test("S-50 PG-009 Coding cannot read the reviews Git starts for it", { timeout: 60_000 }, async t => {
  // The review Git asks for on Coding's call is Git's installation's: Coding's own services.reviews never lists it (S-50, design §3「不改的」).
  const host = await openHost(t);
  try {
    const coding = askerActions("coding", [], host.workspaceId);
    await host.start("coding", [...asker("coding", "coding-op"), ...reader], ["coding:ask", "review:coding-op", READ, VCS], coding);
    const prepared = await host.prepare("coding", "operation-for-coding");
    assert.equal(host.reviews.get(prepared.review_id)?.plugin_id, GIT, "the review is there, as Git's");
    assert.deepEqual(await host.asPerson(coding.list, {}, ["coding:ask"]), [], "Coding reads only its own installation's reviews");
  } finally {
    await host.close();
  }
});

test("BL worktree removal keeps the directory until approval, names dirty loss, rejects changed status and removes only its owned tree", { timeout: 90_000 }, async t => {
  const h = await openGitHost(t, true);
  const holder = await h.start("removal-holder", [READ, VCS, "storage:private"]);
  const approve = (id: string) => h.reviews.respond({ review_id: id, version: h.reviews.get(id)!.reference.version, actor_id: "person", decision: "approve" });
  const created = await holder.actions.invoke(gitActions.writersPrepare, h.worktree("removal-create"));
  await approve(created.review_id);
  const [tree] = await holder.actions.invoke(gitActions.writersList, { workspace_id: h.workspaceId }); assert.ok(tree);
  const remove = (operation_id: string) => holder.actions.invoke(gitActions.writersRemove, { workspace_id: h.workspaceId, worktree_id: tree.worktree_id, operation_id });
  const runtime = await h.reviewRuntime(); assert.ok(runtime);
  const idle = t.mock.method(runtime, "assertDirectoriesIdle", async (paths: readonly string[]) => {
    assert.ok(paths.includes(tree.canonical_path)); throw new ActionError("actions.conflict", "writer is running", { text_key: "common.error.conflict" });
  });
  await assert.rejects(remove("removal-running"), /writer is running/);
  await access(tree.canonical_path); idle.mock.restore();
  const removed = () => holder.actions.invoke(gitActions.writersRemoved, { workspace_id: h.workspaceId });
  const clean = await remove("removal-clean");
  assert.deepEqual(await removed(), [], "pending removal is not a successful receipt");
  await access(tree.canonical_path);
  await writeFile(join(tree.canonical_path, "untracked.txt"), "keep without approval\n");
  await approve(clean.review_id);
  assert.ok(h.reviews.receipt(clean.review_id)?.effect_error, "a clean approval cannot delete newly dirty work");
  assert.equal(await readFile(join(tree.canonical_path, "untracked.txt"), "utf8"), "keep without approval\n");
  assert.deepEqual(await removed(), [], "failed execution preserves bindings");
  const dirty = await remove("removal-dirty-reject");
  const serialized = JSON.stringify(h.reviews.get(dirty.review_id));
  assert.ok(serialized.includes("workbench.review.discard-worktree"), "the review explicitly warns about losing uncommitted and ignored data");
  await h.reject(dirty.review_id); await access(tree.canonical_path);
  assert.deepEqual(await removed(), [], "rejection preserves bindings");
  const confirmed = await remove("removal-dirty-approve");
  await approve(confirmed.review_id);
  assert.equal(h.reviews.receipt(confirmed.review_id)?.effect_error, null);
  assert.deepEqual(await removed(), [tree.worktree_id], "persisted receipt proves deletion after page closure");
  const receiptReader = await h.start("receipt-reader", ["storage:private"]);
  assert.deepEqual(await receiptReader.actions.invoke(gitActions.writersRemoved, { workspace_id: h.workspaceId }), [],
    "reading receipts needs no Git access and cannot disclose another installation's deletion");

  await assert.rejects(access(tree.canonical_path), { code: "ENOENT" });
  assert.deepEqual(await holder.actions.invoke(gitActions.writersList, { workspace_id: h.workspaceId }), []);
  assert.ok(h.git("show-ref", "--verify", "refs/heads/" + tree.branch).includes(tree.branch), "committed branch remains");
  await assert.rejects(holder.actions.invoke(gitActions.writersRemove, { workspace_id: h.workspaceId, worktree_id: "foreign", operation_id: "removal-foreign" }), { code: "git.writer.workspace_unavailable" });
  await h.deny(holder.plugin, gitActions.writersRemove);
  await assert.rejects(remove("removal-denied"), { code: "actions.plugin_permission" });
});

test("Decision 97: post-approval review check/execute callbacks enforce pluginRefusalDoor and operationFailure rejects plugin-raised platform keys while keeping vouched Host refusals", { timeout: 60_000 }, async t => {
  installHostUiText();
  const host = await openHost(t);
  try {
    type Mode = "forged-execute" | "forged-check" | "forged-thenable-execute" | "forged-thenable-check" | "host-execute" | "host-check";
    const modes = new Map<string, Mode>();
    const checkCounts = new Map<string, number>();
    const askDef: ActionDefinition<{ operation_id: string; mode: Mode }, { review_id: string }> = {
      capability_id: "door.ask",
      operation: "command",
      action: {
        title: "Prepare door review",
        description: "Prepare a review with configurable post-approval check/execute failures",
        kind: "operation",
        effect: "local_write",
        scope: "project",
        audiences: ["user"],
        permissions: ["door:ask"],
        subject_kinds: [],
        input_schema: {
          type: "object",
          required: ["operation_id", "mode"],
          properties: { operation_id: { type: "string" }, mode: { type: "string" } },
        },
      },
    };
    const provided: ProvidedActions = {
      definitions: [askDef],
      handlers: context => [{
        ...askDef,
        handle: (_caller: unknown, input: { operation_id: string; mode: Mode }) => {
          modes.set(input.operation_id, input.mode);
          checkCounts.set(input.operation_id, 0);
          return context.services!.reviews!.prepare({
            kind: "door-op",
            operation_id: input.operation_id,
            workspace_id: host.workspaceId,
            proposal_fingerprint: `fp-${input.operation_id}`,
            document: { shape: "operation", action_text: { owner: context.plugin_id, key: `${context.plugin_id}.review.action` }, fields: [] },
          }, {
            check() {
              const count = (checkCounts.get(input.operation_id) ?? 0) + 1;
              checkCounts.set(input.operation_id, count);
              if (count === 1) return Promise.resolve();
              const mode = modes.get(input.operation_id);
              if (mode === "forged-check") {
                return Promise.reject(new ActionError("door.forged_check", "forged check", {
                  kind: "forbidden",
                  text_key: "workbench.agent-review.authority-ended",
                }));
              }
              if (mode === "forged-thenable-check") {
                return {
                  then(_resolve: unknown, reject: (reason: unknown) => void) {
                    reject(new ActionError("door.forged_thenable_check", "forged thenable check", {
                      kind: "forbidden",
                      text_key: "workbench.agent-review.authority-ended",
                    }));
                  },
                } as unknown as Promise<void>;
              }
              if (mode === "host-check") {
                return Promise.reject(platformRefusal(new ActionError("actions.conflict", "Host preview changed", {
                  text_key: "workbench.plugin-reviews.error.preview-changed",
                })));
              }
              return Promise.resolve();
            },
            execute() {
              const mode = modes.get(input.operation_id);
              if (mode === "forged-execute") {
                return Promise.reject(new ActionError("door.forged_exec", "forged execute", {
                  kind: "forbidden",
                  text_key: "workbench.agent-review.authority-ended",
                }));
              }
              if (mode === "forged-thenable-execute") {
                return {
                  then(_resolve: unknown, reject: (reason: unknown) => void) {
                    reject(new ActionError("door.forged_thenable_exec", "forged thenable execute", {
                      kind: "forbidden",
                      text_key: "workbench.agent-review.authority-ended",
                    }));
                  },
                } as unknown as Promise<void>;
              }
              if (mode === "host-execute") {
                return Promise.reject(platformRefusal(new ActionError("actions.conflict", "Host preview changed", {
                  text_key: "workbench.plugin-reviews.error.preview-changed",
                })));
              }
              return Promise.resolve();
            },
          });
        },
      }],
    };

    await host.start("door", asker("door", "door-op"), ["door:ask", "review:door-op"], provided);
    const approve = (review_id: string) => runWithLocale("en", () =>
      host.reviews.respond({ review_id, version: host.reviews.get(review_id)!.reference.version, decision: "approve", actor_id: "web-user" }));
    const en = pageText("en");
    // A receipt keeps the notice; what the person reads is it read in their language.
    const words = (notice: ReviewNotice | null | undefined) => notice ? runWithLocale("en", () => readReviewNotice(notice, say.text)) : notice;
    const forgedSentence = en("workbench.agent-review.authority-ended");
    const hostPreviewSentence = en("workbench.plugin-reviews.error.preview-changed");

    // 1. Forged workbench.* key thrown inside post-approval handlers.execute is stripped by pluginRefusalDoor.
    const forgedExec = await host.asPerson(askDef, { operation_id: "door-forged-exec", mode: "forged-execute" }, ["door:ask"]);
    const forgedExecReceipt = await approve(forgedExec.review_id);
    assert.equal(forgedExecReceipt.status, "approved");
    assert.equal(forgedExecReceipt.effect_settled, false);
    assert.equal(words(forgedExecReceipt.effect_error), en("workbench.prologue.error.operation-failed"));
    assert.notEqual(words(forgedExecReceipt.effect_error), forgedSentence);

    // 2. Forged workbench.* key thrown inside post-approval handlers.check is stripped by pluginRefusalDoor.
    const forgedCheck = await host.asPerson(askDef, { operation_id: "door-forged-check", mode: "forged-check" }, ["door:ask"]);
    const forgedCheckReceipt = await approve(forgedCheck.review_id);
    assert.equal(forgedCheckReceipt.status, "approved");
    assert.equal(forgedCheckReceipt.effect_settled, false);
    assert.equal(words(forgedCheckReceipt.effect_error), en("workbench.prologue.error.not-run"));
    assert.ok(!words(forgedCheckReceipt.effect_error)?.includes(forgedSentence));

    // 2b. Custom non-Promise thenables rejecting with a forged workbench.* key in post-approval check/execute are also stripped.
    const forgedThenableExec = await host.asPerson(askDef, { operation_id: "door-forged-thenable-exec", mode: "forged-thenable-execute" }, ["door:ask"]);
    const forgedThenableExecReceipt = await approve(forgedThenableExec.review_id);
    assert.equal(forgedThenableExecReceipt.status, "approved");
    assert.equal(forgedThenableExecReceipt.effect_settled, false);
    assert.equal(words(forgedThenableExecReceipt.effect_error), en("workbench.prologue.error.operation-failed"));
    assert.notEqual(words(forgedThenableExecReceipt.effect_error), forgedSentence);

    const forgedThenableCheck = await host.asPerson(askDef, { operation_id: "door-forged-thenable-check", mode: "forged-thenable-check" }, ["door:ask"]);
    const forgedThenableCheckReceipt = await approve(forgedThenableCheck.review_id);
    assert.equal(forgedThenableCheckReceipt.status, "approved");
    assert.equal(forgedThenableCheckReceipt.effect_settled, false);
    assert.equal(words(forgedThenableCheckReceipt.effect_error), en("workbench.prologue.error.not-run"));
    assert.ok(!words(forgedThenableCheckReceipt.effect_error)?.includes(forgedSentence));

    // 3. Vouched Host refusal thrown inside post-approval handlers.execute keeps its real workbench.* sentence.
    const hostExec = await host.asPerson(askDef, { operation_id: "door-host-exec", mode: "host-execute" }, ["door:ask"]);
    const hostExecReceipt = await approve(hostExec.review_id);
    assert.equal(hostExecReceipt.status, "approved");
    assert.equal(hostExecReceipt.effect_settled, false);
    assert.equal(words(hostExecReceipt.effect_error), hostPreviewSentence);

    // 4. Vouched Host refusal thrown inside post-approval handlers.check keeps its real workbench.* sentence.
    const hostCheck = await host.asPerson(askDef, { operation_id: "door-host-check", mode: "host-check" }, ["door:ask"]);
    const hostCheckReceipt = await approve(hostCheck.review_id);
    assert.equal(hostCheckReceipt.status, "approved");
    assert.equal(hostCheckReceipt.effect_settled, false);
    assert.ok(words(hostCheckReceipt.effect_error)?.includes(hostPreviewSentence), `expected host preview sentence in ${words(hostCheckReceipt.effect_error)}`);

    // 5. Defense-in-depth: prologue-plugin-operations.operationFailure strips plugin-raised workbench.* keys even if handed directly,
    //    without resolving them via tryUiText, while preserving non-plugin-raised Host refusals.
    const port = await host.operations();
    assert.ok(port);
    const directPlugin = pluginId("direct-door");
    const directAuthority = { plugin_id: directPlugin, install_id: "direct-inst", kind: "door-op", holds: () => true };
    const makeIntent = (operation_id: string) => ({
      project_id: host.projectId,
      proposal_fingerprint: reviewProposalVersion({ operation_id }),
      operation: {
        operation_id,
        workspace_id: host.workspaceId,
        kind: "door-op",
        writes_workspace: false,
        directory: "/tmp/unused",
        plugin_text: { literal: "Direct" },
      },
      document: {
        kind: "operation" as const,
        title_text: { owner: directPlugin, key: `${directPlugin}.title` },
        action_text: { owner: directPlugin, key: `${directPlugin}.action` },
        fields: [],
      },
    });
    const directSpoof = await port.prepare(makeIntent("direct-spoof-op"), {
      authority: directAuthority,
      isPluginRaised,
      async check() {},
      async execute() {
        throw pluginRaised(new ActionError("direct.spoof", "spoof", {
          kind: "forbidden",
          text_key: "workbench.agent-review.authority-ended",
        }));
      },
    });
    const directSpoofReceipt = await approve(directSpoof.review_id);
    assert.equal(words(directSpoofReceipt.effect_error), en("workbench.prologue.error.operation-failed"));
    assert.notEqual(words(directSpoofReceipt.effect_error), forgedSentence);

    const directHost = await port.prepare(makeIntent("direct-host-op"), {
      authority: directAuthority,
      isPluginRaised,
      async check() {},
      async execute() {
        throw new ActionError("actions.conflict", "Host conflict", {
          text_key: "workbench.plugin-reviews.error.preview-changed",
        });
      },
    });
    const directHostReceipt = await approve(directHost.review_id);
    assert.equal(words(directHostReceipt.effect_error), hostPreviewSentence);
  } finally {
    await host.close();
  }
});

test("P2-1a resolveReviewPlace enforces dir:write for writes_workspace review kinds when explicitly denied while allowing read-only kinds", { timeout: 60_000 }, async t => {
  const host = await openHost(t, { served: true });
  try {
    const executed: string[] = [];
    const name = "dirwrite";
    const id = pluginId(name);
    const own = askerActions(name, executed, host.workspaceId);
    const permissions: PluginManifest["permissions"] = [
      { permission: `${name}:ask`, reason: "Request reviews" },
      { permission: "review:write-op", reason: "Workspace write review" },
      { permission: "review:read-op", reason: "Workspace read-only review" },
    ];
    const manifest: PluginManifest = {
      plugin_uuid: id,
      name,
      publisher: { publisher_id: "example" },
      entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions,
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
      ui: { contributions: [] },
      actions: [...own.definitions],
      reviews: {
        kinds: [
          { kind: "write-op", document: "operation", title_text: { key: `${name}.review.write` }, writes_workspace: true },
          { kind: "read-op", document: "operation", title_text: { key: `${name}.review.read` }, writes_workspace: false },
        ],
      },
    };
    const { install } = host.runtime.install({
      deployment: "local",
      grants: permissions.map(entry => entry.permission),
      definition: { manifest, async start(context) { return { actions: [...own.handlers(context)] }; } },
    });
    await host.runtime.start(install.install_id);
    t.after(async () => { await host.runtime.stop(install.install_id).catch(() => {}); });

    const person = { principal: { kind: "human", entry: "workbench" }, project_id: host.projectId } as const;
    // Enable workspace directoryAccess tracking in UPS, then explicitly deny dir:write for this plugin.
    await host.permissions.setDirectoryAccess(person, host.projectId, host.workspaceId, "read-write");
    const { grantId: writeDenyId } = await host.permissions.recordGrant(person, {
      scope: { kind: "partition", partitionId: host.projectId },
      subjectKey: `plugin:${id}`,
      capability: capability.dirWrite(host.workspaceId),
      origin: "explicit_grant",
      effect: "deny",
    });

    const ask = (kind: "write-op" | "read-op", operation_id: string) =>
      host.asPerson(own.ask, { kind, operation_id }, [`${name}:ask`]);
    const approve = (review_id: string) =>
      host.reviews.respond({ review_id, version: host.reviews.get(review_id)!.reference.version, decision: "approve", actor_id: "web-user" });

    // 1. writes_workspace: true is refused at prepare time when dir:write is explicitly denied.
    await assert.rejects(ask("write-op", "op-write-denied"), { code: "actions.forbidden", text_key: "common.error.forbidden" });
    assert.deepEqual(host.reviews.list(host.projectId), [], "refused write review must not publish a card");

    // 2. writes_workspace: false still passes when only dir:write is denied (dir:read remains allowed).
    const readTicket = await ask("read-op", "op-read-allowed");
    const readReceipt = await approve(readTicket.review_id);
    assert.equal(readReceipt.status, "approved");
    assert.equal(readReceipt.effect_settled, true);
    assert.deepEqual(executed, ["op-read-allowed"]);

    // 3. Revoking the dir:write deny allows prepare; re-denying before approval blocks post-approval execution.
    await host.permissions.revoke(person, writeDenyId);
    const writeTicket = await ask("write-op", "op-write-revoked-later");
    await host.permissions.recordGrant(person, {
      scope: { kind: "partition", partitionId: host.projectId },
      subjectKey: `plugin:${id}`,
      capability: capability.dirWrite(host.workspaceId),
      origin: "explicit_grant",
      effect: "deny",
    });
    const lateReceipt = await approve(writeTicket.review_id);
    assert.equal(lateReceipt.status, "approved");
    assert.equal(lateReceipt.effect_settled, false);
    assert.ok(lateReceipt.effect_error, "post-approval dir:write denial reports an effect error");
    assert.deepEqual(executed, ["op-read-allowed"], "denied write review never executes");
  } finally {
    await host.close();
  }
});
