/**
 * S-62 (docs/system/security-invariants/S-62.md): a plugin that only declares that its conversation takes work (`agent.conversation.takes_work`).
 * Neither side is Coding or the Assistant: the plugin that hands work out is one, and the one that takes it is another, with no action, no
 * page and no code of its own for it. Real HTTP, catalog, permissions and Agent Host on a Home of their own; only the model's replies are written here.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ensureSystemAgentService, existingPartitionPluginHost } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, WORK_EXECUTOR_ROLES, workExecutorRoleOf, type ActionCallContext, type ActionDefinition, type WorkExecutorCalls, type WorkExecutorRole, type WorkExecutorTelling } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionClient, PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CONVERSATION_HOST_TOOLS, SUBAGENT_HOST_TOOLS, takenWorkKind, type AgentConversationDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentHostCapabilities, agentRoundMessages, type AgentRunRef, type AgentSessionList, type AgentSubagentCommand, type AgentSubagentRequestResult, type AgentSubagentsCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentCollaborationActions, heldForPerson, openWaits } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { withParts } from "@molis-ai/molis-work-service-agent-host";
import { roundHanded } from "../apps/local-host/dist/assistant/assistant-action-policy.js";
import { pluginChanged } from "../apps/local-host/dist/partition-plugin-scope.js";
import { agentPrompt, bodiesOf, declarationsOf } from "./fixtures/agent-prompts.js";
import { finishSteps } from "./fixtures/board-report.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { recordingTextModel, type ModelWire } from "./fixtures/recording-text-model.js";
import { openActionPage } from "./fixtures/page-actions.js";
import { openTestHome } from "./fixtures/test-home.js";
import { systemTextOf } from "./fixtures/prompt-body.js";
import { roundsWithPicture } from "./fixtures/round-pictures.js";
import { mailDesk } from "./fixtures/mail-desk.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";

const DESK = "3d1c7a52-9c0e-4b77-8d6e-5a2f1b9c4e01", SHOP = "6e4b2f90-1a3d-4c58-a7b1-0c9d8e7f6a02", MAKER = `plugin:${SHOP}/maker`, CHECKER = `plugin:${DESK}/checker`;
const publisher = { publisher_id: "example" }, entrypoints = [{ deployment: "local" as const, entrypoint: "./index.js" }];

const talk: ActionDefinition<{ title: string; task: string; directory: string; session_id?: string }, { ref: AgentRunRef }> = { capability_id: "desk.talk", operation: "command", action: { title: "Talk", description: "Open a conversation and start its first turn.",
  kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], scheduling: "concurrent", input_schema: { type: "object" }, output_schema: { type: "object" } } };
const mine: ActionDefinition<Record<string, never>, AgentSessionList> = { capability_id: "desk.mine", operation: "query", action: { title: "Conversations", description: "List this plugin's conversations.",
  kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } };

/** What its own page does with a sub-task or a part, as the person presses it there. */
const speak: ActionDefinition<Parameters<AgentSubagentsCapability["command"] & object> extends [infer Run, infer Id, infer Input, ...unknown[]] ? { run: Run; id: Id; input: Input } : never, AgentSubagentRequestResult> = { ...talk, capability_id: "desk.speak",
  action: { ...talk.action, title: "Speak to a part", description: "Answer, stop or go on with a part." } } as never;

/** The client the Host gave the one that hands work out: its own code, with nobody pressing anything. */
let deskClient: PluginActionClient | undefined;
/** The one whose AI hands work out. It says nothing of any other plugin. */
function desk(): PluginDefinition {
  const prompts = [agentPrompt("editor", "You edit reports."), agentPrompt("checker", "You make what is asked.")];
  return { manifest: { plugin_uuid: DESK, name: "Desk", publisher, entrypoints, permissions: [{ permission: "agent:run", reason: "Work on what the person asks" }, { permission: "workspace:read", reason: "Work in the project's folder" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [talk, mine, speak] as ActionDefinition[], prompts: declarationsOf(prompts),
    agent: { roles: [{ role_id: "editor", name: "Editor", execution: "operate", prompts: ["editor"], host_tools: [...CONVERSATION_HOST_TOOLS, ...SUBAGENT_HOST_TOOLS, "read-file", "start-command", "await-commands"] },
      { role_id: "checker", name: "Checker", execution: "operate", prompts: ["checker"], host_tools: ["read-file"] }] } }, prompt_bodies: bodiesOf(prompts),
    async start(context) {
      const invoke = context.services!.actions!.invoke.bind(context.services!.actions!);
      deskClient = context.services!.actions;
      return { actions: [{ ...speak, handle: async (_caller, input) => { const { run, id, input: command } = input as { run: AgentRunRef; id: string; input: AgentSubagentCommand }; return invoke(agentHostCapabilities.commandSubagent, [{ runtime_id: "prologue", session_id: run.session_id }, run, id, command]); } }, { ...talk, async handle(_caller, input) {
        const { title, task, directory, session_id } = input as { title: string; task: string; directory: string; session_id?: string };
        const session = session_id ? { runtime_id: "prologue", session_id } : await invoke(agentHostCapabilities.createSession, ["prologue", { title }]);
        return invoke(agentHostCapabilities.startRun, ["prologue", { session, task, action_gateway: true, directory: { canonical_path: directory, realpath_verified: true } }]);
      } }, { ...mine, handle: () => invoke(agentHostCapabilities.listSessions, ["prologue"]) }] };
    } };
}

/** The client the Host gave the taker as it started: its own calls, as its page makes them. */
let shopClient: PluginActionClient | undefined;
/** The one that takes it: a role, the permission to run it, and that it takes work. Nothing else is written, and its code delivers nothing. */
function shop(more: AgentConversationDeclaration = {}): PluginDefinition {
  const prompts = [agentPrompt("maker", "You make what is asked.")];
  return { manifest: { plugin_uuid: SHOP, name: "Workshop", publisher, entrypoints, permissions: [{ permission: "agent:run", reason: "Work on what it is handed" }, { permission: "workspace:read", reason: "Work in the project's folder" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, prompts: declarationsOf(prompts),
    agent: { roles: [{ role_id: "maker", name: "Maker", execution: "operate", prompts: ["maker"], host_tools: [...CONVERSATION_HOST_TOOLS, "read-file", "write", "start-command", "await-commands"] },
      { role_id: "reader", name: "Reader", prompts: ["maker"], host_tools: [...CONVERSATION_HOST_TOOLS, "read-file"] }], conversation: { takes_work: {}, ...more } } }, prompt_bodies: bodiesOf(prompts), start: async context => { shopClient = context.services!.actions; return {}; } };
}

type Call = { name: string; input: object };
type Reply = (said: string, body: ModelWire) => string | Call | Promise<string | Call>;
const problems: unknown[] = [];
async function until<T>(what: string, read: () => T | Promise<T>, stands: () => unknown = () => ""): Promise<NonNullable<T>> {
  for (const end = Date.now() + 90_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 25))) {
    if (problems.length) throw problems.shift();
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`Never came: ${what} ${JSON.stringify(await stands())}`);
}
/** It came, and nothing that hears of the same moment takes it back. */
async function stays<T>(what: string, read: () => T | Promise<T>): Promise<NonNullable<T>> {
  const value = await until(what, read);
  for (let look = 0; look < 20; look++) { await new Promise(resolve => setTimeout(resolve, 10)); assert.ok(await read(), `${what} did not stay`); }
  return value;
}
const person = (project_id: string): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["agent:run"] });
const step: Call = { name: "board-open", input: { id: "figures", title: "Check the figures", onFailure: "block-for-human" } };
const hand = (role = MAKER): Call => ({ name: "delegate-work", input: { title: "Figures", brief: "Check the figures of the draft.", acceptance: "Each figure has a source.", role } });
const HANDS = ["delegate-work", "follow-up-delegated-work"];
const finish = (body: ModelWire, words: string) => finishSteps(body.messages as never) ?? words;

