// S-agent-network (115-2, decision 106): while the person has the network off for a project or a conversation, none of its AI work reaches out.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, actionReachesNetwork, LOCAL_PERSON_ACTOR_ID, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentNetworkState } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { createRoundNetwork, createRoundState, followNetworkCommands } from "@molis-ai/molis-work-service-agent-host/testing";
import { get as httpGet } from "node:http";
import { agentNetworkActions, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { connectorCliActions, connectorLocalActions, connectorSetupExecuteAction } from "@molis-ai/molis-work-service-connectors/testing";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { commandRounds, ROUND_ACTION } from "./fixtures/command-round.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { openTestHome } from "./fixtures/test-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { DEVELOPMENT_PACKAGE_HOSTS } = await import(requireSdk.resolve("@prologue/sdk/node"));
const PROJECT = "project-network", person = (project_id: string) => ({ principal: { kind: "human" as const, entry: "workbench" as const }, project_id });

test("only the person turns AI work's network off or on", async () => {
  const permissions = testPermissionService(), heard: string[] = [];
  permissions.onRevoked(event => heard.push(`${event.scopeKey} ${event.capability}`));
  assert.equal(permissions.agentNetworkOpen(PROJECT), true, "on until the person turns it off");
  for (const open of [false, true]) {
    for (const principal of [{ kind: "plugin", plugin_uuid: randomUUID() }, { kind: "assistant" }, { kind: "mcp_client", client_id: "runtime:test" }, { kind: "system" }] as const) {
      await assert.rejects(permissions.setAgentNetwork({ principal, project_id: PROJECT }, PROJECT, open), { code: "actions.forbidden", details: { floor: "C-05" } }, principal.kind);
    }
    assert.equal(permissions.agentNetworkOpen(PROJECT), true);
  }
  await permissions.setAgentNetwork(person(PROJECT), PROJECT, false);
  assert.deepEqual([permissions.agentNetworkOpen(PROJECT), permissions.agentNetworkOpen("project-elsewhere")], [false, true], "only that project's");
  assert.deepEqual(heard, [`partition:${PROJECT} trust:agent-network`], "turning it off is heard at once, so what uses it stops");
  await permissions.setAgentNetwork(person(PROJECT), PROJECT, true);
  assert.equal(permissions.agentNetworkOpen(PROJECT), true);
});

test("with the network off a command that names it is refused without asking, in this turn, a later one, a branch and after a restart", { timeout: 60_000 }, async t => {
  const f = await commandRounds(t), project = f.owner.project_id;
  const install = { executable: "npm", argv: ["install"], grants: { network: true } };
  const first = await f.start("Begin", [{ text: "Ready." }]);
  assert.equal((await f.next(first)).view?.phase, "completed");
  const session = { runtime_id: "prologue", session_id: first.session_id }, talk = () => f.adapter.conversation!;
  const refused = async (what: string, where?: typeof session) => {
    const { review, view } = await f.next(await f.start("Install the dependencies", [install, { text: "Done." }], where ? { session: where } : {}));
    assert.equal(review, undefined, `${what}: nobody is asked`);
    assert.equal(view?.phase, "completed", `${what}: ${view?.stop_reason}`);
    assert.match(f.requests.at(-1)!, /The person turned the network off for this conversation/, what);
    assert.deepEqual(f.queue.list(project), [], `${what}: no approval was even prepared`);
  };
  await talk().setNetwork(session, "off");
  assert.equal((await talk().read(session)).network, "off");
  await refused("a later turn", session);
  // Neither the efficient workspace nor its automatic downloads get past the switch.
  await f.permissions.setProjectTrustTier(person(project), project, "workspace-auto");
  await refused("the efficient workspace", session);
  await f.permissions.setProjectTrustTier(person(project), project, "cautious");
  const branch = await talk().fork(session);
  await refused("a branch", branch);
  const next = await talk().continue(session);
  assert.equal((await talk().read(next)).network, "off");
  await f.restart();
  await refused("the continued session after a restart", next);

  // The project's switch covers every conversation of it, whatever the conversation's own says.
  await talk().setNetwork(next, "on");
  await f.permissions.setAgentNetwork(person(project), project, false);
  await refused("the project's switch", next);
  await refused("a new conversation of the project");
});

test("a conversation offline takes its sub-tasks along, empties the command relay and stops the command using it", async () => {
  const permissions = testPermissionService(), state = createRoundState();
  const root = (id: string) => ({ kind: "authorized-root" as const, id, revision: 1 }), owner = { project_id: PROJECT, plugin_id: "p", install_id: "i", actor_id: "person" };
  const saved = new Map<string, any>([["talk", { owner }], ["child", { owner, parent_run: { session_id: "talk", run_id: "run-talk" } }], ["other", { owner }],
    // A part "talk" handed to a role, opened while "talk" was offline once, a helper of that part, and a part of a board nobody is known to have.
    ["part", { owner, handed_from: { board: "board-talk", role_id: "r", as: null }, network_off: true }], ["helper", { owner, parent_run: { session_id: "part", run_id: "run-part" } }], ["lost", { owner, handed_from: { board: "gone", role_id: "r", as: null } }],
    // A part another plugin took, and a helper of it there.
    ["taken", { owner, handed_from: { board: "board-talk", role_id: "r", as: null, taken_as: "r" } }], ["taken-helper", { owner, parent_run: { session_id: "taken", run_id: "run-taken" } }]]);
  for (const id of saved.keys()) { state.runRoots.set(`run-${id}`, root(`root-${id}`)); state.runSessions.set(`run-${id}`, id); }
  const cancelled: string[] = [], ending = new Map<string, () => void>();
  let sandboxed = true;
  const node = { runCommand: ({ commandId }: { commandId: string }) => new Promise(resolve => { ending.set(commandId, () => resolve({})); }),
    startBackgroundCommand: async ({ commandId }: { commandId: string }) => ({ commandId }), waitBackgroundCommand: () => new Promise(() => {}),
    cancelCommand: async (id: string) => { cancelled.push(id); ending.get(id)?.(); return true; } };
  const commands = followNetworkCommands(node as never, () => sandboxed, state);
  const network = createRoundNetwork({ permissions, state, commands, sandboxed: () => sandboxed, conversationOf: board => board === "board-talk" ? "talk" : undefined,
    index: { peek: (id: string) => saved.get(id), read: async (id: string) => saved.get(id), update: async (id: string, change: (value: any) => void) => { change(saved.get(id)); } } as never });
  const run = (id: string, commandId: string, network?: boolean) => commands.host.runCommand({ commandId, rootRef: root(`root-${id}`), ...(network ? { grants: { network } } : {}) } as never);
  const tool = (session: string, toolName: string, input: unknown = {}) => network.toolVerdict({ event: "tool-before", toolName, input, origin: { session, run: `run-${session}` } } as never).kind;

  assert.deepEqual(["talk", "child", "part", "helper", "other", "unknown", "lost"].map(id => network.open(id)), [true, true, true, true, true, false, false], "a session with no record has no network, nor one whose conversation cannot be told");
  assert.deepEqual(network.commandHosts(root("root-child")), DEVELOPMENT_PACKAGE_HOSTS);
  assert.deepEqual(network.commandHosts(root("root-nowhere")), [], "a folder of no running turn reaches nothing");
  // It has a page there: turned off on it, it is off with its helper, and the conversation that handed it out goes on.
  await network.setConversation("taken", false);
  assert.deepEqual(["talk", "part", "taken", "taken-helper"].map(id => network.open(id)), [true, true, false, false]);
  await network.setConversation("taken", true);
  const running = [run("talk", "talk-net", true), run("child", "child-net", true), run("part", "part-net", true), run("helper", "helper-net", true), run("other", "other-net", true), run("talk", "talk-local")];
  await network.setConversation("talk", false);
  assert.deepEqual(cancelled.sort(), ["child-net", "helper-net", "part-net", "talk-net"], "its networked commands and those of its sub-tasks and parts stop; local ones and other conversations go on");
  assert.deepEqual(["talk", "child", "part", "helper", "other"].map(id => network.commandHosts(root(`root-${id}`)).length > 0), [false, false, false, false, true]);
  await network.setConversation("taken", true);
  assert.deepEqual(await Promise.all(["talk", "part", "helper", "taken", "taken-helper", "other"].map(id => network.switchedOff(id))), [true, true, true, true, true, false], "what was taken elsewhere cannot open what the conversation it works for closed");
  assert.throws(() => network.assertOpen("child"), { code: "agent.review_not_permitted", text_key: "workbench.agent-network.error.off" });
  for (const session of ["talk", "child", "part"]) {
    for (const [name, input] of [["run-command", { grants: { network: true } }], ["mcp:server/search"], ["read-mcp-resource"], ["list-mcp-resources"]] as const) assert.equal(tool(session, name, input), "deny", `${session} ${name}`);
    for (const [name, input] of [["run-command", { executable: "node" }], ["run-command", { grants: { paths: [{ path: "/tmp/x", access: "write" }] } }], ["read"], ["write"]] as const) assert.equal(tool(session, name, input), "allow", `${session} ${name}`);
  }
  assert.equal(tool("other", "run-command", { grants: { network: true } }), "allow");

  // The project's switch reaches the rest, through the revocation it is.
  await permissions.setAgentNetwork(person(PROJECT), PROJECT, false);
  assert.deepEqual(cancelled.sort(), ["child-net", "helper-net", "other-net", "part-net", "talk-net"]);
  // No sandbox: nothing could keep a command offline, so none starts and any still running stops.
  sandboxed = false;
  assert.equal(tool("other", "run-command", { executable: "node" }), "deny");
  await permissions.setAgentNetwork(person(PROJECT), PROJECT, true);
  await commands.host.startBackgroundCommand({ commandId: "background", rootRef: root("root-other") } as never);
  // The turn that started it ended; the command still answers to its own conversation, and to no other's switch.
  state.runRoots.delete("run-other");
  assert.deepEqual(network.commandHosts(root("root-other")), DEVELOPMENT_PACKAGE_HOSTS);
  await network.setConversation("talk", false);
  assert.ok(!cancelled.includes("background"), "another conversation going offline leaves it running");
  await network.setConversation("other", false);
  assert.ok(cancelled.includes("background"));
  // Allowed before the switch and started now: the last check before the process stops it. Only where no sandbox holds the command back.
  assert.throws(() => network.starting({ rootRef: root("root-talk") }), { text_key: "workbench.agent-network.error.off" });
  assert.throws(() => network.starting({ rootRef: root("root-child") }), { text_key: "workbench.agent-network.error.off" });
  network.starting({ rootRef: null });
  sandboxed = true;
  network.starting({ rootRef: root("root-talk") });
  ending.get("talk-local")!();
  await Promise.all(running);
  network.close();
});

test("this Mac's ports go with the network: a command given them stops when its conversation goes offline, and the next one gets none", async () => {
  const permissions = testPermissionService(), state = createRoundState(), root = { kind: "authorized-root" as const, id: "root", revision: 1 };
  const saved = { owner: { project_id: PROJECT, plugin_id: "p", install_id: "i", actor_id: "person" } };
  state.runRoots.set("run", root); state.runSessions.set("run", "talk");
  const cancelled: string[] = [], ending = new Map<string, () => void>();
  let network!: ReturnType<typeof createRoundNetwork>, refuse = false;
  // As the Host does: asked for the ports, then told right before the process starts.
  const begin = (commandId: string) => { const localPorts = network.localPorts(root); network.starting({ commandId, rootRef: root, ...(localPorts ? { localPorts } : {}) }); if (refuse) throw new Error("not started"); };
  const wait = (id: string) => new Promise<object>(resolve => { ending.set(id, () => resolve({})); });
  const node = { runCommand: async ({ commandId }: { commandId: string }) => { begin(commandId); return wait(commandId); },
    startBackgroundCommand: async ({ commandId }: { commandId: string }) => { begin(commandId); return { commandId }; }, waitBackgroundCommand: wait,
    cancelCommand: async (id: string) => { cancelled.push(id); ending.get(id)?.(); return true; } };
  const commands = followNetworkCommands(node as never, () => true, state);
  network = createRoundNetwork({ permissions, state, commands, sandboxed: () => true, conversationOf: () => undefined, index: { peek: () => saved, update: async (_id: string, change: (value: object) => void) => { change(saved); } } as never });
  const test = commands.host.runCommand({ commandId: "test", rootRef: root } as never), server = await commands.host.startBackgroundCommand({ rootRef: root } as never);
  assert.equal(commands.running().length, 2, "neither asked for the network; both can use the ports");
  refuse = true;
  await assert.rejects(commands.host.startBackgroundCommand({ rootRef: root } as never), /not started/);
  refuse = false;
  assert.equal(commands.running().length, 2, "one that never started is not followed");
  state.runRoots.clear();
  await network.setConversation("talk", false);
  assert.deepEqual(cancelled.sort(), [server.commandId, "test"].sort(), "a development server left running after its turn stops too");
  await test; await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(commands.running(), []);
  state.runRoots.set("run", root);
  assert.equal(network.localPorts(root), false);
  const offline = commands.host.runCommand({ commandId: "offline", rootRef: root } as never);
  assert.deepEqual(commands.running(), [], "given nothing it could reach out with, it runs on");
  ending.get("offline")!(); await offline;
  await network.setConversation("talk", true);
  assert.equal(network.localPorts(root), true);
  await permissions.setAgentNetwork(person(PROJECT), PROJECT, false);
  assert.equal(network.localPorts(root), false, "the project's switch closes them too");
  network.close();
});

test("a conversation that an offline conversation's work opens starts offline; one the person opens does not", { timeout: 60_000 }, async t => {
  const f = await commandRounds(t), project = f.owner.project_id, talk = () => f.adapter.conversation!;
  const reference = { capability_id: "fixture.hand-on", provider_id: "0d6c4f1e-1f5c-4c02-9a4f-3f6f2f6f7a10" };
  const view = { ...reference, operation: "query", availability: { available: true }, provider: { provider_id: reference.provider_id, kind: "plugin", title: "Fixture" },
    action: { title: "Hand on", description: ROUND_ACTION, kind: "query", effect: "read", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: {} } } } as unknown as ActionView;
  const opened: Array<{ runtime_id: string; session_id: string }> = [];
  // What a plugin's handler does when it opens a conversation of its own while the call it answers is under way.
  const actions = async () => ({ discover: async () => [view], invoke: async () => { await new Promise(resolve => setImmediate(resolve)); opened.push(await f.adapter.createSession({ ...f.owner, title: "Handed on" })); return { ok: true }; } }) as never;
  const handOn = async (session: typeof opened[number]) => {
    const ran = await f.next(await f.start("Hand it on", [{ action: {} }, { text: "Done." }], { session, action_tools: [reference], actions }));
    assert.equal(ran.view?.phase, "completed", ran.view?.stop_reason ?? "asked");
    return (await talk().read(opened.at(-1)!)).network;
  };
  const first = await f.start("Begin", [{ text: "Ready." }]), session = { runtime_id: "prologue", session_id: first.session_id };
  await f.next(first);
  assert.equal(await handOn(session), "on", "an online conversation's work opens an online one");
  await talk().setNetwork(session, "off");
  assert.equal(await handOn(session), "off");
  assert.equal(await handOn(opened.at(-1)!), "off", "and so does the work of the one it opened");
  assert.equal(opened.length, 3);
  assert.equal((await talk().read(await f.adapter.createSession({ ...f.owner, title: "Mine" }))).network, "on");
  // The project's own switch already covers it: turning the project on again leaves nothing behind.
  await talk().setNetwork(session, "on");
  await f.permissions.setAgentNetwork(person(project), project, false);
  assert.equal(await handOn(session), "on");
});

