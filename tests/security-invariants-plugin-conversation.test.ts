import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ensureSystemAgentService, existingPartitionPluginHost } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, LOCAL_PERSON_ACTOR_ID, WORK_EXECUTOR_ROLES, workExecutorRoleOf, type ActionCallContext, type ActionDefinition, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginCharacterRef } from "@molis-ai/molis-work-contracts/modules/characters";
import type { PluginAgentWork, PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { type AgentConversationDeclaration, type AgentManifest, CONVERSATION_HOST_TOOLS, takenWorkKind } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentHostCapabilities, type AgentRunRef, type AgentRunView, type AgentSessionRef, type AgentStartInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_ROUNDS_ALONE, agentCollaborationActions, type AgentCollaborationWait } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentConversationActions } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { AgentHost, AgentReviewQueue, type AgentStartAuthority, CONTINUATION_RESUME, createPrologueNodeAdapter, goOn, withDefaults } from "@molis-ai/molis-work-service-agent-host";
import { asChosen, nextRound, pickedSince } from "@molis-ai/molis-work-service-agent-host/testing";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { pluginWorkAnswers } from "../apps/local-host/dist/plugin-work-answers.js";
import { runBackgroundWorkIn } from "../apps/local-host/dist/product-home.js";
import { agentPrompt, bodiesOf, declarationsOf, declaredPrompts } from "./fixtures/agent-prompts.js";
import { roundMaterialText } from "./fixtures/round-parts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { compactionPath } from "./fixtures/compaction.js";
import { finishStep } from "./fixtures/external-checks.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { openTestHome } from "./fixtures/test-home.js";
import { handIn, lookedOver } from "./fixtures/second-look-round.ts";
import { testPermissionService } from "./fixtures/test-permissions.js";

/**
 * What a plugin's AI conversation is when its declaration leaves things out, and what each field changes (115-2A, 2A-4). The plugin is
 * neither Coding nor the Assistant, and writes no loop.
 */
const owner = { project_id: "p", plugin_id: "0f0b7c1e-31c5-4b0c-9d8e-6b0a5b1d2c33", install_id: "i", actor_id: "u" };
type Wire = { system?: unknown; messages: unknown[]; tools?: { name: string }[]; max_tokens?: number };

const until = async (description: string, check: () => boolean | Promise<boolean>, timeout = 30_000) => {
  for (const deadline = Date.now() + timeout; !await check();) { if (Date.now() >= deadline) throw new Error(description); await new Promise(resolve => setTimeout(resolve, 20)); }
};

/** A plugin's Agent on the real runtime: `answer` is the model, asked once for each request but the ones for a summary. */
async function plugin(t: TestContext, manifest: AgentManifest, answer: (turn: number, body: Wire) => Response, model: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "molis-plugin-conversation-")), requests: Wire[] = [], summaries: Wire[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body) as Wire;
    if (compactionPath(body as never)) { summaries.push(body); return cogniaModelResponse("The parts read so far are complete."); }
    return answer(requests.push(body), body);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, reviewQueue: queue,
    app: { appId: "io.molis.plugin-conversation-test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture", max_output_tokens: 1_000, ...model }),
    resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); queue.close(); await rm(root, { recursive: true, force: true }); });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
  const authority: AgentStartAuthority = { manifest, prompts: [agentPrompt("helper", "Help with the notes."), agentPrompt("keep", "Keep every figure as it stands.")], authorizedDirectories: [root] };
  const session = await adapter.createSession({ ...owner, title: "Notes" });
  /** The round's last view. Whatever it asks the person's leave for on the way, they give. */
  const ended = async (ref: AgentRunRef) => {
    let view = await adapter.read(ref);
    await until("the round did not end", async () => {
      for (const { review_id, reference } of queue.list(owner.project_id, "pending")) await queue.respond({ review_id, version: reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
      view = await adapter.read(ref);
      return ["completed", "failed", "stopped", "cancelled"].includes(view.phase);
    });
    return view;
  };
  return { root, host, adapter, session, authority, requests, summaries, ended,
    round: async (task: string, extra: object = {}) => ended((await host.start("prologue", { ...owner, session, task, ...extra }, authority)).ref) };
}

const helper = { role_id: "helper", name: "Helper", prompts: ["helper"] };
const namesOf = (body: Wire) => (body.tools ?? []).map(tool => tool.name);

test("a plugin that declares nothing of its conversation keeps going in the same round when the window fills, and compacts when asked", { timeout: 60_000 }, async t => {
  const parts = 8, f = await plugin(t, { roles: [{ ...helper, host_tools: ["read-file"] }] }, turn => turn <= parts
    ? cogniaScriptedResponse({ name: "read", input: { path: `part-${turn}.txt` } }) : cogniaModelResponse("All parts are read."));
  for (let n = 1; n <= parts; n++) await writeFile(join(f.root, `part-${n}.txt`), Array.from({ length: 900 }, (_, line) => `part ${n}, line ${line}: a row of the sample table that fills the window.`).join("\n"));
  const view = await f.round("Read every part, then say you are done.", { directory: { canonical_path: f.root, realpath_verified: true } });
  assert.equal(view.phase, "completed", view.stop_reason);
  assert.ok(f.summaries.length > 0, "the window filled and was summed up");
  assert.equal(f.requests.length, parts + 1, "the round read on to its answer");
  assert.equal((await f.adapter.readSession(f.session)).runs.length, 1, "in the same round");
  assert.deepEqual([view.frozen.compaction?.prompt_id, view.frozen.compaction?.above_tokens], ["compaction.page", 108_000], "the platform's own words, at nine tenths");
  assert.deepEqual(await f.host.compactConversation(f.session, owner.plugin_id, f.authority), { status: "compacted" }, "compacting on request works too");
});

test("a plugin list that cannot be read for a round is said to be unreadable, and what was told of it stands: its connected services too", { timeout: 60_000 }, async t => {
  const f = await plugin(t, { roles: [helper] }, () => cogniaModelResponse("Done."));
  const mail: ActionView = { capability_id: "mail.read", operation: "query", provider: { provider_id: "outside-mail", kind: "plugin", title: "Mail" }, availability: { available: true },
    action: { title: "Read mail", description: "Reads mail.", kind: "query", effect: "read", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: {} }, account: { service_id: "mail", methods: ["oauth"] } } };
  let failing: "space" | "services" | undefined;
  const unless = <Read>(what: typeof failing, read: Read): Read => { if (failing === what) throw new Error(`The ${what} cannot be read`); return read; };
  Object.assign(f.authority, { actions: async () => ({ discover: async () => [mail], discoverOne: async () => undefined, invoke: async () => ({ skills: [] }) }),
    space: () => unless("space", { in_use: [{ plugin_id: owner.plugin_id, name: "Notes", summary: "Short notes" }], can_be_added: [] }), connectedServices: () => unless("services", new Set(["mail"])) } as unknown as Partial<AgentStartAuthority>);
  const told = async (what?: typeof failing) => {
    failing = what;
    assert.equal((await f.round("What is on here?", { action_gateway: true })).phase, "completed");
    const text = roundMaterialText(JSON.stringify(f.requests.at(-1)), "round-catalogue")!;
    return (JSON.parse(text.slice(text.lastIndexOf("\n\n") + 2)) as { space: { in_use?: { name: string }[]; also_here?: { name: string }[] } }).space;
  };
  const listed = await told();
  assert.deepEqual([listed.in_use?.[0]?.name, listed.also_here?.[0]?.name], ["Notes", "Mail"]);
  for (const what of ["space", "services"] as const) assert.deepEqual(await told(what), { unavailable: true, told_before: "stands" }, what);
  assert.ok(JSON.stringify(f.requests.at(-1)).includes("Short notes"), "it is there still");
  assert.deepEqual(await told(), listed);
});

test("a role that says nothing of its tools holds the conversation's, and one that says none holds none", { timeout: 60_000 }, async t => {
  assert.deepEqual(withDefaults({ roles: [helper] }).roles[0], { ...helper, execution: "read-only", host_tools: [...CONVERSATION_HOST_TOOLS] });
  const said = await plugin(t, { roles: [helper, { ...helper, role_id: "quiet", host_tools: [] }] }, () => cogniaModelResponse("Done."));
  const full = await said.round("Say hello."), quiet = await said.round("Say hello again.", { role_id: "quiet" });
  assert.deepEqual([full.frozen.role_id, full.frozen.host_tools], ["helper", [...CONVERSATION_HOST_TOOLS]], "a round that names no role starts as the first");
  assert.ok(namesOf(said.requests[0]!).includes("ask-user"), namesOf(said.requests[0]!).join());
  assert.deepEqual(quiet.frozen.host_tools, []);
  assert.ok(!namesOf(said.requests[1]!).includes("ask-user"), namesOf(said.requests[1]!).join());
  assert.equal((await said.round("And once more.")).frozen.role_id, "quiet", "a later one that names none goes on as the last did");
});