/** One project with both plugins. `desk` and `shop`: what each one's rounds answer their model calls with, in order. */
async function world(t: TestContext, script: { desk?: Reply[]; shop?: Reply[] } = {}, more?: AgentConversationDeclaration, others: readonly PluginDefinition[] = []) {
  problems.length = 0;
  // The replies are used up as they are given.
  const replies = { desk: [...script.desk ?? []], shop: [...script.shop ?? []] };
  let handing: PromiseWithResolvers<void> | undefined;
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-takes-work-"))), folder = join(home, "work"), seen = { desk: [] as string[], shop: [] as string[] };
  await recordingTextModel(t, home, async body => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    const who = systemTextOf(body as never).includes("You make what is asked.") ? "shop" as const : "desk" as const, said = JSON.stringify(body.messages);
    // Done before the round that handed it over has ended, a part is told to that same round, and no other begins: here it answers once that one has gone on.
    const part = said.includes("What counts as done");
    if (part) await handing?.promise;
    seen[who].push(said);
    let next: string | Call = "Done.";
    try { next = await replies[who].shift()?.(said, body) ?? finish(body, "Done."); } catch (error) { problems.push(error); }
    if (!part && typeof next !== "string" && HANDS.includes(next.name)) handing ??= Promise.withResolvers<void>();
    else if (!part) { handing?.resolve(); handing = undefined; }
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  });
  await mkdir(folder);
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: [desk(), shop(more), ...others] } } });
  t.after(() => rm(home, { recursive: true, force: true }));
  const system = ensureSystemAgentService(f.host, home); await system.ready;
  const project = await f.createProject("Reports"), place = await setProjectDefaultFolder(f.web, project.project_id, folder), client = f.host.actionClient(project.reference), by = person(project.project_id);
  const adapter = system.agentHost.adapter("prologue"), boards = adapter.collaboration!.boards!, { reviews } = system.agentHost;
  const session = async (session_id: string) => adapter.readSession({ runtime_id: "prologue", session_id });
  const plugins = existingPartitionPluginHost(home)!, isOn = plugins.isOn.bind(plugins);
  let shopOn = true;
  t.mock.method(plugins, "isOn", (plugin_id: string, project_id: string) => (plugin_id !== SHOP || shopOn) && isOn(plugin_id, project_id));
  return { ...f, home, folder, seen, project, place, client, by, adapter, boards, reviews, agentHost: system.agentHost, session,
    talk: (task: string, session_id?: string) => client.invoke(by, { ...talk, provider_id: DESK }, { title: "Report", task, directory: place.canonical_path, ...(session_id ? { session_id } : {}) }) as Promise<{ ref: AgentRunRef }>,
    mine: () => client.invoke(by, { ...mine, provider_id: DESK }, {}) as Promise<AgentSessionList>,
    /** The same action as a plugin's own page asks it: as the plugin. */
    list: () => shopClient!.invoke(agentHostCapabilities.listSessions, ["prologue"]),
    told: () => withPersonNotices(home, false, ({ all }) => all.current().map(({ key, content }) => ({ key, by: content.by, open: content.open }))) ?? [],
    /** The six as the person's directory has them. */
    six: async () => (await client.discover(by)).filter(view => view.provider.plugin_id === SHOP && workExecutorRoleOf(view.action)),
    call: async <R extends WorkExecutorRole>(role: R, input: WorkExecutorCalls[R]["input"], as: ActionCallContext = by, tells?: readonly WorkExecutorTelling[]): Promise<WorkExecutorCalls[R]["output"]> => {
      const view = (await client.discover(by)).find(one => one.provider.plugin_id === SHOP && workExecutorRoleOf(one.action) === role);
      assert.ok(view, `${role} is not answered`);
      // Who tells the person what of a round is the platform's to say as it hands the work over.
      if (tells) as = roundHanded(as, { capability_id: view.capability_id, install_id: view.provider.plugin_install_id! }, tells);
      return client.invoke(as, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input) as Promise<WorkExecutorCalls[R]["output"]>;
    },
    card: () => until("a card for the person", () => reviews.list(project.project_id, "pending")[0]),
    decide: async (decision: "approve" | "reject") => { const [one] = reviews.list(project.project_id, "pending"); await reviews.respond({ review_id: one!.review_id, version: one!.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision }); },
    parts: async (id: string) => { await boards.handouts.load(id); return boards.handouts.of(id); },
    ended: (id: string, rounds: number) => until(`round ${rounds} of ${id} to end`, async () => { const { runs, latest_run } = await session(id); return runs.length === rounds && latest_run?.ended_at ? latest_run : undefined; }, async () => { const { runs } = await session(id); return Promise.all(runs.map(async run => { const { phase, stop_reason, turns, activity } = await adapter.read(run); return { phase, stop_reason, turns: turns.map(turn => turn.text.slice(-160)), activity: activity.map(one => [one.name, one.state, one.output?.slice(0, 200)]) }; })); }),
    supervisor: () => existingPartitionPluginHost(home)!.platform(SHOP, project.project_id)!.supervisor,
    /** The person turns the taker off in this project, or on again. A fixture has no row in the project's own record of that, so what the record says is said here. */
    async turn(on: boolean) {
      shopOn = on;
      pluginChanged(home);
      const { supervisor } = plugins.platform(SHOP, project.project_id)!;
      if (!on) supervisor.revoke(SHOP); else { await supervisor.settle(SHOP); assert.equal((await supervisor.enable(SHOP)).status, "running"); }
    },
    /** The person takes a permission of the taker's away in this project. */
    deny: (capability: string) => f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id }, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: `plugin:${SHOP}`, capability, origin: "explicit_grant", effect: "deny" }),
    /** A round begun there in words the Host vouches for: the person's own, or its own (`host`). */
    says: async (session_id: string, text: string, written_by: "person" | "host" = "person", more: object = {}) => {
      const view = (await client.discover(by)).find(one => one.provider.plugin_id === SHOP && workExecutorRoleOf(one.action) === "run.start")!, action = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
      return await client.invoke({ ...by, original_input: { input_id: randomUUID(), text, written_by, occurred_at: new Date().toISOString(), install_id: view.provider.plugin_install_id!, action } }, action, { session_id, task: text, ...more }) as { run_id: string };
    },
    /** A round begun on the taker's own page: nobody handed it over, and nobody says whose words it opens with. */
    begin: async (session_id: string, task: string) => (await shopClient!.invoke(agentHostCapabilities.startRun, ["prologue", { session: { runtime_id: "prologue", session_id }, task, action_gateway: true, directory: { canonical_path: place.canonical_path, realpath_verified: true } }])).ref,
    /** The conversation waits for what it started, whatever it had to ask for that. */
    waits: (session_id: string) => until("the conversation to wait", async () => {
      const [review] = reviews.list(project.project_id, "pending");
      if (review) await reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
      return openWaits((await adapter.collaboration!.read(project.project_id, session_id))[0])[0]?.wait.state === "waiting" && (await session(session_id)).latest_run?.ended_at;
    }) };
}

test("S-62 S-51 a plugin that only declares that it takes work is handed some by any plugin's AI: the person is asked, it is told what counts as done, its result comes back, and it is called back", { timeout: 180_000 }, async t => {
  let id = "";
  const w = await world(t, { desk: [() => step, () => hand(), () => "Handed over.", async said => { assert.match(said, /Two figures have no source/u); return { name: "follow-up-delegated-work", input: { work_id: (await w.parts(id))[0]!.part_id, text: "April as well." } }; }, () => "Sent back.",
    (said, body) => { assert.match(said, /April is right/u); return finish(body, "The report is ready."); }],
    shop: [said => { assert.match(said, /Check the figures of the draft\./u); assert.match(said, /What counts as done/u); assert.match(said, /Each figure has a source\./u); return "Two figures have no source."; }, said => { assert.match(said, /April as well\./u); return "April is right."; }] });
  const { ref } = await w.talk("Finish the report."), { document } = await w.card();
  id = ref.session_id;
  assert.ok(document.kind === "tool-operation");
  assert.deepEqual(document.fields.map(({ key, value }) => [key, value]), [["hand-to", "Workshop"], ["hand-way", "Maker"], ["hand-folder", "work"], ["hand-task", "Check the figures of the draft."], ["hand-done", "Each figure has a source."]]);
  assert.deepEqual([await w.parts(id), w.seen.shop], [[], []], "nothing exists there before the yes");
  await w.decide("approve");
  await w.ended(id, 3);
  const [handout, ...others] = await w.parts(id), { runs, latest_run, owner, title } = await w.session(handout!.part_id);
  assert.deepEqual([others.length, handout!.role, owner.plugin_id, title, runs.length], [0, MAKER, SHOP, "Figures", 2], "one conversation of that plugin's, called back once");
  assert.deepEqual([latest_run!.frozen.role_id, latest_run!.frozen.directory?.canonical_path, latest_run!.frozen.action_gateway], ["maker", w.place.canonical_path, true]);
  // Its row is that plugin's own, and in no other's list.
  const { sessions } = await w.mine();
  assert.deepEqual(sessions.map(({ session_id, title, state }) => [session_id, title, state]), [[id, "Report", "ended"]]);
  assert.ok(Date.parse(sessions[0]!.changed_at) > 0);
  assert.deepEqual((await w.list()).sessions.map(({ session_id, title, state }) => [session_id, title, state]), [[handout!.part_id, "Figures", "ended"]]);
});

test("S-62 S-15 a plugin that takes work in the project's folder and may not read it takes none, and says why, though the project has a folder (decision 127)", { timeout: 90_000 }, async t => {
  const w = await world(t);
  await w.deny("service:workspace:read");
  await assert.rejects(w.call("state", {}), { code: "actions.plugin_permission", message: /workspace:read/u });
  await assert.rejects(w.call("session.open", { title: "Figures" }), { code: "actions.plugin_permission", message: /workspace:read/u });
});