test("an approval given before the switch does not send an MCP call after it", async () => {
  const { createMcpRequestGuard } = await import("../horizontal/agent-host/dist/adapters/prologue-mcp-dispatch.js");
  let open = true;
  const control = { beforeEffect: async () => {}, assertCurrent() {} }, transport = { source: "s", connection: "c", control, kind: "stdio" as const };
  const held = { ...control, transport, tool: "search", trusted_read: false, args: {} };
  const guard = createMcpRequestGuard(transport, { getStore: () => ({ ...control, mcp: { maintenance: transport, tool: () => held, read: () => transport,
    assertNetwork() { if (!open) throw new ActionError("agent.review_not_permitted", "Network is off", { text_key: "workbench.agent-network.error.off" }); } } }) } as never);
  const call = { method: "tools/call", tool: { name: "search", arguments: {} } } as never;
  const sending = await guard.authorizeRequest(call);
  assert.ok(sending?.assertCurrent, "the request carries a last check of its own");
  const lastCheck = sending.assertCurrent.bind(sending);
  lastCheck();
  open = false;
  assert.throws(() => lastCheck(), { code: "EFFECT_NOT_AUTHORIZED" }, "refused at the last check before it is sent");
  await assert.rejects(async () => guard.authorizeRequest(call), { code: "EFFECT_NOT_AUTHORIZED" });
  await assert.rejects(async () => guard.authorizeRequest({ method: "resources/read" } as never), { code: "EFFECT_NOT_AUTHORIZED" });
  await guard.authorizeRequest({ method: "ping" } as never);
});

