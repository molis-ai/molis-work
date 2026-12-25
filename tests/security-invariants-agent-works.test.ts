/**
 * S-agent-works (docs/system/security-invariants/S-agent-works.md): a plugin has an AI do a piece of its work (`services.agents`) in a conversation of
 * its own, of another plugin that takes work, or of the Assistant. Real HTTP, catalog, permissions and Agent Host on a Home of their own; only the
 * model's replies are written here.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ensureSystemAgentService, existingPartitionPluginHost } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID, workExecutorRoleOf, type ActionCallContext, type ActionDefinition, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginAgentRole, PluginAgentStartInput, PluginAgentWork, PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CONVERSATION_HOST_TOOLS, SUBAGENT_HOST_TOOLS, type AgentConversationDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentHostCapabilities, isTerminalAgentPhase, type AgentReviewRequest, type AgentRunRef, type AgentStartInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { cameOf } from "@molis-ai/molis-work-service-agent-host";
import { agentPrompt, bodiesOf, declarationsOf } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { finishSteps } from "./fixtures/board-report.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { addProjectFolder, setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { systemTextOf } from "./fixtures/prompt-body.js";
import { recordingTextModel, type ModelWire } from "./fixtures/recording-text-model.js";
import { openTestHome, type TestProject } from "./fixtures/test-home.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { endRounds } from "../apps/local-host/dist/assistant/handed-conversation.js";
import { pluginChanged } from "../apps/local-host/dist/partition-plugin-scope.js";

const DESK = "3d1c7a52-9c0e-4b77-8d6e-5a2f1b9c4e11", SHOP = "6e4b2f90-1a3d-4c58-a7b1-0c9d8e7f6a12", OTHER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c13";
const MAKER = { kind: "plugin", plugin_id: SHOP, role_id: "maker" } as const;
const publisher = { publisher_id: "example" }, entrypoints = [{ deployment: "local" as const, entrypoint: "./index.js" }], none = { capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } };
const action = (name: string, operation: "command" | "query", permissions: string[], more: object = {}): ActionDefinition => ({ capability_id: `desk.${name}`, operation, action: { title: name, description: `${name} of the desk`, kind: operation === "query" ? "query" : "operation",
  effect: operation === "query" ? "read" : "local_write", scope: "project", audiences: ["user", "agent", "mcp"], permissions, subject_kinds: [], ...(operation === "command" ? { scheduling: "concurrent" as const } : {}), input_schema: { type: "object" }, output_schema: { type: "object" }, ...more } });
const begin = action("begin", "command", ["agent:run"]), unlisted = action("unlisted", "command", []), serial = action("serial", "command", ["agent:run"], { scheduling: undefined }), asking = action("asking", "query", ["agent:run"]), look = action("look", "query", []), whom = action("whom", "query", []), end = action("end", "command", []), talk = action("talk", "command", []), whose = action("whose", "query", [], { audiences: ["user", "agent", "mcp", "workflow"] }), through = action("through", "command", ["actions:delegate"]);
const starts = [begin, unlisted, serial, asking];
const acts = [...CONVERSATION_HOST_TOOLS, ...SUBAGENT_HOST_TOOLS, "read-file", "write", "start-command", "await-commands"];

/** For whose work each call of `whose` was made, as the Host keeps it for what the call changes; the plugin is not told. */
const asked: unknown[] = [];
/** The one that has work done. `uuid`: another of the same code, as another plugin. */
function desk(uuid = DESK, permissions = ["agent:run", "actions:delegate"], conversation: AgentConversationDeclaration = {}): PluginDefinition {
  const prompts = [agentPrompt("desk", "You work at the desk.")];
  return { manifest: { plugin_uuid: uuid, name: "Desk", publisher, entrypoints, ...none, permissions: permissions.map(permission => ({ permission, reason: "Have work done" })), actions: [...starts, look, whom, end, talk, whose, ...(permissions.includes("actions:delegate") ? [through] : [])], prompts: declarationsOf(prompts),
    agent: { roles: [{ role_id: "worker", name: "Worker", execution: "operate", prompts: ["desk"], host_tools: acts }, { role_id: "reader", name: "Reader", execution: "read-only", prompts: ["desk"], host_tools: ["ask-user"] }, { role_id: "plain", name: "Plain", prompts: ["desk"], host_tools: [] }], conversation } }, prompt_bodies: bodiesOf(prompts),
    async start(context) {
      const agents = context.services!.agents!;
      return { actions: [...starts.map(one => ({ ...one, handle: async (caller: ActionCallContext, input: unknown) => {
        const { work, ...given } = input as PluginAgentStartInput & { work?: string };
        return agents.start(given, work ? { signal: caller.signal, beforeEffect: async () => {}, work } : undefined);
      } })), { ...look, handle: async (_caller, input) => agents.read((input as { id: string }).id) }, { ...whom, handle: async () => ({ roles: await agents.roles() }) }, { ...end, handle: async (_caller, input) => { await agents.stop((input as { id: string }).id); return {}; } },
        // As its own page has the person go on in one of its conversations.
        { ...talk, handle: async (_caller, input) => context.services!.actions!.invoke(agentHostCapabilities.startRun, ["prologue", input as AgentStartInput]) },
        // Through the platform's directory, as whoever called it (`actions:delegate`).
        ...(permissions.includes("actions:delegate") ? [{ ...through, handle: async (_caller: ActionCallContext, input: unknown) => { const directory = context.services!.actions!.directory!, { target, given } = input as { target?: ActionReference; given?: unknown };
          return target ? directory.invoke(target, given) : { found: (await directory.discover()).filter(view => view.availability.available).map(({ capability_id, provider }) => ({ capability_id, provider_id: provider.provider_id })) }; } }] : []),
        { ...whose, handle: async () => { asked.push(currentPluginInvocation()?.caller.pieces_of_work); return {}; } }] };
    } };
}
/** One that takes work, and nothing more is written; `talk` is only its page. */
function shop(conversation: AgentConversationDeclaration = {}): PluginDefinition {
  const prompts = [agentPrompt("maker", "You make what is asked.")];
  return { manifest: { plugin_uuid: SHOP, name: "Workshop", publisher, entrypoints, ...none, permissions: [{ permission: "agent:run", reason: "Work on what it is handed" }], actions: [talk], prompts: declarationsOf(prompts),
    agent: { roles: [{ role_id: "maker", name: "Maker", execution: "operate", prompts: ["maker"], host_tools: acts }], conversation: { ...conversation, takes_work: {} } } }, prompt_bodies: bodiesOf(prompts),
    start: async context => ({ actions: [{ ...talk, handle: async (_caller, input) => context.services!.actions!.invoke(agentHostCapabilities.startRun, ["prologue", input as AgentStartInput]) }] }) };
}

type Call = { name: string; input: object };
type Reply = (said: string, body: ModelWire) => string | Call | Promise<string | Call>;
const PLACES = ["own", "shop", "assistant"] as const;
type Place = (typeof PLACES)[number];
const ROLE: Record<Place, PluginAgentStartInput["role"]> = { own: "worker", shop: MAKER, assistant: undefined };
const problems: unknown[] = [];
async function until<T>(what: string, read: () => T | Promise<T>, stands: () => unknown = () => ""): Promise<NonNullable<T>> {
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 25))) {
    if (problems.length) throw problems.shift();
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`Never came: ${what} ${JSON.stringify(await stands())}`);
}
const finish = (body: ModelWire, words: string) => finishSteps(body.messages as never) ?? words;
const person = (project_id: string): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["agent:run"] });