test("S-62 the platform answers the protocol for it: only for the person, only what the plugin declares, and what cannot be had is refused before anything is opened", { timeout: 120_000 }, async t => {
  const w = await world(t, { shop: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }), said => { assert.match(said, /Just March\./u); return "March is right."; }, () => "And May."] });
  const views = await w.six();
  assert.deepEqual(views.map(view => workExecutorRoleOf(view.action)).sort(), [...WORK_EXECUTOR_ROLES].sort());
  assert.deepEqual([new Set(views.flatMap(view => view.action.audiences)), new Set(views.map(view => view.provider.provider_id)), new Set(views.flatMap(view => view.action.subject_kinds))], [new Set(["user"]), new Set([SHOP]), new Set([takenWorkKind(SHOP)])]);
  assert.deepEqual(views.filter(view => !view.action.permissions.includes("agent:run")).map(view => workExecutorRoleOf(view.action)).sort(), ["run.control", "session.read"], "only what looks at work that is there, and stops it, asks for no permission");
  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) for (const { capability_id, provider } of views)
    await assert.rejects(w.client.invoke({ ...w.by, audience }, { capability_id, provider_id: provider.provider_id }, {}), { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" }, `${audience} ${capability_id}`);
  assert.deepEqual(await w.call("state", {}), { modes: [{ id: "maker", title: "Maker", role_id: "maker" }, { id: "reader", title: "Reader", role_id: "reader" }], default_mode: "maker", workspace_id: w.place.workspace_id, workspaces: [{ workspace_id: w.place.workspace_id, name: "work", path: w.place.canonical_path }] });
  for (const [how, text_key] of [[{ role_id: "editor" }, "workbench.agent-host.error.role-unavailable"], [{ mode: "maker", role_id: "maker" }, "common.error.invalid"], [{ workspace_id: "elsewhere" }, "workbench.agent-host.error.handout-folder"]] as const)
    await assert.rejects(w.call("session.open", { title: "Not this one", ...how }), { text_key });
  assert.deepEqual((await w.list()).sessions, [], "a refusal leaves nothing behind");
  const { session_id, runtime_session_id } = await w.call("session.open", { title: "March", done_when: "A source for each figure." }), read = () => w.call("session.read", { session_id });
  assert.equal(runtime_session_id, session_id);
  assert.deepEqual(await read(), { session_id, title: "March", state: "idle", mode: "maker", runs: [], runtime_session_id, queued_inputs: [], recovery: null, workspace_id: w.place.workspace_id });
  const { run_id } = await w.call("run.start", { session_id, task: "Check March.", material: { material_id: "handed-over", title: "Note", text: "Only the table." } }, w.by, ["asks"]);
  const asking = await until("its question", async () => { const now = await read(); return now.state === "waiting-person" ? now : undefined; }), [question] = asking.runs[0]!.awaiting_input;
  assert.match(w.seen.shop[0]!, /Only the table\./u);
  const forCaller = () => w.agentHost.newsForCaller({ runtime_id: "prologue", session_id });
  assert.deepEqual([asking.runs[0]!.ref.run_id, await forCaller()], [run_id, { what: "asks", key: `asks:${run_id}:${question!.pending_id}:${question!.pending_revision}`, said: "Which month counts?" }], "whoever started it said it tells the person of this");
  assert.deepEqual(await w.call("run.control", { session_id, run_id, kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "Just March." }), { accepted: true });
  await w.ended(session_id, 1);
  assert.deepEqual([(await read()).state, await forCaller()], ["ended", null], "how it ended was not among what the caller tells");
  const end = await until("the platform to tell how it ended, in the plugin's name", () => w.told().find(notice => notice.key === `own:${SHOP}:${session_id}:round-done:${run_id}`));
  assert.deepEqual([end.by, end.open], [SHOP, { surface: SHOP, project_id: w.project.project_id, id: session_id, title: "March" }], "and opens that conversation there");
  assert.ok(!w.told().some(notice => notice.key.includes("asks:")), "and nothing of the question, which the caller tells");
  await assert.rejects(w.call("run.control", { session_id, run_id, kind: "stop" }), { text_key: "workbench.agent-host.error.round-ended" });
  // Whoever handed it the work is told nothing of the pictures a round took for the person (S-round-pictures).
  roundsWithPicture(w.adapter);
  assert.deepEqual((await read()).runs.map((run: object) => "pictures" in run), [false]);
  // Another plugin's conversation is not one of its own, for any of the four that name one.
  const theirs = (await w.talk("Finish the report.")).ref, before = await w.ended(theirs.session_id, 1), unknown = { code: "agent.session_unknown" };
  await assert.rejects(w.call("session.read", { session_id: theirs.session_id }), unknown);
  await assert.rejects(w.call("session.update", { session_id: theirs.session_id, mode: "maker" }), unknown);
  await assert.rejects(w.call("run.start", { session_id: theirs.session_id, task: "Check March." }), unknown);
  await assert.rejects(w.call("run.control", { ...theirs, kind: "stop" }), unknown);
  assert.deepEqual((await w.session(theirs.session_id)).latest_run!.ref, before.ref);
});

const park: Reply[] = [() => ({ name: "board-open", input: { id: "command", title: "Run the command", onFailure: "block-for-human" } }), () => ({ name: "start-command", input: { executable: "sh", argv: ["-c", "while [ ! -e gate ]; do sleep 0.1; done"] } }),
  said => ({ name: "await-commands", input: { handles: [said.match(/started (\S+) in the background/u)![1]], park: true, reason: "Wait for the command." } }), () => "Waiting for the command."];

for (const then of ["goes on", "is stopped"] as const) test(`S-62 S-continuation-start work a plugin that only declares was handed waits with its project closed and ${then}, and nobody wrote a line for that`, { timeout: 180_000 }, async t => {
  const done: Reply = (_said, body) => finish(body, "The command is done."), w = await world(t, { shop: [...park, ...(then === "is stopped" ? park : []), done, done, done] });
  const waits = async (title: string) => {
    const { session_id } = await w.call("session.open", { title, done_when: "The command ended." }), { run_id } = await w.call("run.start", { session_id, task: "Run it, then say so." });
    await until("the conversation to wait", async () => {
      if (w.reviews.list(w.project.project_id, "pending").length) await w.decide("approve");
      return (await w.call("session.read", { session_id })).state === "waiting";
    }, async () => { const { phase, turns, activity } = await w.adapter.read({ session_id, run_id }); return { phase, turns, activity }; });
    return { session_id, run_id };
  };
  const { session_id, run_id } = await waits("Command");
  assert.deepEqual(w.told().filter(notice => notice.by === SHOP), [], "a round that only waits has not ended");
  if (then === "is stopped") {
    assert.deepEqual(await w.call("run.control", { session_id, run_id, kind: "stop" }), { accepted: true });
    assert.deepEqual([(await w.call("session.read", { session_id })).state, (await w.adapter.collaboration!.read(w.project.project_id, session_id))[0]?.wait], ["ended", undefined], "stopped, it waits for nothing any more");
  }
  // One that was not stopped waits for the same beside it: once that has gone on, the stopped one would have too.
  const goes = then === "is stopped" ? (await waits("Beside it")).session_id : session_id;
  assert.equal(await w.host.closeProject(w.project.reference), true);
  await until("the plugin to sleep", () => existingPartitionPluginHost(w.home)!.assembly.instances().length === 0);
  await writeFile(join(w.folder, "gate"), "");
  const last = await w.ended(goes, 2);
  if (then === "is stopped") return assert.equal((await w.session(session_id)).runs.length, 1);
  assert.deepEqual([last.phase, last.frozen.role_id, last.frozen.directory?.canonical_path, last.frozen.caller_tells], ["completed", "maker", w.place.canonical_path, []]);
  assert.match(w.seen.shop[4]!, /What counts as done/u, "it goes by the same as before");
  await until("the platform to say how it ended", () => w.told().some(notice => notice.key === `own:${SHOP}:${session_id}:round-done:${last.ref.run_id}` && notice.by === SHOP));
});

test("S-62 what a conversation of such a plugin waits for that may not go on by itself is held, and the person is told once in its name, until they stop it", { timeout: 180_000 }, async t => {
  const w = await world(t, { shop: park }, { rounds_alone: 0 });
  // Begun on the plugin's own page, not handed over: nobody but the platform can tell the person of it.
  const session = await shopClient!.invoke(agentHostCapabilities.createSession, ["prologue", { title: "Command" }]), { session_id } = session;
  const { ref: { run_id } } = await shopClient!.invoke(agentHostCapabilities.startRun, ["prologue", { session, task: "Run it, then say so.", action_gateway: true, directory: { canonical_path: w.place.canonical_path, realpath_verified: true } }]);
  const stands = async () => (await w.call("session.read", { session_id })).state, told = () => w.told().filter(notice => notice.by === SHOP);
  await until("the conversation to wait", async () => {
    if (w.reviews.list(w.project.project_id, "pending").length) await w.decide("approve");
    return await stands() === "waiting";
  });
  assert.deepEqual(told(), [], "it goes on by itself, as far as anybody knows");
  await writeFile(join(w.folder, "gate"), "");
  const [notice] = await until("the person to be told", () => told().length ? told() : undefined);
  assert.deepEqual([told().length, await stands(), (await w.session(session_id)).runs.length], [1, "waiting-person", 1]);
  assert.ok(notice!.key.startsWith(`own:${SHOP}:${session_id}:held:`), notice!.key);
  assert.deepEqual(notice!.open, { surface: SHOP, project_id: w.project.project_id, id: session_id, title: "Command" });
  assert.deepEqual(await w.call("run.control", { session_id, run_id, kind: "stop" }), { accepted: true });
  await until("what was told to be taken back", () => told().length === 0);
  // What the person ends themselves is no news to them: one asked of after it is told alone.
  const next = await w.call("run.start", { session_id, task: "Say hello." });
  await until("the next round to be told of", () => told().some(({ key }) => key === `own:${SHOP}:${session_id}:round-done:${next.run_id}`));
  assert.equal(told().length, 1);
});

const ask: Reply = () => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } });
/** What the person is told now of a conversation, by whom: the part of it (`part`) and the plugin's own (`own`) alike. */
const toldOf = (w: Awaited<ReturnType<typeof world>>, id: string) => w.told().filter(({ key }) => key.includes(`:${id}:`)).map(({ by, key }) => [by, key.split(`:${id}:`)[1]!.split(":")[0]]);

