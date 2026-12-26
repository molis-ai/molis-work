import "./fixtures/own-home.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentPrompt, bodiesOf, declarationsOf, declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { installHostUiText, LocalProjectDatabase, MolisWorkLocalHost, composeAgentHost, homePrompts, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { agentHostCapabilities as agent, type AgentBackgroundTask, type AgentRunRef, type AgentRunView, type AgentRuntimeAdapter, type AgentSessionMessage, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentCollaborationActions as collaboration } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { CALLERS_WRITE, callerPlugin, startPlugin, withReaderRole } from "./fixtures/plugin-callers.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";

import { simulatedPrincipal, hostOwnCall } from "./fixtures/principals.js";
/*
 * R8 (PG-035, BL-364): the agent Host's letters between sessions and background commands are its actions. A plugin that consumes
 * one reaches it through its action client, in the project the Host started it in; nothing but plugins sees or calls them; and an
 * input their schemas refuse never reaches the Runtime.
 */

const RUNTIME = "fixture-letters", PROJECT = "project-a";
const SEVEN = [agent.readMessages, agent.prioritizeSession, agent.sendPeopleMessage, agent.actOnPeopleMessage, agent.cancelMessage, agent.readBackground, agent.stopBackground];
const letter = (message_id: string, from_session = "s1", to_session = "s2"): AgentSessionMessage => ({ message_id, from_session, to_session, from_title: "一", to_title: "二", kind: "request", body: "补测试",
  state: "delivered", sent_at_ms: 1, audience: "people" });
const bgTask = (task_id: string, session_id = "s1"): AgentBackgroundTask => ({ task_id, session_id, summary: "command", state: "running", started_at_ms: 1 });

/** A Runtime that carries letters and background commands, and records what reached it (the Runtime's method, then its arguments). */
function lettersRuntime(seen: Array<[string, unknown[]]>, ownerOf: (session_id: string) => Record<string, string> | undefined): AgentRuntimeAdapter {
  const unused = async (): Promise<never> => { throw new Error("Not used by this fixture"); };
  const answer = <T>(name: string, value: (args: unknown[]) => T) => async (...args: unknown[]) => { seen.push([name, args]); return value(args); };
  const letters: AgentSessionMessage[] = [letter("m1")];
  const tasks: AgentBackgroundTask[] = [bgTask("t1")];
  return {
    descriptor: { runtime_id: RUNTIME, display_name: "Letters fixture", provider_version: "1", capabilities: emptyCapabilityMatrix() },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    createSession: unused, start: unused, read: unused, control: unused, readCommandOutput: unused,
    observe() { throw new Error("Not used by this fixture"); },
    readSession: async (session: { session_id: string }) => ({ session_id: session.session_id, owner: ownerOf(session.session_id) }) as never,
    messages: {
      read: answer("read", () => [...letters]),
      cancel: answer("cancel", () => undefined),
      prioritize: answer("prioritize", () => ({ notified: ["s2"], paths: ["src/x.ts"] })),
      sendForPeople: answer("send", () => { const sent = letter("m2"); letters.push(sent); return sent; }),
      act: answer("act", args => letter(String(args[1]))),
    },
    background: { read: answer("background", () => [...tasks]), stop: answer("stop", () => true) },
  } as AgentRuntimeAdapter;
}

async function lettersSetup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "agent-host-actions-"));
  const localHost = new MolisWorkLocalHost();
  const reference = molisWorkHostProjectReference({ databasePath: join(directory, "project.db"), projectId: PROJECT });
  const composition = composeAgentHost({ prompts: declaredPrompts, localHost, workspaceFor: () => null });
  const seen: Array<[string, unknown[]]> = [];
  const owner: { current?: Record<string, string>; of: Record<string, Record<string, string>> } = { of: {} };
  const runtime = lettersRuntime(seen, session_id => owner.of[session_id] ?? owner.current);
  composition.agentHost.register(runtime);
  const store = new LocalProjectDatabase(join(directory, "plugins.sqlite"));
  const consumer = callerPlugin("letters", {});
  const bystander = callerPlugin("bystander");
  await startPlugin(localHost, reference, store, consumer);
  await startPlugin(localHost, reference, store, bystander);
  owner.current = { project_id: PROJECT, plugin_id: consumer.id, install_id: consumer.context(PROJECT).install_id, actor_id: LOCAL_PERSON_ACTOR_ID };
  t.after(async () => { composition.dispose(); store.close(); await localHost.closeProject(reference); await localHost.close(); await rm(directory, { recursive: true, force: true }); });
  return { localHost, reference, seen, owner, consumer, bystander, runtime };
}

const person = (audience: ActionCallContext["audience"]): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, audience, principal: simulatedPrincipal(audience, LOCAL_PERSON_ACTOR_ID), permissions: [] });

test("RAC-188 the seven are plugin-only actions needing no permission, and a consuming plugin reaches each in its own project", async t => {
  for (const definition of SEVEN as ActionDefinition[]) {
    assert.deepEqual([definition.action.scope, definition.action.audiences, definition.action.permissions], ["project", ["plugin"], []], definition.capability_id);
    assert.equal(definition.action.kind, definition.operation === "query" ? "query" : "operation", definition.capability_id);
  }
  const { seen, consumer } = await lettersSetup(t);
  const actions = consumer.actions(PROJECT);
  assert.deepEqual(await actions.invoke(agent.readMessages, [RUNTIME, "s1"]), [letter("m1")]);
  assert.deepEqual(await actions.invoke(agent.prioritizeSession, [RUNTIME, "s1"]), { notified: ["s2"], paths: ["src/x.ts"] });
  const sent = { from_session: "s1", to_session: "s2", kind: "request" as const, body: "补测试", attachments: [{ kind: "artifact" as const, id: "a1", version: 1 }], ttl_ms: 60_000, hops: 1 };
  assert.equal((await actions.invoke(agent.sendPeopleMessage, [RUNTIME, sent])).message_id, "m2");
  assert.equal((await actions.invoke(agent.actOnPeopleMessage, [RUNTIME, "m2", "deliver", {}])).message_id, "m2");
  await actions.invoke(agent.cancelMessage, [RUNTIME, "m2"]);
  assert.deepEqual(await actions.invoke(agent.readBackground, [RUNTIME]), [bgTask("t1")]);
  assert.equal(await actions.invoke(agent.stopBackground, [RUNTIME, "t1"]), true);
  assert.deepEqual(seen.map(([name]) => name), ["read", "prioritize", "send", "read", "act", "read", "cancel", "background", "background", "stop"]);
  // The project is the one the Host started the plugin in; the input names none.
  assert.ok(seen.every(([, args]) => args[0] === PROJECT), "every call ran in the plugin's own project");
  assert.deepEqual(seen.find(([name]) => name === "send")![1][1], sent, "the letter reached the Runtime as sent");
});

test("RAC-189 113 P 0b PW-6 another plugin reaches none of the first plugin's sessions, and the person, the Agent, workflows and MCP clients neither see nor call them", async t => {
  const { localHost, reference, seen, bystander } = await lettersSetup(t);
  // Flip (113 P 0b PW-6): no Manifest list gates another same-space plugin; it reaches the action and the Agent Host's own-session check answers.
  await assert.rejects(bystander.actions(PROJECT).invoke(agent.readMessages, [RUNTIME, "s1"]), { code: "agent.session_unknown" });
  await assert.rejects(bystander.actions(PROJECT).invoke(agent.stopBackground, [RUNTIME, "t1"]), { code: "agent.session_unknown" });
  const client = localHost.actionClient(reference);
  for (const audience of ["user", "agent", "workflow", "mcp"] as const) {
    const listed = await client.discover(person(audience));
    for (const definition of SEVEN) assert.ok(!listed.some(row => row.capability_id === definition.capability_id), `${audience} does not see ${definition.capability_id}`);
    await assert.rejects(client.invoke(person(audience), agent.cancelMessage, [RUNTIME, "m1"]), { code: "actions.forbidden" }, audience);
  }
  assert.deepEqual(seen.map(([name]) => name), ["background"], "no refused call reached the Runtime beyond the stop's ownership lookup: nothing was read or stopped");
});

test("SLIM-20-L1 RAC-190 malformed calls stop before the Runtime and long letters reach it intact", async t => {
  const { seen, consumer } = await lettersSetup(t);
  const actions = consumer.actions(PROJECT);
  const sent = { from_session: "s1", to_session: "s2", kind: "request" as const, body: "补测试" };
  const refused: Array<[string, () => Promise<unknown>]> = [
    ["an empty Runtime id", () => actions.invoke(agent.readMessages, ["", "s1"])],
    ["a session missing", () => actions.invoke(agent.prioritizeSession, [RUNTIME] as never)],
    ["one more argument than declared", () => actions.invoke(agent.cancelMessage, [RUNTIME, "m1", "more"] as never)],
    ["an empty letter", () => actions.invoke(agent.sendPeopleMessage, [RUNTIME, { ...sent, body: "" }])],
    ["a kind only a Runtime sends", () => actions.invoke(agent.sendPeopleMessage, [RUNTIME, { ...sent, kind: "notice" } as never])],
    ["a step the letter has not got", () => actions.invoke(agent.actOnPeopleMessage, [RUNTIME, "m1", "approve" as never, {}])],
  ];
  for (const [label, call] of refused) await assert.rejects(call(), { code: "actions.input_invalid" }, label);
  assert.equal(seen.length, 0, "no refused input reached the Runtime");
  const note = "字".repeat(100_001), attachments = Array.from({ length: 51 }, (_, i) => ({ kind: "artifact" as const, id: `a${i}` }));
  await actions.invoke(agent.actOnPeopleMessage, [RUNTIME, "m1", "record", { note }]);
  await actions.invoke(agent.sendPeopleMessage, [RUNTIME, { ...sent, attachments }]);
  assert.deepEqual(seen.map(([name]) => name), ["read", "act", "send"]);
  assert.deepEqual(seen.find(([name]) => name === "act")?.[1][3], { note });
  const delivered = seen.find(([name]) => name === "send")?.[1][1] as { attachments: unknown[] };
  assert.deepEqual(delivered.attachments, attachments);
  await assert.rejects(actions.invoke(agent.readBackground, ["r".repeat(201)]), { code: "agent.runtime_unknown" });
  // A sender named in the letter, or a field the step does not take, is dropped before the Runtime: it gets the declared input only.
  const accepted = seen.length;
  await actions.invoke(agent.sendPeopleMessage, [RUNTIME, { ...sent, actor_id: "someone-else" } as never]);
  await actions.invoke(agent.actOnPeopleMessage, [RUNTIME, "m1", "record", { by: "someone-else" } as never]);
  assert.ok(seen.length > accepted, "the calls reached the Runtime");
  assert.doesNotMatch(JSON.stringify(seen), /someone-else/u, "without the undeclared fields");
});