/** One project with all of them. `script`: what the rounds of each place answer their model calls with, in order. */
async function world(t: TestContext, script: Partial<Record<Place, Reply[]>> = {}, plugins = [desk(), shop()], shipped: string[] = [], lets = true) {
  problems.length = asked.length = 0;
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-agent-works-"))), folder = join(home, "work"), seen: Record<Place, string[]> = { own: [], shop: [], assistant: [] };
  await recordingTextModel(t, home, async body => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    const system = systemTextOf(body as never), who: Place = system.includes("You work at the desk.") ? "own" : system.includes("You make what is asked.") ? "shop" : "assistant", said = JSON.stringify(body.messages);
    seen[who].push(said);
    let next: string | Call = "Done.";
    try { next = await script[who]?.shift()?.(said, body) ?? "Done."; } catch (error) { problems.push(error); }
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  });
  await mkdir(folder);
  let up = await served(t, home, folder, plugins, shipped);
  // What the person let for good before; the test of the asking itself starts without.
  if (lets) for (const plugin of [DESK, OTHER]) await up.host.permissions!.service.recordGrant({ principal: up.by.principal, project_id: up.project.project_id }, { scope: { kind: "partition", partitionId: up.project.project_id }, subjectKey: `plugin:${plugin}`, capability: capability.handWork(SHOP), origin: "explicit_grant", effect: "allow" });
  // After whichever serves it last.
  const down = async () => { await up.close(); await up.host.close(); };
  t.after(async () => { await down(); await rm(home, { recursive: true, force: true }); });
  return { ...up, seen, restart: async () => { await down(); return up = await served(t, home, folder, plugins, shipped, up.project); } };
}
/** The Home as it is served, and again after a restart. */
async function served(t: TestContext, home: string, folder: string, plugins: PluginDefinition[], shipped: string[], existing?: TestProject) {
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: plugins } } });
  const system = ensureSystemAgentService(f.host, home); await system.ready;
  const project = existing ?? await f.createProject("Reports", shipped), place = existing ? undefined! : await setProjectDefaultFolder(f.web, project.project_id, folder), client = f.host.actionClient(project.reference), by = person(project.project_id);
  const adapter = system.agentHost.adapter("prologue"), { reviews } = system.agentHost;
  const read = (id: string, as: ActionCallContext = by, plugin = DESK) => client.invoke(as, { ...look, provider_id: plugin }, { id }) as Promise<PluginAgentWork>;
  const start = async (where: Place | PluginAgentStartInput["role"], more: Partial<PluginAgentStartInput> & { work?: string } = {}, as: ActionCallContext = by, using = begin, plugin = DESK) => {
    const role = PLACES.includes(where as Place) ? ROLE[where as Place] : where;
    return (await client.invoke(as, { ...using, provider_id: plugin }, { request_id: `${String(where)}-1`, title: "Figures", task: "Check the figures.", ...(role === undefined ? {} : { role }), ...more }) as { id: string }).id;
  };
  const approveAll = async () => { for (const one of reviews.list(project.project_id, "pending")) await reviews.respond({ review_id: one.review_id, version: one.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" }); };
  // These are given with the Host, not installed, so nothing is on record that could say they are off: here the test says it. The person's own switch is in the test of a plugin in a process of its own.
  const off = new Set<string>(), partitions = existingPartitionPluginHost(home)!, isOn = partitions.isOn.bind(partitions);
  t.mock.method(partitions, "isOn", (...asked: Parameters<typeof isOn>) => !off.has(asked[0]) && isOn(...asked));
  const turn = async (plugin: string, on: boolean) => {
    const { supervisor } = partitions.platform(plugin, project.project_id)!;
    if (on) off.delete(plugin); else off.add(plugin);
    if (on) await supervisor.enable(plugin); else { supervisor.revoke(plugin); await supervisor.settle(plugin); }
    pluginChanged(home);
  };
  /** The session a piece of work is done in, whoever's it is. */
  const session = async (where: Place, open: PluginAgentWork["open"]) => where === "assistant" ? (await f.web.get<{ work: { session_id: string } }>(`/api/assistant/works/${open!.id}`)).work.session_id : open!.id;
  const rounds = async (session_id: string) => { const { runs } = await adapter.readSession({ runtime_id: "prologue", session_id }); return Promise.all(runs.map(run => adapter.read(run))); };
  return { ...f, home, folder, project, place, client, by, adapter, reviews, agentHost: system.agentHost, start, read, approveAll, session, rounds, turn,
    stop: (id: string, as: ActionCallContext = by, plugin = DESK) => client.invoke(as, { ...end, provider_id: plugin }, { id }),
    over: (id: string) => until("the work to be over", async () => { const at = await read(id); return ["succeeded", "failed", "gone"].includes(at.state) ? at : undefined; }, () => read(id)),
    told: () => (withPersonNotices(home, false, ({ all }) => all.current().map(({ key, work_id, content }) => ({ key, by: content.by, open: content.open, work_id }))) ?? []).filter(({ key }) => !key.includes("review")) };
}
const held = () => { const wait = Promise.withResolvers<string>(); return { words: wait.promise, reply: () => wait.promise, release: (words = "Late.") => wait.resolve(words) }; };
/** The three doing something at the model, each in a round of its own. */
async function working(t: TestContext) {
  const own = held(), other = held(), assistant = held(), w = await world(t, { own: [own.reply], shop: [other.reply], assistant: [assistant.reply] });
  const release = () => { for (const one of [own, other, assistant]) one.release(); };
  t.after(release);
  const ids = {} as Record<Place, string>, at = {} as Record<Place, AgentRunRef>;
  for (const where of PLACES) {
    ids[where] = await w.start(where);
    await until(`${where} to work`, () => w.seen[where].length === 1);
    const { state, reply, open } = await w.read(ids[where]);
    assert.deepEqual([state, reply], ["running", null], `${where}: the call has answered and the work goes on`);
    const session_id = await w.session(where, open);
    at[where] = (await w.rounds(session_id))[0]!.ref;
  }
  return { ...w, ids, at, release };
}

test("S-agent-works a piece of work is started, read and found again by its id, wherever its role has it done, and the call that asked has long answered", { timeout: 180_000 }, async t => {
  const w = await world(t, { own: [said => { assert.match(said, /Only the table\./u); return "March is right."; }], shop: [said => { assert.match(said, /What counts as done/u); assert.match(said, /Only the table\./u); return "April is right."; }], assistant: [said => { assert.match(said, /Only the table\./u); return "May is right."; }] });
  const materials = [{ title: "Note", text: "Only the table." }], words = { own: "March is right.", shop: "April is right.", assistant: "May is right." };
  for (const where of PLACES) {
    const goal = where === "own" ? {} : { goal: "Each figure has a source." }, id = await w.start(where, { materials, ...goal }), done = await w.over(id);
    assert.deepEqual([done.state, done.reply], ["succeeded", words[where]], where);
    assert.deepEqual(done.open?.surface, { own: DESK, shop: SHOP, assistant: "assistant" }[where]);
    assert.equal(await w.start(where, { task: "Something else." }), id, "the same request finds the same work");
    assert.equal(w.seen[where].filter(said => said.includes("Something else.")).length, 0);
    const [round] = await w.rounds(await w.session(where, done.open));
    assert.equal(round!.frozen.directory?.canonical_path, w.place.canonical_path, `${where} works in the project's folder`);
    // The Assistant says it of its own rounds.
    if (where !== "assistant") assert.equal(round!.original_input?.written_by, "host", `${where}: the task is the plugin's, not said by the person`);
    else assert.equal((await w.web.get<{ rounds: { written_by?: string }[] }>(`/projects/${w.project.project_id}/api/assistant/works/${done.open!.id}`)).rounds[0]!.written_by, "host");
  }
  assert.notEqual(await w.start("own", { request_id: "own-2" }), await w.start("own"));
  // Another project's, another plugin's and one nobody started are no more there than one that was deleted.
  assert.deepEqual(await w.read("nobody's"), { state: "gone", reply: null, open: null });
});

test("S-agent-works after a restart the id and the request still find the work, how it went and what it said; one that cannot go on by itself says so", { timeout: 180_000 }, async t => {
  const cut = held(), w = await world(t, { own: [() => "March is right.", ...park("own"), cut.reply], shop: [() => "April is right."], assistant: [() => "May is right."] });
  t.after(() => cut.release());
  const ids = {} as Record<Place, string>, before = {} as Record<Place, PluginAgentWork>;
  for (const where of PLACES) { ids[where] = await w.start(where); before[where] = await w.over(ids[where]); }
  const waits = await w.start("own", { request_id: "own-waits" }), { open } = await w.read(waits);
  await until("it to wait", async () => { await w.approveAll(); return (await w.rounds(open!.id))[0]!.ended_at; });
  const midway = await w.start("own", { request_id: "own-midway" });
  await until("the last one to work", () => w.seen.own.length === 6);
  const again = await w.restart();
  for (const where of PLACES) {
    assert.deepEqual(await again.read(ids[where]), before[where], where);
    assert.equal(await again.start(where), ids[where], "the same request finds the same work");
  }
  // The command ended with the Host, so going on is the person's to say; the round it cut off is not told as running.
  await until("what it waited for to be lost", async () => (await again.read(waits)).state === "waiting", () => again.read(waits));
  const cutOff = await again.read(midway);
  assert.equal(cutOff.state, "failed");
  // Nobody was here to tell the person of either as it happened.
  for (const at of [open!.id, cutOff.open!.id]) await until("the person to be told", () => again.told().filter(one => one.open?.id === at).length === 1, again.told);
});

test("S-agent-works an id says nothing to another plugin or in another project, and stops nothing there", { timeout: 180_000 }, async t => {
  const going = held(), w = await world(t, { own: [going.reply] }, [desk(), shop(), desk(OTHER)]);
  t.after(() => going.release());
  const id = await w.start("own"), gone = { state: "gone", reply: null, open: null };
  assert.deepEqual(await w.read(id, w.by, OTHER), gone);
  await w.stop(id, w.by, OTHER);
  const elsewhere = await w.createProject("Elsewhere"), there = w.host.actionClient(elsewhere.reference), as = person(elsewhere.project_id);
  assert.deepEqual(await there.invoke(as, { ...look, provider_id: DESK }, { id }), gone);
  await there.invoke(as, { ...end, provider_id: DESK }, { id });
  assert.equal((await w.read(id)).state, "running");
  going.release("March is right.");
  assert.equal((await w.over(id)).reply, "March is right.");
});

test("S-agent-works C-11 only what the person pressed has work done outside the plugin, a role of its own only an action that says so, and neither without the permissions", { timeout: 180_000 }, async t => {
  const w = await world(t, {}, [desk(), shop(), desk(OTHER, ["agent:run"])]);
  const others: Partial<ActionCallContext>[] = [{ audience: "mcp", principal: { kind: "mcp_client", client_id: "outside" }, actor_id: "outside" }, { audience: "agent", principal: { kind: "assistant" }, actor_id: "agent:prologue" }, { judgment_use: { use_id: "desk.judge" } as never }];
  for (const where of ["shop", "assistant"] as const) for (const caller of others)
    await assert.rejects(w.start(where, {}, { ...w.by, ...caller }), (error: { code?: string }) => ["actions.person_required", "actions.forbidden", "actions.not_granted", "mcp.action_revoked"].includes(error.code ?? ""), `${where} ${JSON.stringify(caller)}`);
  assert.equal(await w.start("shop", {}, { ...w.by, judgment_use: { use_id: "desk.judge" } as never }).catch((error: { code?: string }) => error.code), "actions.person_required");
  for (const using of [serial, asking]) for (const where of PLACES) await assert.rejects(w.start(where, {}, w.by, using), { code: "actions.forbidden" }, using.capability_id);
  await assert.rejects(w.start("own", {}, w.by, unlisted), { code: "actions.forbidden" }, "it spends for whoever calls, and does not say so");
  await assert.rejects(w.start("nobody", {}), { code: "actions.forbidden" }, "a role it does not declare");
  for (const where of ["shop", "assistant"] as const) await assert.rejects(w.start(where, {}, w.by, begin, OTHER), { code: "plugin.grant_denied" }, "without actions:delegate nothing leaves the plugin");
  for (const more of [{ request_id: "" }, { title: " " }, { goal: "" }, { materials: "none" }, { caller_tells: ["all"] }, { role: { kind: "nobody" } }] as unknown as Partial<PluginAgentStartInput>[]) await assert.rejects(w.start("own", more), { code: "actions.input_invalid" }, JSON.stringify(more));
  await assert.rejects(w.start("assistant", { workspace_id: w.place.workspace_id }), { code: "actions.input_invalid" }, "a plugin names the Assistant no folder");
  assert.deepEqual([w.seen, w.reviews.list(w.project.project_id, "pending")], [{ own: [], shop: [], assistant: [] }, []], "and nothing of any of it ran");
});

for (const where of PLACES) test(`S-agent-works C-09 cancelled before the work is under way, nothing of it runs: ${where}`, { timeout: 120_000 }, async t => {
  const w = await world(t), start = w.adapter.start.bind(w.adapter), entered = Promise.withResolvers<void>(), go = Promise.withResolvers<void>(), caller = new AbortController();
  // The round is on its way to the runtime: only what is asked in the last step stands between them.
  t.mock.method(w.adapter, "start", async (...given: Parameters<typeof start>) => { entered.resolve(); await go.promise; return start(...given); });
  const asked = assert.rejects(w.start(where, {}, { ...w.by, signal: caller.signal }), { message: "The page was closed" });
  await entered.promise;
  caller.abort(new Error("The page was closed"));
  go.resolve();
  await asked;
  assert.deepEqual(w.seen[where], []);
  // The next try is the same piece of work, and there is one conversation of it.
  t.mock.restoreAll();
  assert.equal((await w.over(await w.start(where))).state, "succeeded");
  assert.equal(w.seen[where].length, 1);
});

/** An update of the desk whose Manifest asks for `agent:run` no more: nobody refused it anything. */
const asksNoMore = async (home: string) => {
  const host = existingPartitionPluginHost(home)!, entry = (host as unknown as { state: { entries: Map<string, Parameters<typeof host.declareFixtures>[0][number]> } }).state.entries.get(DESK)!, { manifest } = entry.definition;
  host.declareFixtures([{ ...entry, definition: { ...entry.definition, manifest: { ...manifest, permissions: manifest.permissions.filter(({ permission }) => permission !== "agent:run") } } }]);
  pluginChanged(home);
};
const endings: Record<string, (w: Awaited<ReturnType<typeof working>>) => Promise<unknown>> = {
  // Twice at once, as two presses are: the second waits for the first.
  "its plugin stops it": w => Promise.all(Object.values(w.ids).flatMap(id => [w.stop(id), w.stop(id)])),
  "the person stops it there": async w => { await w.adapter.control(w.at.own, { kind: "stop" }); await w.adapter.control(w.at.shop, { kind: "stop" }); const { open } = await w.read(w.ids.assistant); await w.web.post(`/projects/${w.project.project_id}/api/assistant/works/${open!.id}/control`, { kind: "stop" }); },
  "its plugin is turned off": w => w.turn(DESK, false),
  "agent:run is taken back": w => w.host.permissions!.service.recordGrant({ principal: w.by.principal, project_id: w.project.project_id }, { scope: { kind: "partition", partitionId: w.project.project_id }, subjectKey: `plugin:${DESK}`, capability: "service:agent:run", origin: "explicit_grant", effect: "deny" }),
  "its plugin is updated and asks for agent:run no more": w => asksNoMore(w.home),
};
for (const [how, act] of Object.entries(endings)) test(`S-agent-works C-09 work under way ends in all three places once ${how}`, { timeout: 180_000 }, async t => {
  const w = await working(t);
  await act(w);
  for (const where of PLACES) await until(`the round of ${where} to end`, async () => isTerminalAgentPhase((await w.adapter.read(w.at[where])).phase), async () => (await w.adapter.read(w.at[where])).phase);
  for (const where of PLACES) assert.notEqual((await w.adapter.read(w.at[where])).phase, "completed", where);
  w.release();
  if (how === "its plugin is turned off") await w.turn(DESK, true);
  if (how !== "agent:run is taken back") for (const where of PLACES) assert.equal((await w.over(w.ids[where])).state, "failed", where);
  assert.deepEqual(Object.values(w.seen).map(said => said.length), [1, 1, 1], "nothing went on after it");
});

test("S-agent-works C-09 deleting the project ends the work in all three places", { timeout: 180_000 }, async t => {
  const w = await working(t), ended = Promise.all(PLACES.map(where => new Promise<string>(resolve => { w.adapter.observe(w.at[where], ({ phase }) => { if (isTerminalAgentPhase(phase)) resolve(phase); }); })));
  await w.web.post(`/api/settings/projects/${w.project.project_id}/delete`, { delete_confirmed: true, idempotency_key: "agent-works-project-delete" });
  assert.ok((await ended).every(phase => phase !== "completed"));
});

const park = (gate: string, last = ""): Reply[] => [() => ({ name: "board-open", input: { id: "command", title: "Run the command", onFailure: "block-for-human" } }), () => ({ name: "start-command", input: { executable: "sh", argv: ["-c", `while [ ! -e ${gate} ]; do sleep 0.1; done${last}`] } }),
  said => ({ name: "await-commands", input: { handles: [said.match(/started (\S+) in the background/u)![1]], park: true, reason: "Wait for the command." } }), () => "Waiting for the command."];
/** Ends the step it took up, then says so. */
const done = Array.from({ length: 12 }, (): Reply => (_said, body) => finish(body, "The command is done."));
for (const then of ["goes on", "is stopped", "is turned off", "loses agent:run", "asks for agent:run no more"] as const) test(`S-agent-works S-continuation-start C-09 work that waits after its round, with nobody asking for it, ${then}`, { timeout: 180_000 }, async t => {
  const w = await world(t, { own: [...park("gate"), ...(then === "goes on" ? [] : park("gate", "; sleep 0.4")), ...done], shop: [...park("gate"), ...park("gate"), ...done],
    // The Assistant waits for a part it gave to the plugin that takes work.
    assistant: [() => ({ name: "delegate-work", input: { title: "Figures", brief: "Check the figures.", acceptance: "Each figure has a source.", role: `plugin:${SHOP}/maker` } }), () => "Handed over.", () => "The command is done."] }, [desk(), shop(), desk(OTHER)]);
  const waits = async (ids: string[], plugin = DESK) => {
    const opens = await Promise.all(ids.map(async id => { const { open } = await w.read(id, w.by, plugin); return w.session(open!.surface === "assistant" ? "assistant" : "own", open); }));
    await until("the rounds to end with their commands still going", async () => { await w.approveAll(); return (await Promise.all(opens.map(w.rounds))).every(([round]) => round!.ended_at); }, async () => Promise.all(opens.map(w.rounds)));
    return opens;
  };
  const ids = [await w.start("own"), await w.start("shop")]; await waits(ids);
  ids.push(await w.start("assistant"));
  const opens = await waits(ids), states = () => Promise.all(ids.map(async id => (await w.read(id)).state));
  await until("the part to wait too", async () => { await w.approveAll(); return w.seen.shop.length === 8; });
  assert.deepEqual(await states(), ["running", "running", "running"], "it goes on by itself, so it is not done");
  if (then === "goes on") {
    await writeFile(join(w.folder, "gate"), "");
    for (const id of ids) assert.deepEqual([(await w.over(id)).state, (await w.read(id)).reply], ["succeeded", "The command is done."]);
    assert.deepEqual((await Promise.all(opens.map(w.rounds))).map(all => all.length), [2, 2, 2]);
    return;
  }
  const { open: inAssistant } = await w.read(ids[2]!), handedOut = async () => (await w.web.get<{ delegated?: { state: string }[] }>(`/api/assistant/works/${inAssistant!.id}`)).delegated!.map(({ state }) => state);
  // Another plugin's, whose command ends after theirs and which nobody ends.
  const other = await w.start("own", {}, w.by, begin, OTHER); await waits([other], OTHER);
  if (then === "is stopped") for (const id of ids) await w.stop(id);
  if (then === "is turned off") await w.turn(DESK, false);
  if (then === "loses agent:run") await endings["agent:run is taken back"]!(w as never);
  if (then === "asks for agent:run no more") await asksNoMore(w.home);
  await writeFile(join(w.folder, "gate"), "");
  await until("the other plugin's to go on", async () => (await w.read(other, w.by, OTHER)).state === "succeeded", () => w.read(other, w.by, OTHER));
  assert.deepEqual((await Promise.all(opens.map(w.rounds))).map(all => all.length), [1, 1, 1]);
  assert.deepEqual(await handedOut(), ["stopped"], "the part it waited for is stopped, not left for the person to let go on");
  if (then === "is turned off") await w.turn(DESK, true);
  if (!then.includes("agent:run")) assert.deepEqual(await states(), ["failed", "failed", "failed"], "it was ended before it was done");
});

test("S-agent-works S-continuation-start with its project closed, work goes on by itself, has a part done and takes that up", { timeout: 180_000 }, async t => {
  const w = await world(t, { own: Array.from({ length: 24 }, (): Reply => (said, body) => said.includes("Check the figures.") ? parent.shift()!(said, body) : "The part's figures are right.") });
  const parent: Reply[] = [...park("gate"), hand(), () => "Handed over.", ...done], id = await w.start("own"), { open } = await w.read(id), session = open!.id;
  await until("it to wait", async () => { await w.approveAll(); return (await w.rounds(session))[0]!.ended_at; });
  assert.equal(await w.host.closeProject(w.project.reference), true);
  await until("the plugins to sleep", () => existingPartitionPluginHost(w.home)!.assembly.instances().length === 0);
  await writeFile(join(w.folder, "gate"), "");
  // Looked at where the platform keeps it: a call of the plugin's would open the project.
  await until("it to take the part up", async () => { const rounds = await w.rounds(session); return rounds.length === 3 && rounds[2]!.phase === "completed"; }, () => w.rounds(session).then(rounds => rounds.map(({ phase }) => phase)));
  assert.equal((await w.over(id)).reply, "The command is done.");
});

test("S-agent-works what the person goes on with in that conversation is theirs: it is not told, and not stopped", { timeout: 180_000 }, async t => {
  const own = held(), assistant = held(), w = await world(t, { own: [() => "March is right.", own.reply], assistant: [() => "May is right.", assistant.reply] });
  t.after(() => { own.release(); assistant.release(); });
  const ids = { own: await w.start("own"), assistant: await w.start("assistant") }, before = { own: await w.over(ids.own), assistant: await w.over(ids.assistant) };
  const { ref } = await w.client.invoke(w.by, { ...talk, provider_id: DESK }, { session: { runtime_id: "prologue", session_id: before.own.open!.id }, role_id: "worker", task: "And one thing of mine.", directory: { canonical_path: w.place.canonical_path, realpath_verified: true } }) as { ref: AgentRunRef };
  await w.web.post(`/projects/${w.project.project_id}/api/assistant/send`, { work_id: before.assistant.open!.id, text: "And one thing of mine.", request_id: crypto.randomUUID() });
  await until("both to work for the person", () => w.seen.own.length === 2 && w.seen.assistant.length === 2);
  for (const where of ["own", "assistant"] as const) {
    assert.deepEqual(await w.read(ids[where]), before[where], where);
    await w.stop(ids[where]);
  }
  const theirs = async () => (await w.web.get<{ work: { state: string } }>(`/projects/${w.project.project_id}/api/assistant/works/${before.assistant.open!.id}`)).work.state;
  assert.deepEqual([(await w.adapter.read(ref)).phase, await theirs()], ["running", "running"]);
  own.release("Yours."); assistant.release("Yours.");
  await until("the person's own to be done", async () => (await w.adapter.read(ref)).phase === "completed" && await theirs() === "completed");
});

test("S-agent-works what came of a round is told by what each one went on from: the person's words meanwhile only until it goes on by itself, and nothing they said once nothing was open", () => {
  const rounds = [{ run_id: "first" }, { run_id: "said", goes_on_from: { rounds: ["first"], said: true as const } }, { run_id: "of-said", goes_on_from: { rounds: ["said"] } },
    { run_id: "back", goes_on_from: { rounds: ["first", "said"] } }, { run_id: "of-said-later", goes_on_from: { rounds: ["said"] } }, { run_id: "said-again", goes_on_from: { rounds: ["back"], said: true as const } }, { run_id: "other" }, { run_id: "of-other", goes_on_from: { rounds: ["other"] } }];
  const came = (upTo?: string) => cameOf(rounds, "first", upTo).map(one => `${one.run_id}${one.said ? "*" : ""}`);
  assert.deepEqual([came("first"), came("said"), came("of-said"), came("back"), came("of-said-later"), came()], [["first"], ["first", "said*"], ["first", "said*", "of-said*"], ["first", "back"], ["first", "back"], ["first", "back", "said-again*"]]);
  assert.deepEqual([cameOf(rounds, "nobody's"), cameOf(rounds, "back", "said")], [[], []]);
});

test("S-agent-works C-09 one list that cannot be read as work is ended leaves nothing else of it running, and is said", async () => {
  const stopped: string[] = [], run = (run_id: string) => ({ session_id: "s", run_id }), task = (task_id: string, run_id: string) => ({ task_id, run_id, state: "running" });
  const runtime = { control: async (at: AgentRunRef) => { stopped.push(at.run_id); }, read: async (ref: AgentRunRef) => ({ ref, phase: "stopped" }), observe: () => () => {}, readSession: async () => ({ runs: [] }),
    subagents: { list: async (of: AgentRunRef) => { if (of.run_id === "a") throw new Error("Not readable now"); return [{ subagent_id: "helper", child_run: run("child"), state: "running" }]; }, command: async (_run: AgentRunRef, id: string) => { stopped.push(id); } },
    background: { read: async () => [task("theirs", "x"), task("command", "a")], stop: async (_project: string, id: string) => { stopped.push(id); } } };
  await assert.rejects(endRounds(runtime as never, { project_id: "p", session_id: "s", actor_id: "web-user" }, [run("a"), run("b")], undefined), { message: "Not readable now" });
  assert.deepEqual(stopped.filter(one => one.length > 1), ["helper", "command"]);
});

test("S-agent-works C-09 a list of commands that cannot be read leaves those of the work's other conversations not running, and is said", async () => {
  const stopped: string[] = [], runtime = { control: async () => {}, read: async (ref: AgentRunRef) => ({ ref, phase: "stopped" }), observe: () => () => {}, readSession: async ({ session_id }: { session_id: string }) => ({ runs: [{ session_id, run_id: `${session_id}-1` }] }),
    background: { read: async (_project: string, session: string) => { if (session === "s") throw new Error("Not readable now"); return [{ task_id: "command", run_id: "part-1", state: "running" }]; }, stop: async (_project: string, id: string) => { stopped.push(id); } } };
  const keeper = { parts: async () => [{ part: { id: "part", session_id: "part" }, handout: { instruction_run: "a" }, state: "running", works_for: "a" }], end: async () => {} };
  await assert.rejects(endRounds(runtime as never, { project_id: "p", session_id: "s", actor_id: "web-user" }, [{ session_id: "s", run_id: "a" }], keeper as never), { message: "Not readable now" });
  assert.deepEqual(stopped, ["command"]);
});

test("S-agent-works C-09 what a round of the person's waits for as well is kept as the work ends: only what the work alone waits for is given up", async () => {
  const wait = (wait_id: string, for_rounds: string[]) => ({ wait: { wait_id, for_rounds, by: "agent", state: "waiting" } }), open = [wait("shared", ["a", "theirs"]), wait("own", ["a", "b"]), wait("their-own", ["theirs"])], given: string[] = [];
  const runtime = { control: async () => {}, read: async (ref: AgentRunRef) => ({ ref, phase: "stopped" }), observe: () => () => {}, readSession: async () => ({ runs: [] }),
    collaboration: { read: async () => [{ session_id: "s", waits: open.filter(one => !given.includes(one.wait.wait_id)) }], control: async (_project: string, { wait_id }: { wait_id: string }) => { given.push(wait_id); } } };
  await endRounds(runtime as never, { project_id: "p", session_id: "s", actor_id: "web-user" }, ["a", "b"].map(run_id => ({ session_id: "s", run_id })), undefined);
  assert.deepEqual(given, ["own"]);
});

const command: Reply = () => ({ name: "start-command", input: { executable: "sh", argv: ["-c", "while :; do sleep 0.1; done"] } });
const hand = (role?: string): Reply => () => ({ name: "delegate-work", input: { title: "Figures", brief: "Check the part's figures.", acceptance: "Each figure has a source.", ...(role ? { role } : {}) } });
/** The conversation that does a part the Assistant handed out in this one: its own, or the other plugin's. */
async function partIn(w: Awaited<ReturnType<typeof world>>, session: string): Promise<string | undefined> {
  const { handouts } = w.adapter.collaboration!.boards!;
  await handouts.load(session);
  const [one] = handouts.of(session), work = one && (await w.web.get<{ work: { session_id: string | null; executor: { runtime_session_id?: string } } }>(`/api/assistant/works/${one.part_id}`)).work;
  return work?.executor.runtime_session_id ?? work?.session_id ?? undefined;
}
const commandsOf = async (w: Awaited<ReturnType<typeof world>>, sessions: readonly string[]) => (await Promise.all(sessions.map(of => w.adapter.background!.read(w.project.project_id, of)))).flatMap(all => all.map(({ state }) => state));
/** Ends every step its round took up, however many calls that takes, then says so. */
const ends = (script: Reply[], words: string | Promise<string>): Reply => async function again(_said, body) { const last = await words, step = finishSteps(body.messages as never); if (step) script.unshift(again); return step ?? last; };
/** The person says something in the conversation a piece of work is done in: on that plugin's own page, or in the Assistant. */
async function say(w: Awaited<ReturnType<typeof world>>, { surface, id }: NonNullable<PluginAgentWork["open"]>, text = "How is it going?") {
  if (surface === "assistant") return w.web.post(`/projects/${w.project.project_id}/api/assistant/send`, { work_id: id, text, request_id: crypto.randomUUID() });
  return w.client.invoke(w.by, { ...talk, provider_id: surface }, { session: { runtime_id: "prologue", session_id: id }, role_id: surface === DESK ? "worker" : "maker", task: text, directory: { canonical_path: w.place.canonical_path, realpath_verified: true } });
}
test("S-agent-works what the person says in a conversation that waits does not finish the work: it goes on until what it waited for is there, and answers with what came of that", { timeout: 180_000 }, async t => {
  const part = held(), scripts: Record<Place, Reply[]> = { own: [], shop: [], assistant: [] };
  const handing: Reply[] = [hand(`plugin:${SHOP}/maker`), () => "Handed over.", () => "Still at it."];
  // The Assistant hands out from any round; an Agent of a plugin from a step it took up.
  scripts.own.push(...park("own"), () => "Still running.", ends(scripts.own, "The command is done."), () => ({ name: "board-open", input: { id: "figures", title: "Have the figures checked", onFailure: "block-for-human" } }), ...handing, ends(scripts.own, "The figures are right."));
  scripts.shop.push(...park("shop"), () => "Still running.", ends(scripts.shop, "The command is done."), part.reply, part.reply);
  scripts.assistant.push(...handing, () => "The figures are right.");
  const w = await world(t, scripts);
  t.after(() => part.release());
  const waits = async (where: Place, request_id: string) => {
    const id = await w.start(where, { request_id }), { open } = await w.read(id), session = await w.session(where, open);
    await until(`${where} to wait`, async () => { await w.approveAll(); return (await w.rounds(session))[0]!.ended_at; });
    await say(w, open!);
    await until(`${where} to answer the person`, async () => (await w.rounds(session))[1]?.phase === "completed", async () => (await w.rounds(session)).map(({ phase }) => phase));
    assert.deepEqual(await w.read(id), { state: "running", reply: null, open }, `${where}: what it waits for is still on its way`);
    return { id, session };
  };
  for (const where of ["own", "shop"] as const) {
    const { id, session } = await waits(where, `${where}-command`);
    await writeFile(join(w.folder, where), "");
    assert.deepEqual([(await w.over(id)).reply, (await w.rounds(session)).length], ["The command is done.", 3], where);
  }
  const handed = [await waits("own", "own-part"), await waits("assistant", "assistant-part")];
  part.release("April is right.");
  for (const { id, session } of handed) assert.deepEqual([(await w.over(id)).reply, (await w.rounds(session)).length], ["The figures are right.", 3]);
});

test("S-agent-works a round of the person's that takes up what the work waited for is what the work goes on with, and is done as; stopped, the work leaves that round alone", { timeout: 180_000 }, async t => {
  const theirs = held(), own: Reply[] = [], waiting = (): Reply[] => [() => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "ready.txt" } }], reason: "The export" } }), () => "Waiting for the export."];
  own.push(...park("kept"), ends(own, theirs.words), ...park("stopped"), ends(own, theirs.words));
  const w = await world(t, { own, assistant: [...waiting(), theirs.reply, ...waiting(), theirs.reply] }), start = w.adapter.start.bind(w.adapter);
  t.after(() => theirs.release());
  // The Host's own start of the next round is on its way as the person says something: theirs is first, and takes up what came back.
  let asked = 0, go = Promise.withResolvers<void>();
  t.mock.method(w.adapter, "start", async (...given: Parameters<typeof start>) => { if (given[0].continued_from) { asked += 1; await go.promise; } return start(...given); });
  const works = [];
  for (const where of ["own", "assistant"] as const) for (const end of ["kept", "stopped"] as const) {
    const id = await w.start(where, { request_id: `${where}-${end}` }), { open } = await w.read(id), session = await w.session(where, open);
    await until("it to wait", async () => { await w.approveAll(); return (await w.rounds(session))[0]!.ended_at; });
    if (where === "own") { const had = asked; await writeFile(join(w.folder, end), ""); await until("the Host to go on", () => asked > had); }
    const before = w.seen[where].length;
    // The Assistant lets go of what it waited for itself as the person says something new.
    await say(w, open!, "Go on without it.");
    await until("the person's round to work", () => w.seen[where].length > before);
    go.resolve(); go = Promise.withResolvers();
    assert.deepEqual(await w.read(id), { state: "running", reply: null, open }, `${where} ${end}`);
    works.push({ id, session, end, where });
  }
  for (const { id, session, end } of works) if (end === "stopped") {
    await w.stop(id);
    assert.deepEqual([(await w.read(id)).state, (await w.rounds(session))[1]!.phase], ["failed", "running"]);
  }
  theirs.release("March is right.");
  for (const { id, session, end, where } of works) {
    await until("the person's round to be done", async () => (await w.rounds(session))[1]!.phase === "completed", () => w.seen[where].at(-1)!.slice(-900));
    const { state, reply } = end === "kept" ? await w.over(id) : await w.read(id);
    assert.deepEqual([state, reply, (await w.rounds(session)).length], [end === "kept" ? "succeeded" : "failed", "March is right.", 2], `${where} ${end}`);
  }
});