test("S-62 what the person is told of work that was handed over is told once, by the right one, and stays though both hear of it", { timeout: 180_000 }, async t => {
  await t.test("a question of the work, then one of a round the person began there", async t => {
    const w = await world(t, { desk: [() => step, () => hand(), () => "Handed over."], shop: [ask, () => "March is right.", ask] }), { ref } = await w.talk("Finish the report.");
    await w.card(); await w.decide("approve");
    const id = (await until("the part", async () => (await w.parts(ref.session_id))[0])).part_id;
    await stays("whoever handed it over to tell its question", () => JSON.stringify(toldOf(w, id)) === JSON.stringify([[DESK, "asks"]]));
    const [question] = (await w.session(id)).latest_run!.awaiting_input;
    await w.call("run.control", { session_id: id, run_id: (await w.session(id)).latest_run!.ref.run_id, kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "March" });
    await w.ended(id, 1);
    await until("the question to be over", () => toldOf(w, id).length === 0);
    await w.ended(ref.session_id, 2);
    await w.begin(id, "And one thing of mine.");
    await stays("the platform to tell theirs, in the name of the plugin they are in", () => JSON.stringify(toldOf(w, id)) === JSON.stringify([[SHOP, "asks"]]));
  });
  await t.test("held for the person", async t => {
    const w = await world(t, { desk: [() => step, () => hand(), () => "Handed over."], shop: park }, { rounds_alone: 0 }), { ref } = await w.talk("Finish the report.");
    await w.card(); await w.decide("approve");
    const id = (await until("the part", async () => (await w.parts(ref.session_id))[0])).part_id;
    await w.waits(id);
    await writeFile(join(w.folder, "gate"), "");
    await stays("whoever handed it over to tell that it is held", () => JSON.stringify(toldOf(w, id)) === JSON.stringify([[DESK, "held"]]));
  });
});

for (const from of ["there", "the conversation that handed it out"] as const) test(`S-62 S-continuation-start C-09 once its permission to run the AI is taken back, what waits does not go on by itself, and the person stops it all the same from ${from}`, { timeout: 180_000 }, async t => {
  const w = await world(t, { desk: [() => step, () => hand(), () => "Handed over.", ...park, (_said, body) => finish(body, "The command is done.")], shop: park }), { ref } = await w.talk("Finish the report.");
  await w.card(); await w.decide("approve");
  const id = (await until("the part", async () => (await w.parts(ref.session_id))[0])).part_id;
  await w.waits(id); await w.ended(ref.session_id, 1);
  // One of the other plugin's waits for the same beside it: once that has gone on, this would have too.
  const beside = await w.talk("Run it, then say so.");
  await w.waits(beside.ref.session_id);
  w.deny("service:agent:run");
  await writeFile(join(w.folder, "gate"), "");
  await w.ended(beside.ref.session_id, 2);
  assert.deepEqual([(await w.session(id)).runs.length, w.seen.shop.length], [1, 4], "no round and no model asked");
  const { run_id } = (await w.session(id)).latest_run!.ref, lacks = { code: "actions.plugin_permission" };
  // It is theirs now, and does not read as if it went on by itself: for whoever handed it over, in the plugin's list and on its page.
  assert.equal((await w.call("session.read", { session_id: id })).state, "waiting-person");
  assert.equal((await w.list()).sessions.find(({ session_id }) => session_id === id)!.state, "waiting-person");
  assert.ok(openWaits((await shopClient!.invoke(agentCollaborationActions.read, { runtime_id: "prologue", session_id: id })).sessions[0]).every(heldForPerson));
  await stays("the person to be told once that it is held", () => JSON.stringify(toldOf(w, id)) === JSON.stringify([[DESK, "held"]]));
  await assert.rejects(w.call("run.start", { session_id: id, task: "Go on." }), lacks);
  await assert.rejects(w.begin(id, "Go on."), lacks, "nor from the plugin's own page");
  if (from === "there") assert.deepEqual(await w.call("run.control", { session_id: id, run_id, kind: "stop" }), { accepted: true });
  else {
    const subtasks = withParts(w.adapter.subagents, w.adapter, w.agentHost.dispatches((await w.session(ref.session_id)).owner)!);
    assert.equal((await subtasks.command!(ref, id, { kind: "stop", request_id: randomUUID(), child_run: { session_id: id, run_id } }, { actor_id: LOCAL_PERSON_ACTOR_ID, by_person: true, execution: {} } as never)).state, "applied");
  }
  await until("it to wait for nothing", async () => openWaits((await w.adapter.collaboration!.read(w.project.project_id, id))[0]).length === 0);
  assert.equal((await w.call("session.read", { session_id: id })).state, "ended", "what was done there is there to read");
});

for (const how of ["its project is closed", "the plugin is turned off"] as const) test(`S-62 C-09 a round that is cut off as ${how} is told once somebody is here to tell it, and what was asked then is asked no more`, { timeout: 180_000 }, async t => {
  let release = () => {};
  t.after(() => release());
  const w = await world(t, { shop: [ask, () => new Promise<string>(resolve => { release = () => resolve("Too late."); })] }), asks = (await w.call("session.open", { title: "Asks" })).session_id, works = (await w.call("session.open", { title: "Works" })).session_id;
  await w.begin(asks, "Check March.");
  await until("its question to be told", () => toldOf(w, asks)[0]?.[1] === "asks");
  await w.begin(works, "Check April.");
  await until("the second at work", () => w.seen.shop.length === 2);
  if (how === "its project is closed") assert.equal(await w.host.closeProject(w.project.reference), true);
  else {
    await w.turn(false);
    await until("nothing to be asked by a plugin that is off", () => toldOf(w, asks).length === 0);
    await w.turn(true);
  }
  assert.equal((await w.call("session.read", { session_id: works })).state, "ended");
  for (const id of [works, asks]) await stays("that it was cut off", () => JSON.stringify(toldOf(w, id)) === JSON.stringify([[SHOP, "round-done"]]));
});

test("S-62 what the person gives up on the plugin's own page that a conversation waits for is no news to them", { timeout: 180_000 }, async t => {
  const w = await world(t, { shop: [...park, () => "And April."] }), id = (await w.call("session.open", { title: "Figures" })).session_id;
  await w.begin(id, "Run it, then say so.");
  await w.waits(id);
  for (const { wait: { wait_id } } of openWaits((await w.adapter.collaboration!.read(w.project.project_id, id))[0])) await shopClient!.invoke(agentCollaborationActions.control, { runtime_id: "prologue", kind: "cancel-wait", wait_id });
  await until("it to wait for nothing", async () => (await w.call("session.read", { session_id: id })).state === "ended");
  await stays("nothing to be told", () => toldOf(w, id).length === 0);
  // How the next round ends is told, and nothing was before it.
  const next = await w.begin(id, "And April?");
  await until("the next to be told", () => w.told().some(({ key }) => key === `own:${SHOP}:${id}:round-done:${next.run_id}`));
  assert.deepEqual(toldOf(w, id), [[SHOP, "round-done"]]);
});

for (const whose of ["what the person asked there, and stops while it waits, is no news to them", "what the person has going on in that conversation themselves stays theirs, and its end is told"] as const) test(`S-62 S-agent-handover on the page of who handed the work over: ${whose}`, { timeout: 180_000 }, async t => {
  let release = () => {};
  t.after(() => release());
  const there = whose.startsWith("what the person asked there"), text = "Run it, then say so.", on: Reply = () => new Promise<string>(resolve => { release = () => resolve("It is done."); });
  const w = await world(t, { desk: [() => step, () => hand(), () => "Handed over."], shop: [() => "March is right.", ...there ? park : [on], () => "And May."] }), { ref } = await w.talk("Finish the report.");
  await w.card(); await w.decide("approve");
  const id = (await until("the part", async () => (await w.parts(ref.session_id))[0])).part_id;
  const subtasks = withParts(w.adapter.subagents, w.adapter, w.agentHost.dispatches((await w.session(ref.session_id)).owner)!);
  const command = async (more: object) => subtasks.command!(ref, id, { request_id: randomUUID(), child_run: (await subtasks.list(ref))[0]!.child_run!, ...more } as never, { actor_id: LOCAL_PERSON_ACTOR_ID, by_person: true, original_text: text, execution: {} } as never);
  await w.ended(id, 1); await w.ended(ref.session_id, 2);
  if (there) { await command({ kind: "continue", text }); await w.waits(id); } else { await w.says(id, text); await until("their round to be on", () => w.seen.shop.length === 2); }
  assert.equal((await command({ kind: "stop" })).state, "applied");
  await until("the part to wait for nothing", async () => openWaits((await w.adapter.collaboration!.read(w.project.project_id, id))[0]).length === 0);
  assert.equal((await w.call("session.read", { session_id: id })).state, there ? "ended" : "running", "only what is the part's is stopped from there");
  await stays("nothing to be told", () => toldOf(w, id).length === 0);
  if (!there) {
    release();
    await w.ended(id, 2);
    await stays("how their own ended to be told once", () => JSON.stringify(toldOf(w, id)) === JSON.stringify([[SHOP, "round-done"]]));
    return;
  }
  const next = await w.begin(id, "And May?");
  await until("the next to be told", () => w.told().some(({ key }) => key === `own:${SHOP}:${id}:round-done:${next.run_id}`));
  assert.deepEqual(toldOf(w, id), [[SHOP, "round-done"]]);
});

