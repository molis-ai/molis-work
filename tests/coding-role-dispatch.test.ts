import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ensureSystemAgentService, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, workExecutorRoleOf, type ActionCallContext, type ActionDefinition, type WorkExecutorRole } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef, AgentRunView, AgentSubagentConversation, AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import type { AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { finishSteps } from "./fixtures/board-report.js";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

// 115-2A · 2A-3: Coding's AI hands a part to a role of the space. Coding has no code for it: the platform opens the role's conversation, and
// it is found, answered and finished where Coding's own sub-tasks are.
test("a role Coding's AI chose works in a conversation of its own, asks the person on its step, and its result starts Coding's next round", { timeout: 180_000 }, async t => {
  const opened: CodingProviderRequest[] = [], part: CodingProviderRequest[] = [], back: string[] = [];
  let handed = false, stepped = false;
  const f = await codingProductHost(t, request => {
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    const said = JSON.stringify(request.messages);
    if (said.includes("CHECK_RELEASE_NOTES") && !said.includes("PREPARE_THE_RELEASE")) {
      part.push(request);
      if (part.length === 1) return cogniaScriptedResponse({ name: "ask-user", input: { purpose: "person", why: "Is 2.4 the version to check?" } });
      return cogniaScriptedResponse(undefined, said.includes("2.5, please") ? "The notes for 2.5 miss one fix." : "No answer came.");
    }
    if (!said.includes("PREPARE_THE_RELEASE")) return cogniaScriptedResponse(undefined, "Nothing to do.");
    opened.push(request);
    if (said.includes("miss one fix")) { back.push(said); const next = finishSteps(request.messages); return next ? cogniaScriptedResponse(next) : cogniaScriptedResponse(undefined, "One fix is missing from the notes."); }
    if (!stepped) { stepped = true; return cogniaScriptedResponse({ name: "board-open", input: { id: "notes", title: "Check the notes", onFailure: "block-for-human" } }); }
    if (!handed) { handed = true; return cogniaScriptedResponse({ name: "delegate-work", input: { title: "Release notes", brief: "CHECK_RELEASE_NOTES against the change list.", acceptance: "Every fix is in the notes.", role: `project:${member.current.member_id}` } }); }
    return cogniaScriptedResponse(undefined, "The proofreader is checking the notes.");
  }, { memoryExtractAside: true });
  const projectId = f.project.project_id, sessions = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  const people = openCharacters(f.home, LOCAL_PERSON_ACTOR_ID), proofreader = people.service.create({ title: "Proofreader", instructions: "You read every line of a text.", host_tools: ["ask-user", "read-file"] });
  const member = people.service.roles.addMember(projectId, proofreader.character_id);
  people.close();
  await writeFile(join(f.directory, "NOTES.md"), "2.5\n");
  const { session } = (await f.call<{ session: { session_id: string } }>(projectId, sessions, {})).body, at = `${sessions}/${session.session_id}`;
  assert.equal((await f.call(projectId, at, { title: "Release 2.5" }, "zh", "PATCH")).status, 200);
  const started = await f.call<{ run: { ref: AgentRunRef } }>(projectId, `${at}/runs`, { task: "PREPARE_THE_RELEASE", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const { ref } = started.body.run;
  assert.equal((await f.ended(ref)).phase, "completed");
  assert.match(JSON.stringify(opened[0]), /Available delegates/u, "the round is told where the roles are listed");

  type View = { runs: AgentRunView[]; subagents: Array<{ run_id: string; children: Array<{ subagent_id: string; role_name?: string; state: string; child_run?: AgentRunRef }> }> };
  const read = async () => (await f.call<View>(projectId, `${at}/runs`)).body;
  const child = await until(async () => { const [one] = (await read()).subagents.find(group => group.run_id === ref.run_id)?.children ?? []; return one?.child_run ? one : undefined; });
  assert.equal(child.role_name, "Proofreader");
  const conversation = `${at}/runs/${ref.run_id}/subagents/${child.subagent_id}/conversation`;
  const asked = await until(async () => { const { body } = await f.call<AgentSubagentConversation>(projectId, conversation); return body.questions?.length ? body : undefined; });
  assert.deepEqual(part[0]!.tools!.map(tool => tool.name).filter(name => ["read", "write", "edit", "run-command", "delegate-work", "check-delegated-work"].includes(name)), ["read"], "the role's tools that the round has too, and none to hand on with");
  // The person is told of it where they look for what waits on them, in Coding's name, and it opens the conversation that handed it out.
  const waiting = async () => (await f.call<{ notifications: PersonNotifications }>(projectId, "/api/attention")).body.notifications.items.filter(one => one.waits);
  const [notice] = await until(async () => { const items = await waiting(); return items.length ? items : undefined; });
  assert.deepEqual([notice!.from, notice!.open?.surface, notice!.open?.id, notice!.work_id], ["Coding", builtinPluginUuid("coding"), session.session_id, undefined]);
  assert.equal((await f.call(projectId, `${sessions}/${notice!.open!.id}`)).status, 200, "Coding's page knows it by that");
  assert.deepEqual([notice!.open!.title, "args" in notice!.text && notice!.text.args], ["Release 2.5", textArgs({ title: "Release 2.5" })], "by the name the person gave it");
  const [question] = asked.questions;
  const answered = await f.call<AgentSubagentRequestResult>(projectId, conversation, { kind: "answer", request_id: "says-25", child_run: child.child_run, pending_id: question!.pending_id, pending_revision: question!.pending_revision, text: "2.5, please" });
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
  assert.equal(answered.body.state, "applied", JSON.stringify(answered.body));

  const next = await until(async () => { const { runs } = await read(); return runs.length === 2 && runs[1]!.ended_at ? runs[1] : undefined; });
  assert.equal(next.phase, "completed", next.stop_reason);
  assert.ok(back.length, "what the role found opens the round that goes on");
  assert.deepEqual(await waiting(), [], "answered, it waits no more");
});

test("a role's part is stopped and started again on Coding's page, as the person's own doing; its conversation is not put away while it works, and once it is stopped it is, and no round of it starts", { timeout: 180_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let member = "", turn = 0, working = false;
  const f = await codingProductHost(t, async request => {
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    const said = JSON.stringify(request.messages);
    if (said.includes("CHECK_RELEASE_NOTES") && !said.includes("PREPARE_THE_RELEASE")) { working = true; await held.promise; return cogniaScriptedResponse(undefined, "Too late."); }
    turn++;
    if (turn === 1) return cogniaScriptedResponse({ name: "board-open", input: { id: "notes", title: "Check the notes", onFailure: "block-for-human" } });
    if (turn === 2) return cogniaScriptedResponse({ name: "delegate-work", input: { title: "Release notes", brief: "CHECK_RELEASE_NOTES against the change list.", acceptance: "Every fix is in the notes.", role: member } });
    return cogniaScriptedResponse(undefined, "The proofreader is checking the notes.");
  }, { memoryExtractAside: true });
  const projectId = f.project.project_id, sessions = `/api/plugins/${builtinPluginUuid("coding")}/sessions`, people = openCharacters(f.home, LOCAL_PERSON_ACTOR_ID);
  member = `project:${people.service.roles.addMember(projectId, people.service.create({ title: "Proofreader", instructions: "You read every line of a text.", host_tools: ["read-file"] }).character_id).current.member_id}`;
  people.close();
  const { session } = (await f.call<{ session: { session_id: string } }>(projectId, sessions, {})).body, at = `${sessions}/${session.session_id}`;
  const { status, body } = await f.call<{ run: { ref: AgentRunRef } }>(projectId, `${at}/runs`, { task: "PREPARE_THE_RELEASE", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal((await f.ended(body.run.ref)).phase, "completed");
  // The page shows it waiting for the part by now.
  await until(async () => working && (await f.call<{ items: Array<{ state: string }> }>(projectId, sessions + "?archived=false")).body.items[0]!.state === "queued");
  type View = { runs: AgentRunView[]; subagents: Array<{ children: Array<{ subagent_id: string; state: string; child_run?: AgentRunRef }> }> };
  const read = async () => (await f.call<View>(projectId, `${at}/runs`)).body, part = async () => (await read()).subagents.flatMap(group => group.children)[0]!;
  const { boards } = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").collaboration!, { session_id } = body.run.ref;
  await boards!.handouts.load(session_id);
  const steps = async () => (await boards!.read(boards!.handouts.session(session_id)!.board!)).filter(({ node_id }) => node_id.startsWith(boards!.handouts.of(session_id)[0]!.node_id)).map(({ state, ended_by_person }) => [state, ended_by_person !== undefined]);
  // The panel of what it handed out, and the part's own conversation there: each press is the person's.
  const row = await part(), page = `${at}/runs/${body.run.ref.run_id}/subagents/${row.subagent_id}`, command = async () => ({ request_id: randomUUID(), child_run: (await part()).child_run });
  const stopped = await f.call(projectId, page, { action: "stop", ...await command() });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  await until(async () => (await part()).state === "cancelled");
  assert.deepEqual(await steps(), [["cancelled", true]]);
  working = false;
  const again = await f.call<AgentSubagentRequestResult>(projectId, `${page}/conversation`, { kind: "retry", ...await command() });
  assert.deepEqual([again.status, again.body.state], [200, "applied"], JSON.stringify(again.body));
  await until(() => working);
  assert.equal((await part()).state, "running");
  const put = () => f.call<{ text_key?: string }>(projectId, at, { archive: true }, undefined, "PATCH");
  const refused = await put();
  assert.deepEqual([refused.status, refused.body.text_key], [409, "coding.server.stop-before-archive"], "it says so rather than ending what they may still want");
  assert.equal((await f.call(projectId, `${at}/queued`, { action: "stop-subtasks" })).status, 200);
  await until(async () => (await put()).status === 200);
  assert.deepEqual(await steps(), [["cancelled", true], ["cancelled", true]]);
  const { runs, subagents } = await read();
  assert.deepEqual([runs.length, subagents.flatMap(group => group.children.map(child => child.state))], [1, ["cancelled"]], "nothing goes on");
});

test("the reviewer Coding's AI hands the check to runs it itself: the command waits for the person as theirs do, and no tool of the round's that writes a file comes with it", { timeout: 180_000 }, async t => {
  const reviewer: CodingProviderRequest[] = [];
  let turn = 0;
  const f = await codingProductHost(t, request => {
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    const said = JSON.stringify(request.messages);
    if (said.includes("CHECK_THE_EXPORT") && !said.includes("FIX_THE_EXPORT")) {
      reviewer.push(request);
      return reviewer.length === 1 ? cogniaScriptedResponse({ name: "run-command", input: { executable: "node", argv: ["-e", "console.log('passed: ' + 6 * 7); process.exitCode = 3"] } })
        : cogniaScriptedResponse(undefined, "One check fails.");
    }
    if (said.includes("One check fails.")) { const next = finishSteps(request.messages); return next ? cogniaScriptedResponse(next) : cogniaScriptedResponse(undefined, "The reviewer found one failing check."); }
    turn++;
    if (turn === 1) return cogniaScriptedResponse({ name: "board-open", input: { id: "check", title: "Check the export", onFailure: "block-for-human" } });
    if (turn === 2) return cogniaScriptedResponse({ name: "delegate-work", input: { title: "Export", brief: "CHECK_THE_EXPORT and say what fails.", acceptance: "The checks were run.", role: `plugin:${builtinPluginUuid("coding")}/reviewer` } });
    return cogniaScriptedResponse(undefined, "The reviewer is checking.");
  }, { memoryExtractAside: true });
  const projectId = f.project.project_id, sessions = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  const { session } = (await f.call<{ session: { session_id: string } }>(projectId, sessions, {})).body, at = `${sessions}/${session.session_id}`;
  const started = await f.call<{ run: { ref: AgentRunRef } }>(projectId, `${at}/runs`, { task: "FIX_THE_EXPORT", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const asked = await until(async () => (await f.call<{ reviews: Array<{ request: AgentReviewRequest }> }>(projectId, "/api/agent/reviews?status=pending")).body.reviews.find(row => row.request.kind === "command")?.request);
  const names = reviewer[0]!.tools!.map(tool => tool.name);
  assert.deepEqual(["read", "search", "run-command", "write", "edit", "start-command", "delegate-work"].filter(name => names.includes(name)), ["read", "search", "run-command"]);
  assert.equal(reviewer.length, 1, "it waits for the person's yes");
  assert.equal((await f.call(projectId, "/api/agent/reviews/decide", { review_id: asked.review_id, version: asked.reference.version, decision: "approve" })).status, 200);
  await until(() => reviewer.length === 2);
  const output = JSON.stringify(reviewer[1]!.messages.at(-1));
  assert.ok(output.includes("passed: 42") && /exit(?:ed with)?(?: code)?:? 3\b/iu.test(output), `it reads what its own command said, and how it ended: ${output}`);
  const runs = async () => (await f.call<{ runs: AgentRunView[] }>(projectId, `${at}/runs`)).body.runs;
  const next = await until(async () => { const all = await runs(); return all.length === 2 && all[1]!.ended_at ? all[1] : undefined; });
  assert.equal(next.phase, "completed", next.stop_reason);
});

test("a review the person starts has the command tool and none that writes a file", { timeout: 120_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaScriptedResponse(undefined, "Looks right."), { memoryExtractAside: true }), projectId = f.project.project_id, sessions = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  const { session } = (await f.call<{ session: { session_id: string } }>(projectId, sessions, {})).body;
  const started = await f.call<{ run: { ref: AgentRunRef } }>(projectId, `${sessions}/${session.session_id}/runs`, { task: "LOOK_AT_THE_EXPORT", intent: "review", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal((await f.ended(started.body.run.ref)).phase, "completed");
  const names = (f.requests.find(request => JSON.stringify(request.messages).includes("LOOK_AT_THE_EXPORT") && request.tools?.length)?.tools ?? []).map(tool => tool.name);
  assert.deepEqual(["read", "run-command", "write", "edit", "start-command"].filter(name => names.includes(name)), ["read", "run-command"]);
});

// horizontal/agent-host README「开发要求」: a round's tool pack is registered once per id in the SDK's process-wide catalog, so its id covers
// everything the pack declares. Coding's builder role may change things and suggest, the reader's only reads through the gateway: two
// packs that shared an id refused the second round (SCENARIO_PACK_INVALID).
test("a conversation that made changes only looks next in the same Home: the two rounds' gateways do not collide", { timeout: 90_000 }, async t => {
  const roles = Object.fromEntries(codingManifest.actions!.flatMap(row => {
    const role = workExecutorRoleOf(row.action);
    return role ? [[role, row]] : [];
  })) as Record<WorkExecutorRole, ActionDefinition>;
  type Session = { session_id: string; mode: string | null; runs: AgentRunView[] };

  const f = await codingProductHost(t, async () => cogniaModelResponse("好的。"));
  const project = f.project.project_id;
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] };
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project }));
  const invoke = <Output>(role: WorkExecutorRole, input: unknown) => client.invoke(owner, roles[role], input) as Promise<Output>;
  const round = async (session_id: string, task: string) => {
    const { run_id } = await invoke<{ run_id: string }>("run.start", { session_id, task });
    let read = await invoke<Session>("session.read", { session_id });
    const current = () => read.runs.find(run => run.ref.run_id === run_id);
    const settled = ["completed", "failed", "cancelled", "stopped", "reconcile-required", "awaiting-review", "awaiting-input"];
    for (const end = Date.now() + 20_000; !settled.includes(current()?.phase ?? ""); read = await invoke<Session>("session.read", { session_id })) {
      assert.ok(Date.now() < end, `the round ends: ${current()?.phase}`); await new Promise(resolve => setTimeout(resolve, 50));
    }
    return current()!;
  };

  const { session_id } = await invoke<{ session_id: string }>("session.open", { title: "先改再看" });
  const executed = await round(session_id, "把登录改到新接口");
  assert.equal(executed.phase, "completed", JSON.stringify({ phase: executed.phase, stop_reason: executed.stop_reason }));
  assert.equal((await invoke<Session>("session.read", { session_id })).mode, "execute");

  await invoke("session.update", { session_id, mode: "discuss" });
  const looked = await round(session_id, "再看看登录的提示");
  assert.equal(looked.phase, "completed", JSON.stringify({ phase: looked.phase, stop_reason: looked.stop_reason }));

  // The case itself: both rounds go through the gateway, and only the one that makes changes is offered changing and suggesting.
  assert.deepEqual([executed.frozen.action_gateway, looked.frozen.action_gateway], [true, true]);
  const offered = f.requests.filter(request => request.tools?.length).map(request => new Set(request.tools!.map(tool => tool.name)));
  assert.equal(offered.length, 2);
  assert.deepEqual(offered.map(names => ["find-capabilities", "read-capability", "change-capability", "suggest-action"].filter(name => names.has(name))),
    [["find-capabilities", "read-capability", "change-capability", "suggest-action"], ["find-capabilities", "read-capability"]]);
  assert.ok(executed.frozen.host_tools.includes("suggest-action"), "the builder may suggest");
  assert.ok(!looked.frozen.host_tools.includes("suggest-action"), "the reader may not");
});
