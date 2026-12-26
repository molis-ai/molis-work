import assert from "node:assert/strict";
import test from "node:test";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  callMcpConnectionTool, connectLocalMcp, connectorLocalActions, connectorProtocolSecrets, createConnectorMcpHost, mcpSessionOwner, type McpSessionOwner, openMcpConnections,
} from "@molis-ai/molis-work-service-connectors/testing";
import {
  connectorManagementActions, type ConnectorProtocolConfiguration, withConnectorConnections, withConnectorProtocols,
} from "@molis-ai/molis-work-service-connectors";
import type { CallPrincipal, PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { hostChildEnvironment, inheritableEnvironment, startupCodeGroup } from "@molis-ai/molis-work-contracts/platform/local-process";
import { runDirectoryPickerCommand } from "../apps/local-host/dist/directory-picker.js";
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";
import { packageAuthor } from "./fixtures/package-author.js";
import { contentBundle } from "./fixtures/content-package.js";

const caller: ActionCallContext = { actor_id: "local-mcp-person", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "connectors:management:write", "mcp:external", "connections:use"] };
const source = `import {createInterface} from 'node:readline';
import {appendFileSync,writeFileSync} from 'node:fs';
if(process.env.ASC_PARENT_PRIVATE||process.env.SERVICE_KEY!=='fixture-local-credential')process.exit(3);
writeFileSync('child-pid',String(process.pid));
for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.id===undefined)continue;let result;
if(m.method==='initialize')result={protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'local-fixture',version:'1.0.0'}};
else if(m.method==='tools/list')result={tools:[{name:'record',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]};
else if(m.method==='tools/call'){appendFileSync('calls.jsonl',JSON.stringify(m.params.arguments)+'\\n');if(m.params.arguments.text==='hold')await new Promise(r=>setTimeout(r,120000));result={content:[{type:'text',text:'Recorded: '+m.params.arguments.text}]};}
else {process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Unsupported'}})+'\\n');continue;}
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');}
`;
function input(home: string) {
  writeFileSync(join(home, "local.mjs"), source);
  return { displayName: "Local notes", launch: { executable: realpathSync(process.execPath), args: ["local.mjs"], cwd: realpathSync(home), environment_names: ["SERVICE_KEY"] },
    environment: { SERVICE_KEY: "fixture-local-credential" } };
}
/** For cases that watch a program by its number: inside Linux's isolation it only knows a number of its own. */
const watched = { isolation: "off" } as const;
/** The calls the program has logged. It writes while this reads: what comes after the last line break is not finished. */
const calls = (home: string) => existsSync(join(home, "calls.jsonl")) ? readFileSync(join(home, "calls.jsonl"), "utf8").split("\n").slice(0, -1).map(line => JSON.parse(line)) : [];
const reference = (id: string) => ({ capability_id: `mcp.connector.${id}.record`, provider_id: `system.connectors#mcp:${id}` });
async function waitFor(check: () => boolean, limit = 5000) { const end = Date.now() + limit; while (!check() && Date.now() < end) await delay(20); assert.equal(check(), true); }

test("ASC-06 ASC-14: actual local stdio setup, discovery and one directory call keep credentials out of metadata and inherited environment", async t => {
  const home = await openTestHome(t), plan = input(home.home);
  const original = process.env.ASC_PARENT_PRIVATE; process.env.ASC_PARENT_PRIVATE = "must-not-inherit";
  try {
    const result = await connectLocalMcp(home.home, { ...plan, launch: { ...plan.launch, ...watched } }, { beforeDispatch() {} });
    assert.equal(result.status, "connected"); assert.equal(result.tools[0]?.name, "record"); assert.deepEqual(calls(home.home), []);
    await home.host.homeActionClient().invoke(caller, connectorManagementActions.check, { connection_id: result.connectionId });
    const output = await home.host.homeActionClient().invoke(caller, reference(result.connectionId), { text: "one approved note" });
    assert.match(JSON.stringify(output), /one approved note/); assert.deepEqual(calls(home.home), [{ text: "one approved note" }]);
    const listed = await home.host.homeActionClient().invoke(caller, connectorManagementActions.list, {});
    assert.doesNotMatch(JSON.stringify(listed), /fixture-local-credential|SERVICE_KEY|must-not-inherit/);
    // D5-01: the program stays open for the connection's next use, and stops as soon as the connection is disabled.
    const pid = Number(readFileSync(join(home.home, "child-pid"), "utf8"));
    assert.doesNotThrow(() => process.kill(pid, 0));
    withConnectorConnections(home.home, store => store.setEnabled(result.connectionId, false));
    await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
  } finally { if (original === undefined) delete process.env.ASC_PARENT_PRIVATE; else process.env.ASC_PARENT_PRIVATE = original; }
});