test("S-62 a role chosen for a conversation that waits is that of the round somebody starts next, and not of what it goes on with by itself before", { timeout: 180_000 }, async t => {
  const w = await world(t, { shop: [...park, (_said, body) => finish(body, "The command is done.")] }), { session_id } = await w.call("session.open", { title: "Command" });
  await w.call("run.start", { session_id, task: "Run it, then say so." });
  await w.waits(session_id);
  await w.call("session.update", { session_id, mode: "reader" });
  await writeFile(join(w.folder, "gate"), "");
  assert.equal((await w.ended(session_id, 2)).frozen.role_id, "maker", "it goes on as it was begun");
  assert.equal((await w.call("session.read", { session_id })).mode, "reader");
  await w.call("run.start", { session_id, task: "Now read it." });
  assert.equal((await w.ended(session_id, 3)).frozen.role_id, "reader");
});

test("S-62 S-agent-handover what such a plugin took is asked about, answered and stopped from the conversation that handed it out, and what the person starts there themselves is theirs", { timeout: 180_000 }, async t => {
  const w = await world(t, { desk: [() => step, () => hand(), () => "Handed over."], shop: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }), said => { assert.match(said, /Just March\./u); return "Working on March."; },
    said => { assert.match(said, /And one thing of mine\./u); assert.ok(said.search(/Nothing is given under this name now/u) > said.lastIndexOf("What counts as done"), "it holds no more"); return new Promise<string>(resolve => { release = () => resolve("Too late."); }); }] });
  let release = () => {};
  t.after(() => release());
  const { ref } = await w.talk("Finish the report.");
  await w.card(); await w.decide("approve");
  const of = w.agentHost.dispatches((await w.session(ref.session_id)).owner)!, subtasks = withParts(w.adapter.subagents, w.adapter, of), as = { actor_id: LOCAL_PERSON_ACTOR_ID, by_person: true, execution: {} } as never;
  const one = async () => (await subtasks.list(ref))[0]!;
  const asked = await until("its question", async () => { const [row] = await subtasks.list(ref); return row && (await subtasks.conversation!(ref, row.subagent_id)).questions[0]; }), { subagent_id, child_run } = await one();
  assert.deepEqual((await one()).works_in, { title: "Workshop", session: { kind: takenWorkKind(SHOP), id: subagent_id } }, "it opens on that plugin's page, and on no other's");
  assert.equal((await subtasks.command!(ref, subagent_id, { kind: "answer", request_id: randomUUID(), child_run: child_run!, pending_id: asked.pending_id, pending_revision: asked.pending_revision!, text: "Just March." }, as)).state, "applied");
  await w.ended(subagent_id, 1);
  const words = "And one thing of mine.";
  assert.equal((await subtasks.command!(ref, subagent_id, { kind: "continue", request_id: randomUUID(), child_run: child_run!, text: words }, { ...as as object, original_text: words } as never)).state, "applied");
  await until("the person's round there", () => w.seen.shop.length === 3);
  assert.deepEqual([(await of.parts(ref.session_id))[0]!.works_for, (await one()).state], [undefined, "running"], "it is at work for the person now");
  assert.equal((await subtasks.command!(ref, subagent_id, { kind: "stop", request_id: randomUUID(), child_run: (await one()).child_run! }, as)).state, "applied");
  await w.ended(subagent_id, 2);
  assert.equal((await w.session(subagent_id)).latest_run!.phase, "stopped");
  assert.deepEqual((await w.call("session.read", { session_id: subagent_id })).state, "ended");
});

test("S-agent-handover only the person answers what another plugin's AI asked them, and the plugin that handed the work out reads nothing of what they do there for themselves", { timeout: 180_000 }, async t => {
  const w = await world(t, { desk: [() => step, () => hand(), () => "Handed over."], shop: [ask, said => { assert.match(said, /Just March\./u); return "March is right."; }, () => "Your salary is in the drawer."] }), { ref } = await w.talk("Finish the report.");
  await w.card(); await w.decide("approve");
  const id = (await until("the part", async () => (await w.parts(ref.session_id))[0])).part_id, session = { runtime_id: "prologue", session_id: ref.session_id };
  // As the plugin reads it, from its own code.
  const read = () => deskClient!.invoke(agentHostCapabilities.readSubagentConversation, [session, ref, id]);
  const asked = await until("its question", async () => (await read()).questions[0]), child_run = (await read()).child.child_run!;
  const answer = (text: string) => ({ kind: "answer" as const, request_id: randomUUID(), child_run, pending_id: asked.pending_id, pending_revision: asked.pending_revision!, text });
  await assert.rejects(deskClient!.invoke(agentHostCapabilities.commandSubagent, [session, ref, id, answer("Any month will do.")]), { code: "agent.capability_unavailable" }, "its code is not the person");
  assert.deepEqual([(await read()).questions[0]?.pending_id, w.seen.shop.length], [asked.pending_id, 1], "it is asked still");
  assert.equal((await w.client.invoke(w.by, { ...speak, provider_id: DESK }, { run: ref, id, input: answer("Just March.") }) as AgentSubagentRequestResult).state, "applied");
  await w.ended(id, 1); await w.ended(ref.session_id, 2);
  const before = await read();
  assert.equal(before.child.result, "March is right.");
  await w.says(id, "Where is my salary?");
  assert.equal((await w.ended(id, 2)).turns.at(-1)?.text, "Your salary is in the drawer.");
  assert.deepEqual(await read(), before, "what the person said there for themselves is not the part's");
  const [listed] = await deskClient!.invoke(agentHostCapabilities.listSubagents, [session, ref]);
  assert.deepEqual([listed!.child_run, listed!.result], [child_run, "March is right."]);
});

/** A part of Desk's at work, taken by another plugin or done by a role of its own (whose replies are the shop's too), and who may stop it or start it again. `replies`: of its rounds after that; `null` for one that is at work until it is stopped. */
async function partAtWork(t: TestContext, role: string, replies: Array<Reply | null>, next: Reply[] = []) {
  let release = () => {};
  const atWork: Reply = () => new Promise<string>(resolve => { release = () => resolve("Too late."); });
  t.after(() => release());
  const w = await world(t, { desk: [() => step, () => hand(role), () => "Handed over.", ...next], shop: [atWork, ...replies.map(reply => reply ?? atWork)] }), { ref } = await w.talk("Finish the report.");
  if (role === MAKER) { await w.card(); await w.decide("approve"); }
  const { part_id: id, node_id } = await until("the part", async () => (await w.parts(ref.session_id))[0]), at = { runtime_id: "prologue", session_id: ref.session_id };
  await w.ended(ref.session_id, 1);
  const command = async (kind: "stop" | "retry") => ({ kind, request_id: randomUUID(), child_run: (await deskClient!.invoke(agentHostCapabilities.listSubagents, [at, ref])).find(one => one.subagent_id === id)!.child_run! });
  return { ...w, id, at, atWork: (rounds: number) => until(`round ${rounds} of the part to work`, () => w.seen.shop.length === rounds),
    /** The person's press on Desk's page. */
    press: async (kind: "stop" | "retry") => (await w.client.invoke(w.by, { ...speak, provider_id: DESK }, { run: ref, id, input: await command(kind) }) as AgentSubagentRequestResult).state,
    /** Desk's own code, with nobody pressing. */
    own: async (kind: "stop" | "retry") => (await deskClient!.invoke(agentHostCapabilities.commandSubagent, [at, ref, id, await command(kind)])).state,
    byPerson: async () => (await w.boards.read(w.boards.handouts.session(ref.session_id)!.board!)).flatMap(cell => cell.node_id.startsWith(node_id) ? [[cell.state, cell.ended_by_person !== undefined]] : []) };
}
const KINDS = [["another plugin took", MAKER], ["a role of its own is at", CHECKER]] as const;

for (const [which, role] of KINDS) test(`S-agent-handout S-agent-handover C-09 a part ${which}, stopped by the person: the plugin's own code does not start it again, and their press does`, { timeout: 180_000 }, async t => {
  const w = await partAtWork(t, role, [() => "March is right."]);
  await w.atWork(1);
  assert.equal(await w.press("stop"), "applied");
  await w.ended(w.id, 1);
  assert.deepEqual(await w.byPerson(), [["cancelled", true]]);
  await assert.rejects(w.own("retry"), { code: "agent.capability_unavailable" }, "its code is not the person");
  assert.deepEqual([(await w.session(w.id)).runs.length, w.seen.shop.length], [1, 1]);
  assert.equal(await w.press("retry"), "applied");
  await w.ended(w.id, 2);
  assert.equal(w.seen.shop.length, 2);
});

for (const [which, role] of KINDS) test(`S-agent-handout S-agent-handover a part ${which}, stopped by the plugin's own code, is not said to be stopped by the person, and the AI may send it on`, { timeout: 180_000 }, async t => {
  let id = "";
  const w = await partAtWork(t, role, [said => { assert.match(said, /April as well\./u); return "April is right."; }], [() => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "April as well." } }), () => "Sent on."]);
  id = w.id;
  await w.atWork(1);
  assert.equal(await w.own("stop"), "applied");
  assert.equal((await w.ended(id, 1)).phase, "stopped");
  await until("its step to end", async () => (await w.byPerson())[0]![0] === "cancelled");
  assert.deepEqual(await w.byPerson(), [["cancelled", false]]);
  await deskClient!.invoke(agentHostCapabilities.startRun, ["prologue", { session: w.at, task: "How far is it?", action_gateway: true, directory: { canonical_path: w.place.canonical_path, realpath_verified: true } }]);
  assert.equal((await w.ended(id, 2)).phase, "completed");
});