const PLUGIN = "5b6f2c84-0d5e-4a4e-8f43-0d2a9b0e7c11", REVIEWER: PluginCharacterRef = { kind: "plugin", plugin_id: PLUGIN, role_id: "reviewer" };
const talk: ActionDefinition<{ title: string; session?: AgentSessionRef; goal?: string; start: Omit<AgentStartInput, "session"> }, { ref: AgentRunRef; frozen: AgentRunView["frozen"] }> = { capability_id: "plain.talk", operation: "command", action: { title: "Talk",
  description: "Open a conversation and start its first turn.", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], scheduling: "concurrent",
  input_schema: { type: "object" }, output_schema: { type: "object" } } };

const errand: ActionDefinition = { ...talk, capability_id: "plain.errand", action: { ...talk.action, title: "Run an errand", description: "Have the helper do one thing and answer.", permissions: ["agent:run"] } } as ActionDefinition;
const stands: ActionDefinition = { ...talk, capability_id: "plain.stands", operation: "query", action: { ...talk.action, title: "Read an errand", description: "How an errand stands.", kind: "query", effect: "read", scheduling: undefined } } as ActionDefinition;

const press: ActionDefinition<{ wait_id: string }, { session: object }> = { ...talk, capability_id: "plain.press", action: { ...talk.action, title: "Go on now", description: "Go on before the wait is over." } } as never;

const pick: ActionDefinition<{ session: AgentSessionRef; character: PluginCharacterRef | null }, object> = { ...talk, capability_id: "plain.pick", action: { ...talk.action, title: "Pick a role", description: "Pick the role a conversation goes on as." } } as never;

/** The same kind of plugin in a real Home, started by the Host: `talk` opens a conversation, `press` has one go on now, `pick` says as which role, `errand` has one thing done and `stands` says how that went. It keeps nothing of either and has no `onContinue`. */
function plainPlugin(agent: AgentManifest) {
  const prompts = [agentPrompt("helper", "Help with the notes."), agentPrompt("child-worker", "Look things up."), agentPrompt("reviewer", "Check every claim against its source.")];
  const definition: PluginDefinition = { manifest: { plugin_uuid: PLUGIN, name: "Plain notes", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "agent:run", reason: "Have the helper do one thing" }, { permission: "workspace:read", reason: "Work in the project's folder" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    actions: [talk, press, pick, errand, stands], prompts: declarationsOf(prompts), agent }, prompt_bodies: bodiesOf(prompts),
    async start(context) {
      return { actions: [{ ...talk, async handle(_caller, input) {
        const { title, goal, start, session: held } = input as { title: string; session?: AgentSessionRef; goal?: string; start: Omit<AgentStartInput, "session"> }, actions = context.services!.actions!;
        const session = held ?? await actions.invoke(agentHostCapabilities.createSession, ["prologue", { title }]);
        if (goal) await actions.invoke(agentConversationActions.setGoal, { session, goal: { description: goal } });
        return actions.invoke(agentHostCapabilities.startRun, ["prologue", { ...start, session } as AgentStartInput]);
      } }, { ...press, handle: async (_caller, input) => context.services!.actions!.invoke(agentCollaborationActions.control, { runtime_id: "prologue", kind: "continue-now", ...(input as { wait_id: string }) }) },
        { ...pick, handle: async (_caller, input) => context.services!.actions!.invoke(agentConversationActions.setCharacter, input as never) },
        { ...errand, handle: async (_caller, input) => context.services!.agents!.start(input as never) }, { ...stands, handle: async (_caller, input) => context.services!.agents!.read((input as { id: string }).id) }] };
    } };
  return definition;
}

const person = (project_id: string): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] });

test("S-character-role-scope a plugin that never asked for a Character takes the one the person chose, and only while it may be chosen", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-plain-plugin-"));
  const model = await recordingTextModel(t, home, () => "Hello."), roles = [{ ...helper }, { ...helper, role_id: "keeper" }, { role_id: "reviewer", name: "Reviewer", prompts: ["reviewer"] }];
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: [plainPlugin({ roles, conversation: { own_role_only: ["keeper"] } })] } } });
  t.after(() => rm(home, { recursive: true, force: true }));
  const project = await f.createProject("Plain"), client = f.host.actionClient(project.reference), adapter = ensureSystemAgentService(f.host, home).agentHost;
  const say = (start: object) => client.invoke(person(project.project_id), { ...talk, provider_id: PLUGIN }, { title: "Notes", start: { task: "Say hello.", ...start } }) as Promise<{ ref: AgentRunRef; frozen: AgentRunView["frozen"] }>;
  const chosen = await say({ character: REVIEWER });
  assert.deepEqual([chosen.frozen.role_id, chosen.frozen.character?.ref], ["helper", REVIEWER]);
  await new Promise<void>(resolve => { const stop = adapter.adapter("prologue").observe(chosen.ref, view => { if (view.phase === "completed") { resolve(); queueMicrotask(() => stop()); } }); });
  assert.match(JSON.stringify(model.requests.at(-1)), /Check every claim against its source\./, "the round works as the role the person chose");
  // The plugin keeps this one to itself, and the person may turn a role off: neither starts a round.
  const asked = model.requests.length;
  await assert.rejects(say({ role_id: "keeper", character: REVIEWER }), { text_key: "workbench.agent-host.error.character-unsupported" });
  await f.web.post(`/projects/${project.project_id}/api/platform/characters/roles/plugins/state`, { plugin_id: PLUGIN, role_id: "reviewer", state: "disabled" });
  await assert.rejects(say({ character: REVIEWER }), { code: "characters.disabled" });
  // Another person's or another project's role resolves to nothing, as anywhere else.
  await assert.rejects(say({ character: { kind: "project", member_id: "someone-elses" } }), { code: "characters.disabled" });
  assert.equal(model.requests.length, asked, "no model was asked");
});

test("a plugin's own conversation has what the space has without asking for it, and one that names its actions has those alone", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-plain-plugin-")), model = await recordingTextModel(t, home, () => "Hello.");
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: [plainPlugin({ roles: [helper] })] } } });
  t.after(() => rm(home, { recursive: true, force: true }));
  const project = await f.createProject("Plain"), client = f.host.actionClient(project.reference), { agentHost } = ensureSystemAgentService(f.host, home);
  const say = async (start: object) => {
    const from = model.requests.length, { ref } = await client.invoke(person(project.project_id), { ...talk, provider_id: PLUGIN }, { title: "Notes", start: { task: "Say hello.", ...start } }) as { ref: AgentRunRef };
    await until("the round did not end", async () => (await agentHost.adapter("prologue").read(ref)).phase === "completed");
    return { names: namesOf(model.requests[from] as Wire), told: JSON.stringify(model.requests[from]) };
  };
  const plain = await say({});
  assert.ok(["find-capabilities", "read-capability"].every(name => plain.names.includes(name)), plain.names.join());
  assert.ok(!plain.names.includes("change-capability"), "how far it may act is its role's to say, as before");
  assert.match(plain.told, /What this space has/u);
  for (const start of [{ action_tools: [] }, { action_gateway: false }]) assert.ok(!(await say(start)).names.includes("find-capabilities"), JSON.stringify(start));
});