test("an offline conversation cannot have an online one work for it, and may answer what it was asked", async () => {
  const { createSessionMessages } = await import("../horizontal/agent-host/dist/adapters/prologue-messages.js");
  let handler!: (context: unknown) => Promise<{ kind: string; why?: string }>;
  const asked = { ref: { id: "letter" }, from: { id: "online" }, kind: "request" };
  const messages = createSessionMessages({ hooks: { register: (entry: { handler: typeof handler }) => { handler = entry.handler; }, unregister() {} }, delivery: { list: () => [asked], subscribe: () => () => {} } } as never,
    { load: async () => {}, selectPrompt: () => undefined, overlapping: async () => ["offline-too", "online"], leavesOffline: (_from: string, to: string) => to.startsWith("online") } as never);
  const send = (input: object) => handler({ toolName: "session-send", input, origin: { session: "offline" } });
  for (const input of [{ to: "online", kind: "request" }, { to: "online", kind: "reply" }, { to: "online-other", kind: "reply", inReplyTo: "letter" }, { to: "overlapping", kind: "notice" }, { recipients: ["online"], kind: "notice" }]) {
    const verdict = await send(input);
    assert.equal(verdict.kind, "deny", JSON.stringify(input));
    assert.match(verdict.why ?? "", /turned the network off for this conversation/);
  }
  assert.equal((await send({ to: "offline-too", kind: "request" })).kind, "allow");
  assert.equal((await send({ to: "online", kind: "reply", inReplyTo: "letter" })).kind, "allow");
  void messages;
});