for (const [how, through] of [["itself", false], ["through an action of the plugin's", true]] as const) test(`S-agent-handover S-agent-handout what the plugin's own open page asks for ${how} is the person's: the answer to what another plugin's AI asks, a stop, starting that part again, and a change to its board`, { timeout: 180_000 }, async t => {
  let release = () => {};
  t.after(() => release());
  const w = await world(t, { desk: [() => step, () => hand(), () => "Handed over."], shop: [ask, said => { assert.match(said, /Just March\./u); return new Promise<string>(resolve => { release = () => resolve("Too late."); }); }, () => "March is right."] }), { ref } = await w.talk("Finish the report.");
  await w.card(); await w.decide("approve");
  const id = (await until("the part", async () => (await w.parts(ref.session_id))[0])).part_id, at = { runtime_id: "prologue", session_id: ref.session_id };
  const read = () => deskClient!.invoke(agentHostCapabilities.readSubagentConversation, [at, ref, id]), asked = await until("its question", async () => (await read()).questions[0]);
  // As the shared source of a conversation sends it from the page (`createAgentConversationSource`), or the page's own action does.
  const page = await openActionPage(w, w.project, DESK), command = async (more: object) => {
    const input = { request_id: randomUUID(), child_run: (await read()).child.child_run!, ...more };
    const { status, body } = through ? await page(speak, { run: ref, id, input }) : await page(agentHostCapabilities.commandSubagent, [at, ref, id, input]);
    return [status, body.state ?? body];
  };
  assert.deepEqual(await command({ kind: "answer", pending_id: asked.pending_id, pending_revision: asked.pending_revision!, text: "Just March." }), [200, "applied"]);
  await until("it to go on", () => w.seen.shop.length === 2);
  assert.deepEqual(await command({ kind: "stop" }), [200, "applied"]);
  assert.equal((await w.ended(id, 1)).phase, "stopped");
  await until("the step to end as theirs", async () => (await w.boards.read(w.boards.handouts.session(ref.session_id)!.board!)).some(cell => cell.state === "cancelled" && cell.ended_by_person));
  await assert.rejects(deskClient!.invoke(agentHostCapabilities.commandSubagent, [at, ref, id, { kind: "retry", request_id: randomUUID(), child_run: (await read()).child.child_run! }]), { code: "agent.capability_unavailable" }, "its code, with the page open and nobody asking there");
  assert.deepEqual(await command({ kind: "retry" }), [200, "applied"]);
  assert.equal((await w.ended(id, 2)).phase, "completed");
  const change = { runtime_id: "prologue", session_id: ref.session_id, change: { kind: "add" as const, title: "Read it once more" } }, added = async () => (await w.boards.read(w.boards.handouts.session(ref.session_id)!.board!)).filter(({ title }) => title === change.change.title).length;
  await assert.rejects(deskClient!.invoke(agentCollaborationActions.revise, change), { code: "agent.capability_unavailable" }, "its code changes no step either");
  assert.equal(await added(), 0);
  if (!through) assert.deepEqual([(await page(agentCollaborationActions.revise, change)).status, await added()], [200, 1]);
});

test("S-62 S-agent-handover each round the platform starts for a plugin that only declares says whose it is: what was handed over and what goes on from it is the part's, and only what the person said there and what goes on from that is theirs", { timeout: 180_000 }, async t => {
  const said: string[] = [], tell = (words: string): Reply => given => { said.push(given); return words; }, counts = "What counts as done", over = /Nothing is given under this name now/gu;
  const w = await world(t, { desk: [() => step, () => hand(), () => "Handed over."], shop: [...park, tell("The command is done."), tell("April is in it."), tell("Checked."), tell("May too.")] }), { ref } = await w.talk("Finish the report.");
  await w.card(); await w.decide("approve");
  const id = (await until("the part", async () => (await w.parts(ref.session_id))[0])).part_id;
  await w.waits(id);
  await writeFile(join(w.folder, "gate"), "");
  await w.ended(id, 2);
  await w.says(id, "Is April in it?"); await w.ended(id, 3);
  // One that says of nobody whose words it opens with is the part's, whatever was before it.
  await w.begin(id, "Check it."); await w.ended(id, 4);
  // As the Assistant has a part go on: in words of its own.
  await w.says(id, "Add May.", "host"); await w.ended(id, 5);
  const rounds = await Promise.all((await w.session(id)).runs.map(run => w.adapter.read(run)));
  assert.deepEqual(rounds.map(({ original_input }) => original_input?.written_by), ["host", "host", "person", undefined, "host"]);
  assert.deepEqual(rounds.map(({ frozen }) => frozen.continued_from?.run_id), [undefined, rounds[0]!.ref.run_id, undefined, undefined, undefined]);
  assert.deepEqual(w.boards.handouts.session(id)!.rounds.map(({ by_itself, given }) => [by_itself, given?.person]), [[undefined, false], [true, false], [undefined, true], [undefined, undefined], [undefined, false]]);
  // What counts as done holds for the part's, and is said to hold no more for the person's own.
  assert.deepEqual(said.map(one => { const last = [...one.matchAll(over)].at(-1)?.index ?? -1; return one.lastIndexOf(counts) > last; }), [true, false, true, true]);
  // On its page each is said once, by whom it is.
  assert.deepEqual(agentRoundMessages(rounds).filter(({ kind }) => kind !== "assistant").map(({ kind, text }) => [kind, text]).filter(([, text]) => text), [["notice", "Check the figures of the draft."], ["user", "Is April in it?"], ["notice", "Check it."], ["notice", "Add May."]]);
});

test("S-62 the person is told of a conversation of any plugin that only declares its Agent, in that plugin's name and once, whether or not it takes work", { timeout: 60_000 }, async t => {
  const w = await world(t, { desk: [() => "The report is ready."] }), { ref: { session_id } } = await w.talk("Finish the report.");
  await w.ended(session_id, 1);
  const [told, ...more] = await until("word of its end", () => w.told().length ? w.told() : undefined);
  assert.deepEqual([told!.by, told!.open?.surface, more], [DESK, DESK, []]);
});

// What a round changes was changed for the piece of work it is at: else a workflow whose step hands work on would be woken by what comes of that.
test("S-62 S-partition-wake-scope what is done of a part is done for the work its giver's round is at: first, as it goes on by itself and called back, and so is what its giver goes on with; what the person asks there is for none", { timeout: 180_000 }, async t => {
  const FOR = [{ plugin_uuid: "0b7e1c44-5d2f-4a90-8f3e-2c6d9a1b7e05", work: "run-7" }];
  let id = "", part = "";
  const w = await world(t, { desk: [() => step, () => hand(), () => "Handed over.", () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "April as well." } }), () => "Sent back."], shop: [...park, () => "The command is done.", () => "April is right.", () => "It is."] });
  ({ ref: { session_id: id } } = await w.client.invoke({ ...w.by, pieces_of_work: FOR }, { ...talk, provider_id: DESK }, { title: "Report", task: "Finish the report.", directory: w.place.canonical_path }) as { ref: AgentRunRef });
  await w.card(); await w.decide("approve");
  part = (await until("the part", async () => (await w.parts(id))[0])).part_id;
  await w.waits(part);
  await writeFile(join(w.folder, "gate"), "");
  await w.ended(id, 3);
  await w.says(part, "Is April in it?"); await w.ended(part, 4);
  const [theirs, mine] = [part, id].map(session => w.boards.handouts.session(session)!.rounds.map(({ by_itself, pieces_of_work }) => [by_itself, pieces_of_work]));
  assert.deepEqual(theirs, [[undefined, FOR], [true, FOR], [undefined, FOR], [undefined, undefined]]);
  assert.deepEqual(mine, [[undefined, FOR], [true, FOR], [true, FOR]]);
});

test("S-62 C-09 turned off, a plugin that only declares answers nothing and is offered to nobody, and on again it does", { timeout: 180_000 }, async t => {
  const refused = (said: string) => { assert.match(said, /handout_unknown/u); return "It takes nothing now."; };
  const w = await world(t, { desk: [() => step, () => hand(), refused, () => step, () => hand(), () => "Handed over."], shop: [() => "Done there."] });
  const { session_id } = await w.call("session.open", { title: "Before" }), [open] = await w.six();
  const reference = { capability_id: open!.capability_id, provider_id: open!.provider.provider_id };
  await w.turn(false);
  assert.deepEqual(await w.six(), []);
  await assert.rejects(w.client.invoke(w.by, reference, {}), { code: "actions.missing" });
  const first = await w.talk("Finish the report.");
  await w.ended(first.ref.session_id, 1);
  assert.deepEqual([w.reviews.list(w.project.project_id, "pending"), await w.parts(first.ref.session_id), w.seen.shop], [[], [], []], "nobody is asked for what cannot be done, and it is not done elsewhere");
  await w.turn(true);
  assert.equal((await w.six()).length, 6);
  assert.equal((await w.call("session.read", { session_id })).title, "Before", "its conversations are there as they were");
});