test("RAC-190 Runtime message and background reads with malformed output are handed over while noting output_mismatch (decision 70)", async t => {
  const { consumer, runtime } = await lettersSetup(t), actions = consumer.actions(PROJECT);
  const readMessagesSchema = compileActionSchema(agent.readMessages.action.output_schema!);
  const readBackgroundSchema = compileActionSchema(agent.readBackground.action.output_schema!);
  const malformed = [
    { ...letter("m1"), from_title: undefined },
    { ...letter("m1"), attachments: [{ kind: "artifact" }] },
    { ...letter("m1"), await_reply: false },
  ];
  for (const value of malformed) {
    assert.equal(readMessagesSchema([value]), false, "output_schema still flags malformed message");
    runtime.messages!.read = async () => [value as never];
    assert.deepEqual(await actions.invoke(agent.readMessages, [RUNTIME, "s1"]), [value]);
  }
  runtime.messages!.sendForPeople = async () => ({ ...letter("m2"), kind: "other" } as never);
  // A sent letter whose answer is outside the declared shape is still sent, and its answer handed over (decision 70, D-34).
  assert.equal((await actions.invoke(agent.sendPeopleMessage, [RUNTIME, { from_session: "s1", to_session: "s2", kind: "request", body: "Hi" }]) as { kind: string }).kind, "other");
  runtime.messages!.read = async () => [letter("m2")];
  runtime.messages!.act = async () => ({ ...letter("m2"), history: [{ event: "done", state: "completed" }] } as never);
  assert.deepEqual((await actions.invoke(agent.actOnPeopleMessage, [RUNTIME, "m2", "record", {}]) as { history: unknown }).history, [{ event: "done", state: "completed" }]);
  const badBackground = [{ task_id: "t1", session_id: "s1", summary: "command", state: "done", started_at_ms: 1 } as never];
  assert.equal(readBackgroundSchema(badBackground), false, "output_schema still flags malformed background task");
  runtime.background!.read = async () => badBackground;
  assert.deepEqual(await actions.invoke(agent.readBackground, [RUNTIME]), badBackground);
});

test("RAC-190 stored outputs include optional history and task fields without input size limits", async t => {
  const { consumer, runtime } = await lettersSetup(t), actions = consumer.actions(PROJECT);
  const stored: AgentSessionMessage = { ...letter("stored"), body: "x".repeat(1_000_001), in_reply_to: "m0", await_reply: true, hops: 2,
    attachments: [{ kind: "artifact", id: "a1", version: 3, title: "Saved" }],
    history: [{ event: "recorded", state: "delivered", at_ms: 2, by: "person", note: "saved note", attachments: [{ kind: "artifact", id: "a1" }], late: true }] };
  runtime.messages!.read = async () => [stored];
  assert.deepEqual(await actions.invoke(agent.readMessages, [RUNTIME]), [stored]);
  const task = { task_id: "t1", session_id: "s1", run_id: "r1", summary: "command", state: "succeeded" as const, exit_code: 0, started_at_ms: 1, ended_at_ms: 2 };
  runtime.background!.read = async () => [task];
  assert.deepEqual(await actions.invoke(agent.readBackground, [RUNTIME]), [task]);
  assert.equal(await actions.invoke(agent.cancelMessage, [RUNTIME, "stored"]), undefined, "cancel retains its void result");
});

/*
 * R8 batch 2: the project's work and the sessions' standing are plugin-only actions too. Each reaches the Runtime in the plugin's
 * own project; a queued round names a session the plugin owns, and one it does not own is refused before the Runtime queues it.
 */
const FOUR = [agent.readSessionStatuses, agent.readProjectBoard, agent.queueProjectRound, agent.releaseProjectRound];
const conversation = (session_id: string, wait_id?: string) => ({ session_id, title: "二", doing: "改 src/x.ts", state: wait_id ? "waiting-conversation" as const : "running" as const,
  directory: "/w", paths: ["src/x.ts"], updated_at_ms: 1, ...(wait_id ? { waits_for: ["s9"], wait_id } : {}) });

async function projectWorkSetup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "agent-host-project-work-"));
  const localHost = new MolisWorkLocalHost();
  const reference = molisWorkHostProjectReference({ databasePath: join(directory, "project.db"), projectId: PROJECT });
  const composition = composeAgentHost({ prompts: declaredPrompts, localHost, workspaceFor: () => null });
  // Every session is `owner.current`'s, but for those `owner.of` names another owner for.
  const seen: Array<[string, unknown[]]> = [], owner: { current?: Record<string, string>; of: Record<string, Record<string, string>> } = { of: {} };
  const ownerOf = (session_id: string) => owner.of[session_id] ?? owner.current;
  const unused = async (): Promise<never> => { throw new Error("Not used by this fixture"); };
  const answer = <T>(name: string, value: (args: unknown[]) => T) => async (...args: unknown[]) => { seen.push([name, args]); return value(args); };
  composition.agentHost.register({
    descriptor: { runtime_id: RUNTIME, display_name: "Project work fixture", provider_version: "1", capabilities: emptyCapabilityMatrix() },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    createSession: unused, start: unused, read: unused, control: unused, readCommandOutput: unused,
    observe() { throw new Error("Not used by this fixture"); },
    readSession: async (session: { session_id: string }) => ({ session_id: session.session_id, owner: ownerOf(session.session_id) }) as never,
    readSessionStatus: answer("status", args => { const { session_id } = args[0] as { session_id: string };
      return { owner: ownerOf(session_id), status: { session_id, latest_phase: "completed", recovery: false, checkpoint_busy: false } }; }),
    // s2 waits as wait-2, s3 as wait-3; both overlap a probe.
    projectBoard: { read: answer("read", () => ({ items: [conversation("s2", "wait-2"), conversation("s3", "wait-3")],
      overlaps: [{ conversation: conversation("s2", "wait-2"), paths: ["src/x.ts"] }, { conversation: conversation("s3", "wait-3"), paths: ["src/x.ts"] }] })),
      queue: answer("queue", () => ({ ...conversation("s1", "wait-1"), waits_for: ["s2"] })), release: answer("release", () => undefined) },
  } as unknown as AgentRuntimeAdapter);
  const store = new LocalProjectDatabase(join(directory, "plugins.sqlite"));
  const consumer = callerPlugin("project-work", {});
  const bystander = callerPlugin("project-work-bystander");
  await startPlugin(localHost, reference, store, consumer, { actorId: "web-user" });
  await startPlugin(localHost, reference, store, bystander, { actorId: "web-user" });
  t.after(async () => { composition.dispose(); store.close(); await localHost.closeProject(reference); await localHost.close(); await rm(directory, { recursive: true, force: true }); });
  return { localHost, reference, seen, owner, consumer, bystander };
}

test("RAC-197 113 P 0b PW-6 the project's work and the sessions' standing are plugin-only actions, on the plugin's own sessions only", async t => {
  for (const definition of FOUR as ActionDefinition[]) assert.deepEqual([definition.action.scope, definition.action.audiences, definition.action.permissions], ["project", ["plugin"], []], definition.capability_id);
  const { localHost, reference, seen, owner, consumer, bystander } = await projectWorkSetup(t), actions = consumer.actions(PROJECT);
  const mine = { project_id: PROJECT, plugin_id: consumer.id, install_id: consumer.context(PROJECT).install_id, actor_id: "web-user" };
  owner.current = mine;
  owner.of.s3 = { ...mine, plugin_id: bystander.id, install_id: bystander.context(PROJECT).install_id };
  const last = (name: string) => seen.filter(([entry]) => entry === name).at(-1)?.[1], count = (name: string) => seen.filter(([entry]) => entry === name).length;
  // Giving up its own conversation's wait: the Runtime is told the project and who gave it up, both from the call.
  await actions.invoke(agent.releaseProjectRound, [RUNTIME, "wait-2", "用户取消了等待"]);
  assert.deepEqual(last("release"), [PROJECT, "wait-2", "web-user", "用户取消了等待"]);
  // The project's board, as far as it is the caller's: another plugin's conversation is left out, and so is its overlap.
  const found = await actions.invoke(agent.readProjectBoard, [RUNTIME, { session_id: "s1", directory: "/w", text: "改 src/x.ts" }]);
  assert.deepEqual([found.items.map(item => item.session_id), found.overlaps.map(overlap => overlap.conversation.session_id)], [["s2"], ["s2"]]);
  assert.equal(last("read")![0], PROJECT);

  // Another plugin's conversation's wait in the same project, or a wait that is not there: not found, and the Runtime is not asked to give it up.
  // Nor does a probe on another plugin's session read anything.
  const released = count("release"), reads = count("read");
  await assert.rejects(actions.invoke(agent.releaseProjectRound, [RUNTIME, "wait-3", "清理"]), { code: "agent.session_unknown" });
  await assert.rejects(actions.invoke(agent.releaseProjectRound, [RUNTIME, "wait-none", "清理"]), { code: "agent.session_unknown" });
  await assert.rejects(actions.invoke(agent.readProjectBoard, [RUNTIME, { session_id: "s3", directory: "/w", text: "改 src/x.ts" }]), { code: "agent.session_unknown" });
  assert.equal(count("read"), reads + 2, "only the two releases looked the waits up");
  assert.equal(count("release"), released);

  // Sessions that are not the caller's: another project's, and in this project another plugin's, installation's or person's. Their
  // standing comes back as an error of its own, a round is not queued on them, and their work is neither read nor given up.
  const round = { session: { runtime_id: RUNTIME, session_id: "s1" }, directory: "/w", task: "等它做完再改", after: "s2" };
  installHostUiText();
  const notMine = "common.error.invalid";
  for (const [other, text_key] of [[{ ...mine, project_id: "project-b" }, "workbench.agent-host.error.session-missing"], [{ ...mine, plugin_id: bystander.id }, notMine],
    [{ ...mine, install_id: "another-install" }, notMine], [{ ...mine, actor_id: "someone-else" }, notMine]] as const) {
    owner.current = other;
    await runWithLocale("ja", async () => {
      assert.deepEqual(await actions.invoke(agent.readSessionStatuses, [RUNTIME, ["s1"]]),
        [{ session_id: "s1", code: "agent.session_unknown", text_key, error: uiText.text(text_key) }], JSON.stringify(other));
    });
    await assert.rejects(actions.invoke(agent.queueProjectRound, [RUNTIME, round]), { code: "agent.session_unknown" }, JSON.stringify(other));
    assert.deepEqual(await actions.invoke(agent.readProjectBoard, [RUNTIME]), { items: [], overlaps: [] }, JSON.stringify(other));
    await assert.rejects(actions.invoke(agent.releaseProjectRound, [RUNTIME, "wait-2", "清理"]), { code: "agent.session_unknown" }, JSON.stringify(other));
  }
  assert.equal(count("queue"), 0, "the Runtime was not asked to queue a round on a session that is not the caller's");
  assert.equal(count("release"), released, "nor to give up a wait that is not the caller's");

  owner.current = mine;
  assert.deepEqual(await actions.invoke(agent.readSessionStatuses, [RUNTIME, ["s1"]]), [{ session_id: "s1", latest_phase: "completed", recovery: false, checkpoint_busy: false }]);
  const queued = await actions.invoke(agent.queueProjectRound, [RUNTIME, round]);
  assert.deepEqual([queued.session_id, queued.waits_for, queued.wait_id], ["s1", ["s2"], "wait-1"]);
  assert.deepEqual(last("queue"), [PROJECT, round, "web-user", undefined], "queued for the plugin's own actor, as the person asked, in nobody's words where the call brought none");

  // Nothing but a consuming plugin calls them, and the schemas refuse what the handlers never see.
  const before = seen.length;
  await assert.rejects(actions.invoke(agent.queueProjectRound, ["another-runtime", round]), { code: "agent.session_unknown" }, "the session is on the runtime the round is queued on");
  for (const audience of ["user", "agent", "workflow", "mcp"] as const)
    await assert.rejects(localHost.actionClient(reference).invoke(person(audience), agent.releaseProjectRound, [RUNTIME, "wait-2", "x"]), { code: "actions.forbidden" }, audience);
  await assert.rejects(actions.invoke(agent.readSessionStatuses, [RUNTIME, [""]]), { code: "actions.input_invalid" });
  await assert.rejects(actions.invoke(agent.releaseProjectRound, [RUNTIME, "wait-2"] as never), { code: "actions.input_invalid" });
  assert.equal(seen.length, before, "no refused call reached the Runtime");
  // Flip (113 P 0b PW-6): no Manifest list gates another same-space plugin; it reaches the action and the Agent Host's own-session check answers.
  const theirs = await bystander.actions(PROJECT).invoke(agent.readProjectBoard, [RUNTIME]);
  assert.deepEqual([theirs.items.map(item => item.session_id), theirs.overlaps.map(overlap => overlap.conversation.session_id)], [["s3"], ["s3"]], "another plugin sees its own conversation, none of the first plugin's");
  // An identity named in the round is dropped before the Runtime: it queues the declared round only.
  await actions.invoke(agent.queueProjectRound, [RUNTIME, { ...round, actor_id: "someone-else" } as never]);
  assert.ok(seen.length > before);
  assert.doesNotMatch(JSON.stringify(seen.slice(before)), /someone-else/u);
});

