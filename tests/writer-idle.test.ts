import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hostDependencyCheck, openHomePluginStore, openProjectVersionStores, PartitionPeers, partitionPluginScope, registerHostCode,
  servicePermission, startPartitionPluginInstance } from "@molis-ai/molis-work-app-local-host";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { LOCAL_PERSON_ACTOR_ID, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReviewReceipt, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingManifest, createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { createGitPlugin, gitManifest, type PreparedWriterDirectory, type WriterIntegrationView } from "@molis-ai/molis-work-plugin-git";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { knowledgeModelWriter } from "../apps/local-host/dist/knowledge-actions.js";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { runsOutsideSupervisors } from "./fixtures/outside-supervisors.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { serveTestHost } from "./fixtures/test-home.js";

// Run the two plugin definitions in the test process. They share a Kernel for their own actions; the Home still owns
// the model, agent sessions, workspace reads, restricted Git executor and the person's review decisions.
async function writerPlugins(f: Awaited<ReturnType<typeof gitHomeHost>>) {
  const { host, home, reference, projectId } = f;
  const store = await host.withProject(reference, runtime => runtime.store);
  const local = pluginActions(store, projectId), client = host.actionClient(reference), check = hostDependencyCheck(host.client(reference));
  const own = (ref: ActionReference) => [gitManifest, codingManifest].some(m => m.actions?.some(a => a.capability_id === ref.capability_id));
  let beforeFile: (() => Promise<void>) | undefined;
  const actions: Parameters<typeof startPartitionPluginInstance>[0]["actions"] = { ...local, client: {
    ...client, ...host.syncActionClient(reference),
    discoverOne: async (caller, ref) => own(ref) ? local.client.discoverOne(caller, ref) : client.discoverOne(caller, ref),
    async invoke(caller, ref, input) {
      if (ref.capability_id === workspaceReadActions.file.capability_id && beforeFile) {
        const run = beforeFile; beforeFile = undefined;
        await run();
      }
      return (own(ref) ? local.client : client).invoke(caller, ref, input);
    },
  } };
  const ports = { store, ...openProjectVersionStores(store), projectId, actorId: LOCAL_PERSON_ACTOR_ID, homeDirectory: home, actions,
    servicePermits: servicePermission(() => host.permissions?.service, projectId),
    dependencyCheck: (ref: ActionReference) => own(ref) ? { available: true as const } : check(ref) };
  const peers = new PartitionPeers(), installs = openHomePluginStore(home);
  const instances: Awaited<ReturnType<typeof startPartitionPluginInstance>>[] = [];
  async function close() {
    for (const instance of instances.reverse()) await instance.stop();
    installs.db.close();
  }
  try {
    for (const definition of [createGitPlugin(), createCodingPlugin()]) {
      const scope = partitionPluginScope(home, projectId, definition.manifest.plugin_uuid, installIdentity(definition.manifest));
      const instance = await startPartitionPluginInstance(ports, scope, [{ definition: registerHostCode(definition) }], installs.db, peers);
      instances.push(instance);
      runsOutsideSupervisors(host, projectId, instance.platform.runtime);
    }
    const router = instances[1]!.platform.router();
    const dispatch = (method: "GET" | "POST", path: string, body?: unknown) =>
      router.dispatch({ method, pathname: `/api/plugins/${codingManifest.plugin_uuid}${path}`, actor_id: LOCAL_PERSON_ACTOR_ID, body });
    return { close, beforeFile(run: () => Promise<void>) { beforeFile = run; }, dispatch,
      async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
        const result = await dispatch(method, path, body);
        assert.equal(result?.status, 200, JSON.stringify(result?.body));
        return result!.body as T;
      } };
  } catch (error) { await close(); throw error; }
}