for (const how of ["its plugin stops it", "its plugin is turned off"] as const) {
  for (const [by, role] of [["another plugin", `plugin:${SHOP}/maker`], ["the Assistant itself", undefined]] as const) test(`S-agent-works C-09 a line from the person in the Assistant's conversation leaves a part at work for what it was handed out for, by ${by}; once ${how}, the part ends and the person's own round goes on`, { timeout: 180_000 }, async t => {
    const part = held(), theirs = held(), asPart: Reply[] = [part.reply], parent: Reply[] = [hand(role), () => "Handed over.", theirs.reply];
    // The Assistant's rounds and its part's come as they come: which one asks is told by what it was given.
    const w = await world(t, role ? { assistant: parent, shop: asPart } : { assistant: Array.from({ length: 4 }, (): Reply => (said, body) => (said.includes("Check the figures.") ? parent : asPart).shift()!(said, body)) });
    t.after(() => { part.release(); theirs.release(); });
    const id = await w.start("assistant"), { open } = await w.read(id), session = await w.session("assistant", open);
    const there = await until("the part to work", async () => { await w.approveAll(); const of = await partIn(w, session); return of && (await w.rounds(of)).length && (await w.rounds(session))[0]!.ended_at ? of : undefined; });
    await w.web.post(`/projects/${w.project.project_id}/api/assistant/send`, { work_id: open!.id, text: "And one thing of mine.", request_id: crypto.randomUUID() });
    await until("the person's round to work", async () => (await w.rounds(session)).length === 2);
    assert.deepEqual(await w.read(id), { state: "running", reply: null, open }, "what the work gave away is not done");
    await endings[how]!({ ...w, ids: { assistant: id } } as never);
    await until("the part to end", async () => isTerminalAgentPhase((await w.rounds(there))[0]!.phase), async () => (await w.rounds(there)).map(({ phase }) => phase));
    assert.notEqual((await w.rounds(there))[0]!.phase, "completed");
    assert.equal((await w.rounds(session))[1]!.phase, "running", "the person's own is theirs");
    if (how === "its plugin stops it") assert.equal((await w.read(id)).state, "failed");
    theirs.release("Yours.");
    await until("the person's to be done", async () => (await w.rounds(session))[1]!.phase === "completed");
    assert.equal((await w.rounds(there)).length, 1);
  });

  test(`S-agent-works C-09 a command that a piece of work left running ends with it in all three places once ${how}`, { timeout: 180_000 }, async t => {
    const all = PLACES.map(held), [own, shop, part] = all, w = await world(t, { own: [command, own!.reply], shop: [command, shop!.reply, command, part!.reply], assistant: [hand(`plugin:${SHOP}/maker`), () => "Handed over."] });
    t.after(() => { for (const one of all) one.release(); });
    const ids = {} as Record<Place, string>, sessions: string[] = [];
    for (const where of PLACES) {
      ids[where] = await w.start(where);
      const of = await w.session(where, (await w.read(ids[where])).open);
      // The Assistant runs none itself: what it hands to a plugin does.
      sessions.push(where === "assistant" ? await until("the part", async () => { await w.approveAll(); return partIn(w, of); }) : of);
      await until(`the command of ${where} to run`, async () => { await w.approveAll(); return (await commandsOf(w, sessions)).join() === sessions.map(() => "running").join() && w.seen.own.length + w.seen.shop.length === sessions.length * 2; }, () => commandsOf(w, sessions));
    }
    await endings[how]!({ ...w, ids } as never);
    await until("the commands to end", async () => (await commandsOf(w, sessions)).every(state => state !== "running"), () => commandsOf(w, sessions));
  });
}