test("RAC-197 F-horiz-runtime-01: all seven message and background actions enforce (project_id, plugin_id, install_id, actor_id) ownership", async t => {
  const { seen, owner, consumer, bystander } = await lettersSetup(t), actions = consumer.actions(PROJECT);
  const mine = { project_id: PROJECT, plugin_id: consumer.id, install_id: consumer.context(PROJECT).install_id, actor_id: LOCAL_PERSON_ACTOR_ID };
  const mutating = () => seen.filter(([name]) => ["prioritize", "send", "act", "cancel", "stop"].includes(name));
  // Mismatches on any of the four owner fields are refused and filtered out; no mutating runtime method is called.
  for (const other of [
    { ...mine, project_id: "project-b" },
    { ...mine, plugin_id: bystander.id },
    { ...mine, install_id: "another-install" },
    { ...mine, actor_id: "someone-else" },
  ]) {
    owner.current = other;
    const tag = JSON.stringify(other);
    assert.deepEqual(await actions.invoke(agent.readMessages, [RUNTIME]), [], `unscoped readMessages ${tag}`);
    await assert.rejects(actions.invoke(agent.readMessages, [RUNTIME, "s1"]), { code: "agent.session_unknown" }, `scoped readMessages ${tag}`);
    await assert.rejects(actions.invoke(agent.prioritizeSession, [RUNTIME, "s1"]), { code: "agent.session_unknown" }, `prioritizeSession ${tag}`);
    await assert.rejects(actions.invoke(agent.sendPeopleMessage, [RUNTIME, { from_session: "s1", to_session: "s2", kind: "request", body: "越权" }]), { code: "agent.session_unknown" }, `sendPeopleMessage ${tag}`);
    await assert.rejects(actions.invoke(agent.actOnPeopleMessage, [RUNTIME, "m1", "deliver", {}]), { code: "agent.session_unknown" }, `actOnPeopleMessage ${tag}`);
    await assert.rejects(actions.invoke(agent.cancelMessage, [RUNTIME, "m1"]), { code: "agent.session_unknown" }, `cancelMessage ${tag}`);
    assert.deepEqual(await actions.invoke(agent.readBackground, [RUNTIME]), [], `unscoped readBackground ${tag}`);
    await assert.rejects(actions.invoke(agent.readBackground, [RUNTIME, "s1"]), { code: "agent.session_unknown" }, `scoped readBackground ${tag}`);
    await assert.rejects(actions.invoke(agent.stopBackground, [RUNTIME, "t1"]), { code: "agent.session_unknown" }, `stopBackground ${tag}`);
  }
  assert.deepEqual(mutating(), [], "no unauthorized mutation reached the Runtime");
});