test("a local program is heard between two calls: a call in the old shape of a tool it changed is not sent, and one that ended is started again", async t => {
  const home = await openTestHome(t), work = realpathSync(home.home), log = () => readFileSync(join(work, "living.log"), "utf8").trim().split("\n");
  // Between calls it does what this test asks for by a file's name. It announces the change, then pings: messages are read in order, so the
  // client's answer to the ping says it has taken in the announcement.
  writeFileSync(join(work, "living.mjs"), `import { appendFileSync, existsSync, rmSync } from "node:fs"; import { createInterface } from "node:readline";
const say = message => console.log(JSON.stringify({ jsonrpc: "2.0", ...message })), note = line => appendFileSync("living.log", line + "\\n"); let grown = existsSync("grown");
note("start");
setInterval(() => { if (existsSync("leave")) { rmSync("leave"); note("left"); process.exit(0); }
  if (existsSync("change")) { rmSync("change"); grown = true; appendFileSync("grown", ""); say({ method: "notifications/tools/list_changed" }); say({ id: "announced", method: "ping" }); } }, 20).unref();
for await (const line of createInterface({ input: process.stdin })) { const { id, method, params } = JSON.parse(line);
  if (id === "announced") note("heard");
  else if (method === "initialize") say({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: "living", version: "1" } } });
  else if (method === "tools/list") { note("list"); say({ id, result: { tools: [{ name: "record", inputSchema: { type: "object", properties: { text: { type: "string" }, ...(grown ? { more: { type: "string" } } : {}) } } }] } }); }
  else if (method === "tools/call") { note(params.arguments.text); say({ id, result: { content: [{ type: "text", text: "done" }] } }); } }`);
  const { connectionId } = await connectLocalMcp(home.home, { displayName: "Living", launch: { executable: realpathSync(process.execPath), args: ["living.mjs"], cwd: work, environment_names: [] }, environment: {} }, { beforeDispatch() {} });
  const record = (text: string) => home.host.homeActionClient().invoke(caller, reference(connectionId), { text });
  const check = () => home.host.homeActionClient().invoke(caller, connectorManagementActions.check, { connection_id: connectionId });
  const tell = (what: "change" | "leave") => writeFileSync(join(work, what), "");
  await check();
  await record("before the change");
  tell("change");
  await waitFor(() => log().includes("heard"), 10_000);
  await assert.rejects(record("in the old shape"), /input schema changed/u);
  assert.equal(log().includes("in the old shape"), false, "refused before it reached the changed tool");
  await check();
  await record("before it leaves");
  assert.ok(openMcpConnections(home.home).includes(connectionId), "held open between calls");
  const starts = () => log().filter(line => line === "start").length, before = starts();
  tell("leave");
  await waitFor(() => log().includes("left"), 10_000);
  // The connection ends once every program it was started with has gone too, up to a second after this one left (the SDK's exit grace;
  // Linux's isolation keeps a helper beside it). Only then is there a call to hold to: the first one starts the program again.
  await waitFor(() => !openMcpConnections(home.home).includes(connectionId), 10_000);
  await record("after it ended");
  assert.equal(log().at(-1), "after it ended");
  assert.equal(starts(), before + 1);
});

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/**
 * A local MCP program that records its pid, starts a program of its own (as npx or uvx would) and records that one's pid too, answers a call
 * with its pid, logs every call it is sent, and holds `hold` until it is ended.
 */
async function groupedConnection(home: { home: string }) {
  const dir = realpathSync(home.home);
  writeFileSync(join(dir, "group.mjs"), `import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
appendFileSync('pids.log',process.pid+'\\n');
const helper=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});appendFileSync('helpers.log',helper.pid+'\\n');
for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.id===undefined)continue;let result;
if(m.method==='initialize')result={protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'group',version:'1'}};
else if(m.method==='tools/list')result={tools:[{name:'record',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]};
else if(m.method==='tools/call'){appendFileSync('calls.log',m.params.arguments.text+'\\n');if(m.params.arguments.text==='hold')await new Promise(r=>setTimeout(r,120000));result={content:[{type:'text',text:'pid '+process.pid}]};}
else {process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Unsupported'}})+'\\n');continue;}
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');}
`);
  const lines = (name: string) => existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").trim().split("\n") : [];
  const pids = (name: string) => lines(name).map(Number);
  const result = await connectLocalMcp(dir, { displayName: "Grouped program", launch: { executable: realpathSync(process.execPath), args: ["group.mjs"], cwd: dir, environment_names: [], ...watched }, environment: {} }, { beforeDispatch() {} });
  assert.equal(result.status, "connected");
  await waitFor(() => pids("helpers.log").length === 1 && !alive(pids("helpers.log")[0]!));
  const id = result.connectionId, pidIn = (output: unknown) => Number(/pid (\d+)/u.exec(JSON.stringify(output))![1]);
  // Sessions of one connection start one at a time, so a program's own helper is the one recorded at the same line.
  const withHelper = (pid: number) => [pid, pids("helpers.log")[pids("pids.log").indexOf(pid)]!];
  return { dir, id, pids, withHelper, sent: () => lines("calls.log"),
    pidFor: async (client: ReturnType<MolisHost["homeActionClient"]>, who: ActionCallContext) => pidIn(await client.invoke(who, reference(id), { text: "who" })),
    /** A call made for a session owner directly, the way the directory makes it for a plugin's call. */
    call: (session: McpSessionOwner, text = "who") => callMcpConnectionTool(dir, id, "record", { text }, { session }),
    pidOf: async (session: McpSessionOwner) => pidIn(await callMcpConnectionTool(dir, id, "record", { text: "who" }, { session })),
    ended: (pids: readonly number[]) => waitFor(() => pids.flatMap(withHelper).every(pid => !alive(pid)), 10_000),
    running: (pids: readonly number[]) => pids.flatMap(withHelper).every(alive),
    disable: () => withConnectorConnections(dir, store => store.setEnabled(id, false)) };
}
type MolisHost = Awaited<ReturnType<typeof openTestHome>>["host"];
/** A call already sent when its session is closed: it may have taken effect, so it reports that with the close's reason as the cause. */
const sentThenClosed = (cause: string) => (error: unknown) =>
  (error as ActionError).code === "actions.outcome_unknown" && (error as ActionError).details?.cause === cause;

test("S-mcp-session-pool projects never share a pooled local MCP program, the person and their assistant do, and disabling ends every program with what it started", async t => {
  const home = await openTestHome(t), g = await groupedConnection(home);
  await home.host.homeActionClient().invoke(caller, connectorManagementActions.check, { connection_id: g.id });
  const [a, b] = [await home.createProject("Project A"), await home.createProject("Project B")];
  const person = await g.pidFor(home.host.homeActionClient(), caller);
  assert.equal(await g.pidFor(home.host.homeActionClient(), { ...caller, audience: "user", principal: { kind: "human", entry: "workbench" } }), person, "the person and their assistant share one program");
  const inA = { ...caller, project_id: a.project_id }, inB = { ...caller, project_id: b.project_id };
  const first = await g.pidFor(home.host.actionClient(a.reference), inA);
  assert.equal(await g.pidFor(home.host.actionClient(a.reference), inA), first, "calls in one project share its program");
  const other = await g.pidFor(home.host.actionClient(b.reference), inB);
  assert.equal(new Set([person, first, other]).size, 3, "another project, and the Home outside any project, each get a program of their own");
  // Who shares is read from the signed principal only, never from the audience or actor id a call names.
  const asClient = (client_id: string, actor_id = caller.actor_id) => {
    const context: ActionCallContext = { ...caller, audience: "mcp", actor_id, principal: { kind: "mcp_client", client_id } };
    return g.pidOf(mcpSessionOwner(context));
  };
  const client = await asClient("client-1");
  assert.equal(await asClient("client-1", "another-actor"), client, "one principal keeps its program whatever actor id its calls name");
  assert.equal(new Set([person, client, await asClient("client-2")]).size, 3, "two principals never share one, even under the same actor id");
  const programs = g.pids("pids.log");
  assert.ok([person, first, other].every(pid => programs.includes(pid)));
  assert.equal(g.pids("helpers.log").length, programs.length, "every program started one of its own");
  g.disable();
  await g.ended(programs);
});