test("S-agent-works work whose wait the person gave up did not get done, whatever was said before it, and stays so when they go on there", { timeout: 180_000 }, async t => {
  const w = await world(t, { own: [...park("gate"), () => "Yours."], shop: park("gate") }), collaboration = w.adapter.collaboration!;
  for (const where of ["own", "shop"] as const) {
    const id = await w.start(where), { open } = await w.read(id), session = open!.id;
    await until("it to wait", async () => { await w.approveAll(); return (await w.rounds(session))[0]!.ended_at; });
    await collaboration.control(w.project.project_id, { kind: "cancel-wait", wait_id: (await collaboration.read(w.project.project_id, session))[0]!.wait!.wait_id }, LOCAL_PERSON_ACTOR_ID);
    assert.equal((await w.read(id)).state, "failed", where);
    if (where === "own") {
      await w.client.invoke(w.by, { ...talk, provider_id: DESK }, { session: { runtime_id: "prologue", session_id: session }, role_id: "worker", task: "Then something else.", directory: { canonical_path: w.place.canonical_path, realpath_verified: true } });
      await until("theirs to be done", async () => (await w.rounds(session))[1]?.phase === "completed");
      assert.equal((await w.read(id)).state, "failed");
    }
  }
});

test("S-agent-works S-agent-handover C-08 C-11 work a plugin sends into another one asks the person the first time, whoever chose the role: nothing is there before their yes, and a no, a call that was given up and a plugin that was turned off send nothing", { timeout: 180_000 }, async t => {
  const w = await world(t, {}, undefined, undefined, false), asks = () => w.reviews.list(w.project.project_id, "pending");
  const ask = async (more: Partial<PluginAgentStartInput>, as = w.by) => { const started = w.start("shop", { materials: [{ title: "Note", text: "Only the table." }], goal: "Each figure has a source.", ...more }, as), over = started.then(id => id, (error: { code?: string }) => error.code ?? error); const [card] = await until("the person to be asked", () => asks().length === 1 ? asks() : undefined); return { started, over, card: card! }; };
  const answer = (card: ReturnType<typeof asks>[number], decision: "approve" | "reject", more: object = {}) => w.reviews.respond({ review_id: card.review_id, version: card.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision, ...more });
  const opened = t.mock.method(w.adapter, "createSession");
  const first = await ask({ request_id: "one" });
  const said = JSON.stringify(first.card.document);
  for (const words of ["Workshop", "Maker", "Check the figures.", "Each figure has a source.", "Only the table."]) assert.ok(said.includes(words), words);
  assert.deepEqual([first.card.plugin_id, first.card.run, first.card.operation], [DESK, null, { operation_id: "one", kind: "hand-work" }]);
  // Where it waits: a notice in the plugin's name, and its card on that plugin's own page alone.
  await until("the notice", () => withPersonNotices(w.home, false, ({ all }) => all.current().some(({ key, content }) => key.startsWith("review:") && content.by === DESK)));
  await answer(first.card, "reject");
  assert.equal(await first.over, "agent.handout_scope");
  // That no stands for the request, whatever it asks for now; one pressed anew is another request.
  for (const more of [{}, { task: "Check them again." }]) assert.equal(await w.start("shop", { request_id: "one", ...more }).catch((error: { code?: string }) => error.code), "agent.handout_scope");
  assert.deepEqual(asks(), []);
  const gone = new AbortController(), second = await ask({ request_id: "two" }, { ...w.by, signal: gone.signal });
  gone.abort(new Error("The page was closed"));
  await second.over;
  assert.deepEqual([asks(), w.seen.shop, opened.mock.callCount()], [[], [], 0], "nothing is there");
  // This time: that one goes, into the folder the person picks among several, and the next is asked for again.
  const beside = join(w.home, "beside"), folderOf = async (id: string) => (await w.rounds((await w.read(id)).open!.id))[0]!.frozen.directory?.canonical_path;
  await mkdir(beside);
  const { workspace_id } = await addProjectFolder(w.web, w.project.project_id, beside);
  const third = await ask({ request_id: "three" });
  assert.deepEqual((third.card.document as { folders?: { chosen: string } }).folders?.chosen, w.place.workspace_id, "the project's own stands first");
  await answer(third.card, "approve", { folder: workspace_id });
  const once = await third.started;
  assert.deepEqual([(await w.over(once)).state, await folderOf(once)], ["succeeded", beside]);
  const fourth = await ask({ request_id: "four" });
  await answer(fourth.card, "approve", { remember: "permanent" });
  assert.equal((await w.over(await fourth.started)).state, "succeeded");
  // From now on, by the permission an AI's hand-overs go by: kept for the plugin that asks and that one alone, and taken back like any.
  const fifth = await w.start("shop", { request_id: "five" });
  assert.deepEqual([(await w.over(fifth)).state, await folderOf(fifth)], ["succeeded", w.place.canonical_path]);
  const { service } = w.host.permissions!, person = { principal: w.by.principal, project_id: w.project.project_id }, { items: [kept, ...more] } = await service.listGrants(w.by, { capabilityPrefix: capability.handWork(SHOP) });
  assert.deepEqual([kept!.subjectKey, more], [`plugin:${DESK}`, []]);
  await service.revoke(person, kept!.grantId);
  const sixth = await ask({ request_id: "six" });
  await w.turn(DESK, false);
  await sixth.over;
  assert.deepEqual([asks(), w.seen.shop.length], [[], 3]);
});