test("RAC-197 F-horiz-runtime-01: dual-plugin same-project isolation on real Prologue runtime prevents reading, steering, or stopping another plugin's sessions and background commands", { timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agent-host-p0-01-")));
  const workspaceDir = join(root, "work");
  await mkdir(join(workspaceDir, "src"), { recursive: true });
  await writeFile(join(workspaceDir, "src/shared.ts"), "export const shared = 1;\n");
  const directory = { canonical_path: workspaceDir, realpath_verified: true as const };

  const localHost = new MolisWorkLocalHost();
  const reference = molisWorkHostProjectReference({ databasePath: join(root, "project.db"), projectId: PROJECT });
  const prompts = homePrompts(root);
  const composition = composeAgentHost({ prompts, localHost, workspaceFor: () => null });
  const queue = composition.agentHost.reviews;
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "17d4c274-699c-4667-8aac-41941d49a6af", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  composition.agentHost.register(adapter);

  const store = new LocalProjectDatabase(join(root, "plugins.sqlite"));
  const pluginA = callerPlugin("messages-owner-a", {});
  const pluginB = callerPlugin("messages-attacker-b", {});
  await startPlugin(localHost, reference, store, pluginA, { actorId: "web-user" });
  await startPlugin(localHost, reference, store, pluginB, { actorId: "web-user" });

  const holdRounds = Promise.withResolvers<void>();
  t.after(async () => {
    holdRounds.resolve();
    await adapter.close();
    await composition.dispose();
    store.close();
    await localHost.closeProject(reference);
    await localHost.close();
    await rm(root, { recursive: true, force: true });
  });

  const sseResponse = (text: string, tool?: { name: string; input: unknown }) => {
    const events: string[] = [];
    const emit = (type: string, value: Record<string, unknown>) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
    if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: `call-${randomUUID()}`, name: tool.name, input: tool.input } });
    else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } }); }
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } });
    emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  };
  const seenByTag: Record<string, string[]> = {};
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init?: RequestInit) => {
    const raw = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array);
    const body = JSON.parse(raw) as { messages: Array<{ role: string; content: unknown }> };
    const opening = (message: { content: unknown }) => typeof message.content === "string"
      ? message.content
      : (Array.isArray(message.content) ? message.content : []).map((block: { text?: string; content?: string }) => block.text ?? block.content ?? "").join("");
    const who = body.messages.filter(message => message.role === "user").map(opening).reverse().map(text => text.match(/^(A1|A2|B1)_TASK/)?.[1]).find(Boolean);
    if (!who) return sseResponse("其他。");
    const turns = (seenByTag[who] ??= []);
    turns.push(JSON.stringify(body.messages));
    const turn = turns.length;
    if (who === "A1") {
      if (turn === 1) return sseResponse("", { name: "start-command", input: { executable: "node", argv: ["-e", "setTimeout(()=>{}, 30000)"] } });
      if (turn === 2) { await holdRounds.promise; return sseResponse("A1 完成。"); }
      return sseResponse("A1 收到。");
    }
    if (turn === 1) { await holdRounds.promise; return sseResponse(`${who} 完成。`); }
    return sseResponse(`${who} 收到。`);
  });

  const ownerA = { project_id: PROJECT, plugin_id: pluginA.id, install_id: pluginA.context(PROJECT).install_id, actor_id: "web-user" };
  const ownerB = { project_id: PROJECT, plugin_id: pluginB.id, install_id: pluginB.context(PROJECT).install_id, actor_id: "web-user" };
  const authority = {
    manifest: {
      roles: [{ role_id: "worker", name: "Worker", execution: "operate" as const, prompts: ["worker"], host_tools: ["start-command"] }],
    },
    prompts: [agentPrompt("worker", "Work on the requested file.", { layer: "role" as const })],
    authorizedDirectories: [workspaceDir],
  };

  for (const { plugin_id } of [ownerA, ownerB]) {
    prompts.register({ owner_id: plugin_id, source: { kind: "plugin", plugin_id, title: "Worker", state: "enabled" }, prompts: authority.prompts });
  }
  const sA1 = await adapter.createSession({ ...ownerA, title: "A1" });
  const sA2 = await adapter.createSession({ ...ownerA, title: "A2" });
  const sB1 = await adapter.createSession({ ...ownerB, title: "B1" });
  const sB2 = await adapter.createSession({ ...ownerB, title: "B2" });

  const rA1 = await composition.agentHost.start("prologue", { ...ownerA, session: sA1, directory, role_id: "worker", session_title: "A1", task: "A1_TASK 改 src/shared.ts" } as never, authority);
  const rA2 = await composition.agentHost.start("prologue", { ...ownerA, session: sA2, directory, role_id: "worker", session_title: "A2", task: "A2_TASK 测 src/shared.ts" } as never, authority);
  const rB1 = await composition.agentHost.start("prologue", { ...ownerB, session: sB1, directory, role_id: "worker", session_title: "B1", task: "B1_TASK 改 src/shared.ts" } as never, authority);

  const approved = new Set<string>();
  for (const deadline = Date.now() + 20_000; ;) {
    for (const rev of queue.list(PROJECT, "pending")) {
      if (!approved.has(rev.review_id)) {
        approved.add(rev.review_id);
        await queue.respond({ review_id: rev.review_id, version: rev.reference.version, decision: "approve", actor_id: "web-user" });
      }
    }
    if ((seenByTag.A1?.length ?? 0) >= 2 && (seenByTag.A2?.length ?? 0) >= 1 && (seenByTag.B1?.length ?? 0) >= 1) break;
    if (Date.now() > deadline) throw new Error("timed out waiting for active rounds and background command");
    await new Promise(resolve => setTimeout(resolve, 20));
  }

  const actionsA = pluginA.actions(PROJECT);
  const actionsB = pluginB.actions(PROJECT);
  const bgListA = await actionsA.invoke(agent.readBackground, ["prologue", sA1.session_id]);
  assert.equal(bgListA.length, 1);
  const bgA = bgListA[0]!;
  assert.equal(bgA.state, "running");

  const body = "A 的内部委派\r\n\r\n" + "保留  每一段\n".repeat(10_000) + "最后一行";
  const mA = await actionsA.invoke(agent.sendPeopleMessage, ["prologue", { from_session: sA1.session_id, to_session: sA2.session_id, kind: "request", body }]);
  assert.equal(mA.state, "queued");
  assert.equal(mA.body, body);
  assert.equal((await actionsA.invoke(agent.readMessages, ["prologue", sA2.session_id])).find(letter => letter.message_id === mA.message_id)?.body, body);

  // Plugin B (same project, same actor, different plugin) is refused across all 7 actions and sees nothing of Plugin A.
  await assert.rejects(actionsB.invoke(agent.readMessages, ["prologue", sA1.session_id]), { code: "agent.session_unknown" });
  assert.deepEqual(await actionsB.invoke(agent.readMessages, ["prologue"]), [], "unscoped readMessages must not leak Plugin A's letters");
  await assert.rejects(actionsB.invoke(agent.prioritizeSession, ["prologue", sA1.session_id]), { code: "agent.session_unknown" });
  // Even prioritizing Plugin B's own overlapping session must never discover A's paths or steer A's live rounds.
  assert.deepEqual(await actionsB.invoke(agent.prioritizeSession, ["prologue", sB1.session_id]), { notified: [], paths: [] });
  await assert.rejects(actionsB.invoke(agent.sendPeopleMessage, ["prologue", { from_session: sA1.session_id, to_session: sA2.session_id, kind: "request", body: "伪造" }]), { code: "agent.session_unknown" });
  await assert.rejects(actionsB.invoke(agent.sendPeopleMessage, ["prologue", { from_session: sB1.session_id, to_session: sA1.session_id, kind: "request", body: "跨插件发信" }]), { code: "agent.session_unknown" });
  await assert.rejects(actionsB.invoke(agent.sendPeopleMessage, ["prologue", { from_session: sB1.session_id, to_session: sB2.session_id, kind: "reply", in_reply_to: mA.message_id, body: "劫持回复" }]), { code: "agent.session_unknown" });
  await assert.rejects(actionsB.invoke(agent.actOnPeopleMessage, ["prologue", mA.message_id, "deliver", {}]), { code: "agent.session_unknown" });
  await assert.rejects(actionsB.invoke(agent.cancelMessage, ["prologue", mA.message_id]), { code: "agent.session_unknown" });
  await assert.rejects(actionsB.invoke(agent.readBackground, ["prologue", sA1.session_id]), { code: "agent.session_unknown" });
  assert.deepEqual(await actionsB.invoke(agent.readBackground, ["prologue"]), [], "unscoped readBackground must not leak Plugin A's commands");
  await assert.rejects(actionsB.invoke(agent.stopBackground, ["prologue", bgA.task_id]), { code: "agent.session_unknown" });

  // Plugin A's letter and background command remain intact after Plugin B's rejected attempts.
  assert.equal((await actionsA.invoke(agent.readMessages, ["prologue", sA1.session_id]))[0]?.state, "queued");
  assert.equal((await actionsA.invoke(agent.readBackground, ["prologue", sA1.session_id]))[0]?.state, "running");

  // Plugin A's own legitimate calls across all 7 actions succeed, and prioritize steers only A's overlapping session A2 (never B1).
  assert.deepEqual((await actionsA.invoke(agent.readMessages, ["prologue"])).map(item => item.message_id), [mA.message_id]);
  assert.deepEqual(await actionsA.invoke(agent.prioritizeSession, ["prologue", sA1.session_id]), { notified: [sA2.session_id], paths: ["src/shared.ts"] });
  assert.equal((await actionsA.invoke(agent.actOnPeopleMessage, ["prologue", mA.message_id, "deliver", {}])).state, "delivered");
  await actionsA.invoke(agent.cancelMessage, ["prologue", mA.message_id]);
  assert.equal((await actionsA.invoke(agent.readMessages, ["prologue", sA1.session_id]))[0]?.state, "cancelled");
  assert.deepEqual((await actionsA.invoke(agent.readBackground, ["prologue"])).map(task => task.task_id), [bgA.task_id]);
  assert.equal(await actionsA.invoke(agent.stopBackground, ["prologue", bgA.task_id]), true);

  holdRounds.resolve();
  const settle = async (ref: AgentRunRef) => {
    for (const deadline = Date.now() + 20_000; ;) {
      const view = await adapter.read(ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return view;
      if (Date.now() > deadline) throw new Error(`run ${ref.run_id} did not settle: ${view.phase}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  for (const ref of [rA1.ref, rA2.ref, rB1.ref]) assert.equal((await settle(ref)).phase, "completed");

  assert.equal(seenByTag.A1!.length, 2, "A1 never received a steer from Plugin B");
  assert.doesNotMatch(seenByTag.A1!.join("\n"), /session-priority/);
  assert.equal(seenByTag.B1!.length, 1, "B1 never received a steer from Plugin A");
  assert.doesNotMatch(seenByTag.B1!.join("\n"), /session-priority/);
  assert.match(seenByTag.A2!.at(-1)!, /session-priority/, "A2 received Plugin A's own legitimate prioritize steer");
  assert.deepEqual(prompts.uses("system:agent-host/session-priority").map(use => use.caller), [`agent:${pluginA.id}`]);
});

/*
 * R8 batch 3 (RAC-199): a round's controls, its command receipts, its recovery and checkpoints, and stopping one of its subtasks are
 * plugin-only actions on the calling plugin's own session. Who stops a subtask is the caller, never an input.
 */
const CHILD_STOP = { kind: "stop", request_id: "stop-child", child_run: { session_id: "child-session", run_id: "child-run" } } as const;
const SESSION_CONTROLS_AND_RECEIPTS = [agent.controlRun, agent.readCommandOutput, agent.readWriteChecks, agent.inspectRecovery, agent.checkSteps, agent.recoverRun, agent.listCheckpoints, agent.commandSubagent];
/** R8 batch 3, second part: reading a session, a round, its reviews and subtasks, and preparing a rewind. */
const READS = [agent.readSession, agent.readRun, agent.readRunReviews, agent.listSubagents, agent.prepareRewind];
const recovery = { session_id: "s1", blockers: [], runs: [{ run_id: "r1", version: 1, live: false, waiting: 0, can_close: true, blockers: [], operations: [] }] };

async function roundsSetup(t: TestContext, home = false, optionalPermissions: readonly string[] = []) {
  const directory = await mkdtemp(join(tmpdir(), "agent-host-rounds-"));
  // With a Home the Host keeps its call log, which RAC-181 reads.
  const localHost = home ? new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }) : new MolisWorkLocalHost();
  const reference = molisWorkHostProjectReference({ databasePath: join(directory, "project.db"), projectId: PROJECT });
  // A Host with a Home owns its Agent service; the fixture's Runtime is registered on it either way.
  const composition = home ? localHost.ensureAgentService(directory, () => composeAgentHost({ prompts: declaredPrompts, localHost, homeDirectory: directory, workspaceFor: () => null }))
    : composeAgentHost({ prompts: declaredPrompts, localHost, workspaceFor: () => null });
  const seen: Array<[string, unknown[]]> = [], owner: { current?: Record<string, string> } = {}, stands: { current?: Partial<AgentSessionView> } = {}, observers = new Set<(view: never) => void>();
  const unused = async (): Promise<never> => { throw new Error("Not used by this fixture"); };
  const answer = <T>(name: string, value: (args: unknown[]) => T) => async (...args: unknown[]) => { seen.push([name, args]); return value(args); };
  composition.agentHost.register({
    descriptor: { runtime_id: RUNTIME, display_name: "Rounds fixture", provider_version: "1", capabilities: emptyCapabilityMatrix() },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    createSession: unused, start: unused,
    read: answer("read", args => ({ ...ROUND_VIEW, ref: args[0] })),
    // A round that keeps running: the view is published once, as the Runtime does to a new observer, and never changes.
    observe(run: unknown, listener: (view: never) => void) { seen.push(["observe", [run]]); observers.add(listener); listener({ ...ROUND_VIEW, ref: run } as never); return () => { observers.delete(listener); }; },
    readSession: async (session: { runtime_id: string; session_id: string }) => ({ session, owner: owner.current, title: "Rounds", runs: [{ session_id: "s1", run_id: "r1" }], latest_run: { ...ROUND_VIEW }, ...stands.current }) as never,
    control: answer("control", () => undefined),
    readWriteChecks: answer("checks", () => []),
    readCommandOutput: answer("command", args => ({ ref: args[1], command: "node --test", exit_code: 0, stdout: "ok", stderr: "", truncated: false })),
    recovery: { inspect: answer("inspect", () => structuredClone(recovery)), checkSteps: answer("check-steps", () => [{ call_id: "w1", outcome: "completed" }]), close: answer("close", () => structuredClone(recovery)) },
    checkpoints: { list: answer("checkpoints", () => []), prepareRewind: answer("rewind", () => { throw new Error("A read-only plugin prepares no rewind"); }) },
    subagents: { list: answer("subagents", () => []), command: answer("child-command", () => ({ state: "applied", run: { session_id: "child-session", run_id: "child-run" } })) },
  } as unknown as AgentRuntimeAdapter);
  const store = new LocalProjectDatabase(join(directory, "plugins.sqlite"));
  const consumer = withReaderRole(callerPlugin("rounds", Object.fromEntries(optionalPermissions.map(permission => [permission, false]))));
  const bystander = callerPlugin("rounds-bystander");
  const consumerRuntime = await startPlugin(localHost, reference, store, consumer, { actorId: "web-user", grants: optionalPermissions, ...(home ? { permissionService: true as const } : {}) });
  await startPlugin(localHost, reference, store, bystander, { actorId: "web-user" });
  t.after(async () => { if (!home) composition.dispose(); store.close(); await localHost.closeProject(reference); await localHost.close(); await rm(directory, { recursive: true, force: true }); });
  return { localHost, reference, seen, owner, stands, consumer, bystander, observers, consumerRuntime };
}
const ROUND_VIEW = { ref: { session_id: "s1", run_id: "r1" }, phase: "running", turns: [],
  frozen: { role_id: "reader", execution: "read-only", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null }, activity: [], usage: { tokens: { input: 0, output: 0 } }, awaiting_input: [],
  original_input: { ref: { session_id: "s1", input_id: "original-1", version: 1 }, text: "Use pnpm", written_by: "person", occurred_at: "2026-10-23T00:00:00.000Z" },
  memory_recalled: { method: "recall", injected: [{ memory_id: "m1", version: 1 }], omitted: [{ memory_id: "m2", version: 2 }], unavailable: [],
    selected: [{ memory_id: "m1", version: 1 }], retrievals: [{ receipt_id: "retrieval-1", outcome: "ready" }],
    contexts: [{ call_id: "call-1", status: "response-observed", tokens: 12, budget_tokens: 100,
      basis: "conservative-estimate", references: [{ receipt_id: "use-1", memory_id: "m1", version: 1 }],
      parts: [{ index: 0, tokens: 12, form: "entry" }] }], recording_error: "memory.receipt_unrecorded" } satisfies NonNullable<AgentRunView["memory_recalled"]>,
  started_at: "2026-10-23T00:00:00.000Z", ended_at: null };

test("merged original-input Action shapes reject prior fixed versions through the real plugin dispatcher", async t => {
  const { consumer, seen, owner } = await roundsSetup(t, false), actions = consumer.actions(PROJECT);
  owner.current = { project_id: PROJECT, plugin_id: consumer.id, install_id: consumer.context(PROJECT).install_id, actor_id: "web-user" };
  const session = { runtime_id: RUNTIME, session_id: "s1" }, run = { session_id: "s1", run_id: "r1" };
  const calls = [
    [agent.readSession, [session]], [agent.readRun, [session, run]], [agent.waitRun, [session, run, null, 0]],
    [agent.startRun, [RUNTIME, { session, task: "Read the project", role_id: "reader" }]],
  ] as const;
  for (const [definition, input] of calls) {
    const previousId = definition.capability_id + ".v1";
    await assert.rejects(actions.invoke({ ...definition, capability_id: previousId } as ActionDefinition, input), { code: "actions.dependency_missing" }, previousId);
  }
  assert.deepEqual(seen, [], "none of the old references reached the Runtime");
});

test("current original-input Actions carry protected Coding words and same-session continuation through production HTTP", { timeout: 60_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("已读。")), prefix = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, prefix + "/sessions", {});
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.session.session_id, task = "  本项目统一用 pnpm。\r\n只解释约定。  ", inputId = randomUUID();
  const start = async (text: string, extra: Record<string, unknown>) => {
    const result = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, prefix + `/sessions/${id}/runs`, {
      task: text, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", ...extra,
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const view = await f.ended(result.body.run.ref); assert.equal(view.phase, "completed", view.stop_reason); return view;
  };
  const first = await start(task, { original_input: { input_id: inputId, text: task } });
  assert.equal(first.original_input?.text, task); assert.equal(first.original_input?.written_by, "person");
  assert.deepEqual(first.original_input?.ref, { session_id: first.ref.session_id, input_id: inputId, version: 1 });
  const continued = await start("根据前轮回执继续", { continued_from: first.ref });
  assert.deepEqual(continued.original_input, first.original_input); assert.deepEqual(continued.frozen.continued_from, first.ref);
  const timeline = await f.call<{ runs: AgentRunView[] }>(f.project.project_id, prefix + `/sessions/${id}`);
  assert.equal(timeline.status, 200, JSON.stringify(timeline.body));
  assert.deepEqual(timeline.body.runs.find(run => run.ref.run_id === continued.ref.run_id)?.original_input, first.original_input,
    "production session/run reads preserve the canonical original");
});

test("RAC-199 113 P 0b PW-6 a round's controls, receipts, recovery, checkpoints and subtasks are plugin-only actions on the caller's own session", async t => {
  for (const definition of SESSION_CONTROLS_AND_RECEIPTS as ActionDefinition[]) assert.deepEqual([definition.action.scope, definition.action.audiences, definition.action.permissions], ["project", ["plugin"], []], definition.capability_id);
  const { localHost, reference, seen, owner, consumer, bystander } = await roundsSetup(t), actions = consumer.actions(PROJECT);
  const session = { runtime_id: RUNTIME, session_id: "s1" }, run = { session_id: "s1", run_id: "r1" };
  const mine = { project_id: PROJECT, plugin_id: consumer.id, install_id: consumer.context(PROJECT).install_id, actor_id: "web-user" };
  owner.current = mine;
  // The subtask is stopped by the plugin's own actor, as the Host knows it from the call.
  await actions.invoke(agent.commandSubagent, [session, run, "child", CHILD_STOP]);
  assert.deepEqual(seen.at(-1)?.[0], "child-command");
  assert.deepEqual(seen.at(-1)?.[1].slice(0, 3), [run, "child", CHILD_STOP]);
  assert.equal((seen.at(-1)?.[1][3] as { actor_id: string }).actor_id, "web-user");
  // SAI-08: ordinary plugin data cannot attest the person's input; only the Host's protected route envelope can.
  const childCommands = seen.filter(([name]) => name === "child-command").length;
  for (const kind of ["send", "continue"] as const) await assert.rejects(actions.invoke(agent.commandSubagent, [session, run, "child", {
    kind, request_id: "untrusted-" + kind, child_run: CHILD_STOP.child_run, text: "Not a trusted person input",
  }]), { code: "agent.capability_unavailable" });
  assert.equal(seen.filter(([name]) => name === "child-command").length, childCommands, "unattested words never reach the child");
  await actions.invoke(agent.controlRun, [session, run, { kind: "pause" }]);
  assert.deepEqual(seen.at(-1), ["control", [run, { kind: "pause" }]]);
  await actions.invoke(agent.readWriteChecks, [session, "r1", ["w1", "w2"]]);
  assert.deepEqual(seen.at(-1), ["checks", [session, "r1", ["w1", "w2"]]]);
  assert.equal((await actions.invoke(agent.readCommandOutput, [session, { run_id: "r1", call_id: "c1" }])).stdout, "ok");
  assert.deepEqual((await actions.invoke(agent.inspectRecovery, [session])).runs.map(entry => entry.run_id), ["r1"]);
  assert.deepEqual(await actions.invoke(agent.checkSteps, [session, "r1"]), [{ call_id: "w1", outcome: "completed" }]);
  assert.deepEqual(seen.at(-1), ["check-steps", [run]], "asked about the one round, and nothing of it is closed");
  await actions.invoke(agent.recoverRun, [session, run, 1]);
  assert.deepEqual(seen.at(-1), ["close", [session, "r1", 1]]);

  const calls: Array<[ActionDefinition<never, unknown>, unknown[]]> = [
    [agent.commandSubagent, [session, run, "child", CHILD_STOP]], [agent.controlRun, [session, run, { kind: "stop" }]], [agent.readCommandOutput, [session, { run_id: "r1", call_id: "c1" }]],
    [agent.readWriteChecks, [session, "r1", ["w1"]]], [agent.inspectRecovery, [session]], [agent.checkSteps, [session, "r1"]], [agent.recoverRun, [session, run, 1]], [agent.listCheckpoints, [session]],
  ] as never;
  const before = seen.length;
  // Another plugin's session, another project's, another person's: refused as unknown, and the Runtime is asked nothing.
  for (const other of [{ ...mine, plugin_id: bystander.id }, { ...mine, project_id: "project-b" }, { ...mine, actor_id: "someone-else" }]) {
    owner.current = other;
    for (const [definition, input] of calls) await assert.rejects(actions.invoke(definition, input as never), { code: "agent.session_unknown" }, `${definition.capability_id} on ${JSON.stringify(other)}`);
  }
  owner.current = mine;
  // A run of no round of this session is not this session's.
  await assert.rejects(actions.invoke(agent.readWriteChecks, [session, "elsewhere", ["w1"]]), { code: "agent.run_unknown" });
  await assert.rejects(actions.invoke(agent.checkSteps, [session, "elsewhere"]), { code: "agent.run_unknown" });
  await assert.rejects(actions.invoke(agent.commandSubagent, [session, { session_id: "s1", run_id: "elsewhere" }, "child", CHILD_STOP]), { code: "agent.run_unknown" });
  await assert.rejects(actions.invoke(agent.controlRun, [session, { session_id: "s2", run_id: "r1" }, { kind: "stop" }]), { code: "agent.run_unknown" });
  // Nothing but a consuming plugin calls them, and the schemas refuse arguments and controls the Runtime has none of.
  // Flip (113 P 0b PW-6): no Manifest list gates another same-space plugin; it reaches the action and the Agent Host's own-session check answers.
  await assert.rejects(bystander.actions(PROJECT).invoke(agent.commandSubagent, [session, run, "child", CHILD_STOP]), { code: "agent.session_unknown" });
  for (const audience of ["user", "agent", "workflow", "mcp"] as const)
    await assert.rejects(localHost.actionClient(reference).invoke(person(audience), agent.commandSubagent, [session, run, "child", CHILD_STOP]), { code: "actions.forbidden" }, audience);
  await assert.rejects(actions.invoke(agent.commandSubagent, [session, run, "child", "someone-else"] as never), { code: "actions.input_invalid" });
  await assert.rejects(actions.invoke(agent.controlRun, [session, run, { kind: "steer", text: "x" }] as never), { code: "actions.input_invalid" });
  await assert.rejects(actions.invoke(agent.readCommandOutput, [session, { call_id: "c1" }] as never), { code: "actions.input_invalid" });
  await assert.rejects(actions.invoke(agent.recoverRun, [session, run, 1.5]), { code: "actions.input_invalid" });
  assert.equal(seen.length, before, "no refused call reached the Runtime");
  // An identity named in a control is dropped before the Runtime: it gets the declared control only.
  await actions.invoke(agent.controlRun, [session, run, { kind: "pause", actor_id: "someone-else" }] as never);
  assert.ok(seen.length > before);
  assert.doesNotMatch(JSON.stringify(seen.slice(before)), /someone-else/u);
});

/*
 * R8 batch 3, second part (RAC-180): reading a session, a round, its reviews and subtasks, and preparing a rewind are plugin-only
 * actions on the calling plugin's own session; who the session is for is the call's, never an input.
 */
test("RAC-180 113 P 0b PW-6 reading a session, its rounds, reviews and subtasks, and preparing a rewind are plugin-only actions on the caller's own session", async t => {
  for (const definition of READS as ActionDefinition[]) assert.deepEqual([definition.action.scope, definition.action.audiences, definition.action.permissions], ["project", ["plugin"], []], definition.capability_id);
  const { localHost, reference, seen, owner, consumer, bystander } = await roundsSetup(t), actions = consumer.actions(PROJECT);
  const session = { runtime_id: RUNTIME, session_id: "s1" }, run = { session_id: "s1", run_id: "r1" };
  const mine = { project_id: PROJECT, plugin_id: consumer.id, install_id: consumer.context(PROJECT).install_id, actor_id: "web-user" };
  owner.current = mine;
  assert.deepEqual((await actions.invoke(agent.readSession, [session])).runs, [run]);
  assert.equal((await actions.invoke(agent.readRun, [session, run])).phase, "running");
  assert.deepEqual((await actions.invoke(agent.readRun, [session, run])).original_input, ROUND_VIEW.original_input);
  assert.deepEqual((await actions.invoke(agent.readSession, [session])).latest_run?.original_input, ROUND_VIEW.original_input);
  assert.deepEqual((await actions.invoke(agent.readRun, [session, run])).memory_recalled, ROUND_VIEW.memory_recalled);
  assert.deepEqual((await actions.invoke(agent.readSession, [session])).latest_run?.memory_recalled, ROUND_VIEW.memory_recalled);
  assert.deepEqual(await actions.invoke(agent.readRunReviews, [session, run]), []);
  assert.deepEqual(await actions.invoke(agent.listSubagents, [session, run]), []);
  // A rewind is prepared only for a role that edits files; this plugin declares none, so it is refused past the session check.
  await assert.rejects(actions.invoke(agent.prepareRewind, [session, "checkpoint", "reader"]), { code: "agent.capability_unavailable" });

  const calls: Array<[ActionDefinition<never, unknown>, unknown[]]> = [
    [agent.readSession, [session]], [agent.readRun, [session, run]], [agent.readRunReviews, [session, run]], [agent.listSubagents, [session, run]],
    [agent.prepareRewind, [session, "checkpoint", "reader"]],
  ] as never;
  const before = seen.length;
  // Another plugin's session, another project's, another install's, another person's: refused as unknown, and the Runtime is asked nothing more.
  for (const other of [{ ...mine, plugin_id: bystander.id }, { ...mine, project_id: "project-b" }, { ...mine, install_id: "another-install" }, { ...mine, actor_id: "someone-else" }]) {
    owner.current = other;
    for (const [definition, input] of calls) await assert.rejects(actions.invoke(definition, input as never), { code: "agent.session_unknown" }, `${definition.capability_id} on ${JSON.stringify(other)}`);
  }
  owner.current = mine;
  // A run of no round of this session is not this session's.
  await assert.rejects(actions.invoke(agent.readWriteChecks, [session, "elsewhere", ["w1"]]), { code: "agent.run_unknown" });
  for (const definition of [agent.readRun, agent.readRunReviews, agent.listSubagents] as ActionDefinition[])
    await assert.rejects(actions.invoke(definition, [session, { session_id: "s1", run_id: "elsewhere" }] as never), { code: "agent.run_unknown" }, definition.capability_id);
  // Nothing but a consuming plugin calls them, and the schemas refuse arguments they do not take.
  // Flip (113 P 0b PW-6): no Manifest list gates another same-space plugin; it reaches the action and the Agent Host's own-session check answers.
  await assert.rejects(bystander.actions(PROJECT).invoke(agent.readSession, [session]), { code: "agent.session_unknown" });
  for (const audience of ["user", "agent", "workflow", "mcp"] as const)
    await assert.rejects(localHost.actionClient(reference).invoke(person(audience), agent.readRun, [session, run]), { code: "actions.forbidden" }, audience);
  await assert.rejects(actions.invoke(agent.readRun, [session, run, "someone-else"] as never), { code: "actions.input_invalid" });
  await assert.rejects(actions.invoke(agent.prepareRewind, [session, "checkpoint", "reader", "someone-else"] as never), { code: "actions.input_invalid" });
  assert.equal(seen.length, before, "no refused call reached the Runtime");
  // An identity named in the session is dropped before the Runtime: the read is of the caller's own session.
  assert.deepEqual(await actions.invoke(agent.readSession, [{ ...session, actor_id: "someone-else" }] as never), await actions.invoke(agent.readSession, [session]));
  assert.doesNotMatch(JSON.stringify(seen.slice(before)), /someone-else/u);
});

/*
 * R8 waitRun (RAC-181, coordinator 10-23): following a round is a concurrent, plugin-only query on the caller's own session. A wait
 * that reaches its time answers the round as it is, a success that leaves no row in the call log; only a caller that cancels its own
 * wait leaves the code-only row every cancelled call leaves. No count is set on one installation's waits at once.
 */
test("a session's own permissions are not ended while a round runs, or while nobody knows whether a write of its happened, a later round over included", async t => {
  const { owner, stands, consumer } = await roundsSetup(t), actions = consumer.actions(PROJECT), session = { runtime_id: RUNTIME, session_id: "s1" };
  owner.current = { project_id: PROJECT, plugin_id: consumer.id, install_id: consumer.context(PROJECT).install_id, actor_id: "web-user" };
  const held = { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.archive-pending" }, over = { ...ROUND_VIEW, phase: "completed", ended_at: ROUND_VIEW.started_at } as unknown as AgentRunView;
  await assert.rejects(actions.invoke(agent.endSessionWork, [session]), held);
  stands.current = { latest_run: over, unsettled_write: true };
  await assert.rejects(actions.invoke(agent.endSessionWork, [session]), held);
  stands.current = { latest_run: over };
  await actions.invoke(agent.endSessionWork, [session]);
});

test("RAC-181 113 P 0b PW-6 following a round is a concurrent plugin-only query on the caller's own session, with no count on waits per installation", async t => {
  const definition = agent.waitRun as ActionDefinition;
  assert.deepEqual([definition.operation, definition.action.scope, definition.action.audiences, definition.action.permissions, definition.action.scheduling, definition.action.execution],
    ["query", "project", ["plugin"], [], "concurrent", { timeout_ms: 30_000 }]);
  const { localHost, reference, seen, owner, consumer, bystander, observers } = await roundsSetup(t, true), actions = consumer.actions(PROJECT);
  const session = { runtime_id: RUNTIME, session_id: "s1" }, run = { session_id: "s1", run_id: "r1" };
  const mine = { project_id: PROJECT, plugin_id: consumer.id, install_id: consumer.context(PROJECT).install_id, actor_id: "web-user" };
  owner.current = mine;
  const rows = () => localHost.callLog!.list(PROJECT).filter(row => row.capability_id === agent.waitRun.capability_id);
  const waitFor = (since: string | null, timeoutMs: number, signal?: AbortSignal) =>
    actions.invoke(agent.waitRun, [session, run, since, timeoutMs], { signal, beforeEffect: async () => {} });

  const first = await waitFor(null, 0);
  assert.equal(first.view.phase, "running");
  assert.deepEqual(first.view.original_input, ROUND_VIEW.original_input);
  assert.deepEqual(first.view.memory_recalled, ROUND_VIEW.memory_recalled);
  // Nothing changed within the wait: the same round comes back, as a success, and the call log keeps no row of it.
  const quiet = await waitFor(first.version, 50);
  assert.equal(quiet.version, first.version, "a wait that reached its time answers the round as it is");
  assert.deepEqual(rows(), [], "an answered wait, changed or not, leaves no row");
  assert.equal(observers.size, 0, "each answered wait let go of the round");
  // A caller that cancels its own wait: refused, the round let go, and the one code-only row a cancelled call leaves.
  const cancelled = new AbortController(), pending = waitFor(first.version, 25_000, cancelled.signal);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(observers.size, 1);
  cancelled.abort(new ActionError("actions.cancelled", "page closed", { text_key: "" }));
  await assert.rejects(pending, { code: "actions.cancelled" });
  assert.equal(observers.size, 0, "the cancelled wait let go of the round");
  assert.deepEqual(rows().map(row => [row.ok, row.code, row.message]), [[false, "actions.cancelled", undefined]], "only the cancelled wait left a row, with its code alone");

  // The platform sets no count on one installation's waits at once (decision 88 D8): each follows the round until it ends.
  const held = Array.from({ length: 12 }, () => new AbortController()), open = held.map(control => waitFor(first.version, 25_000, control.signal).catch(() => undefined));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(observers.size, held.length, "every wait follows the round");
  assert.equal((await waitFor(null, 0)).view.phase, "running", "another wait alongside them is answered too");
  for (const control of held) control.abort();
  await Promise.all(open);
  assert.equal(observers.size, 0, "each cancelled wait let go of the round");

  const before = seen.length;
  // Another plugin's session, another project's, another install's, another person's: refused as unknown, and nothing is followed.
  for (const other of [{ ...mine, plugin_id: bystander.id }, { ...mine, project_id: "project-b" }, { ...mine, install_id: "another-install" }, { ...mine, actor_id: "someone-else" }]) {
    owner.current = other;
    await assert.rejects(waitFor(null, 0), { code: "agent.session_unknown" }, JSON.stringify(other));
  }
  owner.current = mine;
  await assert.rejects(actions.invoke(agent.waitRun, [session, { session_id: "s1", run_id: "elsewhere" }, null, 0]), { code: "agent.run_unknown" });
  // Flip (113 P 0b PW-6): no Manifest list gates another same-space plugin; it reaches the action and the Agent Host's own-session check answers.
  await assert.rejects(bystander.actions(PROJECT).invoke(agent.waitRun, [session, run, null, 0]), { code: "agent.session_unknown" });
  for (const audience of ["user", "agent", "workflow", "mcp"] as const)
    await assert.rejects(localHost.actionClient(reference).invoke(person(audience), agent.waitRun, [session, run, null, 0]), { code: "actions.forbidden" }, audience);
  for (const timeoutMs of [25_001, -1, 1.5])
    await assert.rejects(actions.invoke(agent.waitRun, [session, run, null, timeoutMs]), { code: "actions.input_invalid" }, String(timeoutMs));
  await assert.rejects(actions.invoke(agent.waitRun, [session, run, null, 0, "someone-else"] as never), { code: "actions.input_invalid" });
  assert.equal(seen.length, before, "no refused wait reached the Runtime");
});

/*
 * RAC-181 (BL-960): a wait already following the round when the person takes a permission away. The permission switch withdraws the
 * activation that called; the round then changes, and the caller is refused: it never gets the view, the call log keeps the code alone,
 * and the wait lets go of the round. The order is held by what can be seen (the round followed), not by a timer.
 */
test("RAC-181 a wait under way when the person revokes a permission is refused once the round changes, and lets go of the round", async t => {
  const { localHost, consumer, owner, observers, consumerRuntime } = await roundsSetup(t, true, [CALLERS_WRITE]);
  const session = { runtime_id: RUNTIME, session_id: "s1" }, run = { session_id: "s1", run_id: "r1" };
  owner.current = { project_id: PROJECT, plugin_id: consumer.id, install_id: consumer.context(PROJECT).install_id, actor_id: "web-user" };
  const rows = () => localHost.callLog!.list(PROJECT).filter(row => row.capability_id === agent.waitRun.capability_id);
  const until = async (ready: () => boolean, label: string) => {
    for (let turn = 0; turn < 500 && !ready(); turn++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(ready(), label);
  };
  const actions = consumer.actions(PROJECT), first = await actions.invoke(agent.waitRun, [session, run, null, 0]);
  const pending = actions.invoke(agent.waitRun, [session, run, first.version, 25_000]);
  const settled = pending.then(answer => ({ answer }), (error: unknown) => ({ error }));
  await until(() => observers.size === 1, "the wait is following the round");

  // The person stops the plugin, switches the permission off in the permission service (perm-11b) and starts it again.
  await consumerRuntime.runtime.stop(consumerRuntime.install_id, { preserve_enabled: true });
  await setServiceSwitch(localHost.permissions!.service, consumer.id, PROJECT, CALLERS_WRITE, false);
  await consumerRuntime.runtime.start(consumerRuntime.install_id);
  assert.throws(() => consumerRuntime.runtime.capturePermission(consumerRuntime.install_id, CALLERS_WRITE), { code: "plugin.grant_denied" }, "the permission is off");
  assert.equal(observers.size, 1, "the revocation alone has not answered the wait: it is still following the round");
  const secret = "这一轮的新内容";
  for (const listener of [...observers]) listener({ ...ROUND_VIEW, phase: "completed", turns: [{ text: secret }] } as never);
  const outcome = await settled;
  assert.ok(!("answer" in outcome), "the caller gets no view of the round");
  assert.equal((outcome.error as ActionError).code, "actions.forbidden", "the caller is refused as a withdrawn activation");
  assert.ok(!JSON.stringify(outcome.error, Object.getOwnPropertyNames(outcome.error as object)).includes(secret), "the refusal carries nothing of the round");
  assert.deepEqual(rows().map(row => [row.ok, row.code, row.message]), [[false, "actions.forbidden", undefined]], "the call log keeps the code alone");
  assert.equal(observers.size, 0, "the wait let go of the round");
});

/** R8 batch 4: the runtime directory, roles and actions, the MCP servers and the wait for a continuation. */
const DIRECTORY = [agent.listRuntimes, agent.availableRoles, agent.listActions];
const MCP = [agent.listMcp, agent.saveMcp, agent.controlMcp];
const LIBRARY = "fixture-library";
const READER = { roles: [{ role_id: "reader", name: "Reader", execution: "read-only" as const, prompts: ["reader"], host_tools: [] }], mcp: true as const };
const server = (id: string) => ({ id, connection_identity: id, version: 1, label: id, enabled: true, transport: "http" as const, connect_timeout_ms: 1000, idle_timeout_ms: 1000, credential: "none" as const, health: "connected" as const, tools: [], resources: [] });

async function librarySetup(t: TestContext, home = false) {
  const directory = await mkdtemp(join(tmpdir(), "agent-host-library-"));
  // With a Home the Host keeps its call log (RAC-185) and its own Agent service, whose workspaces `gate` cannot hold.
  const localHost = home ? new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }) : new MolisWorkLocalHost();
  const reference = molisWorkHostProjectReference({ databasePath: join(directory, "project.db"), projectId: PROJECT });
  // The Host reads the project's workspaces for every call's authority: a test holds `gate` to stop a call between its start and its write.
  const gate: { current?: Promise<void> } = {};
  const workspaceFor = async () => { await gate.current; return null; };
  const composition = home ? localHost.ensureAgentService(directory, () => composeAgentHost({ prompts: declaredPrompts, localHost, homeDirectory: directory, workspaceFor }))
    : composeAgentHost({ prompts: declaredPrompts, localHost, workspaceFor });
  // What the Runtime was asked, with the owner it was asked for; whose each session is.
  const seen: Array<[string, unknown]> = [], controlled: string[] = [], sessions = new Map<string, Record<string, string>>();
  const listing: { current?: Promise<void> } = {}, tooling: { current?: Promise<void> } = {}, toolVersion = { current: 1 }, observers = new Set<unknown>();
  // Every MCP provider the Host registers in the project's directory, by provider id: what a list republished.
  const mcpRegistrations: string[] = [], registryOf = localHost.actionRegistry.bind(localHost);
  t.mock.method(localHost, "actionRegistry", (place: Parameters<typeof registryOf>[0]) => {
    const port = registryOf(place);
    return { ...port, registerProvider: (registration: Parameters<typeof port.registerProvider>[0]) => {
      if (registration.provider.kind === "mcp") mcpRegistrations.push(registration.provider.provider_id);
      return port.registerProvider(registration);
    } };
  });
  const asked = <T>(name: string, value: () => T) => async (owner: unknown) => { seen.push([name, owner]); return value(); };
  const unused = async (): Promise<never> => { throw new Error("Not used by this fixture"); };
  composition.agentHost.register({
    descriptor: { runtime_id: LIBRARY, display_name: "Library fixture", provider_version: "1", supports_action_tools: true,
      capabilities: { ...emptyCapabilityMatrix(), skills: "supported", mcp: "supported" } },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    createSession: unused, start: unused, control: unused, readCommandOutput: unused,
    read: async (run: unknown) => ({ ...ROUND_VIEW, ref: run }) as never,
    observe(run: unknown, listener: (view: never) => void) { observers.add(listener); listener({ ...ROUND_VIEW, ref: run } as never); return () => { observers.delete(listener); }; },
    readSession: async (session: { runtime_id: string; session_id: string }) => ({ session, owner: sessions.get(session.session_id), title: "", runs: [{ session_id: session.session_id, run_id: "r1" }], latest_run: null }) as never,
    mcpLibrary: {
      list: async (owner: unknown) => { seen.push(["mcp.list", owner]); await listing.current; return [server("s1")]; },
      save: asked("mcp.save", () => server("s1")), control: asked("mcp.control", () => undefined),
      validateSources: async () => [], validate: async () => [],
      // Listing brings the project's directory up to what the servers offer: the Host asks for their tools (`tooling` holds that read).
      tools: async (owner: { plugin_id: string }) => { seen.push(["mcp.tools", owner]); await tooling.current;
        return [{ server: "s1", trusted_read: false, connection_identity: "s1", server_label: "s1", tool: `lookup-${owner.plugin_id.split(".").at(-1)}`, version: String(toolVersion.current), configuration_version: 1, description: toolVersion.current === 1 ? "" : "Looks up a record, revised", input_schema: { type: "object" } }]; },
      live: () => false, call: unused,
    },
    collaboration: {
      // Every session in the project waits on something; what the Runtime answers is the whole project's, or the one session's.
      read: async (_project: string, sessionId?: string) => [...sessions.keys()].filter(id => !sessionId || id === sessionId).map(id => ({ session_id: id, wait: { wait_id: `wait-${id}`, session_id: id } })) as never,
      control: async (_project: string, control: { wait_id: string }) => { controlled.push(control.wait_id); return { session_id: control.wait_id.slice(5) }; },
      revise: unused, lastStarted: unused,
      serveStarts: () => () => {}, ownerRuns() {},
    },
  } as AgentRuntimeAdapter);
  const store = new LocalProjectDatabase(join(directory, "plugins.sqlite"));
  const consumer = callerPlugin("library", {}), other = callerPlugin("library-other", {}), bystander = callerPlugin("library-bystander");
  // A plugin carrying Coding's own agent declaration, `mcp: true` included: what the product's Coding asks the library with.
  // Coding's roles carry catalog Skills, so a Manifest declaring them declares `skills:read` too (127-3).
  // It has no action of Coding's, so it names none for its rounds' materials.
  const { materials_action: _materials, ...conversation } = codingAgentManifest.conversation!;
  const coder = callerPlugin("library-coding", { "skills:read": true }, { block: { ...codingAgentManifest, conversation }, prompts: codingPrompts });
  consumer.definition.manifest.agent = READER;
  const reader = [agentPrompt("reader", "Answer from the supplied context only.", { layer: "role" })];
  for (const { definition } of [consumer, other]) { Object.assign(definition.manifest, { prompts: declarationsOf(reader) }); definition.prompt_bodies = bodiesOf(reader); }
  other.definition.manifest.agent = { ...READER, roles: [{ ...READER.roles[0]!, role_id: "drafter" }] };
  const started: Awaited<ReturnType<typeof startPlugin>>[] = [];
  for (const plugin of [consumer, other, bystander, coder]) started.push(await startPlugin(localHost, reference, store, plugin, { actorId: "web-user" }));
  const ownerOf = (plugin: typeof consumer) => ({ project_id: PROJECT, plugin_id: plugin.id, install_id: plugin.context(PROJECT).install_id, actor_id: "web-user" });
  sessions.set("mine", ownerOf(consumer)); sessions.set("theirs", ownerOf(other));
  t.after(async () => { if (!home) composition.dispose(); store.close(); await localHost.closeProject(reference); await localHost.close(); await rm(directory, { recursive: true, force: true }); });
  return { localHost, reference, library: composition.agentHost.adapter(LIBRARY).mcpLibrary!, seen, controlled, gate, listing, tooling, toolVersion, mcpRegistrations, observers, consumer, other, bystander, coder, consumerRuntime: started[0]!, methodOwner: (plugin: typeof consumer) => ({ project_id: PROJECT, plugin_id: plugin.id }) };
}

test("C-09: the registered MCP save and control give their owner the original action lifetime", async t => {
  const { library, coder } = await librarySetup(t);
  const actions = coder.actions(PROJECT);
  for (const method of ["save", "control"] as const) {
    const entered = Promise.withResolvers<Parameters<typeof library.save>[2]>(), release = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>(), controller = new AbortController();
    let writes = 0;
    const commit = async (lifetime: Parameters<typeof library.save>[2]) => {
      entered.resolve(lifetime);
      try { await release.promise; await lifetime?.beforeDispatch?.(); lifetime?.assertCurrent?.(); writes++; }
      finally { finished.resolve(); }
    };
    t.mock.method(library, "save", async (...[, , lifetime]: Parameters<typeof library.save>) => { await commit(lifetime); return server("s1"); });
    t.mock.method(library, "control", async (...[, , , lifetime]: Parameters<typeof library.control>) => commit(lifetime));
    const options = { signal: controller.signal, beforeEffect: async () => {} };
    const pending = method === "control" ? actions.invoke(agent.controlMcp, [LIBRARY, "s1", "remove"], options)
      : actions.invoke(agent.saveMcp, [LIBRARY, { expected_version: 0, label: "notes", enabled: true, connect_timeout_ms: 1000, idle_timeout_ms: 1000, transport: "http", endpoint: "https://example.test/", auth: { kind: "none" } }], options);
    const lifetime = await Promise.race([entered.promise, pending.then(() => assert.fail("action bypassed its owner"))]);
    const refused = assert.rejects(pending, { code: "actions.cancelled" });
    controller.abort(new ActionError("actions.cancelled", "page closed", { text_key: "" }));
    try {
      assert.ok(lifetime?.signal?.aborted, "the owner hears the caller");
      assert.throws(() => lifetime.assertCurrent!(), { code: "actions.cancelled" });
      await assert.rejects(async () => lifetime.beforeDispatch!(), { code: "actions.cancelled" });
    } finally { release.resolve(); }
    await Promise.all([refused, finished.promise]);
    assert.equal(writes, 0);
  }
});

test("113 P 0a PW-6 S-15 running a local program needs the caller's own declaration: agent.mcp.save and agent.mcp.control refuse a same-space plugin that does not declare `agent.mcp`, writing nothing, and Coding's declaration reaches them", async t => {
  const { seen, bystander, coder, methodOwner } = await librarySetup(t);
  const named = (name: string) => seen.filter(([what]) => what === name).map(([, owner]) => owner);
  const http = { expected_version: 0, label: "notes", enabled: true, connect_timeout_ms: 1000, idle_timeout_ms: 1000, transport: "http" as const, endpoint: "http://127.0.0.1:1/mcp", auth: { kind: "none" as const } };
  // The permission service lets a same-space plugin reach the action; the declaration it holds is what keeps an undeclared one out.
  await assert.rejects(bystander.actions(PROJECT).invoke(agent.saveMcp, [LIBRARY, http]), { code: "agent.capability_unavailable" });
  await assert.rejects(bystander.actions(PROJECT).invoke(agent.controlMcp, [LIBRARY, "s1", "connect"]), { code: "agent.capability_unavailable" });
  assert.deepEqual([named("mcp.save"), named("mcp.control")], [[], []], "the undeclared plugin's refused calls reached no MCP library");
  const actions = coder.actions(PROJECT);
  assert.equal((await actions.invoke(agent.saveMcp, [LIBRARY, http])).id, "s1");
  await actions.invoke(agent.controlMcp, [LIBRARY, "s1", "connect"]);
  assert.deepEqual([named("mcp.save"), named("mcp.control")], [[methodOwner(coder)], [methodOwner(coder)]], "Coding's declaration saves and connects its own servers");
});

/** A call stopped while the Host reads its authority, after it started and before it writes: `stop` ends it, `gate` lets the read go on. */
async function stoppedMidway(gate: { current?: Promise<void> }, call: (signal: AbortSignal) => Promise<unknown>) {
  const opened = Promise.withResolvers<void>(), control = new AbortController();
  gate.current = opened.promise;
  const pending = call(control.signal);
  await new Promise(resolve => setTimeout(resolve, 20));
  control.abort(new ActionError("actions.cancelled", "page closed", { text_key: "" }));
  opened.resolve(); gate.current = undefined;
  await assert.rejects(pending, { code: "actions.cancelled" });
}

test("RAC-182 113 P 0b PW-6 the runtime directory, roles and actions are plugin-only reads that answer for the caller's own declarations", async t => {
  for (const definition of [...DIRECTORY, ...MCP] as ActionDefinition[]) {
    assert.deepEqual([definition.action.scope, definition.action.audiences, definition.action.permissions], ["project", ["plugin"], []], definition.capability_id);
  }
  const { localHost, reference, seen, consumer, other, bystander } = await librarySetup(t), actions = consumer.actions(PROJECT);
  assert.ok((await actions.invoke(agent.listRuntimes, [])).some(runtime => runtime.runtime_id === LIBRARY));
  assert.deepEqual(await actions.invoke(agent.availableRoles, [LIBRARY]), [{ role_id: "reader", available: true }], "the caller's own roles");
  assert.deepEqual(await other.actions(PROJECT).invoke(agent.availableRoles, [LIBRARY]), [{ role_id: "drafter", available: true }], "another plugin's are its own");
  assert.ok(Array.isArray(await actions.invoke(agent.listActions, [LIBRARY])));
  const before = seen.length;
  // Naming a plugin is an input none of them takes: whose roles, actions or servers is the caller, never an input.
  for (const definition of [agent.availableRoles, agent.listActions, agent.listMcp])
    await assert.rejects(actions.invoke(definition as ActionDefinition, [LIBRARY, other.id]), { code: "actions.input_invalid" }, definition.capability_id);
  await assert.rejects(actions.invoke(agent.listRuntimes as ActionDefinition, [LIBRARY]), { code: "actions.input_invalid" });
  for (const definition of [...DIRECTORY, ...MCP] as ActionDefinition[]) {
    for (const audience of ["user", "agent", "workflow", "mcp"] as const)
      await assert.rejects(localHost.actionClient(reference).invoke(person(audience), definition, [LIBRARY]), { code: "actions.forbidden" }, `${definition.capability_id} ${audience}`);
  }
  await assert.rejects(localHost.actionClient(reference).invoke(hostOwnCall(reference), agent.listRuntimes, []), { code: "actions.forbidden" }, "nor the Host's own client");
  assert.equal(seen.length, before, "no refused call reached the Runtime");
  // Flip (113 P 0b PW-6): no Manifest list gates another same-space plugin; it reaches the action and the Agent Host's caller-scoped answer answers.
  assert.deepEqual(await bystander.actions(PROJECT).invoke(agent.availableRoles, [LIBRARY]), [], "another plugin's roles are its own: it declared none");
});

test("RAC-184 MCP servers are the caller's own; a list republishes the caller's own tools, idempotently, and a stopped call writes nothing", async t => {
  const { seen, gate, listing, tooling, toolVersion, mcpRegistrations, consumer, other, consumerRuntime, methodOwner } = await librarySetup(t), actions = consumer.actions(PROJECT);
  const named = (name: string) => seen.filter(([what]) => what === name).map(([, owner]) => owner);
  assert.deepEqual((await actions.invoke(agent.listMcp, [LIBRARY])).map(entry => entry.id), ["s1"]);
  await other.actions(PROJECT).invoke(agent.listMcp, [LIBRARY]);
  assert.deepEqual(new Set(named("mcp.list").map(owner => JSON.stringify(owner))), new Set([methodOwner(consumer), methodOwner(other)].map(owner => JSON.stringify(owner))),
    "each plugin's servers are listed for that plugin, and for no other");
  assert.ok(named("mcp.tools").length >= 2, "a list brings the project's directory up to what the servers offer");
  // Each list re-registers its own plugin's tools and no other's; listing again with nothing changed registers nothing new.
  assert.deepEqual(mcpRegistrations, [`${consumer.id}#mcp:s1`, `${other.id}#mcp:s1`]);
  await actions.invoke(agent.listMcp, [LIBRARY]);
  assert.equal(mcpRegistrations.length, 2, "an unchanged list is idempotent");
  const http = { expected_version: 0, label: "notes", enabled: true, connect_timeout_ms: 1000, idle_timeout_ms: 1000, transport: "http" as const, endpoint: "http://127.0.0.1:1/mcp", auth: { kind: "none" as const } };
  assert.equal((await actions.invoke(agent.saveMcp, [LIBRARY, http])).id, "s1");
  assert.deepEqual(named("mcp.save"), [methodOwner(consumer)]);
  await actions.invoke(agent.controlMcp, [LIBRARY, "s1", "disconnect"]);
  assert.deepEqual(named("mcp.control"), [methodOwner(consumer)]);
  // A local process outside the project's workspaces is refused before anything is kept.
  await assert.rejects(actions.invoke(agent.saveMcp, [LIBRARY, { ...http, transport: "stdio", endpoint: undefined, executable: "node", directory: { canonical_path: "/elsewhere", realpath_verified: true } }]),
    { code: "agent.directory_unauthorized" });
  await assert.rejects(actions.invoke(agent.controlMcp, [LIBRARY, "s1", "disconnect", other.id] as never), { code: "actions.input_invalid" });
  // A save stopped after it started, before it writes, keeps nothing; a list stopped while it reads republishes nothing.
  await stoppedMidway(gate, signal => actions.invoke(agent.saveMcp, [LIBRARY, http], { signal, beforeEffect: async () => {} }));
  assert.deepEqual(named("mcp.save"), [methodOwner(consumer)], "the stopped save did not reach the library");
  // From here every tool says something new (a registration follows what a tool offers, not its version label), so a list that went through would register it again.
  toolVersion.current = 2;
  const synced = named("mcp.tools").length, registrations = mcpRegistrations.length;
  await stoppedMidway(listing, signal => actions.invoke(agent.listMcp, [LIBRARY], { signal, beforeEffect: async () => {} }));
  assert.equal(named("mcp.tools").length, synced, "the stopped list did not republish the project's directory");
  // Stopped after its last check, while the Host reads what the servers offer: the check runs again before the directory is written.
  await stoppedMidway(tooling, signal => actions.invoke(agent.listMcp, [LIBRARY], { signal, beforeEffect: async () => {} }));
  assert.equal(named("mcp.tools").length, synced + 1, "this time the list got as far as reading the tools");
  assert.equal(mcpRegistrations.length, registrations, "and registered nothing");
  // The plugin stopped (its authority withdrawn) while the Host reads the tools: refused, nothing registered.
  const opened = Promise.withResolvers<void>();
  tooling.current = opened.promise;
  const pending = actions.invoke(agent.listMcp, [LIBRARY]);
  await new Promise(resolve => setTimeout(resolve, 20));
  const stopping = consumerRuntime.runtime.stop(consumerRuntime.install_id);
  opened.resolve(); tooling.current = undefined;
  await assert.rejects(pending, { code: "actions.forbidden" });
  await stopping;
  assert.equal(named("mcp.tools").length, synced + 2);
  assert.equal(mcpRegistrations.length, registrations, "the stopped plugin's list registered nothing");
  // The changed tool is registered again by a list that goes through: the refusals above are what kept it out.
  await other.actions(PROJECT).invoke(agent.listMcp, [LIBRARY]);
  assert.deepEqual(mcpRegistrations.slice(registrations), [`${other.id}#mcp:s1`]);
});

test("RAC-185 113 P 0b PW-6 the waits a plugin reads or controls are its own sessions' alone: another's are not listed, and naming one is refused", async t => {
  const { localHost, reference, controlled, consumer, other, bystander } = await librarySetup(t), actions = consumer.actions(PROJECT);
  // Without a session the answer is the caller's own sessions only, though the Runtime answered the whole project.
  assert.deepEqual((await actions.invoke(collaboration.read, { runtime_id: LIBRARY })).sessions.map(view => view.session_id), ["mine"]);
  assert.deepEqual((await other.actions(PROJECT).invoke(collaboration.read, { runtime_id: LIBRARY })).sessions.map(view => view.session_id), ["theirs"]);
  assert.deepEqual((await actions.invoke(collaboration.read, { runtime_id: LIBRARY, session_id: "mine" })).sessions.map(view => view.session_id), ["mine"]);
  // Naming another plugin's session, or one that is not there, is refused as unknown.
  for (const session_id of ["theirs", "nowhere"])
    await assert.rejects(actions.invoke(collaboration.read, { runtime_id: LIBRARY, session_id }), { code: "agent.session_unknown" }, session_id);
  // Only a wait in the caller's own session can be given up or gone on from; another's is a wait this project does not have.
  await actions.invoke(collaboration.control, { runtime_id: LIBRARY, kind: "cancel-wait", wait_id: "wait-mine" });
  for (const kind of ["cancel-wait", "continue-now"] as const) for (const wait_id of ["wait-theirs", "wait-nowhere"])
    await assert.rejects(actions.invoke(collaboration.control, { runtime_id: LIBRARY, kind, wait_id }), { code: "agent.collaboration_unknown" }, `${kind} ${wait_id}`);
  assert.deepEqual(controlled, ["wait-mine"], "no refused control reached the Runtime");
  // Flip (113 P 0b PW-6): no Manifest list gates another same-space plugin; it reaches the action and the Agent Host's caller-scoped answer answers.
  assert.deepEqual((await bystander.actions(PROJECT).invoke(collaboration.read, { runtime_id: LIBRARY })).sessions, [], "another plugin lists none of the others' waits");
  for (const audience of ["user", "agent", "workflow", "mcp"] as const)
    await assert.rejects(localHost.actionClient(reference).invoke(person(audience), collaboration.read, { runtime_id: LIBRARY }), { code: "actions.forbidden" }, audience);
});