test("with the network off a missing language server is not downloaded", async t => {
  const { prepareRoundExtensions, DEFAULT_ROUND_EXTENSIONS } = await import("../horizontal/agent-host/dist/adapters/prologue-round-extension.js");
  const root = await realpath(await mkdtemp(join(tmpdir(), "agent-network-lsp-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.ts"), "export const greet = 1;\n");
  const sought = async (open: boolean) => {
    const names: string[] = [];
    const extension = prepareRoundExtensions(DEFAULT_ROUND_EXTENSIONS, { runtime: {}, state: {}, bare: false, packScope: "pack", networkOpen: () => open,
      options: { codeIntelligence: { servers: [{ extensions: [".ts"], command: "missing-language-server", languageId: "typescript", install: { package: "missing-language-server", version: "1.0.0", bin: "missing-language-server" } }],
        findProgram: (name: string) => { names.push(name); return null; }, toolsRoot: join(root, "tools"), downloadsAllowed: true, registry: "https://registry.example.test" } },
      input: { root_path: root, character: { tools: ["find-symbol"] } } } as never);
    const [find] = Object.values(extension.tools[0]!.apply({ tools: [], executors: {} }).executors);
    try { await Promise.resolve(find!({ args: { path: "a.ts", symbol: "greet" } } as never)).catch(() => undefined); } finally { await extension.close(); }
    return names;
  };
  assert.deepEqual(await sought(false), ["missing-language-server"], "offline: only the server itself is looked for");
  assert.ok((await sought(true)).includes("npm"), "online: the download the person allowed goes on");
});

test("with the network off an action that reaches out is refused before review and at dispatch, and local ones go on", async () => {
  const { roundGateway } = await import("../horizontal/agent-host/dist/adapters/prologue-round-gateway.js");
  const view = (capability_id: string, action: object, kind = "system"): ActionView => ({ capability_id, operation: "query", availability: { available: true }, provider: { provider_id: "owner", kind, title: "Owner" },
    action: { title: capability_id, description: capability_id, kind: "query", effect: "read", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: {} }, ...action } }) as never;
  const reaching = [view("search", { external: true }), view("send", { effect: "external_send" }), view("account", { account: { service: "x" } }), view("page", { permissions: ["materials:fetch"] }), view("outside", {}, "mcp")];
  const local = view("notes", { permissions: ["notes:read", "connectors:management:read"] });
  for (const each of reaching) assert.equal(actionReachesNetwork(each), true, each.capability_id);
  assert.equal(actionReachesNetwork(local), false);
  // Connecting a service reaches it (or starts the program that does); preparing the request for the person does not.
  const connector = ({ action }: { action: object }) => actionReachesNetwork({ provider: { kind: "system" }, action } as never);
  for (const each of [connectorSetupExecuteAction, connectorCliActions.connect, connectorLocalActions.execute]) assert.equal(connector(each), true, each.capability_id);
  assert.equal(connector(connectorCliActions.prepare), false);
  // It must call one that reaches out, so it does too.
  const nested = view("nested", { required_actions: [{ capability_id: "notes", provider_id: "owner" }, { capability_id: "search", provider_id: "owner" }] });

  const called: string[] = [], views = [...reaching, local, nested], state = createRoundState(), run = "run-1", session_id = "talk";
  const client = { discover: async () => views, discoverOne: async (ref: { capability_id: string }) => views.find(each => each.capability_id === ref.capability_id),
    invoke: async (ref: { capability_id: string }) => { called.push(ref.capability_id); return { ok: true }; } };
  let open = true, hook!: (input: unknown) => Promise<{ kind: string; why?: string }>;
  state.activeRuns.set(run, { live: () => true, assertAuthority() {} } as never);
  const network = { open: () => open, assertOpen: () => { if (!open) throw new ActionError("agent.review_not_permitted", "Network is off", { text_key: "workbench.agent-network.error.off" }); } };
  const index = { read: async () => ({ attempts: [{ run_id: run }] }), update: async (_id: string, change: (saved: object) => void) => change({ attempts: [{ run_id: run }] }) };
  const gateway = roundGateway({ state, index, network, options: {}, runtime: { tools: { limits: { maxTimeoutMs: 60_000 } }, hooks: { register: (entry: { handler: typeof hook }) => { hook = entry.handler; }, unregister() {} } } } as never,
    { session_id, character: { tools: [] }, action_gateway: { operate: true, client } } as never, false, () => false, undefined, undefined);
  const ask = (capability_id: string, toolCall: string) => hook({ toolName: "read-capability", input: { capability_id, provider_id: "owner", input: {} }, origin: { session: session_id, run, toolCall } });
  const invoke = (capability_id: string, callId: string) => gateway.actionTools!.executors["read-capability"]!({ callId, args: { capability_id, provider_id: "owner", input: {} }, origin: { session: session_id, run, toolCall: callId } } as never);

  assert.equal((await ask("search", "a")).kind, "allow");
  open = false;
  // Allowed a moment ago and sent now: the dispatch asks again.
  await assert.rejects(async () => invoke("search", "a"), /agent\.review_not_permitted/);
  for (const each of [...reaching.filter(item => item.action.effect === "read"), nested]) {
    const verdict = await ask(each.capability_id, `off-${each.capability_id}`);
    assert.equal(verdict.kind, "deny", each.capability_id);
    assert.match(verdict.why ?? "", /turned the network off/);
  }
  assert.equal((await ask("notes", "b")).kind, "allow");
  await invoke("notes", "b");
  assert.deepEqual(called, ["notes"], "only the local action ran");
});