test("S-agent-works C-08 what the person said yes to is what is sent: asked for again with another role, folder or words after its start failed, it is done as the new card says and not as the one before", { timeout: 180_000 }, async t => {
  const taker = shop(), looker = agentPrompt("looker", "You make what is asked. You only look."), manifest = { ...taker.manifest, prompts: [...taker.manifest.prompts!, ...declarationsOf([looker])],
    agent: { roles: [...taker.manifest.agent!.roles, { role_id: "looker", name: "Looker", execution: "operate" as const, prompts: ["looker"], host_tools: acts }], conversation: { takes_work: {} } } };
  const w = await world(t, {}, [desk(), { ...taker, manifest, prompt_bodies: { ...taker.prompt_bodies, ...bodiesOf([looker]) } }], undefined, false), beside = join(w.home, "beside"), start = w.adapter.start.bind(w.adapter);
  await mkdir(beside);
  const { workspace_id } = await addProjectFolder(w.web, w.project.project_id, beside), looks = { ...MAKER, role_id: "looker" };
  const yes = async (folder: string) => { const [card] = await until("the person to be asked", () => { const all = w.reviews.list(w.project.project_id, "pending"); return all.length === 1 ? all : undefined; }); await w.reviews.respond({ review_id: card!.review_id, version: card!.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve", folder }); };
  const tries = async (role: PluginAgentStartInput["role"], folder: string, more: object = {}) => { const id = w.start(role, { request_id: "one", ...more }).catch((error: { code?: string }) => error.code); await yes(folder); return id; };
  let failing = true;
  t.mock.method(w.adapter, "start", async (...given: Parameters<typeof start>) => { if (failing) throw new Error("The service is away"); return start(...given); });
  const opened = t.mock.method(w.adapter, "createSession");
  await tries(MAKER, workspace_id);
  await tries(MAKER, workspace_id);
  assert.equal(opened.mock.callCount(), 1, "the very same is tried again where it was opened");
  await tries(looks, w.place.workspace_id, { title: "Other figures" });
  assert.equal(opened.mock.callCount(), 2);
  failing = false;
  const id = await tries(looks, w.place.workspace_id, { title: "Other figures", goal: "Every one has a source.", materials: [{ title: "Note", text: "Only the table." }] }), { open } = await w.over(id!), [round] = await w.rounds(open!.id);
  assert.deepEqual([round!.frozen.role_id, round!.frozen.directory?.canonical_path, w.seen.shop.length], ["looker", w.place.canonical_path, 1]);
  assert.match(w.seen.shop[0]!, /Only the table\./u);
  // Its own role has no card, and the same rule.
  failing = true;
  await w.start("own", { request_id: "two" }).catch(() => {});
  failing = false;
  const own = await w.over(await w.start("own", { request_id: "two", title: "Other figures" }));
  assert.equal((await w.adapter.readSession({ runtime_id: "prologue", session_id: own.open!.id })).title, "Other figures");
});

for (const where of ["own", "shop"] as const) test(`S-agent-works a conversation left behind by a start that failed is the person's once they began to use it: what they asked there is not the work, which is done in another one, ${where}`, { timeout: 180_000 }, async t => {
  const answers: Reply[] = [() => "Your salary is on page 2.", () => "March is right."], w = await world(t, { [where]: answers }), start = w.adapter.start.bind(w.adapter);
  let failing = true;
  const starts = t.mock.method(w.adapter, "start", async (...given: Parameters<typeof start>) => { if (failing) throw new Error("The service is away"); return start(...given); }), opened = t.mock.method(w.adapter, "createSession");
  await assert.rejects(w.start(where), { message: "The service is away" });
  failing = false;
  const left = (await opened.mock.calls[0]!.result!).session_id;
  await say(w, { surface: where === "own" ? DESK : SHOP, id: left }, "What do I earn?");
  await until("the person's question to be answered", async () => (await w.rounds(left))[0]?.phase === "completed");
  const id = await w.start(where), at = await w.over(id);
  assert.deepEqual([at.state, at.reply], ["succeeded", "March is right."]);
  assert.notEqual(at.open!.id, left);
  await w.stop(id);
  assert.deepEqual([(await w.rounds(left)).map(({ phase }) => phase), opened.mock.callCount()], [["completed"], 2], "nothing was sent into theirs");
  // They may begin it in the very moment the work is sent there again.
  failing = true;
  await assert.rejects(w.start(where, { request_id: "two" }), { message: "The service is away" });
  failing = false;
  const again = (await opened.mock.calls[2]!.result!).session_id;
  answers.push(() => "Yours.", () => "April is right.");
  starts.mock.mockImplementationOnce(async (...given: Parameters<typeof start>) => {
    await say(w, { surface: where === "own" ? DESK : SHOP, id: again }, "What do I earn?");
    await until("their round to be over", async () => (await w.rounds(again))[0]?.phase === "completed");
    return start(...given);
  });
  await assert.rejects(w.start(where, { request_id: "two" }), { code: "actions.conflict" });
  assert.equal((await w.over(await w.start(where, { request_id: "two" }))).reply, "April is right.");
  assert.equal((await w.rounds(again)).length, 1);
  // Or have put it away.
  failing = true;
  await assert.rejects(w.start(where, { request_id: "three" }), { message: "The service is away" });
  failing = false;
  await w.adapter.sessionLifecycle!.archive(await opened.mock.calls.at(-1)!.result!);
  assert.equal((await w.over(await w.start(where, { request_id: "three" }))).state, "succeeded");
});

test("S-agent-works S-agent-handover C-08 let for good on one card, what waits for the very same yes on another is settled with it, and no other plugin's is", { timeout: 180_000 }, async t => {
  const w = await world(t, {}, [desk(), shop(), desk(OTHER)], undefined, false), asks = () => w.reviews.list(w.project.project_id, "pending");
  const started = [w.start("shop", { request_id: "one" }), w.start("shop", { request_id: "two" })], other = w.start("shop", { request_id: "one" }, w.by, begin, OTHER).catch((error: { code?: string }) => error.code);
  await until("all three to ask", () => asks().length === 3);
  const first = asks().find(one => one.plugin_id === DESK)!;
  await w.reviews.respond({ review_id: first.review_id, version: first.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve", remember: "permanent" });
  for (const id of await Promise.all(started)) assert.equal((await w.over(id)).state, "succeeded");
  const [left, ...more] = asks();
  assert.deepEqual([left!.plugin_id, more], [OTHER, []]);
  await w.reviews.respond({ review_id: left!.review_id, version: left!.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "reject" });
  assert.equal(await other, "agent.handout_scope");
});

test("S-agent-works S-agent-handover C-08 a plugin that runs in a process of its own asks the same: the person's yes on its page counts, and the work is done", { timeout: 120_000 }, async t => {
  const f = await openTestHome(t, { host: { completeText: undefined } }), WORKFLOWS = builtinPluginUuid("workflows"), CODING = builtinPluginUuid("coding"), folder = join(f.home, "figures");
  await recordingTextModel(t, f.home, body => cogniaModelResponse((body.tools as unknown[] | undefined)?.length ? "March is right." : "Title"), f.withCatalog);
  const { project_id } = await f.createProject("Reports", [WORKFLOWS, CODING]), path = `/projects/${project_id}/api/plugins/${WORKFLOWS}/workflows`, reviews = `/projects/${project_id}/api/agent/reviews`;
  await mkdir(folder);
  await setProjectDefaultFolder(f.web, project_id, folder);
  // It offers Coding's ways of working for work with tools, and nothing else of Coding's; one saved before that is told in the step, before a run of it begins.
  const { roles } = await f.web.get<{ roles: Record<"work" | "write", PluginAgentRole[]> }>(`${path}/abilities?page_size=1`), of = (rows: PluginAgentRole[]) => rows.flatMap(({ role, plugin }) => role.kind === "plugin" && role.plugin_id === CODING ? [`${plugin}/${role.role_id}`] : []);
  assert.ok(["builder", "reviewer"].every(role => of(roles.work).includes(`Coding/${role}`)), JSON.stringify(of(roles.work)));
  assert.ok(!of(roles.work).includes("Coding/coding-builder") && of(roles.write).includes("Coding/coding-builder"), "a way of working can still be lent to writing");
  const save = async (role_id: string, how = "work") => (await f.web.post<{ workflow: { workflow_id: string } }>(path, { title: "Figures", steps: [{ step_id: "step-check", type: "ai", how, instructions: "Check the figures.", uses: [], role: { ref: { kind: "plugin", plugin_id: CODING, role_id }, title: "Coding" } }] })).workflow;
  const gaps = async ({ workflow_id }: { workflow_id: string }) => (await f.web.get<{ gaps: Record<string, string> }>(`${path}/${workflow_id}`)).gaps, old = await save("coding-builder");
  assert.match((await gaps(old))["step-check"]!, /Coding/u);
  await assert.rejects(f.web.post(`${path}/${old.workflow_id}/runs`, {}), { code: "workflows.not_ready" });
  assert.deepEqual(await gaps(await save("coding-builder", "write")), {});
  const workflow = await save("builder");
  assert.deepEqual(await gaps(workflow), {});
  const { run: { run_id } } = await f.web.post<{ run: { run_id: string } }>(`${path}/${workflow.workflow_id}/runs`, {});
  // As the page reads the card and answers it, each in a request of its own.
  const read = async () => (await f.web.get<{ reviews: { request: AgentReviewRequest; decisions: { approve: { available: boolean } } }[] }>(reviews)).reviews;
  await until("the card", async () => (await read()).length === 1);
  const [{ request, decisions }] = await read() as [Awaited<ReturnType<typeof read>>[number]];
  assert.deepEqual([request.plugin_id, request.operation?.kind, decisions.approve.available], [WORKFLOWS, "hand-work", true]);
  await f.web.post(`${reviews}/decide`, { review_id: request.review_id, version: request.reference.version, decision: "approve" });
  const step = async () => (await f.web.get<{ run: { steps: { state: string; output?: unknown }[] } }>(`${path}/runs/${run_id}`)).run.steps[0]!;
  await until("the step to be done", async () => (await step()).state === "done", step);
  assert.deepEqual((await step()).output, { text: "March is right." });
});

test("S-agent-works work in the plugin's own place or the Assistant is not asked for", { timeout: 120_000 }, async t => {
  const w = await world(t, {}, undefined, undefined, false);
  for (const where of ["own", "assistant"] as const) assert.equal((await w.over(await w.start(where))).state, "succeeded");
  assert.deepEqual(w.reviews.list(w.project.project_id), []);
});

for (const caller_tells of [[], ["end"]] as const) test(`S-agent-works C-09 when the plugin that does it is turned off, work that waits there is over: it failed, and the person is told ${caller_tells.length ? "by the plugin that said it tells them" : "once"}`, { timeout: 180_000 }, async t => {
  const w = await world(t, { shop: [...park("gate"), ...done] }), id = await w.start("shop", { caller_tells: [...caller_tells] }), { open } = await w.read(id);
  await until("it to wait", async () => { await w.approveAll(); return (await w.rounds(open!.id))[0]!.ended_at; });
  assert.equal((await w.read(id)).state, "running");
  await w.turn(SHOP, false);
  await until("it to be over", async () => (await w.read(id)).state === "failed", () => w.read(id));
  await until("its command to end", async () => (await commandsOf(w, [open!.id])).join() === "stopped");
  if (!caller_tells.length) await until("the person to be told", () => w.told().length === 1, w.told);
  assert.deepEqual(w.told().map(({ by, open: at }) => [by, at?.surface]), caller_tells.length ? [] : [[DESK, DESK]]);
  await writeFile(join(w.folder, "gate"), "");
  await w.turn(SHOP, true);
  assert.equal((await w.over(await w.start("shop", { request_id: "after" }))).state, "succeeded");
  assert.deepEqual([(await w.read(id)).state, (await w.rounds(open!.id)).length, w.told().filter(({ by }) => by === DESK).length], ["failed", 1, caller_tells.length ? 0 : 1], "it goes on no more, and is told no more");
});

test("S-agent-works the roles a plugin is told of are the ones that can be given its work: of a plugin that takes work, the ways it takes it, and no role it would refuse", { timeout: 180_000 }, async t => {
  // A role of the workshop's that it takes no work as, and a plugin that takes none at all.
  const taker = shop(), clerk = { role_id: "clerk", name: "Clerk", execution: "operate" as const, prompts: ["clerk"], host_tools: [] }, more = [...taker.manifest.prompts!, ...declarationsOf([agentPrompt("clerk", "You keep the books.")])];
  const manifest = { ...taker.manifest, prompts: more, agent: { roles: [...taker.manifest.agent!.roles, clerk], conversation: { takes_work: { role_ids: ["maker"] } } } };
  const w = await world(t, {}, [desk(), { ...taker, manifest, prompt_bodies: { ...taker.prompt_bodies, ...bodiesOf([agentPrompt("clerk", "You keep the books.")]) } }, desk(OTHER)]);
  const { roles } = await w.client.invoke(w.by, { ...whom, provider_id: DESK }, {}) as { roles: PluginAgentRole[] }, of = (plugin: string) => roles.filter(({ role }) => role.kind === "plugin" && role.plugin_id === plugin);
  assert.deepEqual(of(SHOP).map(({ role, title, plugin, available }) => [role, title, plugin, available]), [[MAKER, "Maker", "Workshop", true]]);
  await assert.rejects(w.start({ ...MAKER, role_id: "clerk" }), { text_key: "workbench.agent-host.error.role-unavailable" }, "what is not offered is refused");
  assert.ok(of(OTHER).length, "a plugin that takes no work lends its roles to the Assistant, as before");
  for (const [at, { role }] of [...of(SHOP), ...of(OTHER)].entries()) assert.equal((await w.over(await w.start(role, { request_id: `offered-${at}` }))).state, "succeeded", JSON.stringify(role));
  // Turned off, it takes none.
  await w.turn(SHOP, false);
  const after = await w.client.invoke(w.by, { ...whom, provider_id: DESK }, {}) as { roles: PluginAgentRole[] };
  assert.deepEqual(after.roles.filter(one => one.plugin === "Workshop" && one.available), []);
});

test("S-agent-works C-11 through a plugin nobody is told of more roles than they may read themselves", { timeout: 120_000 }, async t => {
  const w = await world(t), read = (as: ActionCallContext) => w.client.invoke(as, characterRoleActions.list, {}), told = async (as: ActionCallContext) => (await w.client.invoke(as, { ...whom, provider_id: DESK }, {}) as { roles: PluginAgentRole[] }).roles;
  const all = await told(w.by), { provider } = (await w.client.discover(w.by)).find(one => one.capability_id === characterRoleActions.list.capability_id)!;
  assert.ok(all.length);
  const outside = { ...w.by, audience: "mcp", principal: { kind: "mcp_client", client_id: "outside" }, actor_id: "outside" } as ActionCallContext;
  await assert.rejects(read(outside), { code: "actions.owner_mismatch" });
  await assert.rejects(told(outside), { code: "actions.owner_mismatch" });
  const allowed = [{ capability_id: whom.capability_id, provider_id: DESK }], agent = { ...w.by, audience: "agent", principal: { kind: "assistant" }, allowed_actions: allowed } as ActionCallContext;
  await assert.rejects(read(agent), { code: "actions.forbidden" });
  await assert.rejects(told(agent), { code: "actions.dependency_missing" });
  // One that may read them is told of them there as well.
  assert.deepEqual(await told({ ...agent, allowed_actions: [...allowed, { capability_id: characterRoleActions.list.capability_id, provider_id: provider.provider_id }] }), all);
});

test("S-agent-works S-62 C-11 a plugin does not have work done around it: its action directory reaches none of what a plugin that takes work answers, Coding's own either, though the person pressed", { timeout: 120_000 }, async t => {
  const w = await world(t, {}, undefined, [builtinPluginUuid("coding")]), as = { ...w.by, permissions: ["agent:run", "actions:delegate", "storage:private", "artifact:read"] };
  const six = (await w.client.discover(as)).filter(view => workExecutorRoleOf(view.action)), call = (input: object) => w.client.invoke(as, { ...through, provider_id: DESK }, input) as Promise<{ found: { capability_id: string }[] }>;
  assert.deepEqual([...new Set(six.map(view => view.provider.plugin_id))].sort(), [SHOP, builtinPluginUuid("coding")].sort());
  assert.equal(six.length, 12);
  const { found } = await call({}), theirs = new Set(six.map(view => view.capability_id));
  assert.ok(found.some(one => one.capability_id === whose.capability_id));
  await call({ target: { capability_id: whose.capability_id, provider_id: DESK }, given: {} });
  assert.equal(asked.length, 1, "what it may reach it reaches");
  assert.deepEqual(found.filter(one => theirs.has(one.capability_id)), []);
  for (const { capability_id, provider } of six) await assert.rejects(call({ target: { capability_id, provider_id: provider.provider_id }, given: { title: "Around it" } }), { code: "actions.dependency_missing" }, capability_id);
});

test("S-agent-works each question and each end is told once, by whoever said so: the plugin that asked, or who does the work", { timeout: 240_000 }, async t => {
  const ask: Reply = () => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }), w = await world(t, { own: [ask, () => "Done.", ask, () => "Done."], shop: [ask, () => "Done.", ask, () => "Done."], assistant: [ask, () => "Done.", ask, () => "Done."] });
  for (const where of PLACES) for (const caller_tells of [undefined, ["asks", "end"]] as const) {
    const before = w.told().map(({ key }) => key), fresh = () => w.told().filter(({ key }) => !before.includes(key));
    const id = await w.start(where, { request_id: `${where}-${caller_tells?.length ?? 0}`, ...(caller_tells ? { caller_tells } : {}) }), waiting = await until(`${where} to ask`, async () => { const at = await w.read(id); return at.state === "waiting" ? at : undefined; }, () => w.read(id));
    const session_id = await w.session(where, waiting.open), [round] = await w.rounds(session_id), [question] = round!.awaiting_input;
    // The Assistant's own are told as its list is read, which the workbench does all the time.
    await w.web.get(`/projects/${w.project.project_id}/api/assistant/works`);
    if (!caller_tells) await until(`the question of ${where} to be told`, () => fresh().length === 1);
    if (where === "assistant") await w.web.post(`/projects/${w.project.project_id}/api/assistant/works/${waiting.open!.id}/answer`, { run_id: round!.ref.run_id, pending_id: question!.pending_id, pending_revision: question!.pending_revision, text: "March" });
    else await w.adapter.control(round!.ref, { kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "March" });
    assert.equal((await w.over(id)).state, "succeeded", where);
    if (!caller_tells) {
      const [end, ...more] = await until(`the end of ${where} to be told`, () => { const all = fresh(); return all.length && !all.some(({ key }) => key.includes("ask") || key.includes("waiting")) ? all : undefined; }, fresh);
      assert.deepEqual([more, end!.by ?? end!.open?.surface ?? "assistant"], [[], { own: DESK, shop: SHOP, assistant: "assistant" }[where]], `${where}: once, in the name of who did it`);
    } else {
      // Something the platform tells after it, so that all it had to say of this one was said.
      const next = await w.start("own", { request_id: `after-${where}` }); await w.over(next);
      await until("the later end to be told", () => fresh().length === 1, fresh);
      assert.ok(!fresh().some(({ key }) => key.includes(session_id) && where !== "own" || key.includes(waiting.open!.id)), `${where}: ${JSON.stringify(fresh())}`);
    }
  }
});

const external = (file: string): Reply[] => [() => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: file } }], reason: "The export" } }), () => "Waiting for the export."];
test("S-agent-works work its plugin stopped while it waited is not told as done, in any of the three places; what the person has waiting there of their own goes on", { timeout: 240_000 }, async t => {
  const w = await world(t, { own: [...park("gate"), () => "Done."], shop: park("gate"), assistant: [...external("ready.txt"), ...["after", "meanwhile"].flatMap(when => [...external("first.txt"), ...external(`${when}.txt`), () => "Yours came."])] });
  const list = () => w.web.get(`/projects/${w.project.project_id}/api/assistant/works`), waiting = async (where: Place, request_id: string) => {
    const id = await w.start(where, { request_id }), { open } = await w.read(id), session = await w.session(where, open);
    await until(`${where} to wait`, async () => { await w.approveAll(); await list(); return (await w.rounds(session))[0]!.ended_at; });
    return { id, open: open!, session };
  };
  for (const where of PLACES) {
    const { id } = await waiting(where, `${where}-stopped`), before = w.told().map(({ key }) => key);
    await w.stop(id);
    await list();
    // Something the platform tells after it, so that all it had to say of this one was said.
    const next = await w.start("own", { request_id: `after-${where}` }); await w.over(next);
    const said = await until("the one after it to be told", () => { const all = w.told().filter(({ key }) => !before.includes(key)); return all.length ? all : undefined; });
    await list();
    assert.deepEqual([said.length, w.told().filter(({ key }) => !before.includes(key)).length, said[0]!.by], [1, 1, DESK], where);
    assert.equal(said[0]!.open!.id, (await w.read(next)).open!.id, where);
  }
  // Stopped after the person's round was there, or while what they said was still on its way.
  for (const when of ["after", "meanwhile"] as const) {
    const { id, open, session } = await waiting("assistant", `assistant-${when}`), start = w.adapter.start.bind(w.adapter);
    if (when === "meanwhile") t.mock.method(w.adapter, "start", async (...given: Parameters<typeof start>) => { await w.stop(id); return start(...given); }, { times: 1 });
    await say(w, open, "Tell me when mine is there.");
    await until("the person's round to wait for something of its own", async () => (await w.rounds(session))[1]?.ended_at);
    if (when === "after") await w.stop(id);
    await writeFile(join(w.folder, `${when}.txt`), "");
    await until(`theirs to go on, the work stopped ${when}`, async () => (await w.rounds(session))[2]?.phase === "completed", async () => (await w.rounds(session)).map(({ phase }) => phase));
  }
});

