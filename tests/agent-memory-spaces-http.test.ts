import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ModelProviderStore } from "@molis-ai/molis-work-service-models";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService, workspaceRefFor } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { LocalSqliteStorage, createFileSecretStore, resetSecretStoreCache, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID, memoryActions, MEMORY_UNFILED, type MemoryListResponse } from "@molis-ai/molis-work-contracts/services/memory";
import { grantMcpAction } from "@molis-ai/molis-work-test-kit/local-host-http";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { asideReply } from "./fixtures/background-calls.js";
import { memorySelectionAnswer } from "./fixtures/memory-selection-answer.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { changeMemoryPrefs } from "./fixtures/memory-prefs.js";

const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const SENTINEL = "FROZEN_ACTION_MEMORY_CONVENTION";
interface ProviderRequest {
  tools?: Array<{ name: string; description?: string }>;
  messages: Array<{ role: string; content: string | Array<{ type: string; content?: unknown }> }>;
}

async function until<T>(read: () => T | Promise<T>): Promise<NonNullable<T>> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    assert.ok(Date.now() < deadline, "the production Agent/HTTP path did not reach the expected state");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

// MR-20 / MEM-33: both public read Actions read what the round was bound to when it started, never what was opened since.
for (const readAction of [memoryActions.list, memoryActions.recall]) test(`production Coding ${readAction.capability_id} reads nothing of a project opened to plugins since the round started, and the next round can`, { timeout: 60_000 }, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "agent-memory-actions-"))), directory = join(home, "work");
  const previousBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  const firstRequest = Promise.withResolvers<void>(), releaseFirst = Promise.withResolvers<void>();
  const requests: ProviderRequest[][] = [[], []], providerErrors: unknown[] = [];
  let round = 0, host: MolisWorkLocalHost | undefined, served: Awaited<ReturnType<typeof serveTestHost>> | undefined;
  const provider = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request.setEncoding("utf8")) body += chunk;
      const input = JSON.parse(body) as ProviderRequest;
      const aside = asideReply(body);
      const selection = memorySelectionAnswer(input);
      let reply: Response;
      if (aside) reply = cogniaScriptedResponse(undefined, aside);
      else if (selection) {
        if (round === 0) assert.ok(!body.includes(SENTINEL), "the old Run's selector cannot read a forbidden memory");
        reply = cogniaScriptedResponse({ name: "submit_answer", input: selection });
      }
      else {
        const seen = requests[round]!;
        seen.push(input);
        if (seen.length !== 1) {
          reply = cogniaScriptedResponse(undefined, "检查完成。");
        } else {
          assert.ok(input.tools?.some(tool => tool.name === "read-capability"), "a Coding round reads through the platform's gateway");
          if (round === 0) { firstRequest.resolve(); await releaseFirst.promise; }
          reply = cogniaScriptedResponse({ name: "read-capability", input: { capability_id: readAction.capability_id, provider_id: MEMORY_PROVIDER_ID,
            input: readAction.capability_id !== "memory.list" ? { query: "项目约定" } : round === 0 ? {} : { card_id: MEMORY_UNFILED } } });
        }
      }
      response.writeHead(200, { "content-type": "text/event-stream" }); response.end(await reply.text());
    } catch (error) {
      providerErrors.push(error); firstRequest.resolve(); response.writeHead(500); response.end("Controlled provider failed");
    }
  });
  t.after(async () => {
    releaseFirst.resolve();
    try { await served?.close(); await host?.close(); }
    finally {
      provider.closeAllConnections();
      if (provider.listening) await new Promise<void>(resolve => provider.close(() => resolve()));
      if (previousBackend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
      else process.env.MOLIS_WORK_SECRET_BACKEND = previousBackend;
      resetSecretStoreCache(); await rm(home, { recursive: true, force: true });
    }
  });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address(); assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/v1/messages`;
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home }); catalog.close();
  await mkdir(directory);
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "model-api", displayName: "Local controlled model", token: randomUUID() }));
  withConnectorConnections(home, store => store.assertTarget(connection.connection_id, "model-api", endpoint));
  const database = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try {
    new ModelProviderStore({ db: database.db, secrets: runWithMolisWorkHome(home, () => createFileSecretStore()) }).upsert({
      provider_id: "fixture", display_name: "Local controlled model", base_url: endpoint, api_format: "anthropic-messages",
      credential_ref: connection.credential_ref!, models: [{ model_id: "fixture-model", enabled: true }],
    });
  } finally { database.close(); }
  let withCatalog!: ReturnType<MolisWorkLocalHost["ensureWebCatalog"]>["withCatalog"];
  host = new MolisWorkLocalHost({ homeDirectory: home,
    workspacesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)),
    workspaceFor: projectId => withCatalog({ homeDirectory: home }, catalog => workspaceRefFor(catalog, projectId)),
  });
  withCatalog = host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog;
  served = await serveTestHost(null, { home, host });
  const project = await served.createProject("Run memory action policy", [builtinPluginUuid("coding")]);
  // The run's folder is the project's default working directory, set the way the settings page sets it.
  type Directories = { directories: Array<{ workspace_id: string; default: boolean }>; revision: string };
  const folders = `/projects/${project.project_id}/api/project-settings/directories`, { revision } = await served.web.get<Directories>(folders);
  const set = await served.web.post<Directories>(folders, { change: "set_default", input: { workspace_path: directory, expected_revision: revision } });
  const output = set.directories.find(item => item.default);
  assert.ok(output);
  const action = { capability_id: readAction.capability_id, provider_id: MEMORY_PROVIDER_ID };
  await grantMcpAction(served.web, { clientId: "agent:prologue", projectId: null, action });

  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: [...MEMORY_PERMISSIONS] };
  const memory = bindActionClient(host.actionClient(project.reference), () => person);
  const written = await memory.invoke(memoryActions.write, { kind: "convention", text: `项目约定：每次交付先核对 ${SENTINEL}` });
  assert.equal(written.outcome, "written"); assert.ok(written.memory);
  await memory.invoke(memoryActions.saveReader, { scope: "project", reader: "plugins", allowed: false });
  const before = await memory.invoke(memoryActions.list, {});
  assert.ok(before.items.some(item => item.text.includes(SENTINEL)), "the person can read the actual persisted source before starting either Run");

  // Coding's HTTP entry carries its real running activation into composeAgentHost/startAuthority (PG-051).
  // A direct Host client has no plugin declaration and must not borrow the bundled reader role.
  ensureSystemAgentService(host, home);
  const coding = `/projects/${project.project_id}/api/plugins/${CODING}`;
  const { session } = await served.web.post<{ session: { session_id: string } }>(`${coding}/sessions`, { title: "Memory action snapshot" });
  const web = served.web;
  const start = async () => (await web.post<{ run: AgentRunView }>(`${coding}/sessions/${session.session_id}/runs`, {
    intent: "discuss", task: "请查看项目记忆。", workspace_id: output.workspace_id,
    provider_id: "fixture", model_id: "fixture-model",
  })).run;
  // Coding's real routes call the plugin-only readSession/readRun Actions, including their strict output schemas.
  const read = async (ref: AgentRunRef) => {
    const timeline = await web.get<{ runs: AgentRunView[] }>(`${coding}/sessions/${session.session_id}`);
    const view = timeline.runs.find(item => item.ref.run_id === ref.run_id);
    assert.ok(view, "the public timeline must contain the started Run");
    return view;
  };
  const finish = (ref: AgentRunRef): Promise<AgentRunView> => until(async () => {
    const view = await read(ref);
    return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined;
  });
  const old = await start();
  await firstRequest.promise;
  assert.deepEqual(providerErrors, []);
  const captured = await read(old.ref);
  assert.equal(captured.memory_scene, "coding");
  assert.deepEqual(captured.memory_spaces, ["*"], "the barrier is after this round fixed its spaces");
  await memory.invoke(memoryActions.saveReader, { scope: "project", reader: "plugins", allowed: true });
  releaseFirst.resolve();
  const oldView = await finish(old.ref);
  assert.equal(oldView.phase, "completed", oldView.stop_reason ?? undefined);
  assert.deepEqual(oldView.memory_spaces, ["*"], "the round keeps its spaces after the switch is turned on");
  assert.equal(oldView.memory_scene, "coding");
  assert.ok(oldView.activity.some(item => item.name === "read-capability" && item.target === readAction.capability_id), "the old Run really invoked its selected action");
  const toolResults = (index: number) => requests[index]!.flatMap(request => request.messages.flatMap(message =>
    Array.isArray(message.content) ? message.content.filter(block => block.type === "tool_result") : []));
  assert.ok(toolResults(0).length > 0, "the real action result reached the next HTTP model request");
  if (readAction.capability_id === "memory.list") {
    const answers = toolResults(0).map(block => (JSON.parse(String(block.content)) as Partial<MemoryListResponse>).directory);
    assert.deepEqual(answers.map(one => one?.unfiled), [0], "asked for no card, it is told which there are, and of this one nothing");
  }
  assert.ok(!JSON.stringify(requests[0]).includes(SENTINEL), "turning it on must not disclose to the old round what it was not bound to");
  assert.ok(!JSON.stringify(oldView).includes(SENTINEL), "the old Run's visible tool output must not disclose the source either");

  await changeMemoryPrefs(memory, { scope: "project", preset: "reviewed" });
  await changeMemoryPrefs(memory, { scope: "personal", preset: "reviewed" });
  round = 1;
  const next = await start(), nextView = await finish(next.ref);
  assert.deepEqual(providerErrors, []);
  assert.equal(nextView.phase, "completed", nextView.stop_reason ?? undefined);
  assert.deepEqual(nextView.memory_spaces, ["*", project.project_id]);
  assert.ok(JSON.stringify(requests[1]![0]).includes(SENTINEL), "the next reviewed Run uses its newly captured automatic read permission");
  assert.ok(nextView.activity.some(item => item.name === "read-capability" && item.target === readAction.capability_id && item.state === "completed"), "the new Run must execute the same granted action successfully");
  // A Run's read tool answers with a bounded receipt and budget, never the body (spec「C1 独审后的合同收束」): the body reaches the model
  // only through the Run's Context, which the next assertion checks.
  const receipt = JSON.parse(String(toolResults(1).at(-1)!.content)) as { receiptId?: unknown; outcome?: unknown };
  assert.ok(typeof receipt.receiptId === "string" && (receipt.outcome === "queued" || receipt.outcome === "none"), "the newly authorized read Action answers with its bounded receipt");
  assert.ok(!JSON.stringify(toolResults(1)).includes(SENTINEL), "the read tool's answer carries no memory body");
  assert.ok(JSON.stringify(requests[1]).includes(SENTINEL), "the real next HTTP context carries the authorized memory");
  const after = await memory.invoke(memoryActions.list, {});
  assert.deepEqual(after.items.map(item => [item.memory_id, item.text, item.version]), before.items.map(item => [item.memory_id, item.text, item.version]), "reading neither replaces nor deletes the formal memory");
});