test("the network menu's route serves only a conversation of the page's own plugin and project", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Network"), other = await f.createProject("Elsewhere");
  const agents = ensureSystemAgentService(f.host, f.home); await agents.ready;
  const adapter = agents.agentHost.adapter("prologue"), plugin_id = randomUUID();
  const { session_id } = await adapter.createSession({ project_id: project.project_id, plugin_id, install_id: "install", actor_id: LOCAL_PERSON_ACTOR_ID, title: "Talk" });
  const path = (space: string, query = "") => `/projects/${encodeURIComponent(space)}/api/agent/network${query}`, talk = `?session=${session_id}`;
  // The page's own read carries its session; this one carries the control token in its place.
  const read = (space: string, query = "") => new Promise<AgentNetworkState>((resolve, reject) => {
    httpGet(f.origin + path(space, query), { headers: { "x-molis-work-control-token": f.controlToken } }, response => {
      let body = "";
      response.setEncoding("utf8").on("data", chunk => { body += chunk; }).once("end", () => {
        const answer = JSON.parse(body); if (response.statusCode === 200) resolve(answer); else reject(Object.assign(new Error(body), { code: answer.code }));
      });
    }).once("error", reject);
  });
  const change = (space: string, body: object, query = "") => f.web.post<AgentNetworkState>(path(space, query), body);
  assert.deepEqual(await read(project.project_id), { project_open: true, conversation_open: null, rules: [], unsandboxed: false });
  assert.deepEqual(await change(project.project_id, { conversation_open: false }, talk), { project_open: true, conversation_open: false, rules: [], unsandboxed: false });
  assert.equal((await adapter.conversation!.read({ runtime_id: "prologue", session_id })).network, "off");
  await assert.rejects(read(other.project_id, talk), { code: "actions.missing" }, "another project's page cannot name it");
  await assert.rejects(change(other.project_id, { conversation_open: true }, talk), { code: "actions.missing" });
  await assert.rejects(change(project.project_id, { conversation_open: true }), { code: "actions.missing" }, "no conversation named");
  await assert.rejects(change(project.project_id, { unsandboxed: true }), { code: "actions.input_invalid" }, "the consent is given only in the settings");
  assert.equal((await adapter.conversation!.read({ runtime_id: "prologue", session_id })).network, "off");
  assert.equal((await change(project.project_id, { project_open: false })).project_open, false);
  assert.equal((await read(other.project_id)).project_open, true);

  // A rule kept in another project is not this menu's to take back.
  const permissions = f.host.permissions!.service, keep = (space: string) => permissions.recordGrant(person(space), { scope: { kind: "partition", partitionId: space }, subjectKey: `plugin:${plugin_id}`, capability: "exec:cmd:files:1",
    origin: "explicit_grant", source: "approval_card", coverage: { kind: "command", command: "node", args: ["--test", "tests/a.test.js"], cwd: "/work", file: { argument: 1, directory: "tests", suffix: ".test.js" } } });
  const here = await keep(project.project_id), there = await keep(other.project_id);
  assert.deepEqual((await read(project.project_id)).rules.map(({ set_at: _at, ...rule }) => rule), [{ id: here.grantId, command: "node", args: ["--test", "tests/a.test.js"], cwd: "/work", file: { argument: 1, directory: "tests", suffix: ".test.js" } }]);
  await assert.rejects(change(project.project_id, { revoke_rule: there.grantId }), { code: "actions.missing" });
  assert.deepEqual((await change(project.project_id, { revoke_rule: here.grantId })).rules, []);
  assert.equal((await read(other.project_id)).rules.length, 1);

  for (const audience of ["user", "agent", "mcp", "plugin"] as const) for (const { definition } of Object.values(agentNetworkActions)) {
    await assert.rejects(f.host.homeActionClient().invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, principal: simulatedPrincipal(audience, "runtime:test"), project_id: null, permissions: [] }, definition as never, { open: true, id: here.grantId } as never),
      { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" }, `${audience} ${definition.capability_id}`);
  }
  assert.equal(permissions.agentNetworkOpen(project.project_id), false);
});