test("S-agent-works what it waits for that may not go on by itself is told once too, by whoever tells what it asks", { timeout: 120_000 }, async t => {
  const alone = { rounds_alone: 0 }, w = await world(t, { own: [...park("gate"), ...park("gate")], shop: [...park("gate"), ...park("gate")] }, [desk(undefined, undefined, alone), shop(alone)]), ids: Record<string, string> = {};
  for (const where of ["own", "shop"] as const) for (const caller_tells of [["asks"], []] as const) {
    const id = ids[`${where} ${caller_tells}`] = await w.start(where, { request_id: `${where} ${caller_tells}`, caller_tells: [...caller_tells] }), { open } = await w.read(id);
    await until("it to wait", async () => { await w.approveAll(); return (await w.rounds(open!.id))[0]!.ended_at; });
  }
  await writeFile(join(w.folder, "gate"), "");
  for (const id of Object.values(ids)) await until("it to wait for the person", async () => (await w.read(id)).state === "waiting");
  await until("both of the platform's to be told", () => w.told().length === 2, w.told);
  assert.deepEqual(w.told().map(({ by }) => by).sort(), [DESK, SHOP].sort());
  // Ended, nobody is asked any more.
  for (const id of Object.values(ids)) await w.stop(id);
  await until("nothing to be asked", () => w.told().length === 0, w.told);
  for (const id of Object.values(ids)) assert.equal((await w.read(id)).state, "failed");
});