test("S-mcp-session-pool deleting a project ends its MCP programs with what they started, and the Home's and another project's keep running", async t => {
  const home = await openTestHome(t), g = await groupedConnection(home);
  await home.host.homeActionClient().invoke(caller, connectorManagementActions.check, { connection_id: g.id });
  const [a, b] = [await home.createProject("Project A"), await home.createProject("Project B")];
  const inB = { ...caller, project_id: b.project_id };
  const person = await g.pidFor(home.host.homeActionClient(), caller);
  const inA = await g.pidFor(home.host.actionClient(a.reference), { ...caller, project_id: a.project_id });
  const other = await g.pidFor(home.host.actionClient(b.reference), inB);
  await home.web.post(`/api/settings/projects/${a.project_id}/delete`, { delete_confirmed: true, idempotency_key: `mcp-pool-${a.project_id}` });
  await g.ended([inA]);
  assert.equal(g.running([person, other]), true, "the Home's program and project B's, with what they started, keep running");
  assert.equal(await g.pidFor(home.host.actionClient(b.reference), inB), other, "project B keeps its own session");
  assert.equal(await g.pidFor(home.host.homeActionClient(), caller), person, "and the Home its own");
  g.disable();
  await g.ended([person, other]);
});

test("S-mcp-session-pool uninstalling a plugin ends the MCP sessions of its own calls, of the calls it relayed and of the calls another plugin relayed for it in every project, and nobody else's; a call already sent reports the uninstall", async t => {
  const home = await openTestHome(t), g = await groupedConnection(home);
  const [a, b] = [await createPackageProject(home, "Plugin A"), await createPackageProject(home, "Plugin B")];
  const publisher = packageAuthor(), content = contentBundle(publisher);
  await a.install(content);
  await b.install(content);
  // A relayed call carries the relaying plugin's Manifest `plugin_uuid` as `delegated_by` (plugin-action-delegation.ts); the uninstall
  // closes by the installation record's `plugin_id`: the same value, or the relayed session would outlive the uninstall.
  const relayedBy = content.payload.manifest.plugin_uuid;
  assert.ok((await a.overview()).some(row => row.plugin_id === relayedBy), "the installation record carries the Manifest plugin_uuid");
  const at = (project_id: string, extra: Partial<Pick<ActionCallContext, "principal" | "delegated_by">> = {}) => mcpSessionOwner({ project_id, principal: { kind: "assistant" }, ...extra });
  const own = (project_id: string) => at(project_id, { principal: { kind: "plugin", plugin_uuid: relayedBy } });
  const closing = [await g.pidOf(own(a.project_id)), await g.pidOf(own(b.project_id)),
    await g.pidOf(at(a.project_id, { delegated_by: relayedBy })), await g.pidOf(at(b.project_id, { delegated_by: relayedBy, principal: { kind: "mcp_client", client_id: "client-1" } })),
    // Another plugin relaying for the uninstalled one: the session is kept apart under the relaying plugin, and still closes by its subject field.
    await g.pidOf(at(a.project_id, { delegated_by: "5d1c2f8e-7a43-4b6e-9c0d-2e8f1a3b4c5d", principal: { kind: "plugin", plugin_uuid: relayedBy } }))];
  const staying = [await g.pidOf(at(a.project_id)), await g.pidOf(at(b.project_id)),
    await g.pidOf(at(a.project_id, { principal: { kind: "plugin", plugin_uuid: "5d1c2f8e-7a43-4b6e-9c0d-2e8f1a3b4c5d" } })),
    await g.pidOf(at(a.project_id, { delegated_by: "5d1c2f8e-7a43-4b6e-9c0d-2e8f1a3b4c5d" }))];
  assert.equal(new Set([...closing, ...staying]).size, 9, "each plugin, each relay and the person have a session of their own in each project");
  // The handler is attached when the call starts: the call may settle before the uninstall's own work returns.
  const held = assert.rejects(g.call(own(a.project_id), "hold"), sentThenClosed("actions.plugin_unavailable"));
  await waitFor(() => g.sent().includes("hold"));
  await b.uninstall(relayedBy);
  await held;
  await g.ended(closing);
  assert.equal(g.running(staying), true, "the person's sessions and another plugin's, with what they started, keep running");
  assert.equal(await g.pidOf(at(a.project_id)), staying[0]);
  g.disable();
  await g.ended(staying);
});