test("a goal is held to what the plugin declares, set on a conversation it keeps or given with one errand", { timeout: 120_000 }, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-plain-goal-"))), writer = { ...helper, execution: "text-edit" as const, host_tools: ["read-file", "write"] };
  await recordingTextModel(t, home, () => "All done.");
  await mkdir(join(home, "notes"));
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: [plainPlugin({ roles: [writer], conversation: { done: { changed_files: {}, stuck_after: 1 } } })] } } });
  t.after(() => rm(home, { recursive: true, force: true }));
  const project = await f.createProject("Plain"), client = f.host.actionClient(project.reference), system = ensureSystemAgentService(f.host, home);
  await system.ready;
  const { canonical_path } = await setProjectDefaultFolder(f.web, project.project_id, join(home, "notes")), directory = { canonical_path, realpath_verified: true };
  const adapter = system.agentHost.adapter("prologue"), by = { ...person(project.project_id), permissions: ["agent:run"] }, goal = "Put the notes in order", task = "Go on.";
  const { ref } = await client.invoke(by, { ...talk, provider_id: PLUGIN }, { title: "Notes", goal, start: { task, directory } }) as { ref: AgentRunRef };
  const session = { runtime_id: "prologue", session_id: ref.session_id };
  await until("the round did not end", async () => ["completed", "failed", "stopped"].includes((await adapter.readSession(session)).latest_run!.phase));
  assert.deepEqual([(await adapter.readSession(session)).latest_run?.stop_category, (await adapter.conversation!.read(session)).goal?.state], ["no-progress", "stalled"], "no file was written, whatever the reply says");
  const once = async (request_id: string, more: object) => {
    const { id } = await client.invoke(by, { ...errand, provider_id: PLUGIN }, { request_id, role: "helper", title: "Errand", task, ...more }) as { id: string };
    let work: PluginAgentWork | undefined;
    await until("the errand did not end", async () => (work = await client.invoke(by, { ...stands, provider_id: PLUGIN }, { id }) as PluginAgentWork).state !== "running");
    return work!.state;
  };
  assert.equal(await once("with a goal", { goal }), "failed", "nor is an errand that wrote none finished");
  assert.equal(await once("without", {}), "succeeded", "and without a goal the conditions ask for nothing");
});

/** Works in the project's folder and runs commands: what a wait on a command needs. It declares nothing of its conversation. */
const runner = { ...helper, execution: "operate" as const, host_tools: ["start-command", "await-commands", "board-open", "board-read", "board-report"] };

/**
 * A conversation of the plain plugin whose first round started a command and parked on it, as the person asked for it. `finish` lets the
 * command end; `say` is a later message of theirs, which `meanwhile` answers.
 */
async function parked(t: TestContext, conversation?: AgentConversationDeclaration, given: object = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-plain-goes-on-"))), folder = join(home, "notes"), rounds: string[] = [];
  let instead: ((said: string) => string | Response | AsyncIterable<string> | undefined) | undefined;
  await recordingTextModel(t, home, body => {
    const said = JSON.stringify(body.messages);
    const other = instead?.(said);
    if (other) return other;
    if (!said.includes("PARK_ON_COMMAND") || !(body.tools as unknown[] | undefined)?.length) return "Aside.";
    const turn = rounds.push(said);
    if (turn === 1) return codingToolResponse("board-open", { id: "command", title: "Run the command", onFailure: "block-for-human" });
    if (turn === 2) return codingToolResponse("start-command", { executable: "sh", argv: ["-c", "while [ ! -e gate ]; do sleep 0.1; done"] });
    if (turn === 3) return codingToolResponse("await-commands", { handles: [said.match(/started (\S+) in the background/)![1]], park: true, reason: "Wait for the command." });
    if (turn === 4) return "Parked.";
    const next = finishStep(turn, said, 5, "command");
    return next ? codingToolResponse(next.tool, next.input) : "Went on after the command.";
  });
  await mkdir(folder);
  const roles = [helper, { ...runner, role_id: "runner" }, { ...helper, role_id: "quiet", host_tools: [] }, { ...runner, role_id: "reviewer", name: "Reviewer", prompts: ["reviewer"] }];
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: [plainPlugin({ roles, ...(conversation ? { conversation } : {}) })] } } });
  t.after(() => rm(home, { recursive: true, force: true }));
  const system = ensureSystemAgentService(f.host, home); await system.ready;
  const adapter = system.agentHost.adapter("prologue"), project = await f.createProject("Plain"), workspace = await setProjectDefaultFolder(f.web, project.project_id, folder);
  const place = { directory: { canonical_path: workspace.canonical_path, realpath_verified: true } };
  const talks = (input: object) => f.host.actionClient(project.reference).invoke(person(project.project_id), { ...talk, provider_id: PLUGIN }, { title: "Notes", ...input } as never) as Promise<{ ref: AgentRunRef }>;
  const view = async () => (await adapter.collaboration!.read(project.project_id))[0], ended = async (ref: AgentRunRef) => {
    await until("the round did not end", async () => ["completed", "failed", "stopped"].includes((await adapter.read(ref)).phase));
    return adapter.read(ref);
  };
  const asked = talks({ start: { task: "PARK_ON_COMMAND run it, then tell me.", role_id: "runner", ...place, ...given } });
  await until("the round did not park", async () => {
    for (const review of system.agentHost.reviews.list(project.project_id, "pending")) await system.agentHost.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
    return (await view())?.continuation?.state === "armed";
  });
  const { supervisor } = existingPartitionPluginHost(home)!.platform(PLUGIN, project.project_id)!, { ref } = await asked, session = { runtime_id: "prologue", session_id: ref.session_id };
  assert.equal((await ended(ref)).phase, "completed");
  const read = () => adapter.readSession(session), control = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id };
  return { ...f, home, adapter, agentHost: system.agentHost, project, rounds, view, ended, plugins: () => existingPartitionPluginHost(home)!, finish: () => writeFile(join(folder, "gate"), ""), session: read,
    /** The person presses the plugin's "go on now", or `by` has the plugin do the same. */
    now: async (by: Partial<ActionCallContext> = {}) => f.host.actionClient(project.reference).invoke({ ...person(project.project_id), ...by }, { ...press, provider_id: PLUGIN }, { wait_id: (await view())!.wait!.wait_id } as never),
    /** The same for the role they pick for the conversation. */
    pick: (character: PluginCharacterRef | null, by: Partial<ActionCallContext> = {}) => f.host.actionClient(project.reference).invoke({ ...person(project.project_id), ...by }, { ...pick, provider_id: PLUGIN }, { session, character } as never),
    /** The person lets the plugin use such a button of its own on their behalf. */
    mayPress: (button = press) => f.host.permissions!.service.recordGrant(control, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: `plugin:${PLUGIN}`, capability: `action:${button.capability_id}`, origin: "explicit_grant", effect: "allow" }),
    /** Whether the latest round is one somebody started. */
    theirs: async () => { const last = await adapter.collaboration!.lastStarted(ref.session_id); return last!.started === last!.latest; },
    say: (start: { task: string; role_id: string; text_materials?: AgentStartInput["text_materials"] }) => talks({ session, start: { ...(start.role_id === "runner" ? place : {}), ...start } }), meanwhile: (answer: typeof instead) => { instead = answer; },
    giveUp: async () => adapter.collaboration!.control(project.project_id, { kind: "cancel-wait", wait_id: (await view())!.wait!.wait_id }, LOCAL_PERSON_ACTOR_ID),
    wentOn: () => until("it did not go on by itself", async () => rounds.length >= 5 && (await read()).latest_run?.phase === "completed"),
    /** The person takes the plugin's leave to start rounds back. */
    deny: () => f.host.permissions!.service.recordGrant(control, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: `plugin:${PLUGIN}`, capability: "action:agent.run.start", origin: "explicit_grant", effect: "deny" }),
    /** The person turns the plugin off in this project, or on again. */
    off: () => supervisor.revoke(PLUGIN), on: async () => { await supervisor.settle(PLUGIN); return supervisor.enable(PLUGIN); } };
}
/** What came of each time the platform was asked to have the session go on. */
const asksOf = (t: TestContext, f: Awaited<ReturnType<typeof parked>>) => { const plugins = f.plugins(); return t.mock.method(plugins, "continueRound", plugins.continueRound.bind(plugins)).mock; };

test("S-continuation-start a plugin that declares nothing goes on by itself when what it waited for ends, with its project closed", { timeout: 120_000 }, async t => {
  const f = await parked(t);
  assert.equal(await f.host.closeProject(f.project.reference), true);
  await until("the plugin still runs", () => f.plugins().assembly.instances().length === 0);
  await f.finish();
  await until("it did not go on", () => f.rounds.length >= 5);
  await until("the round that went on did not end", async () => { const { runs, latest_run } = await f.session(); return runs.length === 2 && latest_run?.phase === "completed"; });
  const { latest_run: last } = await f.session();
  assert.match(f.rounds[4]!, /the wait on your step is over/); assert.ok(f.rounds[4]!.includes(CONTINUATION_RESUME.body));
  assert.equal(last!.turns.filter(turn => turn.kind === "assistant").at(-1)?.text, "Went on after the command.");
  // The way the round that waited was started, read from its own record: the plugin kept nothing.
  assert.deepEqual([last!.frozen.role_id, last!.frozen.directory?.canonical_path, last!.frozen.provider_id], ["runner", join(f.home, "notes"), undefined]);
  assert.equal((await f.view())?.wait, undefined, "the wait was taken up");
});

