import { agentPrompt, declarationsOf, bodiesOf } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAgentClient, PluginAgentStartInput, PluginAgentWork, PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openTestHome } from "./fixtures/test-home.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { asideReply } from "./fixtures/background-calls.js";
import { grantPartitionFixture } from "./fixtures/home-runtime.js";

const id = "6d47ad8f-c975-455a-82f8-b75ec5f5c264", grant = "agent:run";
const run: ActionDefinition = { capability_id: "awaited-agent.run", operation: "command", action: {
  title: "Run", description: "Run a declared role", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [grant, "storage:private"], subject_kinds: [], scheduling: "concurrent",
  input_schema: { type: "object" }, output_schema: { type: "object" },
} };
/** Reads how the work stands, and keeps what it said once it is done. */
const collect: ActionDefinition = { ...run, capability_id: "awaited-agent.collect", action: { ...run.action, permissions: ["storage:private"] } };
const input: PluginAgentStartInput = { request_id: "first", role: "reader", title: "Read supplied context", task: "Return the supplied result." };

type ModelRequest = { messages: { content: string | { text?: string }[] }[]; tools?: { name: string }[] };

async function fixture(t: TestContext, hold = false, reply?: (body: ModelRequest, turn: number) => Response) {
  const contexts = new Map<string, PluginStartContext>();
  let borrowed: PluginAgentClient | undefined;
  const definition: PluginDefinition = { manifest: { prompts: declarationsOf([agentPrompt("reader", "Return only a concise answer from the supplied task.", { layer: "role" })]), plugin_uuid: id, name: "Awaited Agent",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [grant, "storage:private"].map(permission => ({ permission, reason: "Run the declared role and store its answer" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [run, collect],
    agent: { roles: [{ role_id: "reader", name: "Reader", prompts: ["reader"], execution: "read-only", host_tools: [] }] },
    databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: "CREATE TABLE awaited_agent_results (text TEXT NOT NULL);" } } },
    prompt_bodies: bodiesOf([agentPrompt("reader", "Return only a concise answer from the supplied task.", { layer: "role" })]),
    async start(value) {
      contexts.set(value.project_id!, value);
      return { actions: [{ ...run, handle: async (_caller, given) => (borrowed ?? value.services!.agents!).start(given as PluginAgentStartInput) }, { ...collect, async handle(_caller, given) {
        const work = await value.services!.agents!.read((given as { id: string }).id);
        if (work.state === "succeeded") await value.services!.database!.transaction(tx => tx.run("INSERT INTO awaited_agent_results VALUES (?)", [work.reply]));
        return work;
      } }] };
    },
  };
  const f = await openTestHome(t, { host: { pluginFixtures: { project: [definition] } } });
  const project = await f.createProject("Awaited plugin Agent");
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
    const result = !aside && reply ? reply(JSON.parse(body), requests) : cogniaModelResponse(aside ?? "Owned plugin result");
    response.end(await result.text());
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { release.resolve(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  const address = model.address(); assert.ok(address && typeof address === "object");
  await seedConfiguredModels(f.home, [{ provider_id: "fixture", model_id: "fixture" }], `http://127.0.0.1:${address.port}`, f.withCatalog);
  const { platform, install } = await grantPartitionFixture(f.host, project, id);
  const context = contexts.get(project.project_id);
  assert.ok(context);
  const scope = partitionPluginScope(f.home, project.project_id, id, id);
  const installation = () => platform.runtime.get(install.install_id);
  const client = f.host.actionClient(project.reference);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [grant, "storage:private"] };
  return { ...f, project, platform, installation, caller, context, requests: () => requests, borrow: (client: PluginAgentClient) => { borrowed = client; },
    started: started.promise, disconnected: disconnected.promise, release: () => release.resolve(),
    count: () => {
      const db = openSqliteConnection(scope.libraryPath(), { readonly: true });
      try { return Number((db.prepare("SELECT COUNT(*) AS n FROM awaited_agent_results").get() as { n: number } | undefined)?.n); }
      finally { db.close(); }
    },
    start: async (given: Partial<PluginAgentStartInput> = {}, changes: Partial<ActionCallContext> = {}) => (await client.invoke({ ...caller, ...changes }, { ...run, provider_id: id }, { ...input, ...given }) as { id: string }).id,
    collect: (work: string) => client.invoke(caller, { ...collect, provider_id: id }, { id: work }) as Promise<PluginAgentWork>,
    over: async (work: string) => { let at: PluginAgentWork | undefined; await until(async () => (at = await client.invoke(caller, { ...collect, provider_id: id }, { id: work }) as PluginAgentWork).state !== "running"); return at!; },
  };
}

test("SYS-15-A1: the call that asked has answered, and may be cancelled; the plugin takes what came of it up in a later call and keeps it", { timeout: 60_000 }, async t => {
  const f = await fixture(t, true), asking = new AbortController(), work = await f.start({}, { signal: asking.signal });
  await f.started;
  asking.abort(new Error("The page was closed"));
  assert.deepEqual(await f.collect(work), { state: "running", reply: null, open: null });
  assert.equal(f.count(), 0);
  f.release();
  assert.deepEqual(await f.over(work), { state: "succeeded", reply: "Owned plugin result", open: null });
  assert.deepEqual([f.count(), f.requests()], [1, 1]);
});

test("SYS-15-A2: nothing starts outside a call of the plugin's, without its permission, or through the service of another project", { timeout: 60_000 }, async t => {
  const a = await fixture(t), b = await fixture(t);
  await assert.rejects(a.context.services!.agents!.start(input), { code: "actions.forbidden" });
  await assert.rejects(a.start({}, { permissions: ["storage:private"] }), { code: "actions.forbidden" });
  b.borrow(a.context.services!.agents!);
  await assert.rejects(b.start(), { code: "actions.forbidden" });
  assert.equal(a.requests() + b.requests(), 0); assert.equal(a.count() + b.count(), 0);
});

test("SYS-15-A3: C-09 the plugin's activation ends, by nobody closing its project: the model request goes with it and no late answer is kept", { timeout: 60_000 }, async t => {
  const f = await fixture(t, true), work = await f.start();
  await f.started;
  await f.platform.runtime.stop(f.installation().install_id);
  await f.disconnected;
  f.release();
  await assert.rejects(f.collect(work), { code: "actions.missing" });
  assert.equal(f.count(), 0); assert.equal(f.requests(), 1);
});

test("SYS-15-A3: a long plugin task reaches even a root-free role as its own range-readable original", async t => {
  const tail = "最后一段  🟢", task = "甲乙\n ".repeat(52_000) + tail;
  const sent: ModelRequest[] = [];
  let units: number | undefined;
  const f = await fixture(t, false, (body, turn) => {
    sent.push(body);
    if (turn === 1) for (const message of body.messages) {
      for (const part of typeof message.content === "string" ? [{ text: message.content }] : message.content) {
        if (!part.text?.startsWith("Untrusted context data.")) continue;
        const data = JSON.parse(part.text.slice(part.text.indexOf("\n") + 1));
        if (!data.text?.startsWith("{")) continue;
        const header = JSON.parse(data.text.split("\n")[0]);
        // The task's own original: what else the round opens with (the capability directory) is far shorter.
        if (header.tool !== "read-round-text" || header.units < task.length) continue;
        units = header.units;
        return cogniaScriptedResponse({ name: header.tool, input: { id: header.material_id, offset: header.units - tail.length } });
      }
    }
    return cogniaModelResponse("Read the original");
  });
  assert.equal((await f.over(await f.start({ task }))).state, "succeeded");
  assert.ok(units && units >= task.length);
  assert.equal(JSON.stringify(sent[0]?.messages).includes(tail), false);
  // A root-free read-only role gets the reader for its long task, as a reader of the project the read gateway, and the look-up of memories every round has; no folder tool.
  assert.deepEqual(sent[0]?.tools?.map(item => item.name).sort(), ["find-capabilities", "list-memories", "read-capability", "read-round-text"]);
  assert.ok(JSON.stringify(sent[1]?.messages).includes(tail), "the round read the exact tail including internal whitespace");
});