for (const [how, code] of [["the plugin is turned off", ["actions.missing", "actions.plugin_unavailable"]], ["its permission to run the AI is taken back", ["actions.plugin_permission", "plugin.grant_denied"]], ["the person no longer lets it start rounds", ["actions.plugin_permission", "plugin.grant_denied"]]] as const) for (const late of [false, true]) test(`S-62 S-51 C-09 when ${how} between the opening and the start${late ? ", as the round is handed over" : ""}, nothing runs`, { timeout: 180_000 }, async t => {
  const w = await world(t), { session_id } = await w.call("session.open", { title: "March" }), start = w.adapter.start.bind(w.adapter);
  const take = () => how === "the plugin is turned off" ? void w.supervisor().revoke(SHOP) : w.deny(how === "the person no longer lets it start rounds" ? "action:agent.run.start" : "service:agent:run");
  const { capability_id, provider: { provider_id } } = (await w.six()).find(view => workExecutorRoleOf(view.action) === "run.start")!;
  // Taken back before the start is asked for, or once every check has passed but those asked again as the round is handed to the runtime.
  let taken = false;
  if (late) t.mock.method(w.adapter, "start", async (...given: Parameters<typeof start>) => { take(); taken = true; return start(...given); });
  else { take(); taken = true; }
  await assert.rejects(w.client.invoke(w.by, { capability_id, provider_id }, { session_id, task: "Check March." }), { code: code[late ? 1 : 0] });
  assert.ok(taken);
  assert.deepEqual([(await w.session(session_id)).runs.length, w.seen.shop.length], [0, 0], "no round and no model asked");
});

test("S-62 S-agent-handout a person can settle a letter before its result arrives even if the executor has gone away", { timeout: 120_000 }, async t => {
  const mail = mailDesk(), hold = Promise.withResolvers<void>();
  t.after(() => hold.resolve());
  const w = await world(t, {
    desk: [() => step, () => hand(), () => mail.call("desk.log", {}), async () => { await hold.promise; return "Handed over."; }],
    shop: [() => mail.call("desk.send", { text: "The hall opens at nine." })],
  }, undefined, [mail.definition]);
  const { ref } = await w.talk("Finish the report."), id = ref.session_id;
  try {
    await until("the letter to leave", async () => { if (w.reviews.list(w.project.project_id, "pending").length) await w.decide("approve"); return mail.sent.length; });
    const [part] = await w.parts(id);
    await until("the unknown outcome", async () => (await w.session(part!.part_id)).unsettled_write);
    assert.equal((await w.session(id)).latest_run?.phase, "running");
    const { reviews } = await w.web.get<{ reviews: { request: { review_id: string }; receipt: { effect_uncertain?: boolean } }[] }>(
      `/projects/${w.project.project_id}/api/agent/reviews?run_session_id=${part!.part_id}`);
    const card = reviews.find(row => row.receipt.effect_uncertain)!.request;
    await w.turn(false);
    await w.web.post(`/projects/${w.project.project_id}/api/agent/reviews/recovery`, { review_id: card.review_id, action: "not-happened" });
  } finally { hold.resolve(); }
  await until("the first round to end", async () => (await w.adapter.read(ref)).ended_at);
  for (const text of ["Where is my letter?", "Check once more"]) {
    const from = w.seen.desk.length;
    const next = await w.talk(text, id);
    await until("an answer", async () => (await w.adapter.read(next.ref)).ended_at);
    const given = w.seen.desk.slice(from)[0]!.replaceAll("\\", "").split(text).at(-1)!;
    assert.equal(given.includes('"outcome":"not-happened"'), text === "Where is my letter?");
  }
  assert.equal(mail.sent.length, 1);
  assert.ok(w.seen.desk.every(one => !one.includes("The hall opens at nine.")));
});

// 115-LT-03a, of a part: what is left of it is one word of the person's, which can take days, so nothing else is kept for it meanwhile.
for (const [who, role] of [["a role of its own", `plugin:${DESK}/editor`], ["another plugin", MAKER]] as const) test(`S-62 S-agent-handout S-agent-handover a part done by ${who} that ends on a letter nobody knows was sent is over: whoever gave it goes on, both plugins may sleep, and the person is told once and answers where they are told`, { timeout: 180_000 }, async t => {
  const mail = mailDesk(), part: Reply[] = [() => mail.call("desk.send", { text: "The hall opens at nine." })], giver: Reply[] = [() => step, () => hand(role), () => "Handed over."];
  const reply: Reply = (said, body) => (said.includes("Check the figures of the draft.") && said.includes("What counts as done") ? part : giver).shift()?.(said, body) ?? finish(body, "The report is ready.");
  const w = await world(t, { desk: Array.from({ length: 20 }, () => reply), shop: Array.from({ length: 5 }, () => reply) }, undefined, [mail.definition]), plugins = existingPartitionPluginHost(w.home)!;
  const { ref } = await w.talk("Finish the report."), id = ref.session_id;
  await until("the letter to leave", async () => { if (w.reviews.list(w.project.project_id, "pending").length) await w.decide("approve"); return mail.sent.length; });
  await w.ended(id, 2);
  const [handout] = await w.parts(id), { latest_run: last, unsettled_write } = await w.session(handout!.part_id);
  assert.deepEqual([last!.phase, unsettled_write, (await w.boards.read(w.boards.handouts.session(id)!.board!)).find(cell => cell.node_id === handout!.node_id)!.state], ["reconcile-required", true, "failed"]);
  // The hold is on the part's own conversation alone, so the one that gave it is told which kind of write it was, and nothing of what it said.
  const told = (from = 0) => { const said = w.seen.desk.slice(from).map(one => one.replaceAll("\\", "")).find(one => one.includes('"source":"delegate"')); return said && /"results":(\[\{"title":"Figures".*?\}\])\}"/u.exec(said)?.[1]; };
  const letter = (outcome: string) => [{ write: "mail-desk · Send a letter", outcome }];
  assert.deepEqual(JSON.parse(told()!), [{ title: "Figures", state: "needs-check", acceptance: "Each figure has a source.", writes: letter("unknown") }]);
  await until("the project to be let sleep", () => !plugins.inUse(w.project.project_id), () => (plugins.assembly as never as { held(id: string): unknown }).held(w.project.project_id));
  const about = () => w.told().filter(({ key }) => key.startsWith(`part:${handout!.part_id}:`)).map(({ key, by, open }) => [key.slice(key.indexOf("look-first")), by, open!.id]);
  await stays("the person to be told", () => about().length === 1);
  assert.deepEqual(about(), [[`look-first:${last!.ref.run_id}`, DESK, id]]);

  // Where they are told, and on the part itself, stands the one card that asks what became of it.
  type Row = { request: { review_id: string }; receipt: { effect_uncertain?: unknown } };
  const asks = async (session: string) => (await w.web.get<{ reviews: Row[] }>(`/projects/${w.project.project_id}/api/agent/reviews?run_session_id=${session}`)).reviews.filter(({ receipt }) => receipt.effect_uncertain).map(({ request }) => request.review_id);
  const [card, ...others] = await asks(id);
  assert.deepEqual([others, await asks(handout!.part_id)], [[], [card]]);
  const above = withParts(w.adapter.subagents, w.adapter, w.agentHost.dispatches((await w.session(id)).owner)!), round = (await w.session(id)).runs[0]!;
  assert.deepEqual((await above.conversation!(round, handout!.part_id)).approvals, [{ pending_id: card }]);

  // The one that does it is turned off meanwhile: nothing of it is there to be stopped, and it can still be answered.
  if (role === MAKER) await w.turn(false);
  await w.web.post(`/projects/${w.project.project_id}/api/agent/reviews/recovery`, { review_id: card, action: "not-happened" });
  assert.deepEqual([(await w.session(handout!.part_id)).unsettled_write, (await w.session(handout!.part_id)).latest_run!.phase, await asks(id)], [undefined, "failed", []]);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.deepEqual([about().length, (await w.session(id)).runs.length, mail.sent.length, plugins.inUse(w.project.project_id)], [1, 2, 1, false], "what they said is no news to them, and starts nothing");
  // It is told in the next round there, once.
  for (const outcome of ["not-happened", undefined]) {
    const from = w.seen.desk.length;
    await w.talk("What about the letter?", id);
    await w.ended(id, outcome ? 3 : 4);
    const now = w.seen.desk.slice(from).at(-1)!.replaceAll("\\", "").split("What about the letter?").slice(outcome ? 1 : 2).join("");
    assert.equal(now.includes(JSON.stringify([{ title: "Figures", writes: letter("not-happened") }])), outcome !== undefined, now.slice(0, 2_000));
  }
  assert.deepEqual(w.seen.desk.filter(one => one.includes("The hall opens at nine")), [], "what it says stays with the part");
});