test("S-mcp-session-pool revoking an MCP grant ends the sessions of the subject it named in the scope it named, the calls a plugin relays for that subject included, an unrelated revocation ends none, and a call already sent reports the revocation and sends nothing more", async t => {
  const home = await openTestHome(t), g = await groupedConnection(home), service = home.host.permissions!.service;
  const [a, b] = [await home.createProject("Project A"), await home.createProject("Project B")];
  const me: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };
  const partition = (project: { project_id: string }) => ({ kind: "partition", partitionId: project.project_id }) as const;
  const revoked = async (scope: ReturnType<typeof partition> | { kind: "home" }, subjectKey: string, capability: string) =>
    service.revoke(me, (await service.recordGrant(me, { scope, subjectKey, capability, origin: "explicit_grant" })).grantId);
  const at = (project_id: string, extra: Partial<Pick<ActionCallContext, "principal" | "delegated_by">> = {}) => mcpSessionOwner({ project_id, principal: { kind: "assistant" }, ...extra });
  const pluginUuid = "5d1c2f8e-7a43-4b6e-9c0d-2e8f1a3b4c5d";
  const client = (client_id: string): CallPrincipal => ({ kind: "mcp_client", client_id });
  const plugin: CallPrincipal = { kind: "plugin", plugin_uuid: pluginUuid }, relayedBy = "8b2e4c6a-1f3d-4e5a-9b7c-0d1e2f3a4b5c";
  const [personA, personB, clientA, clientB, otherClientA, pluginA] = [await g.pidOf(at(a.project_id)), await g.pidOf(at(b.project_id)),
    await g.pidOf(at(a.project_id, { principal: client("client-1") })), await g.pidOf(at(b.project_id, { principal: client("client-1") })),
    await g.pidOf(at(a.project_id, { principal: client("client-2") })), await g.pidOf(at(a.project_id, { principal: plugin }))];
  // What another plugin relays for the person, for client-1 and for the plugin: each kept apart, each closed with the subject it ran for.
  const [relayedPersonA, relayedClientA, relayedPluginA] = [await g.pidOf(at(a.project_id, { delegated_by: relayedBy })),
    await g.pidOf(at(a.project_id, { delegated_by: relayedBy, principal: client("client-1") })), await g.pidOf(at(a.project_id, { delegated_by: relayedBy, principal: plugin }))];
  assert.equal(new Set([personA, personB, clientA, clientB, otherClientA, pluginA, relayedPersonA, relayedClientA, relayedPluginA]).size, 9,
    "different principals, and what a plugin relays for each, never share a program");
  // The person calling under client-1's audience and actor id is still the person: their program, not client-1's, and a revocation of client-1 leaves it.
  const personAsClient = { ...caller, project_id: b.project_id, audience: "mcp" as const, actor_id: "client-1", principal: { kind: "human", entry: "workbench" } as const };
  assert.equal(await g.pidOf(mcpSessionOwner(personAsClient)), personB, "the person under a client's actor id shares the person's program");
  assert.notEqual(personB, clientB, "and not client-1's in the same project");
  await revoked(partition(a), "assistant", "dir:read:notes");
  await revoked({ kind: "home" }, `plugin:${pluginUuid}`, "network:example.com");
  assert.equal(g.running([personA, personB, clientA, clientB, pluginA, relayedPersonA, relayedClientA, relayedPluginA]), true, "a revocation of something no MCP session uses ends none");
  // The handler is attached when the call starts: the call may settle before the revocation's own work returns.
  const held = assert.rejects(g.call(at(a.project_id), "hold"), sentThenClosed("actions.forbidden"));
  await waitFor(() => g.sent().includes("hold"));
  await revoked(partition(a), "assistant", "mcp:external");
  await held;
  await g.ended([personA, relayedPersonA]);
  assert.equal(g.running([personB, clientA, clientB, pluginA, relayedClientA, relayedPluginA]), true, "the person's session in another project, a client's and a plugin's keep running");
  await revoked(partition(b), `plugin:${pluginUuid}`, `action:mcp.connector.${g.id}.record`);
  assert.equal(g.running([pluginA, relayedPluginA]), true, "a plugin's revocation in project B leaves its sessions in project A");
  await revoked({ kind: "home" }, `plugin:${pluginUuid}`, `mcp-tool:${g.id}:record`);
  await g.ended([pluginA, relayedPluginA]);
  // A relayed call already sent when client-1 loses its grant: its program ends, the call reports the revocation, and nothing more reaches the server.
  const relayedHeld = assert.rejects(g.call(at(a.project_id, { delegated_by: relayedBy, principal: client("client-1") }), "hold"), sentThenClosed("actions.forbidden"));
  await waitFor(() => g.sent().filter(text => text === "hold").length === 2);
  const sentBefore = g.sent();
  await revoked({ kind: "home" }, "mcp_client:client-1", "mcp:external");
  await relayedHeld;
  await g.ended([clientA, clientB, relayedClientA]);
  assert.deepEqual(g.sent(), sentBefore, "the revoked call sends nothing after the revocation");
  assert.equal(g.running([personB, otherClientA]), true, "revoking one client's grant ends that principal's programs, relayed ones included, not the person's under its actor id nor another client's");
  g.disable();
  await g.ended([personB, otherClientA]);
});

test("ASC-15 ASC-17 ASC-19: a failed local update preserves the working configuration; stale revisions cannot start a replacement", async t => {
  const home = await openTestHome(t), plan = input(home.home);
  const result = await connectLocalMcp(home.home, plan, { beforeDispatch() {} });
  const original = withConnectorConnections(home.home, store => store.require(result.connectionId));
  writeFileSync(join(home.home, "bad.mjs"), "process.stderr.write('fixture-local-credential');process.exit(3);");
  await assert.rejects(connectLocalMcp(home.home, { ...plan, connectionId: result.connectionId, expectedRevision: original.updated_at,
    launch: { ...plan.launch, args: ["bad.mjs"] } }, { beforeDispatch() {} }), error => error instanceof ActionError
      && error.code === "connector.mcp.provider" && error.text_key === "workbench.connectors.error.local-failed-isolated"
      && !error.message.includes("fixture-local-credential") && !JSON.stringify(error).includes("fixture-local-credential"));
  assert.deepEqual(withConnectorConnections(home.home, store => store.require(result.connectionId)), original);
  await home.host.homeActionClient().invoke(caller, connectorManagementActions.check, { connection_id: result.connectionId });
  await home.host.homeActionClient().invoke(caller, reference(result.connectionId), { text: "old remains usable" });
  withConnectorConnections(home.home, store => store.rename(result.connectionId, "Renamed"));
  let dispatched = false;
  await assert.rejects(connectLocalMcp(home.home, { ...plan, connectionId: result.connectionId, expectedRevision: original.updated_at }, { beforeDispatch() { dispatched = true; } }), { code: "connector.connection.invalid" });
  assert.equal(dispatched, false); assert.deepEqual(calls(home.home), [{ text: "old remains usable" }]);
});