test("S-continuation-start turned off before the wait ends, the plugin's session starts nothing, and goes on once it is on again", { timeout: 120_000 }, async t => {
  const f = await parked(t);
  f.off();
  await f.finish();
  await until("the command did not end the wait", async () => (await f.view())?.continuation?.state === "eligible");
  assert.deepEqual([f.rounds.length, (await f.session()).runs.length, (await f.view())?.continuation?.reason], [4, 1, undefined]);
  assert.equal((await f.on()).status, "running");
  await until("it did not go on once it was on again", async () => { const { runs, latest_run } = await f.session(); return runs.length === 2 && latest_run?.phase === "completed"; });
});

test("S-continuation-start C-09 revoked while the platform starts its round, the plugin's session runs nothing and records nothing", { timeout: 120_000 }, async t => {
  const f = await parked(t), start = f.adapter.start.bind(f.adapter), stopped = Promise.withResolvers<void>();
  // Every check of the Host's passed: only the ones asked again as the round is handed over stand between the plugin and its round.
  t.mock.method(f.adapter, "start", async (...given: Parameters<typeof start>) => {
    try { f.off(); return await start(...given); } finally { stopped.resolve(); }
  });
  await f.finish(); await stopped.promise;
  await until("the session is not ready any more", async () => { const next = (await f.view())?.continuation; return next?.state === "eligible" && !next.starting; });
  assert.deepEqual([f.rounds.length, (await f.session()).runs.length, (await f.view())?.continuation?.reason], [4, 1, undefined], "no model asked, no round, and no refusal kept for the person");
});

for (const asks of ["runtime", "Host"]) test(`S-continuation-start a plugin's session whose round is being started, asked for by the ${asks}, can no longer be given up, and goes on once`, { timeout: 120_000 }, async t => {
  const f = await parked(t), start = f.adapter.start.bind(f.adapter), plugins = f.plugins(), continueRound = plugins.continueRound.bind(plugins), entered = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  t.mock.method(f.adapter, "start", async (...given: Parameters<typeof start>) => { entered.resolve(); await go.promise; return start(...given); });
  // The Host asks by itself once the plugin the runtime's ask did not find is back.
  let first = asks === "Host";
  t.mock.method(plugins, "continueRound", async (request: Parameters<typeof continueRound>[0]) => {
    if (!first) return continueRound(request);
    first = false;
    setTimeout(() => f.adapter.collaboration!.ownerRuns({ project_id: request.project_id, ...request.owner }), 500);
    return { later: { code: "actions.plugin_unavailable" } };
  });
  await f.finish(); await entered.promise;
  assert.equal((await f.view())?.continuation?.starting, true);
  await assert.rejects(f.giveUp(), { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.wait-starting" });
  go.resolve(); await f.wentOn();
  assert.equal((await f.session()).runs.length, 2);
});

test("S-continuation-start the person's own round takes the wait up while the platform prepares one: that one starts nothing", { timeout: 120_000 }, async t => {
  const f = await parked(t), start = f.adapter.start.bind(f.adapter), asks = asksOf(t, f);
  let theirs: Promise<AgentRunRef> | undefined;
  f.meanwhile(() => "It is done.");
  t.mock.method(f.adapter, "start", async (...given: Parameters<typeof start>) => {
    if (theirs) return start(...given);
    theirs = f.say({ task: "How does it stand?", role_id: "runner" }).then(({ ref }) => ref);
    await f.ended(await theirs);
    return start(...given);
  });
  await f.finish();
  await until("the platform was not asked", () => asks.callCount() > 0);
  assert.deepEqual(await asks.calls[0]!.result, { later: { code: "agent.queue_given_up" } });
  assert.deepEqual((await f.session()).runs.map(run => run.run_id).slice(1), [(await theirs!).run_id], "the one that waited, and theirs");
});

test("S-continuation-start after the person stopped the session's latest round it goes on by itself only once a round of theirs has run", { timeout: 120_000 }, async t => {
  const f = await parked(t), stopped = Promise.withResolvers<void>();
  f.meanwhile(async function* () { yield "Let me "; await stopped.promise; yield "see."; });
  const { ref } = await f.say({ task: "Do something else.", role_id: "quiet" });
  await f.adapter.control(ref, { kind: "stop" }); stopped.resolve();
  assert.equal((await f.ended(ref)).phase, "stopped");
  await f.finish();
  await until("nothing says why it waits", async () => (await f.view())?.continuation?.reason?.code === "agent.stopped_by_person");
  assert.deepEqual([(await f.view())?.continuation?.state, (await f.session()).runs.length], ["eligible", 2], "ready still, for the person");
  // A round that cannot use the board takes no wait up: once it has run, the session is theirs no more than before the stop.
  f.meanwhile(() => "Two."); assert.equal((await f.ended((await f.say({ task: "What is one and one?", role_id: "quiet" })).ref)).phase, "completed");
  f.meanwhile(undefined);
  await f.wentOn();
  assert.equal((await f.session()).runs.length, 4);
});

test("S-continuation-start a stop of the person's that lands while the platform is on its way to the plugin holds the session too", { timeout: 120_000 }, async t => {
  const f = await parked(t), start = f.adapter.start.bind(f.adapter), asks = asksOf(t, f);
  let theirs: Promise<AgentRunRef> | undefined;
  t.mock.method(f.adapter, "start", async (...given: Parameters<typeof start>) => {
    if (theirs) return start(...given);
    // While the platform prepares its round, the person asks for something else, which takes no wait up, and stops it.
    const stopped = Promise.withResolvers<void>();
    f.meanwhile(async function* () { yield "Let me "; await stopped.promise; yield "see."; });
    theirs = f.say({ task: "Do something else.", role_id: "quiet" }).then(({ ref }) => ref);
    await f.adapter.control(await theirs, { kind: "stop" }); stopped.resolve();
    assert.equal((await f.ended(await theirs)).phase, "stopped");
    f.meanwhile(undefined);
    return start(...given);
  });
  await f.finish();
  await until("the platform was not asked", () => asks.callCount() > 0);
  assert.deepEqual(await asks.calls[0]!.result, { later: { code: "agent.queue_given_up" } });
  await until("it is not ready any more", async () => (await f.view())?.continuation?.state === "eligible");
  assert.equal((await f.session()).runs.length, 2, "ready still, for the person");
});

for (const childStopped of [true, false]) test(`S-continuation-start after a stop, a sub-task ${childStopped ? "the person stopped as well brings nothing, and nothing starts" : "still at work brings its result, and the session goes on with it"}`, { timeout: 120_000 }, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-plain-subtask-"))), found = Promise.withResolvers<void>(), stopped = Promise.withResolvers<void>();
  let turns = 0, child = 0, theirs = false;
  await recordingTextModel(t, home, async body => {
    const said = JSON.stringify(body.messages);
    if (!(body.tools as { name: string }[] | undefined)?.some(tool => tool.name === "delegate-work")) {
      if (!said.includes("LOOK_UP_CHILD")) return "Aside.";
      child++; await found.promise; return "There are three.";
    }
    const turn = ++turns;
    if (turn === 1) return codingToolResponse("board-open", { id: "look", title: "Look it up", onFailure: "block-for-human" });
    if (turn === 2) return codingToolResponse("delegate-work", { subagent: { character: JSON.stringify(body.system).match(/molis-child-[0-9a-f-]{36}/)?.[0], tools: ["read"], instruction: "LOOK_UP_CHILD", background: true, idempotencyKey: "one" } });
    if (turn === 3) return "It is being looked up.";
    if (turn === 4) return (async function* () { theirs = true; yield "Let me "; await stopped.promise; yield "see."; })();
    return "Three, it says.";
  });
  t.after(() => { found.resolve(); stopped.resolve(); });
  await mkdir(join(home, "notes"));
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: [plainPlugin({
    roles: [{ ...runner, role_id: "runner", host_tools: ["read-file", "dispatch-subagent", "await-subagents", "board-open", "board-read", "board-report"] }],
    subagents: { parent_role_ids: ["runner"], roles: [{ role_id: "child-worker", name: "Child", execution: "read-only", host_tools: ["read-file"] }] } } as AgentManifest)] } } });
  t.after(() => rm(home, { recursive: true, force: true }));
  const system = ensureSystemAgentService(f.host, home); await system.ready;
  const project = await f.createProject("Plain"), adapter = system.agentHost.adapter("prologue"), { canonical_path } = await setProjectDefaultFolder(f.web, project.project_id, join(home, "notes"));
  const say = (task: string, session?: AgentSessionRef) => f.host.actionClient(project.reference).invoke(person(project.project_id), { ...talk, provider_id: PLUGIN }, { title: "Notes", ...(session ? { session } : {}),
    start: { task, role_id: "runner", directory: { canonical_path, realpath_verified: true } } } as never) as Promise<{ ref: AgentRunRef }>;
  const phase = async (ref: AgentRunRef) => {
    for (const { review_id, reference } of system.agentHost.reviews.list(project.project_id, "pending")) await system.agentHost.reviews.respond({ review_id, version: reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
    return (await adapter.read(ref)).phase;
  };
  const { ref } = await say("Look it up in the background."), session = { runtime_id: "prologue", session_id: ref.session_id };
  await until("the sub-task is not at work", async () => await phase(ref) === "completed" && child > 0);
  const second = await say("Do something else.", session);
  await until("the person's round is not under way", async () => await phase(second.ref) !== "completed" && theirs);
  await adapter.control(second.ref, { kind: "stop" }); stopped.resolve();
  await until("the person's round did not stop", async () => await phase(second.ref) === "stopped");
  if (childStopped) {
    const [at] = await adapter.subagents!.list(ref);
    await adapter.subagents!.command!(ref, at!.subagent_id, { child_run: at!.child_run!, request_id: "stop-it", kind: "stop" }, { actor_id: LOCAL_PERSON_ACTOR_ID, execution: {} } as never);
  } else found.resolve();
  const runs = async () => (await adapter.readSession(session)).runs.length;
  if (!childStopped) return until("it did not go on with what the sub-task brought", async () => await runs() === 3);
  await until("nothing says why it waits", async () => (await adapter.collaboration!.read(project.project_id))[0]?.continuation?.reason?.code === "agent.stopped_by_person");
  assert.equal(await runs(), 2);
});