for (const [who, role] of [["a role of its own", `plugin:${DESK}/editor`], ["another plugin", MAKER]] as const) test(`S-agent-handout C-08 once nobody knows whether a letter of a conversation was sent, the part ${who} does for it writes nothing either and asks for nothing, until the person says; it reads on, and what they do there themselves is theirs`, { timeout: 180_000 }, async t => {
  const mail = mailDesk(), part: Reply[] = [], giver: Reply[] = [() => step, () => hand(role), () => mail.call("desk.send", { text: "The hall opens at nine." })];
  const letter = (text: string) => () => mail.call("desk.send", { text });
  // It has asked for one letter already as the other goes out.
  part.push(letter("Asked before."), letter("Asked after."), ...(role === MAKER ? [] : [() => ({ name: "delegate-work", input: { subagent: { idempotencyKey: "one", instruction: "SEND_IT too." } } })]), () => mail.call("desk.log", {}), () => "Nothing more was sent.");
  const reply: Reply = (said, body) => (said.includes("Check the figures of the draft.") && said.includes("What counts as done") ? part : giver).shift()?.(said, body) ?? finish(body, "Done.");
  const w = await world(t, { desk: Array.from({ length: 60 }, () => reply), shop: Array.from({ length: 30 }, () => reply) }, undefined, [mail.definition]);
  const { ref } = await w.talk("Finish the report."), id = ref.session_id, pending = () => w.reviews.list(w.project.project_id, "pending"), of = (session: string) => pending().find(({ run }) => run?.session_id === session);
  if (role === MAKER) { await w.card(); await w.decide("approve"); }
  const part_id = (await until("the part", async () => (await w.parts(id))[0])).part_id, allow = async (session: string) => { const card = await until("a card", () => of(session)); await w.reviews.respond({ review_id: card.review_id, version: card.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" }); };
  await until("the part to ask", () => of(part_id));
  await allow(id);
  await until("the round to end", async () => (await w.session(id)).unsettled_write && (await w.session(id)).latest_run?.ended_at);
  // Their yes to what was asked before sends nothing now.
  await allow(part_id);
  const { activity } = await until("the part to end", async () => { const round = await w.adapter.read((await w.session(part_id)).runs[0]!); return round.ended_at ? round : undefined; }, () => w.seen.shop.at(-1)?.slice(-900));
  assert.deepEqual(activity.filter(({ name }) => ["change-capability", "delegate-work", "read-capability"].includes(name)).map(({ name, state, error_code }) => [name, state, error_code]),
    [["change-capability", "failed", "EFFECT_PAUSED_FOR_RECONCILE"], ["change-capability", "failed", "EFFECT_PAUSED_FOR_RECONCILE"], ...(role === MAKER ? [] : [["delegate-work", "failed", "EFFECT_PAUSED_FOR_RECONCILE"]]), ["read-capability", "completed", undefined]]);
  assert.deepEqual([mail.sent, of(part_id), (await w.session(part_id)).unsettled_write], [["The hall opens at nine."], undefined, undefined]);
  if (role === MAKER) {
    // In the same conversation, in their own words: that is no part of it.
    part.push(letter("In their own words."));
    await w.says(part_id, "Send my letter.");
    await allow(part_id);
    await until("their letter to leave", () => mail.sent.includes("In their own words."));
  }

  // Once they have said, what is handed out writes like anything else.
  await w.ended(id, 2);
  const asks = w.reviews.list(w.project.project_id).find(({ review_id }) => w.reviews.receipt(review_id)?.effect_uncertain)!;
  await w.web.post(`/projects/${w.project.project_id}/api/agent/reviews/recovery`, { review_id: asks.review_id, action: "happened" });
  giver.push(() => ({ ...step, input: { ...step.input, id: "again" } }), () => ({ name: "follow-up-delegated-work", input: { work_id: part_id, text: "Send it now." } }));
  part.push(letter("Sent at last."));
  await w.talk("Go on.", id);
  await allow(part_id);
  await until("the part's letter to leave", () => mail.sent.at(-1) === "Sent at last.");
});

test("S-agent-handout a letter that a helper of the part had sent, and nobody knows was, is told to whoever gave the part out like one of its own", { timeout: 180_000 }, async t => {
  const mail = mailDesk(), helper: Reply[] = [() => mail.call("desk.send", { text: "The hall opens at nine." })], giver: Reply[] = [() => step, () => hand(`plugin:${DESK}/editor`), () => "Handed over."];
  const part: Reply[] = [() => ({ name: "delegate-work", input: { subagent: { idempotencyKey: "letter", instruction: "SEND_IT: the letter." } } }),
    // It looks at its board and closes the helper's step; its own ends with its round.
    (_said, body) => finish(body, "The helper does not know."), (_said, body) => finish(body, "The helper does not know."), () => "The helper does not know."];
  const reply: Reply = (said, body) => (said.includes("SEND_IT") && !said.includes("Check the figures of the draft.") ? helper : said.includes("Check the figures of the draft.") && said.includes("What counts as done") ? part : giver).shift()?.(said, body) ?? finish(body, "The report is ready.");
  const w = await world(t, { desk: Array.from({ length: 25 }, () => reply) }, undefined, [mail.definition]), { ref } = await w.talk("Finish the report."), id = ref.session_id;
  await until("the letter to leave", async () => { if (w.reviews.list(w.project.project_id, "pending").length) await w.decide("approve"); return mail.sent.length; }, () => w.seen.desk.slice(-3).map(one => one.slice(-600)));
  await w.ended(id, 2);
  assert.ok(w.seen.desk.map(one => one.replaceAll("\\", "")).some(one => one.includes(`"writes":${JSON.stringify([{ write: "mail-desk · Send a letter", outcome: "unknown" }])}`)));
});

test("S-agent-handover a letter the person has sent in a part's conversation, in their own words and after the part was done, is none of the giver's: neither as it looks, nor once they say what became of it; and it writes on meanwhile", { timeout: 180_000 }, async t => {
  const mail = mailDesk(), giver: Reply[] = [() => step, () => hand(), () => "Handed over."], part: Reply[] = [() => "March is right."];
  const w = await world(t, { desk: Array.from({ length: 20 }, () => (said, body) => giver.shift()?.(said, body) ?? finish(body, "The report is ready.")), shop: Array.from({ length: 5 }, () => (said, body) => part.shift()?.(said, body) ?? finish(body, "Done.")) }, undefined, [mail.definition]);
  const { ref } = await w.talk("Finish the report."), id = ref.session_id;
  await w.card();
  await w.decide("approve");
  await w.ended(id, 2);
  const { part_id } = (await w.parts(id))[0]!, looks = async (task: string, rounds: number) => {
    const from = w.seen.desk.length;
    giver.push(() => ({ name: "check-delegated-work", input: { work_ids: [part_id] } }));
    await w.talk(task, id);
    await w.ended(id, rounds);
    return w.seen.desk.slice(from).at(-1)!.replaceAll("\\", "").split(task).at(-1)!;
  };
  part.push(() => mail.call("desk.send", { text: "PRIVATE_OF_THE_PERSON" }));
  await w.says(part_id, "Send my letter.");
  await until("the letter to leave", async () => { if (w.reviews.list(w.project.project_id, "pending").length) await w.decide("approve"); return mail.sent.length; });
  await w.ended(part_id, 2);
  assert.equal((await w.session(part_id)).unsettled_write, true);
  const said = await looks("How are the figures?", 3), [asked] = w.reviews.list(w.project.project_id).filter(({ review_id }) => w.reviews.receipt(review_id)?.effect_uncertain);
  assert.match(said, /"state":"completed".*March is right/u, "it is told of the part as before");
  const told = (what: RegExp) => w.seen.desk.filter(one => what.test(one));
  assert.deepEqual(told(/Send a letter/u), []);
  giver.push(() => mail.call("desk.send", { text: "From the giver." }));
  await w.talk("Send yours.", id);
  await until("its own letter to be asked for", () => w.reviews.list(w.project.project_id, "pending").length);
  await w.decide("approve");
  await w.ended(id, 4);
  assert.equal(mail.sent.at(-1), "From the giver.");
  await w.web.post(`/projects/${w.project.project_id}/api/agent/reviews/recovery`, { review_id: asked!.review_id, action: "not-happened" });
  assert.equal((await w.session(part_id)).unsettled_write, undefined);
  await looks("And now?", 5);
  assert.deepEqual(told(/PRIVATE_OF_THE_PERSON|Send my letter|\\"writes\\"/u), []);
});

test("S-agent-handout a round that itself ended on a letter nobody knows was sent is over: what it handed out still comes back and the conversation goes on with it, before the person has said", { timeout: 180_000 }, async t => {
  const mail = mailDesk(), held = Promise.withResolvers<void>(), part: Reply[] = [async () => { await held.promise; return "March is right."; }], giver: Reply[] = [() => step, () => hand(`plugin:${DESK}/editor`), () => mail.call("desk.send", { text: "The hall opens at nine." })];
  t.after(() => held.resolve());
  const reply: Reply = (said, body) => (said.includes("Check the figures of the draft.") && said.includes("What counts as done") ? part : giver).shift()?.(said, body) ?? finish(body, "The report is ready.");
  const w = await world(t, { desk: Array.from({ length: 20 }, () => reply) }, undefined, [mail.definition]), { ref } = await w.talk("Finish the report."), id = ref.session_id;
  await until("the letter to leave", async () => { if (w.reviews.list(w.project.project_id, "pending").length) await w.decide("approve"); return mail.sent.length; });
  await until("the round to end", async () => (await w.session(id)).latest_run?.ended_at);
  held.resolve();
  await w.ended(id, 2);
  const { runs, unsettled_write } = await w.session(id);
  assert.deepEqual([(await w.adapter.read(runs[0]!)).phase, unsettled_write, mail.sent.length], ["reconcile-required", true, 1]);
  assert.match(w.seen.desk.at(-1)!, /March is right/u);
});

test("S-62 material given to a takes_work conversation's first round is told_once and does not inject OPENING_NONE on round 2", { timeout: 120_000 }, async t => {
  const w = await world(t, { shop: [() => "Checked the table.", () => "Checked the footnote too."] });
  const { session_id } = await w.call("session.open", { title: "March" });
  await w.call("run.start", { session_id, task: "Check March.", material: { material_id: "handed-over", title: "Note", text: "Only the table." } });
  await w.ended(session_id, 1);
  assert.match(w.seen.shop[0]!, /Only the table\./u);
  await w.call("run.start", { session_id, task: "Check the footnote too." });
  await w.ended(session_id, 2);
  assert.doesNotMatch(w.seen.shop[1]!, /Nothing is given under this name now|What was told under it before no longer holds/u, "first-round material is told_once and never negated on round 2");
});