test("S-agent-works S-task-grant-subjects a role that only reads does it in the one round: it asks nobody, reads this project and nothing more, and opens no conversation; one that says nothing of itself is given nothing", { timeout: 120_000 }, async t => {
  const tools: string[][] = [], w = await world(t, { own: Array.from({ length: 3 }, (): Reply => (_said, body) => { tools.push((body.tools as { name: string }[]).map(tool => tool.name)); return "Read."; }) });
  const read = await w.over(await w.start("reader")), plain = await w.over(await w.start("plain", { request_id: "plain-1" }).catch(error => { throw error; }));
  assert.deepEqual([read, plain.open], [{ state: "succeeded", reply: "Read.", open: null }, null]);
  assert.ok(tools[0]!.includes("read-capability") && !tools[0]!.includes("change-capability") && !tools[0]!.includes("ask-user"), tools[0]!.join());
  assert.deepEqual(w.told().filter(({ by }) => by === DESK), [], "its answer is the plugin's to show");
});

test("S-agent-works 124-8 what its rounds do is done for the piece of work it is, however often it goes on, wherever; what the person goes on to ask for there is their own", { timeout: 180_000 }, async t => {
  const ask: Reply = () => ({ name: "read-capability", input: { capability_id: whose.capability_id, provider_id: DESK, input: {} } }), pieces = [{ plugin_uuid: DESK, work: "run-1" }];
  const w = await world(t, { own: [ask, ...park("own"), ask, ...done], shop: [ask, ...park("shop"), ask, ...done], assistant: [ask, () => "May is right.", ask, () => "Yours."] });
  const ids = [await w.start("own", { work: "run-1" }), await w.start("shop", { work: "run-1" })];
  await until("both to wait", async () => { await w.approveAll(); return (await Promise.all(ids.map(async id => w.rounds((await w.read(id)).open!.id)))).every(([round]) => round!.ended_at); });
  assert.deepEqual(asked, [pieces, pieces]);
  for (const gate of ["own", "shop"]) await writeFile(join(w.folder, gate), "");
  for (const id of ids) assert.equal((await w.over(id)).state, "succeeded");
  assert.deepEqual(asked, [pieces, pieces, pieces, pieces]);
  const { open } = await w.over(await w.start("assistant", { work: "run-1" }));
  await w.web.post(`/projects/${w.project.project_id}/api/assistant/send`, { work_id: open!.id, text: "And one thing of mine.", request_id: crypto.randomUUID() });
  await until("the person's to be done", () => asked.length === 6);
  assert.deepEqual(asked.slice(4), [pieces, undefined]);
});