test("a plugin page's network menu reaches only that plugin's conversations, and the page's own request reaches none", { timeout: 60_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("Done.")), project = f.project.project_id, prefix = "/projects/" + project;
  const agents = ensureSystemAgentService(f.host, f.home); await agents.ready;
  const adapter = agents.agentHost.adapter("prologue");
  const talkOf = async (plugin_id: string) => (await adapter.createSession({ project_id: project, plugin_id, install_id: "install", actor_id: LOCAL_PERSON_ACTOR_ID, title: "Talk" })).session_id;
  const own = await talkOf(CODING_PLUGIN_ID), foreign = await talkOf(randomUUID());
  const { page_id } = await f.web.post<{ page_id: string }>(prefix + "/api/host/plugin-pages", { plugin_id: CODING_PLUGIN_ID });
  // As the shell sends the menu's change for a page (`x-molis-context-page`), and as the framed page's own fetch would arrive (`x-molis-plugin-page`).
  const change = (session: string, header: string) => fetch(f.origin + prefix + "/api/agent/network?session=" + session, { method: "POST", body: JSON.stringify({ conversation_open: false }),
    headers: { origin: f.origin, "content-type": "application/json", [header]: page_id, "x-molis-work-control-token": f.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
  const networkOf = async (session_id: string) => (await adapter.conversation!.read({ runtime_id: "prologue", session_id })).network;
  assert.equal((await change(foreign, "x-molis-context-page")).status, 404);
  assert.equal((await change(own, "x-molis-plugin-page")).status, 403);
  assert.deepEqual([await networkOf(own), await networkOf(foreign)], ["on", "on"]);
  assert.equal((await change(own, "x-molis-context-page")).status, 200);
  assert.deepEqual([await networkOf(own), await networkOf(foreign)], ["off", "on"]);
});