test("S-continuation-start a session goes on from the round that waited, whatever the person asked about in between", { timeout: 120_000 }, async t => {
  const f = await parked(t);
  f.meanwhile(() => "Two."); await f.ended((await f.say({ task: "What is one and one?", role_id: "quiet" })).ref); f.meanwhile(undefined);
  await f.finish(); await f.wentOn();
  const { runs, latest_run: last } = await f.session();
  assert.deepEqual([runs.length, last!.frozen.role_id, last!.frozen.directory?.canonical_path], [3, "runner", join(f.home, "notes")]);
});

test("S-continuation-start after 50 rounds in a row with nobody there, the session of a plugin that declares nothing waits for the person", { timeout: 120_000 }, async t => {
  const f = await parked(t), asks = asksOf(t, f);
  await f.finish(); await f.wentOn();
  const again = (rounds_alone: number) => f.plugins().continueRound({ ...asks.calls[0]!.arguments[0], rounds_alone });
  assert.deepEqual([await again(AGENT_ROUNDS_ALONE), await again(AGENT_ROUNDS_ALONE - 1)], [{ refused: { code: "agent.auto_round_cap" } }, { later: { code: "agent.continuation_settled" } }]);
});

for (const who of ["the person", "the plugin by itself", "nobody since that round began"]) test(`S-continuation-start the role picked for a session that waits, by ${who}: ${who === "the person" ? "the round it goes on with by itself works as that one" : "it goes on as the round that waited did"}`, { timeout: 120_000 }, async t => {
  const f = await parked(t);
  if (who === "the person") await f.pick(REVIEWER);
  if (who === "the plugin by itself") {
    await f.mayPress(pick as never);
    await assert.rejects(f.pick(REVIEWER, { delegated_by: PLUGIN }), { kind: "forbidden" });
  }
  await f.finish(); await f.wentOn();
  const went = (await f.session()).latest_run!.frozen;
  assert.deepEqual([went.goes_on, went.role_id, went.character?.ref], ["wait", "runner", who === "the person" ? REVIEWER : undefined]);
  // Picked for the rounds before, it is not of one that goes on from here: that round says it.
  const { ref } = (await f.session()).latest_run!, since = (run_id: string) => pickedSince(f.adapter, ref.session_id, run_id), [first] = (await f.session()).runs;
  assert.deepEqual([(await since(first!.run_id)).chosen.character, (await since(ref.run_id)).chosen], [who === "the person" ? REVIEWER : undefined, {}]);
});

test("the round the platform starts goes by what the one before was given of how things are, and a round of the plugin's own by what it gives", { timeout: 120_000 }, async t => {
  const none = "Nothing is given under this name now", asides: string[] = [], LONG = ["contract", "letter"], read: string[] = [];
  const f = await parked(t, undefined, { text_materials: [{ material_id: "terms", title: "Terms", text: "PAY_WITHIN_A_MONTH" }, { material_id: "note", title: "Note", text: "SENT_WITH_IT", told_once: true },
    ...LONG.map(material_id => ({ material_id, title: material_id, text: "every clause holds. ".repeat(1500) + material_id + "_ENDS", ...(material_id === "letter" ? { told_once: true as const } : {}) }))] });
  // What a round of the person's in between was given is that round's.
  f.meanwhile(() => "At once, then.");
  await f.ended((await f.say({ task: "And if they pay at once?", role_id: "quiet", text_materials: [{ material_id: "terms", title: "Other terms", text: "PAY_AT_ONCE" }] })).ref);
  // Too long to be said, it is read by range: in the round that goes on as in the one that waited.
  f.meanwhile(said => { read.push(said); const id = LONG[read.length - 1]; if (id) return codingToolResponse("read-round-text", { id, offset: 30_000, length: 200 }); f.meanwhile(undefined); return undefined; });
  await f.finish(); await f.wentOn();
  assert.deepEqual(LONG.map((id, at) => [read[at]!.includes(`${id}_ENDS`), read[at + 1]!.includes(`${id}_ENDS`)]), LONG.map(() => [false, true]));
  assert.ok(f.rounds[4]!.lastIndexOf("PAY_WITHIN_A_MONTH") > f.rounds[4]!.lastIndexOf("PAY_AT_ONCE") && f.rounds[4]!.includes("PAY_AT_ONCE"), "it goes by what the one that waited was given");
  const { runs, latest_run: last } = await f.session();
  assert.deepEqual([runs.length, last!.frozen.text_materials.filter(({ material_id }) => ["terms", "note", ...LONG].includes(material_id)).map(item => item.title)], [3, ["Terms", ...LONG]], "and the round's own record says so");
  f.meanwhile(said => { asides.push(said); return "Yes."; });
  await f.ended((await f.say({ task: "Is it all done?", role_id: "runner" })).ref);
  assert.ok(asides[0]!.includes(none), "the plugin starts this one, and gives none");
});

test("a round the platform could not start says why in the person's words, where the session waits for them", { timeout: 120_000 }, async t => {
  const f = await parked(t), reason = async () => (await f.view())?.continuation?.reason;
  t.mock.method(f.adapter, "start", async () => { throw new ActionError("agent.model_missing", "No model", { kind: "unavailable", text_key: "common.error.unavailable" }); });
  await f.finish(); await until("nothing says why it waits", async () => await reason() !== undefined);
  assert.deepEqual(await runBackgroundWorkIn(f.home, reason), { code: "agent.model_missing", note: runBackgroundWorkIn(f.home, () => tryUiText("common.error.unavailable")!) });
});

