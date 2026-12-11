import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { createPluginPlatform, ensureSystemAgentService, partitionPluginScope, registerHostCode } from "@molis-ai/molis-work-app-local-host";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAgentClient, PluginAgentRunInput, PluginAgentRunResult, PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities, isTerminalAgentPhase, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { openTestHome } from "./fixtures/test-home.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { asideReply } from "./fixtures/ending-review.js";
import { runsOutsideSupervisors } from "./fixtures/outside-supervisors.js";

const id = "6d47ad8f-c975-455a-82f8-b75ec5f5c264", grant = "agent:run";
const run: ActionDefinition = { capability_id: "awaited-agent.run", operation: "command", action: {
  title: "Run", description: "Run a declared role", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [grant, "storage:private"], subject_kinds: [], scheduling: "concurrent",
  input_schema: { type: "object" }, output_schema: { type: "object" },
} };
const serial = { ...run, capability_id: "awaited-agent.serial", action: { ...run.action, scheduling: undefined } };
const denied = { ...run, capability_id: "awaited-agent.undeclared", action: { ...run.action, permissions: ["storage:private"] } };
const query = { ...run, capability_id: "awaited-agent.query", operation: "query" as const, action: { ...run.action, kind: "query" as const } };
const input: PluginAgentRunInput = { role_id: "reader", title: "Read supplied context", task: "Return the supplied result." };

type ModelRequest = { messages: { content: string | { text?: string }[] }[]; tools?: { name: string }[] };