test("S-36 ASC-25: revoked or cancelled local setup never commits, and disabled connections stop their actual child", async t => {
  const home = await openTestHome(t), plan = input(home.home);
  await assert.rejects(connectLocalMcp(home.home, plan, { beforeDispatch() { throw new ActionError("actions.forbidden", "Revoked", { text_key: "" }); } }), { code: "actions.forbidden" });
  assert.equal(existsSync(join(home.home, "child-pid")), false);
  const controller = new AbortController(); let checks = 0;
  await assert.rejects(connectLocalMcp(home.home, plan, { signal: controller.signal, beforeDispatch() { if (++checks === 2) controller.abort(); } }), { name: "AbortError" });
  assert.equal(withConnectorConnections(home.home, store => store.list().length), 0); assert.deepEqual(calls(home.home), []);
  const result = await connectLocalMcp(home.home, plan, { beforeDispatch() {} });
  await home.host.homeActionClient().invoke(caller, connectorManagementActions.check, { connection_id: result.connectionId });
  const running = home.host.homeActionClient().invoke(caller, reference(result.connectionId), { text: "hold" });
  // Already sent, so its outcome is unknown; the cause is the disabling, not a server or OAuth fault.
  const refused = assert.rejects(running, { code: "actions.outcome_unknown", details: { cause: "connector.mcp.disconnected" } }); await waitFor(() => calls(home.home).length === 1, 10_000);
  const pid = Number(readFileSync(join(home.home, "child-pid"), "utf8"));
  withConnectorConnections(home.home, store => store.setEnabled(result.connectionId, false));
  await refused; await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 10_000);
  await assert.rejects(home.host.homeActionClient().invoke(caller, reference(result.connectionId), { text: "must not run" }), { code: "actions.connection_unavailable" });
  assert.deepEqual(calls(home.home), [{ text: "hold" }]);
});

// C-06's one block list (horizontal/runtime-host/src/local-executable.ts): a variable that makes an interpreter or loader run or load named
// code as soon as it starts, without the program asking for it. One row per name. A declared name is upper case here (the launch schema), so
// the case-insensitive `npm_config_*` row lives in the terminal test, where an inherited lower-case one can occur.
const STARTUP_CODE_VARIABLES = ["LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH", "LUA_INIT", "LUA_INIT_5_4",
  "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE", "BASH_ENV", "ENV", "ZDOTDIR", "GCONV_PATH", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS",
  "PERL5OPT", "RUBYOPT", "PYTHONSTARTUP", "DOTNET_STARTUP_HOOKS", "CORECLR_ENABLE_PROFILING", "COR_ENABLE_PROFILING", "PHPRC", "PHP_INI_SCAN_DIR",
  "NPM_CONFIG_SCRIPT_SHELL", "NPM_CONFIG_NODE_OPTIONS", "NPM_CONFIG_USERCONFIG", "NPM_CONFIG_GLOBALCONFIG", "NPM_CONFIG_PREFIX", "NPM_CONFIG_GIT",
  "NPM_CONFIG_NODE_GYP", "SHELLOPTS", "PS4", "BASH_FUNC_LS", "JAVA_OPTS", "GRADLE_OPTS", "MAVEN_OPTS", "MAVEN_DEBUG_OPTS", "MAVEN_ARGS", "OPENSSL_CONF",
  "OPENSSL_MODULES", "OPENSSL_ENGINES", "PYTHONPATH", "PYTHONHOME", "PYTHONUSERBASE", "RUBYLIB", "PYTHONWARNINGS", "PYTHONPYCACHEPREFIX",
  "DOTNET_ROOT", "NODE_REPL_EXTERNAL_MODULE", "PNPM_CONFIG_SCRIPT_SHELL", "PNPM_CONFIG_NODE_OPTIONS", "PNPM_CONFIG_PNPMFILE", "PNPM_CONFIG_GLOBAL_PNPMFILE",
  "PNPM_CONFIG_NPM_PATH", "YARN_PLUGINS", "YARN_INJECT_ENVIRONMENT_FILES", "BUN_OPTIONS", "BUN_BE_BUN", "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
  // The redirect group (`@molis-ai/molis-work-contracts/platform/local-process`): an inherited one is the person's and is kept, but a launch
  // may not declare one.
  "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS", "GIT_EXEC_PATH",
  "RUSTFLAGS", "RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER", "CARGO_BUILD_RUSTC_WRAPPER", "CARGO_HOME", "COREPACK_HOME", "COREPACK_NPM_REGISTRY",
  "YARN_YARN_PATH", "YARN_RC_FILENAME", "GOFLAGS", "GOENV", "GOTOOLCHAIN", "GRADLE_USER_HOME", "PROMPT_COMMAND", "HOME", "USERPROFILE", "HOMEDRIVE",
  "HOMEPATH", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_CONFIG_DIRS", "XDG_DATA_HOME", "XDG_DATA_DIRS", "XDG_STATE_HOME", "XDG_CACHE_HOME", "YARN_GLOBAL_FOLDER", "YARN_CACHE_FOLDER", "YARN_PNP_UNPLUGGED_FOLDER", "BUN_INSTALL",
  "BUN_INSTALL_CACHE_DIR", "BUN_INSTALL_GLOBAL_DIR", "BUN_INSTALL_BIN"];
// A runtime family's other names (search paths and settings: JAVA_HOME, NODE_PATH, NPM_CONFIG_REGISTRY…) are not on C-06's list, but a
// declaration is refused them by family, new names included (the person chose to keep the whole family refused, 2026-12-03). One or more per family.
const RUNTIME_FAMILY_SETTINGS = ["CLASSPATH", "JAVA_HOME", "JDK_HOME", "PYTHONIOENCODING", "PERL5LIB", "RUBY_YJIT_ENABLE", "NODE_PATH",
  "NODE_EXTRA_CA_CERTS", "DOTNET_ADDITIONAL_DEPS", "PHP_BINARY", "LUA_PATH", "NPM_CONFIG_REGISTRY", "NPM_CONFIG_CACHE"];
// The fixture's own key goes along, and every name gets a value node itself accepts, so a launch that got past the rule would start and
// write child-pid.
const withVariable = (plan: ReturnType<typeof input>, name: string) => ({ ...plan, launch: { ...plan.launch, environment_names: ["SERVICE_KEY", name] },
  environment: { ...plan.environment, [name]: "--no-warnings" } });
/** The refusal names the variable, in its details and in what the person reads, and says why. */
const refusedFor = (name: string) => (error: unknown) => error instanceof ActionError && error.code === "connector.mcp.configuration"
  && error.details?.variable === name && error.text_args?.name === name
  && error.text_key === "workbench.settings-connector-local.error.startup-code-variable";

test("C-06 S-36 a local launch declaring a name on C-06's list is refused by that name, on launch and on preparing, before any program starts", async t => {
  const home = await openTestHome(t), plan = input(home.home);
  for (const name of STARTUP_CODE_VARIABLES) await t.test(name, async () => {
    await assert.rejects(connectLocalMcp(home.home, withVariable(plan, name), { beforeDispatch() {} }), refusedFor(name));
    assert.equal(existsSync(join(home.home, "child-pid")), false);
    await assert.rejects(home.host.homeActionClient().invoke(caller, connectorLocalActions.prepare, { display_name: "Startup code", source: { kind: "executable", executable: plan.launch.executable },
      args: plan.launch.args, cwd: plan.launch.cwd, environment_names: [name] }), { code: "connector.mcp.configuration", details: { variable: name } });
  });
});

