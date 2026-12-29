import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID, MEMORY_UNFILED, memoryActions, type MemoryRecallResponse } from "@molis-ai/molis-work-contracts/services/memory";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { MolisWorkServer, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { serveTestHost } from "./fixtures/test-home.js";
import { allowClientActions } from "./fixtures/mcp-client-grants.js";
import { memoryUses } from "./fixtures/memory-uses.js";

/** What the server answers to tools/list and tools/call, as far as this test reads it. */
interface McpResult { tools: Array<{ name: string }>; isError?: boolean; content: Array<{ text: string }> }

// Decision 19 (specs/archive/repository-anti-corruption, W2-03): the MCP audience of memory stays, and this is the use case that goes through the
// person's grant (the client's switch in the space it calls from, which only the person's own settings write, batch 113 BLIND-14) the way a
// real external client meets it: nothing is visible or callable before the switch is on, only `memory.recall` reaches an MCP client, what it
// reads follows the person's memory switches, and turning the client off (or memory.recall off) takes the tool away.
const RECALL_TOOL = "molis_work_v1_action_memory.recall", WORKING = "system.assistant/conversation/working";

test("an external MCP client reads memory only through the person's grant for memory.recall, by the person's switches, and loses it when the grant is revoked", { timeout: 240_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-memory-mcp-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const servers: MolisWorkServer[] = [];
  let served: Awaited<ReturnType<typeof serveTestHost>> | undefined;
  t.after(async () => { for (const server of servers) await server.close(); await served?.close(); await host.close(); await rm(home, { recursive: true, force: true }); });
  served = await serveTestHost(null, { home, host });
  const withHostCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  const project = await withHostCatalog({ homeDirectory: home }, async catalog => {
    const created = await catalog.createProject({ display_name: "Memory MCP", actor_id: LOCAL_PERSON_ACTOR_ID });
    return catalog.getProject(created.project_id);
  });
  ensureSystemAgentService(host, home, withHostCatalog);
  const projectId = project.project_id;
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId });
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...MEMORY_PERMISSIONS] };
  const asPerson = bindActionClient(host.actionClient(reference), () => person);
  await asPerson.invoke(memoryActions.write, { text: "本项目的周报先写风险", kind: "convention" });
  await asPerson.invoke(memoryActions.write, { spaces: ["*"], text: "我的周报先写风险再写进展", kind: "preference", card_id: WORKING });

  const connect = (runtimeId: string) => {
    const server = new MolisWorkServer("runtime", { databasePath: reference.storage_key, projectId, webBaseUrl: "http://127.0.0.1:4173" },
      { homeDirectory: home, runtimeContext: { runtime_id: runtimeId, stable_work_context_id: `session-${runtimeId}`, host_declares_stable: true } }, host);
    servers.push(server);
    const rpc = async (method: string, params: object) => ((await server.handleMessage({ jsonrpc: "2.0", id: 1, method, params }) as { result: McpResult }).result);
    return {
      tools: async () => (await rpc("tools/list", {})).tools.map((tool: { name: string }) => tool.name) as string[],
      call: (name: string, args: object) => rpc("tools/call", { name, arguments: args }),
    };
  };
  const codex = connect("codex"), stranger = connect("stranger");
  const answered = async (args: object) => {
    const result = await codex.call(RECALL_TOOL, args);
    assert.equal(result.isError, false, JSON.stringify(result));
    return JSON.parse(result.content[0].text) as MemoryRecallResponse;
  };
  // As the tool says of itself: the directory first, then each card it names, and what is on none.
  const recalled = async () => {
    const told = await answered({});
    assert.deepEqual(told.items, [], "the directory brings no memory");
    if (told.state === "off") return told;
    const named = [...told.directory!.cards.map(card => card.card_id), ...(told.directory!.unfiled ? [MEMORY_UNFILED] : [])];
    const opened = await Promise.all(named.map(card_id => answered({ card_id })));
    return { ...told, items: opened.flatMap(one => one.items) };
  };
  // The person's switch for the client in the project, as the settings page records it; memory.recall is a Home action, so a call from the
  // project is answered by that project's switch.
  const record = (on: boolean) => served!.web.post<{ client_switch: boolean }>("/api/settings/mcp/actions", { client_id: "runtime:codex", project_id: projectId, client_switch: on });

  // Before a grant the client sees nothing of memory, and a call by name is refused without leaking a memory.
  assert.equal((await codex.tools()).some(name => name.includes("memory.")), false, "declaring an MCP audience grants nothing");
  const refused = await codex.call(RECALL_TOOL, { card_id: MEMORY_UNFILED });
  assert.equal(refused.isError, true);
  assert.doesNotMatch(JSON.stringify(refused), /先写风险/);

  // What an MCP client can be granted of memory is memory.recall and nothing else: listing everything, writing and managing stay closed to it.
  const mcpCaller: ActionCallContext = { actor_id: "runtime:codex", project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:codex" }, permissions: [] };
  const inspected = (await host.inspectActions(mcpCaller, reference)).filter(view => view.provider.provider_id === MEMORY_PROVIDER_ID);
  assert.deepEqual(inspected.map(view => [view.capability_id, view.action.permissions]), [["memory.recall", ["memory:recall"]]]);

  assert.equal((await record(true)).client_switch, true);
  assert.deepEqual((await codex.tools()).filter(name => name.includes("memory.")), [RECALL_TOOL], "only memory.recall appears; list, write and manage never do");
  assert.equal((await stranger.tools()).includes(RECALL_TOOL), false, "another client holds no grant");
  assert.equal((await stranger.call(RECALL_TOOL, { card_id: MEMORY_UNFILED })).isError, true);

  // The client reads the project's memories; the person's own stay out until the person switches that on for external AI clients.
  const readBy = (scope: "personal" | "project", allowed: boolean) => asPerson.invoke(memoryActions.saveReader, { scope, reader: "mcp_clients", allowed });
  const projectOnly = await recalled();
  assert.deepEqual(projectOnly.items.map(item => [item.spaces, item.text]), [[[projectId], "本项目的周报先写风险"]]);
  assert.deepEqual(projectOnly.directory, { cards: [], unfiled: 1 }, "MR-21: nor is it told of a card with nothing on it for this client");
  assert.equal(projectOnly.reason, null);
  await readBy("personal", true);
  const both = await recalled();
  assert.deepEqual(both.items.map(item => item.spaces).sort(), [["*"], [projectId]].sort());
  assert.equal(both.reason, null);
  await readBy("project", false);
  const personalOnly = await recalled();
  assert.deepEqual(personalOnly.items.map(item => item.spaces), [["*"]], "the project switch for external clients holds");
  await readBy("personal", false);
  const off = await recalled();
  assert.deepEqual([off.state, off.reason, off.items], ["off", "memory.off", []]);
  await readBy("personal", true);
  await readBy("project", true);

  // Who is asking comes from the connection, never from the arguments: claims the arguments name are dropped before the recall (W1-b),
  // so the answer is the connection's own, the same as without them.
  const forged = await codex.call(RECALL_TOOL, { card_id: MEMORY_UNFILED, consumer: "ui", actor_id: "web-user", project_id: "other" });
  assert.equal(forged.isError, false, JSON.stringify(forged));
  const returned = await recalled();
  assert.deepEqual((JSON.parse(forged.content[0].text) as MemoryRecallResponse).items.map(item => item.memory_id), returned.items.filter(item => item.spaces.includes(projectId)).map(item => item.memory_id));
  assert.equal(returned.items.length, 2);
  assert.deepEqual((await asPerson.invoke(memoryActions.list, {})).items.map(item => item.last_used), [null, null],
    "MEM-30: returning a tool result does not prove an external client sent it to a model");
  assert.deepEqual(memoryUses(home), []);

  // Turning the client off takes the tool away at once and the next call is refused; turning it on again restores it (C-09).
  const takenAway = async (why: string) => {
    assert.equal((await codex.tools()).includes(RECALL_TOOL), false, why);
    const revoked = await codex.call(RECALL_TOOL, { card_id: MEMORY_UNFILED });
    assert.equal(revoked.isError, true, why);
    assert.match(JSON.stringify(revoked), /mcp\.tool_unknown/, why);
    assert.doesNotMatch(JSON.stringify(revoked), /先写风险/, why);
  };
  assert.equal((await record(false)).client_switch, false);
  await takenAway("the switch turned off");
  await record(true);
  assert.equal((await recalled()).items.length, 2, "turning it on again restores it");
  // The person turns memory.recall alone off for this client (an explicit deny, kept at the Home where the action works): it beats the switch.
  const recall = { capability_id: memoryActions.recall.capability_id, provider_id: MEMORY_PROVIDER_ID, action: { scope: "home" as const } };
  await allowClientActions(host, "runtime:codex", projectId, [recall], false);
  await takenAway("memory.recall turned off");
  await allowClientActions(host, "runtime:codex", projectId, [recall]);
  assert.equal((await recalled()).items.length, 2, "turning it on again restores it");
});