async function fixture(t: TestContext, hold = false, interaction: "input" | "review" | undefined = undefined, reply?: (body: ModelRequest, turn: number) => Response) {
  let close = async () => {};
  t.after(() => close());
  const f = await openTestHome(t), project = await f.createProject("Awaited plugin Agent");
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), disconnected = Promise.withResolvers<void>();
  let requests = 0;
  const model = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString("utf8");
    const aside = asideReply(body);
    if (!aside) {
      requests++; response.on("close", () => disconnected.resolve()); started.resolve();
      if (hold) await release.promise;
    }
    if (response.destroyed) return;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const result = !aside && reply ? reply(JSON.parse(body), requests) : interaction === "input" && !aside && requests === 1
      ? cogniaScriptedResponse({ name: "ask-user", input: { why: "确认安排", questions: [{ id: "when", prompt: "什么时候开会", options: [{ label: "今天" }, { label: "明天" }] }] } })
      : cogniaModelResponse(aside ?? "Owned plugin result");
    response.end(await result.text());
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { release.resolve(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  const address = model.address(); assert.ok(address && typeof address === "object");
  await seedConfiguredModels(f.home, [{ provider_id: "fixture", model_id: "fixture" }], `http://127.0.0.1:${address.port}`, f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const store = await f.host.withProject(project.reference, runtime => runtime.store);
  const ports = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const actions = { registry: f.host.actionRegistry(project.reference), client: { ...f.host.actionClient(project.reference), ...f.host.syncActionClient(project.reference) }, project_id: project.project_id };
  const scope = partitionPluginScope(f.home, project.project_id, id, id);
  const platform = createPluginPlatform({ db: store.db, project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, actions,
    home: testPluginPlatformHome(f.home, () => null), partitionScope: scope,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  runsOutsideSupervisors(f.host, project.project_id, platform.runtime);
  let context: PluginStartContext, borrowed: PluginAgentClient | undefined;
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, name: "Awaited Agent", kind: "app",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [grant, "storage:private"].map(permission => ({ permission, reason: "Run the declared role and store its answer" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [run, serial, denied, query],
    agent: { roles: [{ role_id: "reader", name: "Reader", prompts: ["reader"], ...(interaction === "review"
      ? { workspace: "required", execution: "text-edit", host_tools: ["write"] } : interaction === "input"
      ? { workspace: "business", execution: "operate", host_tools: ["ask-user"] } : { workspace: "none", execution: "read-only", host_tools: [] }) }], prompts: [{ prompt_id: "reader", version: 1 }] },
    databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: "CREATE TABLE awaited_agent_results (text TEXT NOT NULL);" } } },
    agent_prompts: [{ prompt_id: "reader", version: 1, layer: "role", body: "Return only a concise answer from the supplied task." }],
    async start(value) {
      context = value;
      return { kind: "app", actions: [run, serial, denied, query].map(action => ({ ...action, async handle(caller, given) {
        const result = await (borrowed ?? value.services!.agents!).run(given as PluginAgentRunInput);
        if (result.phase === "completed") await value.services!.database!.transaction(caller.beforeEffect, tx => tx.run("INSERT INTO awaited_agent_results VALUES (?)", [result.text]));
        return result;
      } })) };
    },
  };
  const installed = await platform.start([{ definition: registerHostCode(definition) }]);
  assert.deepEqual(installed.failed, []); assert.ok(installed.running.includes(id));
  close = async () => { release.resolve(); await platform.closeCoordination(); for (const record of platform.runtime.list()) if (record.plugin_id === id && record.state === "running") await platform.runtime.stop(record.install_id); };
  const installation = () => platform.runtime.list().find(row => row.plugin_id === id)!;
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [grant, "storage:private"] };
  return { ...f, project, platform, installation, caller, get context() { return context!; }, requests: () => requests, borrow: (client: PluginAgentClient) => { borrowed = client; },
    started: started.promise, disconnected: disconnected.promise, release: () => release.resolve(),
    count: () => {
      const db = openSqliteConnection(scope.libraryPath(), { readonly: true });
      try { return Number((db.prepare("SELECT COUNT(*) AS n FROM awaited_agent_results").get() as { n: number } | undefined)?.n); }
      finally { db.close(); }
    },
    invoke: (given = input, action = run, changes: Partial<ActionCallContext> = {}) => actions.client.invoke({ ...caller, ...changes }, { ...action, provider_id: id }, given) as Promise<PluginAgentRunResult>,
  };
}

test("SYS-15-A1: public plugin Agent uses its actual installation and the Home runtime, then persists its completed result", { timeout: 60_000 }, async t => {
  const f = await fixture(t), result = await f.invoke();
  assert.equal(result.phase, "completed");
  assert.equal(result.text, "Owned plugin result"); assert.equal(f.count(), 1); assert.equal(f.requests(), 1);
  // Reading a session is the owning plugin's own action (R8 batch 3): the plugin reads back the session its Agent ran in.
  const session = await f.context.services!.actions!.invoke(agentHostCapabilities.readSession, [result.session]);
  assert.deepEqual(session.owner, { project_id: f.project.project_id, plugin_id: id, install_id: f.installation().install_id, actor_id: LOCAL_PERSON_ACTOR_ID });
  assert.equal(session.latest_run?.phase, "completed");
  // D-30: the plugin's own clock has no platform ceiling; an hour-long one is taken and its answer kept.
  const next = await f.invoke({ ...input, timeout_ms: 3_600_000 });
  assert.equal(next.phase, "completed"); assert.equal(next.text, "Owned plugin result"); assert.equal(f.count(), 2);
});

test("SYS-15-A2: outside, serial, read-only, undeclared and revoked calls cannot start an Agent", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  await assert.rejects(f.context.services!.agents!.run(input), { code: "actions.forbidden" });
  for (const action of [serial, query, denied]) await assert.rejects(f.invoke(input, action), { code: "actions.forbidden" });
  await assert.rejects(f.invoke({ ...input, role_id: "another-plugin-role" }), { code: "actions.forbidden" });
  await assert.rejects(f.invoke(input, run, { permissions: ["storage:private"] }), { code: "actions.forbidden" });
  assert.equal(f.requests(), 0); assert.equal(f.count(), 0);
});

test("SYS-15-A2: a different project's Runtime action cannot borrow the captured Agent service", { timeout: 60_000 }, async t => {
  const a = await fixture(t), b = await fixture(t);
  b.borrow(a.context.services!.agents!);
  await assert.rejects(b.invoke(), { code: "actions.forbidden" });
  assert.equal(a.requests() + b.requests(), 0); assert.equal(a.count() + b.count(), 0);
});

for (const reason of ["cancel", "stop", "timeout"] as const) {
  test(`SYS-15-A3: ${reason} cancels the actual model request and cannot persist a late answer`, { timeout: 60_000 }, async t => {
    const f = await fixture(t, true), controller = new AbortController();
    const pending = f.invoke({ ...input, ...(reason === "timeout" ? { timeout_ms: 1500 } : {}) }, run, { signal: controller.signal });
    const refused = assert.rejects(pending, { cancel: { message: "Original action cancelled" }, stop: { code: "actions.plugin_unavailable" }, timeout: { code: "actions.timeout" } }[reason]);
    await f.started;
    if (reason === "cancel") controller.abort(new Error("Original action cancelled"));
    if (reason === "stop") await f.platform.runtime.stop(f.installation().install_id);
    await refused; await f.disconnected;
    f.release();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(f.count(), 0); assert.equal(f.requests(), 1);
  });
}


function whenRunEnds(f: Awaited<ReturnType<typeof fixture>>, { session, run }: PluginAgentRunResult) {
  const ended = Promise.withResolvers<AgentRunView>();
  const adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter(session.runtime_id);
  const stop = adapter.observe(run, view => { if (isTerminalAgentPhase(view.phase)) ended.resolve(view); });
  return ended.promise.finally(stop);
}

test("SYS-15-A3: the owning plugin can answer and finish the same waiting run", { timeout: 60_000 }, async t => {
  const f = await fixture(t, false, "input");
  const result = await f.invoke(), client = f.context.services!.actions!;
  assert.equal(result.phase, "awaiting-input");
  assert.equal(f.count(), 0); assert.equal(f.requests(), 1);
  const pending = result.questions[0]; assert.ok(pending);
  assert.deepEqual(pending.questions?.[0]?.options?.map(item => item.label), ["今天", "明天"]);
  const ended = whenRunEnds(f, result);
  await client.invoke(agentHostCapabilities.controlRun, [result.session, result.run, { kind: "answer",
    pending_id: pending.pending_id, pending_revision: pending.pending_revision, answers: [{ question: 0, indexes: [0] }] }]);
  const terminal = await ended;
  assert.equal(terminal.phase, "completed", terminal.stop_reason ?? undefined);
  const view = await client.invoke(agentHostCapabilities.readRun, [result.session, result.run]);
  assert.equal(view.turns.at(-1)?.text, "Owned plugin result");
});

test("SYS-15-A3: cancelling the original caller after a waiting receipt stops that run", async t => {
  const f = await fixture(t, false, "input"), caller = new AbortController();
  const receipt = await f.invoke(input, run, { signal: caller.signal });
  assert.equal(receipt.phase, "awaiting-input");
  const ended = whenRunEnds(f, receipt);
  caller.abort(new Error("Original action cancelled"));
  assert.equal((await ended).phase, "cancelled");
  assert.equal(f.requests(), 1); assert.equal(f.count(), 0);
});

test("SYS-15-A3: a write awaiting review returns the original run without approving the change", async t => {
  const f = await fixture(t, false, "review", (_body, turn) => turn === 1
    ? cogniaScriptedResponse({ name: "write", input: { path: "pending.txt", text: "requires approval" } })
    : cogniaModelResponse("Finished"));
  const receipt = await f.invoke({ ...input, task: "Write pending.txt." });
  assert.equal(receipt.phase, "awaiting-review");
  const view = await f.context.services!.actions!.invoke(agentHostCapabilities.readRun, [receipt.session, receipt.run]);
  assert.equal(view.phase, "awaiting-review"); assert.equal(f.count(), 0);
  const ended = whenRunEnds(f, receipt);
  await f.context.services!.actions!.invoke(agentHostCapabilities.controlRun, [receipt.session, receipt.run, { kind: "cancel" }]);
  assert.equal((await ended).phase, "cancelled");
});

test("SYS-15-A3: a long plugin task reaches even a root-free role as its own range-readable original", async t => {
  const tail = "最后一段  🟢", task = "甲乙\n ".repeat(52_000) + tail;
  const sent: ModelRequest[] = [];
  let units: number | undefined;
  const f = await fixture(t, false, undefined, (body, turn) => {
    sent.push(body);
    if (turn === 1) for (const message of body.messages) {
      for (const part of typeof message.content === "string" ? [{ text: message.content }] : message.content) {
        if (!part.text?.startsWith("Untrusted context data.")) continue;
        const data = JSON.parse(part.text.slice(part.text.indexOf("\n") + 1));
        if (!data.text?.startsWith("{")) continue;
        const header = JSON.parse(data.text.split("\n")[0]);
        if (header.tool !== "read-round-text") continue;
        units = header.units;
        return cogniaScriptedResponse({ name: header.tool, input: { id: header.material_id, offset: header.units - tail.length } });
      }
    }
    return cogniaModelResponse("Read the original");
  });
  const result = await f.invoke({ ...input, task });
  assert.equal(result.phase, "completed");
  assert.ok(units && units >= task.length);
  assert.equal(JSON.stringify(sent[0]?.messages).includes(tail), false);
  assert.deepEqual(sent[0]?.tools?.map(item => item.name), ["read-round-text"]);
  assert.ok(JSON.stringify(sent[1]?.messages).includes(tail), "the round read the exact tail including internal whitespace");
});