for (const held of ["not over yet", "at the most rounds in a row", "stopped by them before", "started once and failed"]) test(`S-continuation-start the person has a session go on from a wait that is ${held}: the round starts then and there, as theirs`, { timeout: 120_000 }, async t => {
  const f = await parked(t, held === "at the most rounds in a row" ? { rounds_alone: 0 } : undefined), start = f.adapter.start.bind(f.adapter);
  const reason = async () => (await f.view())?.continuation?.reason, before = held === "stopped by them before" ? 2 : 1;
  if (before === 2) {
    const stopped = Promise.withResolvers<void>();
    f.meanwhile(async function* () { yield "Let me "; await stopped.promise; yield "see."; });
    const { ref } = await f.say({ task: "Do something else.", role_id: "quiet" });
    await f.adapter.control(ref, { kind: "stop" }); stopped.resolve();
    assert.equal((await f.ended(ref)).phase, "stopped");
    f.meanwhile(undefined);
  }
  let fails = held === "started once and failed";
  t.mock.method(f.adapter, "start", async (...given: Parameters<typeof start>) => { if (fails) throw new ActionError("agent.model_missing", "No model", { kind: "unavailable", text_key: "common.error.unavailable" }); return start(...given); });
  if (held === "not over yet") f.meanwhile(() => "Without it, then.");
  else { await f.finish(); await until("nothing holds it for the person", async () => await reason() !== undefined); }
  if (fails) {
    await assert.rejects(f.now(), { code: "agent.model_missing" }, "and so it is as they press, while it still cannot");
    assert.equal((await f.session()).runs.length, 1);
    fails = false;
  }
  // It works as the round that waited did, but as the role they have chosen since where they chose one.
  const character = held === "at the most rounds in a row" ? REVIEWER : undefined;
  if (character) await f.pick(character);
  await f.now();
  assert.deepEqual([(await f.session()).runs.length, await f.theirs(), (await f.session()).latest_run!.frozen.role_id, (await f.session()).latest_run!.frozen.character?.ref], [before + 1, true, "runner", character]);
  await until("their round did not end", async () => ["completed", "failed"].includes((await f.session()).latest_run!.phase));
  assert.deepEqual([(await f.session()).runs.length, (await f.view())?.wait], [before + 1, undefined], "once, and the wait is taken up");
  if (held === "not over yet") await f.finish();
});

test("S-continuation-start anybody but the person has a session go on from nothing: it waits as it did, and nothing starts until they say so", { timeout: 120_000 }, async t => {
  const f = await parked(t), before = await f.view();
  f.mayPress(); f.meanwhile(() => "Without it, then.");
  await assert.rejects(f.now({ delegated_by: PLUGIN }), { kind: "forbidden" });
  assert.deepEqual([(await f.view())?.wait?.state, (await f.view())?.continuation, (await f.session()).runs.length], [before!.wait!.state, before!.continuation, 1]);
  await f.now();
  assert.deepEqual([(await f.session()).runs.length, await f.theirs()], [2, true]);
  await f.finish();
});

for (const first of ["platform", "person"]) test(`S-continuation-start the person has a session go on as the platform starts it too, the ${first} first: it goes on once, and nothing is refused`, { timeout: 120_000 }, async t => {
  const f = await parked(t), start = f.adapter.start.bind(f.adapter), entered = Promise.withResolvers<void>(), pressed = Promise.withResolvers<void>();
  let asked = 0;
  t.mock.method(f.adapter, "start", async (...given: Parameters<typeof start>) => {
    if (asked++) return start(...given);
    entered.resolve();
    if (first === "platform") await pressed.promise;
    else {
      const { owner: { plugin_id, install_id } } = await f.session();
      f.adapter.collaboration!.ownerRuns({ project_id: f.project.project_id, plugin_id, install_id });
    }
    return start(...given);
  });
  if (first === "platform") { await f.finish(); await entered.promise; await f.now(); pressed.resolve(); }
  else { f.meanwhile(() => "Without it, then."); await f.now(); await f.finish(); }
  await until("it did not go on", async () => { const { runs, latest_run } = await f.session(); return runs.length === 2 && ["completed", "failed"].includes(latest_run!.phase); });
  assert.deepEqual([(await f.session()).runs.length, await f.theirs(), asked], [2, first === "person", 1], "of whoever was first, and the other asked for none");
});

for (const when of ["before the wait ends", "while the platform starts its round"]) test(`S-continuation-start C-09 the person takes back the plugin's leave to start rounds ${when}: nothing starts, and nothing is recorded`, { timeout: 120_000 }, async t => {
  const f = await parked(t), start = f.adapter.start.bind(f.adapter), asks = asksOf(t, f);
  if (when === "before the wait ends") await f.deny();
  else t.mock.method(f.adapter, "start", async (...given: Parameters<typeof start>) => { await f.deny(); return start(...given); });
  // The plugin's own start is asked the same question.
  await f.finish();
  await until("the platform was not asked", () => asks.callCount() > 0);
  assert.deepEqual(await asks.calls[0]!.result, { later: { code: "actions.plugin_permission" } });
  assert.deepEqual([f.rounds.length, (await f.session()).runs.length, (await f.view())?.continuation?.reason], [4, 1, undefined]);
  await assert.rejects(f.say({ task: "Go on.", role_id: "quiet" }), { code: "actions.plugin_permission" });
});

test("S-15 S-continuation-start a round of one call waits for its command while it runs, and cannot leave its step waiting", { timeout: 120_000 }, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-plain-errand-"))), folder = join(home, "notes"), seen: string[] = [];
  await recordingTextModel(t, home, body => {
    const said = JSON.stringify(body.messages), turn = seen.push(said);
    if (turn === 1) return codingToolResponse("start-command", { executable: "ls", argv: [] });
    if (turn > 3) return "Ready.";
    return codingToolResponse("await-commands", { handles: [said.match(/started (\S+) in the background/)![1]], ...(turn === 2 ? { park: true, reason: "Later." } : {}) });
  });
  await mkdir(folder); await writeFile(join(folder, "ready.txt"), "");
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: [plainPlugin({ roles: [{ ...runner, execution: "read-only", role_id: "runner" }] })] } } });
  t.after(() => rm(home, { recursive: true, force: true }));
  const system = ensureSystemAgentService(f.host, home); await system.ready;
  const project = await f.createProject("Plain"), adapter = system.agentHost.adapter("prologue"); await setProjectDefaultFolder(f.web, project.project_id, folder);
  const start = adapter.start.bind(adapter);
  let run!: AgentRunRef;
  t.mock.method(adapter, "start", async (...given: Parameters<typeof start>) => { const handle = await start(...given); run = handle.ref; return handle; });
  await f.host.actionClient(project.reference).invoke({ ...person(project.project_id), permissions: ["agent:run"] }, { ...errand, provider_id: PLUGIN }, { request_id: "errand", role: "runner", title: "Errand", task: "Run it, then tell me." });
  await until("the errand did not end", async () => {
    for (const review of system.agentHost.reviews.list(project.project_id, "pending")) await system.agentHost.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
    return (await adapter.read(run)).phase === "completed";
  });
  assert.match(seen[2]!, /This turn answers one call and ends with it/, "the model is told why");
  assert.match(seen[3]!, /ready/, "waiting inside the call still works");
  assert.equal((await adapter.read(run)).frozen.one_call, true);
  assert.equal((await adapter.collaboration!.read(project.project_id))[0]?.wait, undefined, "nothing is left to go on from");
});

test("S-continuation-start what the platform has no way to go on with is refused, and what one call left goes on for nobody", async () => {
  const waiting = (wait: object, frozen: object = {}) => ({ adapter: () => ({ readSession: async () => ({ title: "Notes", runs: [] }), read: async () => ({ frozen }),
    collaboration: { read: async () => [{ wait, continuation: { request_key: "k" } }] } }) }) as unknown as AgentHost;
  const asked = (host: AgentHost) => goOn(host, { runtime_id: "prologue", session_id: "s", request_key: "k", wait_id: "w" }, owner, { manifest: { roles: [helper] } } as unknown as AgentStartAuthority);
  // A round the person queued in a session that never ran: only its plugin knows it, so the person is told, not kept waiting.
  assert.deepEqual(await asked(waiting({ by: "app" })), { refused: { code: "agent.continuation_unknown" } });
  // The sub-tasks a call left running came back once it was answered.
  assert.deepEqual(await asked(waiting({ by: "agent", run_id: "r" }, { one_call: true })), { later: { code: "agent.continuation_not_own" } });
});