// A server a plugin declares (Feishu/Lark) starts the same way, from an environment its declaration builds: the start itself refuses a name
// on the list, so no declaration can hand one to a child.
test("C-06 S-36 the official stdio start refuses a name on C-06's list by that name, before any program starts", async t => {
  const home = await openTestHome(t);
  for (const name of STARTUP_CODE_VARIABLES) await t.test(name, async () => {
    const marker = join(home.home, `official-started-${name}`);
    const host = createConnectorMcpHost({ declaredLaunch: launch => ({ command: launch.command,
      args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`], env: { OFFICIAL_APP_ID: "fixture-app", [name]: "--no-warnings" } }) });
    await assert.rejects(host.startMcpConnection(home.home, { serviceId: "feishu", displayName: "Tenant", clientId: "fixture-app", clientSecret: "fixture-secret", origin: "http://localhost:19357" }), refusedFor(name));
    assert.equal(existsSync(marker), false, "no child was started");
  });
});

// A Host that is killed or crashes cannot close the local MCP programs it started: each ends with it, together with whatever it started
// itself, whether or not a Host starts again (C-09). The programs of another Host of the same Home are not touched.
test("C-09 local MCP programs end with the Host that started them, however it ends, helpers included; another Host's program keeps running", { skip: process.platform === "win32" }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-mcp-killed-"))), running: ChildProcess[] = [];
  t.after(() => { for (const host of running) host.kill("SIGKILL"); rmSync(home, { recursive: true, force: true }); });
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  // A program that starts a helper of its own, as `npx` does, says both ids and stays although its input ends.
  writeFileSync(join(home, "server.mjs"), `import{spawn}from"node:child_process";import{createInterface}from"node:readline";
const helper=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});setInterval(()=>{},1000);
for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.id===undefined)continue;
process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:m.method==="initialize"?{protocolVersion:m.params.protocolVersion,capabilities:{},serverInfo:{name:"s",version:"1"}}:{pids:[process.pid,helper.pid]}})+"\\n");}`);
  const script = `const { createMcpClient } = await import(process.argv[1]); const home = process.argv[2], client = createMcpClient({ privatePaths: () => [] });
for (const isolation of ["if-available", "off"]) { const session = await client.openProgram(home, { executable: process.execPath, args: ["server.mjs"], cwd: home, environment: {}, isolation, max_message_chars: 1e6, authorize: () => ({ assertCurrent() {} }) });
  console.log(JSON.stringify((await session.request("pids", {})).pids)); }
setInterval(() => {}, 1000);`;
  const start = async () => {
    const host = spawn(process.execPath, ["--input-type=module", "-e", script, import.meta.resolve("@molis-ai/molis-work-service-agent-host"), home], { stdio: ["ignore", "pipe", "inherit"] });
    running.push(host);
    const pids: number[] = [];
    for await (const line of createInterface({ input: host.stdout })) if (pids.push(...JSON.parse(line) as number[]) === 4) break;
    // Inside Linux's isolation a program sees numbers of its own, so only the ones started outside it can be watched there.
    return { host, pids: process.platform === "linux" ? pids.slice(2) : pids };
  };
  const [killed, other] = [await start(), await start()];
  assert.ok([...killed.pids, ...other.pids].every(alive));
  killed.host.kill("SIGKILL");
  await waitFor(() => !killed.pids.some(alive), 10_000);
  assert.ok(other.pids.every(alive), "another Host's programs keep running");
});

// What a started program inherits. A program whose command and arguments the platform fixes (a language server, the npm that installs
// one, the browser, `open`) loses only the Host's own MOLIS_WORK_* settings, the *_SECRET values it holds and the provider keys it reads
// itself; one whose command or added variables a caller decides also loses C-06's launch group and relative PATH entries, and keeps the
// redirect group (the person's home and configuration directories among it), the person's own.
test("C-06 S-36 an inherited environment loses the Host's own settings, secrets and provider keys; a caller-decided launch also loses the launch group and relative PATH entries, and keeps the redirect group", () => {
  const grouped = STARTUP_CODE_VARIABLES.filter(name => startupCodeGroup(name) === null);
  assert.deepEqual(grouped, [], "every name on the list is in a group");
  const launch = STARTUP_CODE_VARIABLES.filter(name => startupCodeGroup(name) === "launch");
  const redirect = STARTUP_CODE_VARIABLES.filter(name => startupCodeGroup(name) === "redirect");
  assert.ok(launch.includes("NODE_OPTIONS") && redirect.includes("NPM_CONFIG_USERCONFIG") && redirect.includes("GIT_CONFIG_GLOBAL") && redirect.includes("HOME")
    && redirect.includes("XDG_CONFIG_HOME"));
  const hostOnly = ["MOLIS_WORK_HOME", "molis_work_port", "GITHUB_SECRET", "api_secret", "MINIMAX_API_KEY", "TYPESAFE_API_KEY", "typesafe_api_key"];
  const source: Record<string, string> = { PATH: "/usr/bin:bin:./tools:/opt/person/bin", ...Object.fromEntries(hostOnly.map(name => [name, "s"])) };
  for (const name of STARTUP_CODE_VARIABLES) source[name] = `value-of-${name}`;
  source.npm_config_userconfig = "/person/.npmrc";
  const fixed = hostChildEnvironment(source);
  for (const name of hostOnly) assert.equal(fixed[name], undefined, name);
  for (const name of [...STARTUP_CODE_VARIABLES, "PATH", "npm_config_userconfig"]) assert.equal(fixed[name], source[name], name);
  const decided = inheritableEnvironment(source, { delimiter: ":" });
  for (const name of [...hostOnly, ...launch]) assert.equal(decided[name], undefined, name);
  for (const name of [...redirect, "npm_config_userconfig"]) assert.equal(decided[name], source[name], name);
  assert.equal(decided.PATH, "/usr/bin:/opt/person/bin");
});

// Yarn Berry (every `.yarnrc.yml` setting is also `YARN_<SNAKE_CASE>`) and Bun, read against their own documentation: the ones that make
// them load or run code as they start, and the ones that point them at another configuration, cache or home.
const YARN_BUN_LAUNCH = ["YARN_PLUGINS", "YARN_INJECT_ENVIRONMENT_FILES", "BUN_OPTIONS", "BUN_BE_BUN", "BUN_RUNTIME_TRANSPILER_CACHE_PATH"];
const YARN_BUN_REDIRECT = ["YARN_YARN_PATH", "YARN_RC_FILENAME", "YARN_GLOBAL_FOLDER", "YARN_CACHE_FOLDER", "YARN_PNP_UNPLUGGED_FOLDER", "BUN_INSTALL",
  "BUN_INSTALL_CACHE_DIR", "BUN_INSTALL_GLOBAL_DIR", "BUN_INSTALL_BIN"];

test("C-06 S-36 Yarn's and Bun's variables that load or run code as they start are in the launch group: a caller may not hand one in and an inherited one is dropped", () => {
  for (const name of YARN_BUN_LAUNCH) for (const spelled of [name, name.toLowerCase()]) assert.equal(startupCodeGroup(spelled), "launch", spelled);
  const decided = inheritableEnvironment(Object.fromEntries(YARN_BUN_LAUNCH.map(name => [name, `value-of-${name}`])), { delimiter: ":" });
  for (const name of YARN_BUN_LAUNCH) assert.equal(decided[name], undefined, name);
});

test("C-06 S-36 Yarn's and Bun's variables that point them at another configuration, cache or home are in the redirect group: a caller may not hand one in and an inherited one is the person's", () => {
  for (const name of YARN_BUN_REDIRECT) for (const spelled of [name, name.toLowerCase()]) assert.equal(startupCodeGroup(spelled), "redirect", spelled);
  const source = Object.fromEntries(YARN_BUN_REDIRECT.map(name => [name, `value-of-${name}`]));
  const decided = inheritableEnvironment(source, { delimiter: ":" });
  for (const name of YARN_BUN_REDIRECT) assert.equal(decided[name], source[name], name);
});

// A platform program started by the Host itself (here the system folder window's runner, one of the fixed programs: osascript, zenity,
// powershell, plutil, otool, launchctl, ps, security, the material helper) actually receives the scrubbed environment, not the Host's own.
test("C-06 S-36 a program the platform fixes itself starts without the Host's own settings, secrets and provider keys", async () => {
  const planted = { MOLIS_WORK_FIXTURE_SETTING: "host-only", FIXTURE_SECRET: "host-only", MINIMAX_API_KEY: "host-only", TYPESAFE_API_KEY: "host-only", FIXTURE_PERSON_SETTING: "kept" };
  const original = Object.fromEntries(Object.keys(planted).map(name => [name, process.env[name]]));
  Object.assign(process.env, planted);
  try {
    const result = await runDirectoryPickerCommand(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env))"]);
    assert.equal(result.code, 0);
    const env = JSON.parse(result.stdout) as Record<string, string>;
    for (const name of ["MOLIS_WORK_FIXTURE_SETTING", "FIXTURE_SECRET", "MINIMAX_API_KEY", "TYPESAFE_API_KEY"]) assert.equal(env[name], undefined, name);
    assert.equal(Object.keys(env).some(name => name.toUpperCase().startsWith("MOLIS_WORK_")), false, "no MOLIS_WORK_* setting reaches the child");
    assert.equal(env.FIXTURE_PERSON_SETTING, "kept", "the person's own setting is kept");
  } finally {
    for (const [name, value] of Object.entries(original)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});

test("S-36 a local launch declaring a runtime family's search path or setting is refused, on launch and on preparing, before any program starts", async t => {
  const home = await openTestHome(t), plan = input(home.home);
  for (const name of RUNTIME_FAMILY_SETTINGS) await t.test(name, async () => {
    await assert.rejects(connectLocalMcp(home.home, withVariable(plan, name), { beforeDispatch() {} }), { code: "connector.mcp.configuration" });
    assert.equal(existsSync(join(home.home, "child-pid")), false);
    await assert.rejects(home.host.homeActionClient().invoke(caller, connectorLocalActions.prepare, { display_name: "Runtime setting", source: { kind: "executable", executable: plan.launch.executable },
      args: plan.launch.args, cwd: plan.launch.cwd, environment_names: [name] }), { code: "connector.mcp.configuration" });
  });
});

test("C-06 S-36 a setting a person declares reaches the program, as does a credential they name *_SECRET; one the Host inherits does not", async t => {
  const home = await openTestHome(t), plan = input(home.home);
  writeFileSync(join(home.home, "env.mjs"), "import {writeFileSync} from 'node:fs';writeFileSync('child-env',JSON.stringify(process.env));await import('./local.mjs');\n");
  const declared = { SERVICE_REGION: "fixture-region", SERVICE_SECRET: "fixture-declared-secret" };
  const original = process.env.HOST_INHERITED_SECRET; process.env.HOST_INHERITED_SECRET = "must-not-inherit";
  try {
    const result = await connectLocalMcp(home.home, { ...plan, launch: { ...plan.launch, args: ["env.mjs"], environment_names: ["SERVICE_KEY", ...Object.keys(declared)] },
      environment: { ...plan.environment, ...declared } }, { beforeDispatch() {} });
    assert.equal(result.status, "connected");
    const env = JSON.parse(readFileSync(join(home.home, "child-env"), "utf8")) as Record<string, string>;
    for (const [name, value] of Object.entries(declared)) assert.equal(env[name], value, name);
    assert.equal(env.HOST_INHERITED_SECRET, undefined, "an inherited *_SECRET is dropped");
    assert.ok((env.PATH ?? "").split(":").every(directory => directory.startsWith("/")), "PATH keeps absolute entries only");
  } finally { if (original === undefined) delete process.env.HOST_INHERITED_SECRET; else process.env.HOST_INHERITED_SECRET = original; }
});

test("S-36 ASC-14: local launch rejects a relative executable before executing", async t => {
  const home = await openTestHome(t), plan = input(home.home);
  await assert.rejects(connectLocalMcp(home.home, { ...plan, launch: { ...plan.launch, executable: "node" } }, { beforeDispatch() {} }), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.local-invalid" });
  assert.equal(existsSync(join(home.home, "child-pid")), false);
});

// C-06 (specs/slimming-and-unified-permissions/spec.md §1.3): a local launch is the one door where a person's setup names a program and
// its arguments, and it starts with no shell (`shell: false`): every argument reaches the program as it was written, and none of a
// shell's separators, pipes, substitutions, redirections or globs is read. Asserted on the child's own argv and on the files a shell
// would have left behind.
test("C-06 S-36 a local launch hands its arguments to the program as they are: no shell reads `;`, `|`, `&&`, `$( )`, backticks, `>` or `*`", async t => {
  const home = await openTestHome(t), plan = input(home.home);
  writeFileSync(join(home.home, "argv.mjs"), "import {writeFileSync} from 'node:fs';writeFileSync('child-argv',JSON.stringify(process.argv.slice(2)));await import('./local.mjs');\n");
  const hostile = ["; touch semicolon", "| touch piped", "&& touch chained", "$(touch substituted)", "`touch backticked`", "> redirected", "*"];
  const result = await connectLocalMcp(home.home, { ...plan, launch: { ...plan.launch, args: ["argv.mjs", ...hostile] } }, { beforeDispatch() {} });
  assert.equal(result.status, "connected");
  assert.deepEqual(JSON.parse(readFileSync(join(home.home, "child-argv"), "utf8")), hostile, "each argument arrived as one literal string");
  for (const left of ["semicolon", "piped", "chained", "substituted", "backticked", "redirected"])
    assert.equal(existsSync(join(home.home, left)), false, `${left}: no shell ran the text`);
});

test("RAC-1351 credential-looking names that are not on C-06's list still launch and are discovered", async t => {
  const home = await openTestHome(t), plan = input(home.home);
  const accepted = { ...plan, launch: { ...plan.launch, environment_names: ["SERVICE_KEY", "NPM_TOKEN", "PHOTO_API_KEY"] },
    environment: { ...plan.environment, NPM_TOKEN: "fixture-npm-token", PHOTO_API_KEY: "fixture-photo-key" } };
  const result = await connectLocalMcp(home.home, accepted, { beforeDispatch() {} });
  assert.equal(result.status, "connected");
  assert.equal(existsSync(join(home.home, "child-pid")), true, "the child started despite the credential-looking names");
  assert.deepEqual(result.tools.map(tool => tool.name), ["record"]);
});

test("RAC-1352 a stored local connection carrying a name on C-06's list is refused on launch by both the management check and its registered tool, before any child starts", async t => {
  const home = await openTestHome(t), plan = input(home.home);
  const connected = await connectLocalMcp(home.home, plan, { beforeDispatch() {} });
  // Read it once while the configuration is still valid, so its tool is registered; the launch below is a real second launch.
  await home.host.homeActionClient().invoke(caller, connectorManagementActions.check, { connection_id: connected.connectionId });
  const childPid = join(home.home, "child-pid");
  assert.equal(existsSync(childPid), true, "the checked connection launched once");
  rmSync(childPid);
  // The stored connection predates the rule: give it a name on the list and its stored value the way an older setup would have.
  const readProtocol = () => withConnectorProtocols(home.home, store => store.get<ConnectorProtocolConfiguration & { launch: { environment_names: string[] } }>(connected.connectionId));
  const beforeProtocol = readProtocol();
  const beforeSecrets = connectorProtocolSecrets(home.home, connected.connectionId).get("environment");
  const launch = beforeProtocol?.launch;
  assert.ok(launch, "the stored protocol config exists");
  withConnectorProtocols(home.home, store => store.save({ ...beforeProtocol!, launch: { ...launch, environment_names: [...launch.environment_names, "NPM_CONFIG_SCRIPT_SHELL"] } } as ConnectorProtocolConfiguration));
  const values = JSON.parse(beforeSecrets ?? "{}") as Record<string, string>;
  connectorProtocolSecrets(home.home, connected.connectionId).put("environment", JSON.stringify({ ...values, NPM_CONFIG_SCRIPT_SHELL: "/tmp/old-shell" }));
  const storedProtocol = readProtocol();
  const storedSecrets = connectorProtocolSecrets(home.home, connected.connectionId).get("environment");
  const storedConnection = withConnectorConnections(home.home, store => store.require(connected.connectionId));
  // 先红：改正则之前这两条路都会真的拉起子进程（把新名字放行），所以两条「没有新子进程」都会先红。
  const checked = await home.host.homeActionClient().invoke(caller, connectorManagementActions.check, { connection_id: connected.connectionId })
    .then(() => undefined, (error: unknown) => error);
  assert.equal(existsSync(childPid), false, "the management check starts no child");
  assert.ok(checked instanceof ActionError, "the management check is refused");
  assert.equal(checked.code, "connector.mcp.configuration");
  // Each path proves the refusal changed nothing on its own: the management check's own inspection observations are not one of the three.
  assert.deepEqual(calls(home.home), [], "the management check reaches no business call");
  assert.deepEqual(readProtocol(), storedProtocol, "the management check leaves the stored protocol configuration unchanged");
  assert.deepEqual(connectorProtocolSecrets(home.home, connected.connectionId).get("environment"), storedSecrets,
    "the management check leaves the stored credential value unchanged");
  assert.deepEqual(withConnectorConnections(home.home, store => store.require(connected.connectionId)), storedConnection,
    "the management check leaves the connection record unchanged");
  const called = await home.host.homeActionClient().invoke(caller, reference(connected.connectionId), { text: "must not run" })
    .then(() => undefined, (error: unknown) => error);
  assert.equal(existsSync(childPid), false, "the registered tool starts no child either");
  assert.ok(called instanceof ActionError, "the tool call is refused");
  assert.equal(called.code, "actions.connection_unavailable", "the tool call sees the wrapper's code; the inner refusal is the declared configuration one");
  assert.deepEqual(calls(home.home), [], "no business tool call reached the child");
  assert.deepEqual(readProtocol(), storedProtocol, "the stored protocol configuration is unchanged");
  assert.deepEqual(connectorProtocolSecrets(home.home, connected.connectionId).get("environment"), storedSecrets, "the stored credential value is unchanged");
  assert.deepEqual(withConnectorConnections(home.home, store => store.require(connected.connectionId)), storedConnection, "the connection record is unchanged");
});