test("a Host knowledge call leaves integration and approval open; a second writer blocks the entire read", { timeout: 60_000 }, async t => {
  const f = await gitHomeHost(t, { plugins: [], pluginManifests: [codingManifest, gitManifest], host: { completeText: undefined } });
  const { web } = await serveTestHost(t, { home: f.home, host: f.host });
  const card = Promise.withResolvers<void>(), writer = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  await connectorAssistantModel(t, f.home, async (_body, turn) => {
    if (turn > 1) { writer.resolve(); await release.promise; }
    return "Done.";
  }, undefined, f.withCatalog, { beforeKnowledgeReply: () => { card.resolve(); return release.promise; } });
  const plugins = await writerPlugins(f);
  const approve = async (review_id: string) => {
    const request = f.agent.agentHost.reviews.get(review_id);
    assert.ok(request);
    const { receipt } = await web.post<{ receipt: AgentReviewReceipt }>(`/projects/${f.projectId}/api/agent/reviews/decide`,
      { review_id, version: request.reference.version, decision: "approve" });
    assert.equal(receipt.effect_settled, true);
  };
  const start = async (title: string, task: string, intent: string, worktree_id?: string) => {
    const { session } = await plugins.call<{ session: { session_id: string } }>("POST", "/sessions", { title });
    const path = `/sessions/${session.session_id}`;
    const { run } = await plugins.call<{ run: { ref: AgentRunRef } }>("POST", path + "/runs",
      { task, intent, workspace_id: f.workspaceId, worktree_id, provider_id: "setup-fixture", model_id: "fixture" });
    return { path, ref: run.ref };
  };
  let organizing: Promise<unknown> | undefined;
  try {
    const writers = `/workspaces/${f.workspaceId}/writers`;
    const prepared = await plugins.call<{ review_id: string; directory: { worktree_id: string } }>("POST", writers, { operation_id: randomUUID() });
    await approve(prepared.review_id);
    const { directories } = await plugins.call<{ directories: PreparedWriterDirectory[] }>("GET", writers);
    const tree = directories.find(d => d.worktree_id === prepared.directory.worktree_id);
    assert.ok(tree);
    const target = join(f.repo, "README.md");
    await writeFile(target, "Output edit\n");
    await writeFile(join(tree.canonical_path, "README.md"), "Worktree edit\n");
    const round = await start("Merge resolution", "Inspect the worktree", "discuss", tree.worktree_id);
    const adapter = f.agent.agentHost.adapter("prologue");
    await untilSetup(async () => (await adapter.read(round.ref)).phase === "completed" ? true : undefined, "the worktree round completes");
    const route = `${round.path}/worktrees/${tree.worktree_id}/integration`;

    // Dispatch the background job at the file read instead of relying on the search index's timer.
    plugins.beforeFile(async () => {
      const write = knowledgeModelWriter(f.home);
      assert.ok(write);
      organizing = write({ title: "Merge resolution", summary: "", text: "Inspect the worktree\nDone.", sections: [] }, t.signal);
      await Promise.race([card.promise, organizing.then(() => assert.fail("the model reply should still be held"))]);
    });
    const first = await plugins.call<WriterIntegrationView>("GET", route);
    assert.ok(organizing);
    const second = await plugins.call<WriterIntegrationView>("GET", route);
    const conflict = ({ files }: WriterIntegrationView) => {
      const file = files.find(file => file.path.join("/") === "README.md");
      assert.ok(file?.conflict && file.revision, JSON.stringify(file ?? files));
      return { path: file.path, revision: file.revision };
    };
    const selected = conflict(first);
    assert.deepEqual(conflict(second), selected);
    const resolution = "Resolved\n";
    const { review_id } = await plugins.call<{ review_id: string }>("POST", route, { operation_id: randomUUID(),
      files: [{ ...selected, resolution }] });
    assert.equal(await readFile(target, "utf8"), "Output edit\n");
    await approve(review_id);
    assert.equal(await readFile(target, "utf8"), resolution);

    // A different session starts editing the output while this read is between the two sides of README.
    const reading = Promise.withResolvers<void>();
    plugins.beforeFile(() => { reading.resolve(); return writer.promise; });
    const view = plugins.dispatch("GET", route);
    await Promise.race([reading.promise, view.then(() => assert.fail("expected the output file read"))]);
    const editing = await start("Another writer", "Edit the output", "edit");
    const refused = await view;
    const editor = await adapter.read(editing.ref);
    assert.equal(editor.frozen.execution, "text-edit");
    assert.equal(editor.frozen.directory?.canonical_path, f.repo);
    assert.equal(refused?.status, 409, JSON.stringify(refused?.body));
    assert.equal((refused?.body as { code: string }).code, "agent.session_busy");
    release.resolve();
    await untilSetup(async () => (await adapter.read(editing.ref)).phase === "completed" ? true : undefined, "the editor completes");
  } finally {
    writer.resolve(); release.resolve();
    try { await organizing; } finally { await plugins.close(); }
  }
});