test("S-continuation-start the round a session goes on with is the one that waited, once more: its role, folder, Character and choices, on the model the person left it on", () => {
  const frozen = { role_id: "runner", execution: "operate", model_id: "first", provider_id: "p", host_tools: [], prompts: [], text_materials: [], budget: { max_turns: 9 }, directory: { canonical_path: "/notes", realpath_verified: true },
    character: { ref: { kind: "project", member_id: "m", original: { kind: "personal", character_id: "c" } } }, character_skill_ids: ["s"], action_gateway: true, auto_skills: false, reasoning_effort: "high", mcp_tools: [{ server: "m", tool: "t" }], mcp_sources: [],
    skills: [{ ref: { skill_id: "own" }, named: false }, { ref: { skill_id: "said" }, named: true }] };
  const last = { ref: { session_id: "s", run_id: "r" }, frozen, model_switch: { now: "second", now_provider_id: "q" } } as unknown as AgentRunView;
  const wait = { wait_id: "w", reason: "Wait for the build", mode: "all", until: "success", state: "satisfied", conditions: [{ kind: "command", ref: "c1", label: "", last: { status: "satisfied", at: "", note: "exit 0" } },
    { kind: "external", ref: "e1", label: "", last: { status: "satisfied", at: "", note: "the Host's own words" } }] } as unknown as AgentCollaborationWait;
  const rules = (conversation?: AgentConversationDeclaration) => withDefaults({ roles: [helper], ...(conversation ? { conversation } : {}) }).conversation;
  const { task, material_notice_offsets, ...rest } = nextRound(last, wait, rules());
  assert.deepEqual(rest, { role_id: "runner", continued_from: last.ref, queued: "carry", directory: frozen.directory, model_selection: { provider_id: "q", model_id: "second" }, reasoning_effort: "high", budget: { max_turns: 9 },
    character: { kind: "project", member_id: "m" }, character_skill_ids: ["s"], skills: [{ skill_id: "own" }], auto_skills: false, mcp_tools: frozen.mcp_tools, mcp_sources: [], action_gateway: true });
  assert.match(task, /Wait for the build/); assert.match(task, /exit 0/); assert.ok(!task.includes("the Host's own words"));
  assert.deepEqual(material_notice_offsets, [0], "it is data, and marked as such");
  // Nobody chose a model: none is named, and the person's default holds. A sub-task's return waits for no words of the person's.
  const { provider_id: _none, ...plain } = frozen, back = nextRound({ ref: last.ref, frozen: plain } as unknown as AgentRunView, { ...wait, background_subtasks: [{}] } as unknown as AgentCollaborationWait, rules());
  assert.deepEqual([back.model_selection, back.background_wait_id, back.queued, back.continued_from], [undefined, "w", "leave", undefined]);
  // One that was held to nothing the space has, or to some actions, stays so: left out, the platform's default would open it.
  const held = (action_tools?: object[]) => { const { action_gateway, action_tools: named } = nextRound({ ref: last.ref, frozen: { ...frozen, action_gateway: undefined, action_tools } } as unknown as AgentRunView, wait, rules()); return [action_gateway, named]; };
  const read = { capability_id: "notes.read", provider_id: "notes" }, skill = { capability_id: "skills.body.read", provider_id: "system.skills" };
  assert.deepEqual([held(), held([skill]), held([read, skill])], [[false, undefined], [false, undefined], [undefined, [read]]]);
  // What only the declaration asked for is not carried as if somebody had: it is decided again, for the model the person switched to.
  const declared = nextRound({ ...last, frozen: { ...frozen, budget: { max_turns: 9, max_output_tokens: 700 } } } as unknown as AgentRunView, wait, rules({ effort: "high", max_output_tokens: 700 }));
  assert.deepEqual([declared.reasoning_effort, declared.budget], [undefined, { max_turns: 9 }]);
});

test("a role the person picked goes with a round that goes on where one of its role can be carried by it; else that goes on as it was", () => {
  const mine = { kind: "personal" as const, character_id: "mine" }, chosen = { character: mine, character_skill_ids: ["s"] }, owner = { project_id: "p", plugin_id: "x", install_id: "x", actor_id: "me" };
  const roles = [{ ...helper, host_tools: ["read-file" as const] }, { ...helper, role_id: "keeper" }];
  const as = (role_id: string, picked: Parameters<typeof asChosen>[0], role: { kind?: "plugin"; host_tools?: string[]; refused?: string } = {}) => asChosen(picked, role_id, { manifest: { roles, conversation: { own_role_only: ["keeper"] } }, authorizedDirectories: [],
    resolveCharacter: () => { if (role.refused) throw Object.assign(new Error("no"), { code: role.refused }); return { ref: { kind: role.kind ?? "personal" }, host_tools: role.host_tools ?? null } as never; } }, owner);
  assert.deepEqual([as("helper", chosen), as("helper", chosen, { host_tools: ["read-file"] }), as("helper", chosen, { kind: "plugin", host_tools: ["write"] })], [chosen, chosen, chosen]);
  assert.deepEqual([as("helper", { character: null }), as("helper", {})], [{ character: null, character_skill_ids: undefined }, {}], "none of theirs, or nothing picked");
  assert.deepEqual([as("keeper", chosen), as("helper", chosen, { host_tools: ["read-file", "write"] }), as("helper", chosen, { refused: "characters.disabled" })], [{}, {}, {}], "kept by the plugin, asking for more than the role has, or turned off");
  assert.throws(() => as("helper", chosen, { refused: "characters.storage_busy" }), { code: "characters.storage_busy" }, "what could not be read is not taken for a role that is off");
});

type Full = NonNullable<AgentConversationDeclaration["full"]>; type Done = NonNullable<AgentConversationDeclaration["done"]>;
type Field = Exclude<keyof AgentConversationDeclaration, "full" | "done"> | `full.${keyof Full}` | `done.${keyof Done}`;
type Plugin = Awaited<ReturnType<typeof plugin>>;
const done = () => cogniaModelResponse("Done."), long = (turn: number) => cogniaModelResponse(`Answer ${turn}. ${"A long answer. ".repeat(900)}`);
const write = (path: string) => cogniaScriptedResponse({ name: "write", input: { path, text: "The figures, checked." } });
/** The person sets a goal, held to what the plugin declares, and asks for a round in the folder. */
const goal = async (f: Plugin) => {
  await f.adapter.conversation!.setGoal(f.session, { description: "Put the notes in order" }, withDefaults(f.authority.manifest).conversation.done);
  const place = f.authority.manifest.roles[0]!.host_tools ? { directory: { canonical_path: f.root, realpath_verified: true } } : {};
  return { round: () => f.round("Go on.", { role_id: "helper", ...place }), state: async () => (await f.adapter.conversation!.read(f.session)).goal?.state };
};
const asked = (invoke: (reference: unknown, input: never) => Promise<unknown>) => ({ actions: async () => ({ discover: async () => [], discoverOne: async () => undefined, invoke }) }) as unknown as Partial<AgentStartAuthority>;

/** One row for each field a plugin may write, and what is different once it writes it. A field the contract gains has no row, and this no longer compiles. */
const FIELDS: Record<Field, { says: AgentConversationDeclaration; role?: object; model?: Record<string, unknown>; answer?: (turn: number, body: Wire) => Response; sees(f: Plugin, t: TestContext): Promise<void> }> = {
  role_id: { says: { role_id: "keeper" }, async sees(f) { assert.equal((await f.round("Say hello.")).frozen.role_id, "keeper"); } },
  own_role_only: { says: { own_role_only: ["helper"] }, async sees(f) {
    await assert.rejects(f.round("Say hello.", { character: { kind: "personal", character_id: "c" } }), { text_key: "workbench.agent-host.error.character-unsupported" });
  } },
  "full.prompt_id": { says: { full: { prompt_id: "keep" } }, answer: long, async sees(f) {
    await f.round("Say hello."); await f.round("Say more.");
    assert.deepEqual(await f.host.compactConversation(f.session, owner.plugin_id, f.authority), { status: "compacted" });
    assert.match(JSON.stringify(f.summaries.at(-1)), /Keep every figure as it stands\./);
  } },
  "full.window_ratio": { says: { full: { window_ratio: 0.5 } }, async sees(f) { assert.equal((await f.round("Say hello.")).frozen.compaction?.above_tokens, 60_000); } },
  "full.keep_ratio": { says: { full: { keep_ratio: 0.5 } }, answer: long, async sees(f, t) {
    /** Which of three long answers the round after a compaction still reads word for word. */
    const kept = async (at: Plugin) => {
      for (const word of ["one", "two", "three"]) await at.round(`Say ${word}.`);
      assert.deepEqual(await at.host.compactConversation(at.session, owner.plugin_id, at.authority), { status: "compacted" });
      await at.round("Go on.");
      return JSON.stringify(at.requests.at(-1)).match(/Answer \d/g);
    };
    assert.deepEqual([await kept(f), await kept(await plugin(t, { roles: [helper] }, long))], [["Answer 3"], null], "half of what was said holds one of the three, the default share none");
  } },
  "done.done_action": { says: { done: { done_action: "notes.check" } }, async sees(f) {
    const answers = ["continue", "met"], calls: unknown[] = [];
    Object.assign(f.authority, asked(async reference => { calls.push(reference); return { status: answers.shift() }; }));
    const { round, state } = await goal(f);
    await round();
    assert.deepEqual([calls, f.requests.length, await state()], [Array(2).fill({ capability_id: "notes.check", provider_id: owner.plugin_id }), 2, "met"]);
  } },
  "done.wants": { says: { done: { done_action: "notes.check", wants: "the keeper's own signature under the notes" } }, async sees(f) {
    const answers = ["continue", "met"];
    Object.assign(f.authority, asked(async () => ({ status: answers.shift() })));
    const { round, state } = await goal(f);
    await round();
    assert.match(JSON.stringify(f.requests[1]), /the keeper's own signature under the notes/, "told to go on, the round is told for what");
    assert.equal(await state(), "met");
  } },
  "done.changed_files": { says: { done: { changed_files: { paths: ["a.md", "b.md"] }, stuck_after: 1 } }, role: { execution: "text-edit", host_tools: ["read-file", "write"] },
    answer: turn => turn === 1 ? write("a.md") : turn === 4 ? write("b.md") : done(), async sees(f) {
      const { round, state } = await goal(f);
      assert.deepEqual([(await round()).stop_category, await state()], ["no-progress", "stalled"], "saying it is done does not write the second file");
      assert.match(JSON.stringify(f.requests[0]), /Put the notes in order/, "a round without the board is told the goal too");
      assert.match(JSON.stringify(f.requests[2]), /each of these files really written since the goal was set: a\.md, b\.md/, "the round is told what is missing");
      // The first file was written by the round before: it counts, for it was written since the goal was set.
      assert.deepEqual([(await round()).phase, await state()], ["completed", "met"]);
    } },
  "done.checks_passed": { says: { done: { checks_passed: [{ command: "node", args: ["-e"] }] } }, role: { execution: "operate", host_tools: ["read-file", "write", "run-command"] },
    answer: turn => [1, 3, 6].includes(turn) ? cogniaScriptedResponse({ name: "run-command", input: { executable: "node", argv: ["-e", `process.exit(${turn === 1 ? 1 : 0})`] } }) : turn === 4 ? write("a.md") : done(), async sees(f) {
      const { round, state } = await goal(f);
      assert.equal((await round()).phase, "completed");
      assert.deepEqual([f.requests.length, await state()], [7, "met"], "neither the one that failed counted, nor the one that passed before a file was written");
    } },
  "done.stuck_after": { says: { done: { changed_files: {}, stuck_after: 2 } }, role: { execution: "text-edit", host_tools: ["read-file", "write"] }, async sees(f) {
    const { round, state } = await goal(f);
    // A role that holds no tool to write with is not pressed for a file: it answers, and the goal waits.
    assert.deepEqual([(await f.round("What is one and one?", { role_id: "keeper" })).phase, f.requests.length, await state()], ["completed", 1, "open"]);
    assert.equal((await round()).stop_category, "no-progress");
    assert.deepEqual([f.requests.length, await state()], [3, "stalled"]);
  } },
  materials_action: { says: { materials_action: "notes.materials" }, async sees(f, t) {
    const calls: unknown[] = [], given = asked(async (reference, input) => { calls.push([reference, input]); return { materials: [{ id: "today", title: "Today's figures", text: "12 tables, 3 empty." }] }; });
    Object.assign(f.authority, given);
    assert.equal((await f.round("Say hello.")).phase, "completed");
    assert.deepEqual(calls, [[{ capability_id: "notes.materials", provider_id: owner.plugin_id }, { session: f.session, role_id: "helper", task: "Say hello." }]]);
    assert.match(JSON.stringify(f.requests[0]), /12 tables, 3 empty\./);
    Object.assign(f.authority, asked(async () => { throw new Error("The notes cannot be read"); }));
    assert.equal((await f.round("Say hello again.")).phase, "completed", "the round goes on without them");
    // The first round's figures stand: a failed read is no ending.
    assert.deepEqual([roundMaterialText(JSON.stringify(f.requests[1]), "plugin-today"), roundMaterialText(JSON.stringify(f.requests[1]), "plugin-:unread")], ["12 tables, 3 empty.", JSON.stringify({ unavailable: true, told_before: "stands" })], "and is told so");
    Object.assign(f.authority, given);
    assert.equal((await f.round("Say hello as before.")).phase, "completed");
    // One that never answers and heeds no signal holds nothing either.
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, "timeout", (ms: number) => timeout(ms === 30_000 ? 50 : ms));
    Object.assign(f.authority, asked(() => new Promise(() => undefined)));
    assert.equal((await f.round("Say hello once more.")).phase, "completed");
    assert.match(JSON.stringify(f.requests[3]!.messages.slice(-4)), /plugin-:unread/);
  } },
  effort: { says: { effort: "low" }, model: { reasoning_effort: true }, async sees(f, t) {
    assert.equal((await f.round("Say hello.")).frozen.reasoning_effort, "low");
    assert.equal((await f.round("Think it over.", { reasoning_effort: "high" })).frozen.reasoning_effort, "high", "what is chosen now comes first");
    const plain = await plugin(t, f.authority.manifest, done), view = await plain.round("Say hello.");
    assert.deepEqual([view.phase, view.frozen.reasoning_effort], ["completed", undefined], "dropped, not refused, on a model that takes none");
  } },
  max_output_tokens: { says: { max_output_tokens: 700 }, model: { max_output_tokens: undefined }, async sees(f, t) {
    await f.round("Say hello.");
    assert.equal(f.requests[0]!.max_tokens, 700);
    const limited = await plugin(t, f.authority.manifest, done);
    await limited.round("Say hello.");
    await limited.round("Say more.", { budget: { max_output_tokens: 300 } });
    assert.deepEqual(limited.requests.map(request => request.max_tokens), [1_000, 1_000], "the limit the person gave the model comes first, before what the plugin sends too");
  } },
  max_total_tokens: { says: { max_total_tokens: 100 }, role: { host_tools: ["read-file"] }, answer: () => cogniaScriptedResponse({ name: "list", input: { path: "." } }), async sees(f) {
    const view = await f.round("Look around.", { directory: { canonical_path: f.root, realpath_verified: true } });
    assert.equal(view.frozen.budget?.max_total_tokens, 100);
    assert.ok(f.requests.length <= 5, `it stopped, after ${f.requests.length} requests`);
  } },
  rounds_alone: { says: { rounds_alone: 0 }, async sees(_f, t) {
    const home = await parked(t, { rounds_alone: 0 }), asks = asksOf(t, home);
    await home.finish();
    await until("it did not stop for the person", async () => (await home.view())?.continuation?.reason?.code === "agent.auto_round_cap");
    assert.deepEqual([home.rounds.length, (await home.session()).runs.length], [4, 1]);
    // What the person queued themselves is not a round alone.
    assert.ok("run" in await home.plugins().continueRound({ ...asks.calls[0]!.arguments[0], queued: true }));
  } },
  // What the look does is `second-look`: here, that the one line is enough for it to be made, and that nobody looks without it.
  second_look: { says: { second_look: {} }, async sees(_f, t) {
    const looks = async (declares?: null) => { const talk = await lookedOver(t, { ...(declares === null ? { declares } : {}), does: [{ tool: "write", input: { path: "note.txt", text: "one\n" } }], looks: [handIn([])] }); await talk.ended(await talk.ask("Write a note.")); return talk.looking.length > 0; };
    assert.deepEqual([await looks(), await looks(null)], [true, false]);
  } },
  // How it is worked on is `security-invariants-takes-work`: here, what of it the platform publishes in the plugin's name.
  takes_work: { says: { takes_work: { role_ids: ["keeper"] } }, async sees(f) {
    const published = (agent: AgentManifest) => pluginWorkAnswers({ homeDirectory: f.root, manifest: { plugin_uuid: owner.plugin_id, agent } as PluginManifest, caller: {} as HostPluginCaller, actions: () => undefined, agents: () => undefined })?.definitions.map(one => [workExecutorRoleOf(one.action), one.action.subject_kinds]);
    assert.deepEqual(published(f.authority.manifest), WORK_EXECUTOR_ROLES.map(role => [role, [takenWorkKind(owner.plugin_id)]]));
    assert.equal(published({ ...f.authority.manifest, conversation: {} }), undefined);
  } },
};

test("each field of agent.conversation changes the one thing it says it does", async t => {
  for (const [field, { says, role, model, answer, sees }] of Object.entries(FIELDS)) await t.test(field, { timeout: 120_000 }, async row => {
    await sees(await plugin(row, { roles: [{ ...helper, ...role }, { ...helper, role_id: "keeper" }], conversation: says }, answer ?? done, model), row);
  });
});
