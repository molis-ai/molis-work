import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { openCharacters } from "./fixtures/characters-store.js";
import { finishSteps } from "./fixtures/board-report.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { changeProjectDirectories, setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { openTestHome, serveTestHost, type TestHome } from "./fixtures/test-home.js";
import { roundEvent, roundSourceTexts } from "./fixtures/round-parts.js";
import { untilPasses } from "./fixtures/until-passes.js";

function limit(home: Pick<TestHome, "host">, activeDelegations: number) {
  const settings = home.host.assistantStore!().preferences;
  settings.set(LOCAL_PERSON_ACTOR_ID, "budgets", JSON.stringify({ ...settings.budgets(LOCAL_PERSON_ACTOR_ID), activeDelegations }));
}

async function replaceCodingGrant(host: AgentHost, runtime: string, session: string, role: string, generation: string) {
  const grants = host.workDelegations(runtime)!;
  const { owner } = await host.adapter(runtime).readSession({ runtime_id: runtime, session_id: session });
  const subject = { kind: "work" as const, actor_id: owner.actor_id, project_id: owner.project_id,
    work: { owner_id: owner.plugin_id, id: session }, executor: { plugin_id: owner.plugin_id, install_id: owner.install_id,
      installation_generation: generation, role_id: role } };
  const control = { assertCurrent() {}, beforeEffect() {} };
  const change = { mode: "confirm" as const, scopes: [], expires_at: null };
  const current = (await grants.read(subject))!;
  const grant = await grants.grant(subject, { ...change, expected_version: current.storage_version }, control);
  const revoked = await grants.revoke(subject, { id: grant.selection_id!, expected_version: grant.storage_version }, control);
  await grants.grant(subject, { ...change, expected_version: revoked.storage_version }, control);
}

for (const changed of ["nothing", "its grant", "leave to start rounds"] as const) test("personal work, a direct Character and installed Coding share admission, including cancellation and restart, changed meanwhile: " + changed, { timeout: 90_000 }, async t => {
  const homeDirectory = await realpath(await mkdtemp(join(tmpdir(), "molis-shared-admission-")));
  t.after(() => rm(homeDirectory, { recursive: true, force: true }));
  const hold = Promise.withResolvers<void>(), replaced = changed === "its grant", refused = changed !== "nothing";
  let delegated = false, memberSent = false, coding = 0, surveys = 0, stepped = false;
  const children: string[] = [], surfaces: string[][] = [];
  await recordingTextModel(t, homeDirectory, async body => {
    const raw = JSON.stringify(body), event = roundEvent(raw);
    const user = JSON.stringify(body.messages.filter(one => one.role === "user"));
    const tools = (body.tools as Array<{ name: string }> | undefined)?.map(tool => tool.name) ?? [];
    if (event?.source === "delegation") {
      surveys++;
      await hold.promise;
      return "调研完成。";
    }
    if (event?.source === "handback") return "调研结果已交付。";
    if (user.includes("SURVEY_SHARED")) {
      if (delegated) return "正在核对报价。";
      delegated = true;
      surfaces.push(tools);
      return reply([undefined, { name: "delegate-work", input: { title: "报价", brief: "核对两地供应商报价", acceptance: "比较单价" } }], "我会比较两地报价。");
    }
    if (user.includes("CHARACTER_SHARED")) {
      if (memberSent) return "运费核对已排队。";
      memberSent = true;
      surfaces.push(tools);
      return reply([undefined, { name: "delegate-work", input: { title: "运费", brief: "核实配送费", acceptance: "列出各地费用" } }], "我会核对两地配送费。");
    }
    if (user.includes("MODULE_SHARED")) {
      children.push(user);
      return "No changes required.";
    }
    if (user.includes("CODING_SHARED") && !stepped) { stepped = true; return reply({ name: "board-open", input: { id: "modules", title: "Check three modules", onFailure: "block-for-human" } }); }
    if (user.includes("CODING_SHARED") && coding < 3) {
      const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f-]{36}/)?.[0];
      if (!character) return "Code review";
      surfaces.push(tools);
      const id = ++coding;
      return reply({ name: "delegate-work", input: { subagent: {
        character, tools: ["read", "search"], instruction: "MODULE_SHARED_" + id, background: true, idempotencyKey: "module-" + id,
      } } });
    }
    return "检查模块边界。";
  });
  const options = { homeDirectory, host: { completeText: undefined } };
  let reference: import("@molis-ai/molis-work-contracts/platform/app-host").LocalHostProjectReference;
  let path: string, ref: AgentRunRef, keep: string, stopped: string, retry: string;
  await t.test("one slot occupied in a different project, cancel a queued Coding child and close at zero", async step => {
    const f = await openTestHome(step, options);
    step.after(() => hold.resolve());
    const plugin = builtinPluginUuid("coding"), project = await f.createProject("Coding", [plugin]);
    reference = project.reference;
    const directory = join(homeDirectory, "repository");
    await mkdir(directory);
    const folder = await setProjectDefaultFolder(f.web, project.project_id, directory);
    limit(f, 1);
    const sent = await f.web.post<AssistantSendResult>("/api/assistant/send", {
      scope: PERSONAL_SPACE_PROJECT_ID, request_id: randomUUID(), text: "SURVEY_SHARED 核对两地的报价",
    });
    assert.equal(sent.outcome, "started");
    await untilPasses(() => assert.equal(surveys, 1), { timeout: 15_000 });
    const records = openCharacters(homeDirectory, LOCAL_PERSON_ACTOR_ID);
    const member = (() => {
      try {
        const role = records.service.create({ title: "采购员", instructions: "核对地区和运费。", host_tools: null });
        return records.service.roles.addMember(project.project_id, role.character_id).current;
      } finally { records.close(); }
    })();
    const assistant = "/projects/" + project.project_id + "/api/assistant";
    const character = { kind: "project", member_id: member.member_id };
    const direct = await f.web.post<AssistantSendResult>(assistant + "/send", {
      character, request_id: randomUUID(), text: "CHARACTER_SHARED 核对两地运费",
    });
    const readDirect = () => f.web.get<AssistantWorkView>(assistant + "/works/" + direct.work.work_id);
    await untilPasses(async () => {
      const view = await readDirect();
      assert.equal(view.rounds[0]?.phase, "completed");
      assert.deepEqual(view.rounds[0]?.character?.ref, character);
      assert.equal(view.delegated?.[0]?.state, "queued");
    }, { timeout: 15_000 });
    const sessions = "/projects/" + project.project_id + "/api/plugins/" + plugin + "/sessions";
    const { session } = await f.web.post<{ session: { session_id: string } }>(sessions, {});
    path = sessions + "/" + session.session_id;
    const host = ensureSystemAgentService(f.host, homeDirectory).agentHost;
    const original = host.start.bind(host);
    let generation: string | undefined;
    step.mock.method(host, "start", (...args: Parameters<typeof original>) => {
      generation = args[2].sessionInstallation?.generation;
      return original(...args);
    });
    const start = await f.web.post<{ run: { ref: AgentRunRef } }>(path + "/runs", {
      task: "CODING_SHARED check three modules", intent: "execute", workspace_id: folder.workspace_id,
      provider_id: "local-only", model_id: "fixture-model",
    });
    ref = start.run.ref;
    const adapter = host.adapter("prologue"), port = adapter.subagents!;
    await untilPasses(async () => {
      assert.equal((await adapter.read(ref)).phase, "completed");
      assert.equal((await port.list(ref)).filter(child => child.queued).length, 3);
    }, { timeout: 15_000 });
    assert.equal(surfaces.length, 5);
    const pending = (await readDirect()).delegated![0]!;
    assert.equal(pending.state, "queued");
    assert.equal(surveys, 1);
    for (const tools of surfaces) {
      assert.equal(tools.filter(name => name === "delegate-work").length, 1);
      assert.ok(!tools.includes("dispatch-subagent"));
    }
    const [first, second, third] = await port.list(ref);
    retry = third!.subagent_id;
    keep = first!.subagent_id;
    stopped = second!.subagent_id;
    await f.web.post(path + "/runs/" + ref.run_id + "/subagents/" + stopped, {
      action: "stop", request_id: randomUUID(), child_run: second!.child_run,
    });
    limit(f, 0);
    if (replaced) {
      assert.ok(generation);
      await replaceCodingGrant(host, "prologue", ref.session_id, (await adapter.read(ref)).frozen.role_id, generation);
    }
    const cancelled = await f.web.post<AssistantWorkView>(assistant + "/works/" + pending.work_id + "/control", { kind: "stop" });
    assert.equal(cancelled.work.state, "stopped");
    hold.resolve();
    await untilPasses(async () => {
      const rows = await port.list(ref);
      assert.equal(rows.find(child => child.subagent_id === stopped)?.state, "cancelled");
      assert.ok(rows.find(child => child.subagent_id === keep)?.queued);
    }, { timeout: 10_000 });
    assert.equal(children.length, 0);
  });
  await t.test(refused ? "recovery cannot use a new grant or do without one, and the person can cancel the unconfirmed attempt" : "restart consumes one reservation and keeps a new retry distinct from the stopped attempt", async step => {
    const f = await openTestHome(step, options);
    assert.equal(f.host.assistantStore!().preferences.budgets(LOCAL_PERSON_ACTOR_ID).activeDelegations, 0);
    await f.host.withProject(reference, () => {}, { activatePlugins: true });
    const service = ensureSystemAgentService(f.host, homeDirectory);
    await service.ready;
    const port = service.agentHost.adapter("prologue").subagents!;
    const queued = (await port.list(ref)).filter(child => child.queued);
    assert.equal(queued.length, 2);
    const earlier = queued.find(child => child.subagent_id === retry)!.child_run!;
    const command = path + "/runs/" + ref.run_id + "/subagents/" + retry;
    if (refused) {
      if (!replaced) f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: reference.project_id },
        { scope: { kind: "partition", partitionId: reference.project_id }, subjectKey: `plugin:${builtinPluginUuid("coding")}`, capability: "action:agent.run.start", origin: "explicit_grant", effect: "deny" });
      limit(f, 1);
      await untilPasses(async () => {
        const children = await port.list(ref);
        for (const id of [keep, retry]) {
          const row = children.find(item => item.subagent_id === id)!;
          assert.equal(row.state, "reconcile-required");
          assert.equal(row.queued, undefined);
          assert.equal(row.queue_unconfirmed, true);
        }
      }, { timeout: 10_000 });
      const board = await service.agentHost.adapter("prologue").conversationBoard!.read({ runtime_id: "prologue", session_id: ref.session_id });
      for (const id of [keep, retry]) {
        const task = board.tasks.find(task => task.returned_by?.subagent_id === id
          || (task.holder?.kind === "session" && task.holder.relation === "subtask" && task.holder.subagent_id === id));
        assert.equal(task?.state, "checking", JSON.stringify(board.tasks.map(one => [one.state, one.holder, one.returned_by])));
      }
      const detail = await port.conversation!(ref, retry);
      assert.equal(detail.phase, "reconcile-required");
      assert.deepEqual(detail.child.child_run, earlier);
      await f.web.post(command, { action: "stop", request_id: randomUUID(), child_run: earlier });
      const stopped = (await port.list(ref)).find(row => row.subagent_id === retry);
      assert.equal(stopped?.state, "cancelled");
      assert.equal(stopped?.queue_unconfirmed, undefined);
      assert.equal(children.length, 0);
      return;
    }
    const stop = { action: "stop", request_id: randomUUID(), child_run: earlier };
    await f.web.post(command, stop);
    await f.web.post(command, { action: "retry", request_id: randomUUID(), child_run: earlier });
    await untilPasses(async () => {
      const row = (await port.list(ref)).find(child => child.subagent_id === retry);
      assert.ok(row?.queued);
      assert.notEqual(row.child_run?.run_id, earlier.run_id);
    }, { timeout: 10_000 });
    await f.web.post(command, stop);
    assert.equal(children.length, 0);
    limit(f, 1);
    await untilPasses(async () => {
      const rows = await port.list(ref);
      assert.equal(rows.find(child => child.subagent_id === keep)?.state, "completed");
      assert.equal(rows.find(child => child.subagent_id === retry)?.state, "completed");
      assert.equal(rows.find(child => child.subagent_id === stopped)?.state, "cancelled");
    }, { timeout: 20_000 });
    assert.equal(children.length, 2);
    assert.equal(new Set(children).size, 2);
    assert.equal(surveys, 1);
  });
});

for (const source of ["instruction", "brief", "missing", "person", "parked", "corrected", "yield"] as const) test("Coding supplies only an assigned fact to the waking child: " + source, { timeout: 180_000 }, async t => {
  // Each thing is waited for until it is so. A slow computer takes longer; only the limit above says it never came.
  const reach = (check: () => unknown) => untilPasses(check, { timeout: 175_000 });
  const plugin = builtinPluginUuid("coding");
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("git"), plugin], pluginManifests: [codingManifest], host: { completeText: undefined } });
  const { web } = await serveTestHost(t, { home: f.home, host: f.host });
  const target = source === "corrected" ? "57321" : randomUUID(), later = source === "corrected" ? "23123" : randomUUID(), blocked = source === "missing" || source === "person";
  const task = source === "corrected" ? "Old count " + later + ", verified count " + target : "Check the deployment API" + (source === "instruction" || source === "parked" || source === "yield" || source === "person" ? " for " + target : "");
  const siblingText = randomUUID(), fileText = randomUUID();
  if (source === "missing") await writeFile(join(f.repo, "not-assigned.md"), fileText);
  const proposals = source === "missing" ? [later, siblingText, fileText] : [later, target];
  const brief = "DEPLOYMENT_API" + (source === "brief" ? " for " + target : "");
  const ask = Promise.withResolvers<void>();
  t.after(() => ask.resolve());
  let receivedField: unknown;
  const sending = Promise.withResolvers<void>();
  t.after(() => sending.resolve());
  const childRequests: string[] = [];
  let asking = false, opened = false, sent = false, siblingSent = false, answered = 0, reported = false;
  const requests = await recordingTextModel(t, f.home, async body => {
    const wire = JSON.stringify(body), tools = (body.tools as Array<{ name: string }> | undefined)?.map(t => t.name) ?? [];
    if (!tools.includes("delegate-work")) {
      if (!wire.includes(brief)) return "Deployment";
      childRequests.push(wire);
      if (childRequests.length === 1) {
        await ask.promise;
        return reply({ name: "ask-user", input: source === "person" ? { purpose: "person", why: "May I publish this release?" }
          : { purpose: "information", why: "Which deployment ID?",
            ...(source === "corrected" && { questions: [{ type: "number", prompt: "Verified count", id: "amount", min: 30000 }] }) } });
      }
      return "DEPLOYMENT_REPORT";
    }
    if (!opened) {
      opened = true;
      return reply({ name: "board-open", input: { id: "deployment", title: "Deployment", onFailure: "block-for-human" } });
    }
    if (!sent) {
      const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f-]{36}/)?.[0];
      sent = true;
      await sending.promise;
      return reply({ name: "delegate-work", input: { subagent: { instruction: brief, ...(source === "yield" ? { yield: true } : { background: true }), character, tools: ["ask-user", "read"], idempotencyKey: "verify" } } });
    }
    if (source === "missing" && !siblingSent) {
      const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f-]{36}/)?.[0];
      siblingSent = true;
      return reply({ name: "delegate-work", input: { subagent: { instruction: siblingText, background: true, character, tools: ["read"], idempotencyKey: "sibling" } } });
    }
    if (!asking) return "I will check the deployment.";
    if (wire.includes("DEPLOYMENT_REPORT")) {
      const next = finishSteps(body.messages);
      if (next) return reply(next);
      reported = true;
      return "Review complete.";
    }
    if (answered < proposals.length) {
      const item = roundSourceTexts(wire).flatMap(text => {
        const split = text.indexOf("\n\n");
        if (split < 0 || !text.startsWith("{") || JSON.parse(text.slice(0, split)).material_id !== "subtask-questions") return [];
        const data = JSON.parse(text.slice(split + 2));
        return data.source === "subtask-questions" ? [data.works] : [];
      }).at(-1)?.[0];
      if (item) receivedField = item.information?.fields?.[0];
      if (item) return reply({ name: "follow-up-delegated-work", input: {
        work_id: item.work_id, pending_id: item.information.pending_id, facts: [proposals[answered++]] } });
    }
    return blocked ? "The deployment needs your input." : "I supplied the deployment ID.";
  }, f.withCatalog);
  limit(f, 1);
  await f.agent.ready;
  let active = { host: f.host, agent: f.agent };
  let adapter = active.agent.agentHost.adapter("prologue");
  const base = "/projects/" + f.projectId + "/api/plugins/" + plugin + "/sessions";
  const { session } = await web.post<{ session: { session_id: string } }>(base, {});
  const path = base + "/" + session.session_id;
  const { run: { ref } } = await web.post<{ run: { ref: AgentRunRef } }>(path + "/runs", {
    task, original_input: { input_id: randomUUID(), text: task }, workspace_id: f.workspaceId, intent: "execute",
    provider_id: "local-only", model_id: "fixture-model",
  });
  const read = () => adapter.readSession({ runtime_id: "prologue", session_id: ref.session_id });
  await reach(() => assert.ok(sent));
  const input = randomUUID();
  await web.post(path + "/control", { kind: "steer", run_id: ref.run_id, mode: "after-run", key: "send." + input, text: later,
    original_input: { input_id: input, text: later, use: "supplement" } });
  sending.resolve();
  await reach(() => assert.equal(childRequests.length, 1));
  await reach(async () => assert.equal((await adapter.read(ref)).phase, "completed"));
  limit(f, 0);
  const opening = Promise.withResolvers<void>();
  if (source === "parked") {
    // Stop exactly between the durable question wake and acceptance of the parent's next turn.
    const host = f.agent.agentHost, start = host.start.bind(host);
    t.mock.method(host, "start", async (...args: Parameters<typeof start>) => {
      if (!args[1].background_wait_id) return start(...args);
      opening.resolve();
      throw Object.assign(new Error("session closing"), { code: "agent.session_busy" });
    });
  }
  asking = true;
  ask.resolve();
  if (source === "parked") {
    await opening.promise;
    active = await f.restart();
    await active.agent.ready;
    adapter = active.agent.agentHost.adapter("prologue");
    const { web: reopened } = await serveTestHost(t, { home: f.home, host: active.host });
    await reopened.get(base + "?archived=false");
  }
  await reach(async () => {
    const next = (await read()).runs[1];
    assert.ok(next);
    assert.equal((await adapter.read({ session_id: ref.session_id, run_id: next.run_id })).phase, "completed");
  });
  const turn = await adapter.read({ session_id: ref.session_id, run_id: (await read()).runs[1]!.run_id });
  assert.deepEqual(turn.original_input?.ref, (await adapter.read(ref)).original_input?.ref);
  assert.equal(turn.original_input?.text, task);
  const assigned = await adapter.subagents!.list(ref);
  const child = assigned.find(item => item.task === brief)!;
  const conversation = await adapter.subagents!.conversation!(ref, child.subagent_id);
  const responses = requests.requests.map(body => JSON.stringify(body.messages));
  if (!blocked) assert.ok(responses.some(text => text.includes(source !== "brief" ? "instruction/" + ref.run_id : "brief/" + child.child_run!.run_id)));
  if (answered) assert.ok(responses.some(text => text.includes("agent.answer_invalid")));
  if (source === "corrected") assert.deepEqual(receivedField, { type: "number", prompt: "Verified count", min: 30000 });
  assert.equal(answered, source === "person" ? 0 : proposals.length);
  if (source === "missing") {
    const sibling = assigned.find(item => item.task === siblingText)!;
    assert.ok(sibling.queued);
    assert.ok(!childRequests[0]!.includes(siblingText) && !childRequests[0]!.includes(fileText));
    await web.post(path + "/runs/" + ref.run_id + "/subagents/" + sibling.subagent_id, { action: "stop", request_id: randomUUID(), child_run: sibling.child_run });
  }
  assert.equal(conversation.questions.length, blocked ? 1 : 0);
  if (source !== "parked") assert.deepEqual(conversation.child.activity?.filter(item => item.answered_by_parent)
    .flatMap(item => item.answers?.flatMap(field => field.values) ?? []) ?? [], blocked ? [] : [target]);
  assert.equal(childRequests.length, 1);
  assert.ok((await read()).queued_inputs?.some(item => item.text === later));
  if (blocked) {
    await web.post(path + "/runs/" + ref.run_id + "/subagents/" + child.subagent_id, { action: "stop", request_id: randomUUID(), child_run: child.child_run });
  } else {
    limit(active, 1);
    await reach(() => assert.ok(reported));
    assert.equal(childRequests.length, 2);
    if (source === "parked") {
      // A recovered answer is carried on the next attempt. It has no live tool activity.
      const incoming = JSON.parse(childRequests[1]!).messages.flatMap((message: { content: { text?: string }[] }) =>
        Array.isArray(message.content) ? message.content.flatMap(block => {
          const text = block.text ?? "", marker = text.indexOf("\n{");
          if (marker < 0 || !text.startsWith("[")) return [];
          const note = JSON.parse(text.slice(marker + 1)).text;
          const evidence = note?.slice(note.lastIndexOf("\n") + 1);
          if (!evidence?.startsWith("{")) return [];
          return JSON.parse(evidence).answer ?? [];
        }) : []);
      assert.deepEqual(incoming.map(({ value, answeredBy }: { value: string; answeredBy: unknown }) => ({ value, answeredBy })),
        [{ value: target, answeredBy: { kind: "parent", session: ref.session_id, run: turn.ref.run_id, basis: "instruction/" + ref.run_id } }]);
    }
    assert.ok(childRequests[1]!.includes(target));
    if (source !== "corrected") assert.ok(!childRequests[1]!.includes(later));
  }
});

for (const scenario of ["execute", "replaced", "parallel", "early", "moved", "sibling", "yield", "yield-replaced"] as const) test("Coding takes up only the original child grant and leaves personal input queued: " + scenario, { timeout: 60_000 }, async t => {
  const yields = scenario === "yield" || scenario === "yield-replaced";
  const replace = scenario === "replaced" || scenario === "yield-replaced", plugin = builtinPluginUuid("coding");
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("git"), plugin], pluginManifests: [codingManifest], host: { completeText: undefined } });
  const { web } = await serveTestHost(t, { home: f.home, host: f.host });
  let worktree: string | undefined;
  const hold = Promise.withResolvers<void>();
  let opened = false, delegated = false, reports = 0, children = 0, sibling = false;
  const note = "Check my unreleased notes next turn.";
  const requests = await recordingTextModel(t, f.home, async body => {
    const user = JSON.stringify(body.messages.filter(one => one.role === "user"));
    const tools = (body.tools as Array<{ name: string }> | undefined)?.map(tool => tool.name) ?? [];
    if (!tools.includes("delegate-work") && user.includes("MODULE_RETURN")) { children++; return "The module has three public methods."; }
    if (!tools.includes("delegate-work")) return "Check public API";
    // A round whose children each write in a folder of their own hands nothing to a role of the space; any other may.
    assert.equal(tools.includes("check-delegated-work"), !worktree);
    if (!opened) {
      opened = true;
      return reply({ name: "board-open", input: { id: "api-review", title: "API review", onFailure: "block-for-human" } });
    }
    if (delegated && scenario === "sibling" && !sibling) {
      sibling = true;
      const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f-]{36}/)?.[0];
      return reply({ name: "delegate-work", input: { subagent: {
        character, tools: ["read"], instruction: "MODULE_RETURN_SIBLING", background: true, idempotencyKey: "second",
      } } });
    }
    if (delegated) {
      if (children) {
        const next = finishSteps(body.messages);
        if (next) return reply(next);
        assert.ok(JSON.stringify(body.messages).includes("The module has three public methods."), "actual child report reached its parent");
        reports++;
      }
      return children ? "There are three public methods." : "I assigned the API review.";
    }
    const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f-]{36}/)?.[0];
    if (!character) return "Code review";
    delegated = true;
    await hold.promise;
    return reply({ name: "delegate-work", input: { subagent: {
      character, tools: ["read", "search"], ...(worktree ? { workspace: worktree } : {}), instruction: "MODULE_RETURN", ...(yields ? { yield: true } : { background: true }), idempotencyKey: "methods",
    } } });
  }, f.withCatalog);
  t.after(() => hold.resolve());
  limit(f, 0);
  await f.agent.ready;
  const host = f.agent.agentHost, adapter = host.adapter("prologue");
  const api = "/projects/" + f.projectId + "/api", base = api + "/plugins/" + plugin;
  if (scenario === "parallel" || scenario === "early" || scenario === "yield") {
    const setup = await web.post<{ review_id: string; directory: { worktree_id: string } }>(
      base + "/workspaces/" + f.workspaceId + "/writers", { operation_id: randomUUID() });
    const review = host.reviews.get(setup.review_id)!;
    const { receipt } = await web.post<{ receipt: { effect_settled: boolean } }>(api + "/agent/reviews/decide",
      { review_id: setup.review_id, version: review.reference.version, decision: "approve" });
    assert.ok(receipt.effect_settled);
    worktree = setup.directory.worktree_id;
  }
  const { session } = await web.post<{ session: { session_id: string } }>(base + "/sessions", {});
  const path = base + "/sessions/" + session.session_id;
  const original = host.start.bind(host);
  let attempts = 0, refused = "";
  t.mock.method(host, "start", async (...args: Parameters<typeof original>) => {
    const [runtime, request, authority] = args;
    if (!request.background_wait_id) return original(...args);
    attempts++;
    if (replace) {
      await replaceCodingGrant(host, runtime, request.session.session_id, request.role_id!, authority.sessionInstallation!.generation);
    }
    try { return await original(...args); }
    catch (error) { refused = (error as { code: string }).code; throw error; }
  });
  const { run: { ref } } = await web.post<{ run: { ref: AgentRunRef } }>(path + "/runs", {
    task: "Check the module's public API in the background", workspace_id: f.workspaceId,
    ...(worktree ? { intent: "parallel", writer_assignments: [{ worktree_id: worktree, task: "Check public API" }] } : { intent: "execute" }),
    provider_id: "local-only", model_id: "fixture-model",
  });
  await untilPasses(() => assert.ok(delegated), { timeout: 10_000 });
  const inputId = randomUUID();
  const { receipt } = await web.post<{ receipt: { input_id: string } }>(path + "/control", {
    kind: "steer", run_id: ref.run_id, mode: "after-run", key: "send." + inputId, text: note,
    original_input: { input_id: inputId, text: note, use: "supplement" },
  });
  hold.resolve();
  const read = () => adapter.readSession({ runtime_id: "prologue", session_id: ref.session_id });
  await untilPasses(async () => {
    assert.equal((await adapter.read(ref)).phase, "completed");
    assert.ok((await adapter.subagents!.list(ref))[0]?.queued);
    assert.ok((await read()).queued_inputs?.some(one => one.input_id === receipt.input_id));
  }, { timeout: 10_000 });
  if (scenario === "sibling") {
    const children = await adapter.subagents!.list(ref);
    assert.equal(children.length, 2);
    const first = children[0]!;
    await web.post(path + "/runs/" + ref.run_id + "/subagents/" + first.subagent_id,
      { action: "stop", request_id: randomUUID(), child_run: first.child_run });
    assert.equal((await adapter.subagents!.list(ref))[0]!.state, "cancelled");
  }
  if (scenario === "moved") {
    const wait = (await adapter.collaboration!.read(f.projectId, ref.session_id))[0]?.wait;
    assert.ok(wait?.background_subtasks);
    await rename(f.repo, join(f.root, "previous"));
    const replacement = join(f.root, "replacement");
    await mkdir(replacement);
    const current = await changeProjectDirectories(web, f.projectId, "repair", { workspace_id: f.workspaceId, workspace_path: replacement });
    assert.equal(current.directories.find(one => one.workspace_id === f.workspaceId)?.canonical_path, replacement);
    await assert.rejects(web.post(path + "/queued", { action: "start", wait_id: wait.wait_id }), { code: "agent.directory_unauthorized" });
    assert.equal((await read()).runs.length, 1);
    assert.ok((await read()).queued_inputs?.some(one => one.input_id === receipt.input_id));
    assert.equal(children, 0);
    return;
  }
  if (scenario === "early") {
    const wait = (await adapter.collaboration!.read(f.projectId, ref.session_id))[0]?.wait;
    assert.ok(wait?.background_subtasks);
    await web.post(path + "/queued", { action: "start", wait_id: wait.wait_id });
    const next = (await read()).latest_run!.ref;
    assert.notEqual(next.run_id, ref.run_id, "it began as they pressed");
    await untilPasses(async () => assert.equal((await adapter.read(next)).phase, "completed"), { timeout: 10_000 });
    const prior = (await adapter.read(ref)).frozen, resumed = (await adapter.read(next)).frozen;
    assert.equal(resumed.role_id, prior.role_id);
    assert.equal(resumed.execution, "read-only");
    assert.deepEqual(resumed.directory, prior.directory);
    assert.deepEqual(resumed.subagent_workspaces, prior.subagent_workspaces);
    assert.ok((await read()).queued_inputs?.some(one => one.input_id === receipt.input_id && one.text === note));
    assert.ok(requests.requests.every(request => !JSON.stringify(request).includes(note)));
    return;
  }
  limit(f, 1);
  await untilPasses(async () => {
    assert.equal((await adapter.subagents!.list(ref))[scenario === "sibling" ? 1 : 0]?.state, "completed");
    assert.equal(attempts, 1);
    if (replace) assert.equal(refused, "agent.collaboration_unknown");
    else {
      const rounds = (await read()).runs;
      assert.equal(rounds.length, 2, refused);
      assert.equal((await adapter.read({ session_id: ref.session_id, run_id: rounds[1]!.run_id })).phase, "completed");
    }
  }, { timeout: 15_000 });
  const last = await read();
  assert.equal(last.runs.length, replace ? 1 : 2);
  if (worktree) {
    const report = await adapter.read({ session_id: ref.session_id, run_id: last.runs[1]!.run_id });
    assert.deepEqual(report.frozen.directory, (await adapter.read(ref)).frozen.directory);
    assert.equal(report.frozen.role_id, "writers");
    assert.equal(report.frozen.execution, "read-only");
    assert.deepEqual(report.frozen.subagent_workspaces?.map(row => row.worktree_id), [worktree]);
    assert.deepEqual(report.frozen.subagent_workspaces, (await adapter.read(ref)).frozen.subagent_workspaces);
    assert.equal(f.git("status", "--porcelain"), "");
  }
  assert.equal(children, 1);
  assert.equal(reports, replace ? 0 : 1);
  assert.ok(last.queued_inputs?.some(one => one.input_id === receipt.input_id && one.text === note));
  assert.ok(requests.requests.every(request => !JSON.stringify(request).includes(note)));
});

// The person stops the only sub-task a Coding conversation waits for. Nothing came back, so nothing needs proving: the
// conversation goes on by itself, and never refuses the person's next message.
test("stopping the only background child leaves the Coding conversation usable", { timeout: 90_000 }, async t => {
  const plugin = builtinPluginUuid("coding");
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("git"), plugin], pluginManifests: [codingManifest], host: { completeText: undefined } });
  const { web } = await serveTestHost(t, { home: f.home, host: f.host });
  let opened = false, delegated = false;
  await recordingTextModel(t, f.home, async body => {
    const tools = (body.tools as Array<{ name: string }> | undefined)?.map(tool => tool.name) ?? [];
    if (!tools.includes("delegate-work")) return "Check public API";
    if (!opened) { opened = true; return reply({ name: "board-open", input: { id: "api-review", title: "API review", onFailure: "block-for-human" } }); }
    if (delegated) {
      const next = finishSteps(body.messages, "blocked", "The person stopped this part.");
      return next ? reply(next) : "I assigned the API review.";
    }
    delegated = true;
    const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f-]{36}/)?.[0];
    return reply({ name: "delegate-work", input: { subagent: { character, tools: ["read"], instruction: "MODULE_STOPPED", background: true, idempotencyKey: "only" } } });
  }, f.withCatalog);
  limit({ host: f.host }, 0);
  await f.agent.ready;
  const adapter = f.agent.agentHost.adapter("prologue");
  const base = "/projects/" + f.projectId + "/api/plugins/" + plugin;
  const { session } = await web.post<{ session: { session_id: string } }>(base + "/sessions", {});
  const path = base + "/sessions/" + session.session_id;
  const start = { workspace_id: f.workspaceId, intent: "execute", provider_id: "local-only", model_id: "fixture-model" };
  const { run: { ref } } = await web.post<{ run: { ref: AgentRunRef } }>(path + "/runs", { task: "Check the module", ...start });
  await untilPasses(async () => { assert.equal((await adapter.read(ref)).phase, "completed"); assert.ok((await adapter.subagents!.list(ref))[0]?.queued); }, { timeout: 40_000 });
  const child = (await adapter.subagents!.list(ref))[0]!;
  await web.post(path + "/runs/" + ref.run_id + "/subagents/" + child.subagent_id, { action: "stop", request_id: randomUUID(), child_run: child.child_run });
  await untilPasses(async () => {
    const runs = (await adapter.readSession({ runtime_id: "prologue", session_id: ref.session_id })).runs;
    assert.equal(runs.length, 2, "the wait is taken up once");
    assert.equal((await adapter.read(runs.at(-1)!)).phase, "completed");
  }, { timeout: 30_000 });
  // Refused only while the round that just ended is still being filed (coding.server.busy), never for the wait.
  await untilPasses(() => web.post(path + "/runs", { task: "Please check the docs instead", ...start }), { timeout: 20_000 });
  await untilPasses(async () => assert.equal((await adapter.readSession({ runtime_id: "prologue", session_id: ref.session_id })).runs.length, 3), { timeout: 20_000 });
});

// The person stops the reply, not the work it handed out: a running and a queued sub-task go on, their results come back to the same
// conversation, and stopping them all is a separate step that starts nothing.
for (const then of ["wait", "message", "stop-subtasks", "second-step", "stop-both-steps"] as const) test("stopping a Coding reply leaves its background sub-tasks going, then " + then, { timeout: 120_000 }, async t => {
  const plugin = builtinPluginUuid("coding");
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("git"), plugin], pluginManifests: [codingManifest], host: { completeText: undefined } });
  const { web } = await serveTestHost(t, { home: f.home, host: f.host });
  const held = { FIRST_PART: Promise.withResolvers<void>(), SECOND_PART: Promise.withResolvers<void>(), LATER_PART: Promise.withResolvers<void>() }, writing = Promise.withResolvers<void>(), aside = Promise.withResolvers<void>();
  t.after(() => { for (const part of Object.values(held)) part.resolve(); writing.resolve(); aside.resolve(); });
  const started: string[] = [], told: string[] = [];
  let step = 0, later = 0, replying = false, second = false;
  const bothSteps = then === "second-step" || then === "stop-both-steps";
  await recordingTextModel(t, f.home, async body => {
    const user = JSON.stringify(body.messages.filter(one => one.role === "user")), all = JSON.stringify(body.messages);
    const tools = (body.tools as Array<{ name: string }> | undefined)?.map(tool => tool.name) ?? [];
    if (!tools.includes("delegate-work")) {
      const part = (["FIRST_PART", "SECOND_PART", "LATER_PART"] as const).find(name => user.includes(name));
      if (!part) return "Check the module";
      started.push(part);
      await held[part].promise;
      return part + " is done.";
    }
    step++;
    if (step === 1) return reply({ name: "board-open", input: { id: "module-check", title: "Module check", onFailure: "block-for-human" } });
    if (step <= 3) return reply({ name: "delegate-work", input: { subagent: { character: JSON.stringify(body.system).match(/molis-child-[0-9a-f-]{36}/)?.[0],
      tools: ["read"], instruction: step === 2 ? "FIRST_PART" : "SECOND_PART", background: true, idempotencyKey: "part-" + step } } });
    if (step === 4) return (async function* () { replying = true; yield "I handed out both parts and"; await writing.promise; yield " will report."; })();
    // The person's own round hands out a part too, under a step of its own: two waits stand side by side.
    if (bothSteps && later < 2) {
      later++;
      if (later === 1) return reply({ name: "board-open", input: { id: "docs-check", title: "Docs check", onFailure: "block-for-human" } });
      return reply({ name: "delegate-work", input: { subagent: { character: JSON.stringify(body.system).match(/molis-child-[0-9a-f-]{36}/)?.[0],
        tools: ["read"], instruction: "LATER_PART", background: true, idempotencyKey: "later" } } });
    }
    // The round that goes on once its parts are back finishes their steps and its own; the person's own rounds leave them alone.
    const next = all.includes("the wait on your step is over") ? finishSteps(body.messages) : undefined;
    if (next) return reply(next);
    // Two waits over at once are one round's: it holds the first step, and takes the second up once that is done.
    if (!second && JSON.stringify(body.messages.at(-1)).includes("TASKBOARD_NOT_ASSIGNED")) {
      second = true;
      return reply({ name: "board-open", input: { node: "docs-check" } });
    }
    told.push(all);
    if (then === "message" && told.length === 1) await aside.promise;
    return "Noted.";
  }, f.withCatalog);
  limit({ host: f.host }, 1);
  await f.agent.ready;
  const adapter = f.agent.agentHost.adapter("prologue"), base = "/projects/" + f.projectId + "/api/plugins/" + plugin;
  const { session } = await web.post<{ session: { session_id: string } }>(base + "/sessions", {});
  const path = base + "/sessions/" + session.session_id;
  const start = { workspace_id: f.workspaceId, intent: "execute", provider_id: "local-only", model_id: "fixture-model" };
  const { run: { ref } } = await web.post<{ run: { ref: AgentRunRef } }>(path + "/runs", { task: "Check the module in two parts", ...start });
  const rounds = async () => (await adapter.readSession({ runtime_id: "prologue", session_id: ref.session_id })).runs;
  const parts = () => adapter.subagents!.list(ref);
  const queued = async () => (await web.get<{ session: { queued: { wait_id: string; waiting_for: string; note?: string } | null } }>(path)).session.queued;
  await untilPasses(async () => { assert.ok(replying); assert.deepEqual(started, ["FIRST_PART"]); assert.equal((await parts()).length, 2); }, { timeout: 40_000 });

  assert.deepEqual(await web.post(path + "/control", { kind: "stop", run_id: ref.run_id }), { accepted: true });
  await untilPasses(async () => assert.equal((await adapter.read(ref)).phase, "stopped"), { timeout: 10_000 });
  assert.deepEqual((await parts()).map(part => [part.state, Boolean(part.queued)]), [["running", false], ["running", true]], "neither part was stopped with the reply");
  await untilPasses(async () => assert.equal((await queued())?.waiting_for, "subtasks"), { timeout: 10_000 });
  assert.equal((await queued())?.note, undefined);
  const first = (await queued())?.wait_id;

  if (then === "stop-subtasks") {
    const { wait_id } = (await queued())!;
    assert.deepEqual(await web.post(path + "/queued", { action: "stop-subtasks", wait_id }), { stopped: 2 });
    await untilPasses(async () => assert.deepEqual((await parts()).map(part => part.state), ["cancelled", "cancelled"]), { timeout: 10_000 });
    assert.equal(await queued(), null);
    assert.deepEqual(started, ["FIRST_PART"], "the queued part never ran");
    await untilPasses(async () => assert.deepEqual((await adapter.conversationBoard!.read({ runtime_id: "prologue", session_id: ref.session_id })).tasks.filter(task => task.parent)
      .map(task => task.state), ["held", "held"], "a stopped part's step is nobody's work under way"), { timeout: 10_000 });
  }
  if (then !== "wait") {
    // Refused only while the round that just ended is still being filed (coding.server.busy).
    await untilPasses(() => web.post(path + "/runs", { task: "Please check the docs instead", ...start }), { timeout: 20_000 });
    if (then === "message") {
      // A part that ends while the person's own round is written comes back after it, never into a second round beside it.
      await untilPasses(() => assert.equal(told.length, 1), { timeout: 20_000 });
      assert.ok(told[0]!.includes("Please check the docs instead"));
      held.FIRST_PART.resolve();
      await untilPasses(async () => assert.equal((await parts())[0]!.state, "completed"), { timeout: 20_000 });
      assert.equal((await rounds()).length, 2);
      aside.resolve();
    }
    await untilPasses(async () => assert.equal((await adapter.read((await rounds())[1]!)).phase, "completed"), { timeout: 20_000 });
    if (then === "stop-subtasks") {
      assert.equal((await rounds()).length, 2, "stopping the sub-tasks started no round of its own");
      assert.equal(told.length, 1);
      return;
    }
  }
  if (then === "stop-both-steps") {
    // The one a returning round is started for is read by its own id, whichever of the two the session shows.
    const shown = (await queued())!.wait_id;
    assert.notEqual(shown, first);
    for (const id of [first, shown]) assert.equal((await adapter.collaboration!.read(f.projectId, ref.session_id, id))[0]!.wait?.wait_id, id);
    assert.deepEqual(await web.post(path + "/queued", { action: "stop-subtasks" }), { stopped: 3 });
    assert.equal(await queued(), null);
    await untilPasses(() => web.post(path + "/runs", { task: "And the changelog", ...start }), { timeout: 20_000 });
    await untilPasses(async () => assert.equal((await adapter.read((await rounds()).at(-1)!)).phase, "completed"), { timeout: 20_000 });
    assert.equal((await rounds()).length, 3, "neither wait started a round");
    assert.equal(told.length, 2);
    return;
  }
  for (const part of Object.values(held)) part.resolve();
  await untilPasses(async () => {
    assert.deepEqual((await parts()).map(part => part.state), ["completed", "completed"]);
    for (const part of ["FIRST_PART", "SECOND_PART", ...(bothSteps ? ["LATER_PART"] : [])]) assert.ok(told.some(messages => messages.includes(part + " is done.")), part + " came back; waiting: " + JSON.stringify(await queued()));
    const last = await adapter.read((await rounds()).at(-1)!);
    assert.equal(last.phase, "completed", last.stop_reason);
    assert.equal(await queued(), null);
  }, { timeout: 40_000 });
  // Whether one round took both up or each had its own, none is held by a step it did not take up.
  for (const run of (await rounds()).slice(1)) { const { phase, stop_reason } = await adapter.read(run); assert.equal(phase, "completed", stop_reason); }
});

test("P1-10: surviving running and queued subagents block Coding archive and are cleanly stopped by runtime end and removeProject", { timeout: 120_000 }, async t => {
  const plugin = builtinPluginUuid("coding");
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("git"), plugin], pluginManifests: [codingManifest], host: { completeText: undefined } });
  const { web, origin, controlToken } = await serveTestHost(t, { home: f.home, host: f.host });
  const patch = async (pathname: string, body: unknown) => {
    const response = await fetch(origin + pathname, {
      method: "PATCH",
      headers: { accept: "application/json", origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const held = { FIRST_PART: Promise.withResolvers<void>(), SECOND_PART: Promise.withResolvers<void>(), THIRD_PART: Promise.withResolvers<void>(), FOURTH_PART: Promise.withResolvers<void>() };
  const writing1 = Promise.withResolvers<void>(), writing2 = Promise.withResolvers<void>();
  t.after(() => { held.FIRST_PART.resolve(); held.SECOND_PART.resolve(); held.THIRD_PART.resolve(); held.FOURTH_PART.resolve(); writing1.resolve(); writing2.resolve(); });
  const started: string[] = [];
  let step1 = 0, step2 = 0, replying1 = false, replying2 = false;
  await recordingTextModel(t, f.home, async body => {
    const user = JSON.stringify(body.messages.filter(one => one.role === "user"));
    const tools = (body.tools as Array<{ name: string }> | undefined)?.map(tool => tool.name) ?? [];
    if (!tools.includes("delegate-work")) {
      const part = (["FIRST_PART", "SECOND_PART", "THIRD_PART", "FOURTH_PART"] as const).find(name => user.includes(name));
      if (!part) return "Check the module";
      started.push(part);
      await held[part].promise;
      return part + " is done.";
    }
    if (user.includes("Run project-removal part")) {
      step2++;
      if (step2 === 1) return reply({ name: "board-open", input: { id: "remove-check", title: "Remove check", onFailure: "block-for-human" } });
      if (step2 <= 3) return reply({ name: "delegate-work", input: { subagent: { tools: ["read"], instruction: step2 === 2 ? "THIRD_PART" : "FOURTH_PART", background: true, idempotencyKey: "p1-10-remove-" + step2 } } });
      if (step2 === 4) return (async function* () { replying2 = true; yield "Handed out"; await writing2.promise; yield " third."; })();
      return "Done.";
    }
    step1++;
    if (step1 === 1) return reply({ name: "board-open", input: { id: "module-check", title: "Module check", onFailure: "block-for-human" } });
    if (step1 <= 3) return reply({ name: "delegate-work", input: { subagent: { tools: ["read"], instruction: step1 === 2 ? "FIRST_PART" : "SECOND_PART", background: true, idempotencyKey: "p1-10-" + step1 } } });
    if (step1 === 4) return (async function* () { replying1 = true; yield "Handed out"; await writing1.promise; yield " both."; })();
    return "Done.";
  }, f.withCatalog);
  limit({ host: f.host }, 1);
  await f.agent.ready;
  const adapter = f.agent.agentHost.adapter("prologue"), base = "/projects/" + f.projectId + "/api/plugins/" + plugin;
  const { session } = await web.post<{ session: { session_id: string } }>(base + "/sessions", {});
  const path = base + "/sessions/" + session.session_id;
  const start = { workspace_id: f.workspaceId, intent: "execute", provider_id: "local-only", model_id: "fixture-model" };
  const { run: { ref } } = await web.post<{ run: { ref: AgentRunRef } }>(path + "/runs", { task: "Run two parts", ...start });
  const parts = () => adapter.subagents!.list(ref);
  await untilPasses(async () => { assert.ok(replying1); assert.deepEqual(started, ["FIRST_PART"]); assert.equal((await parts()).length, 2); }, { timeout: 40_000 });

  // Stop only the parent reply, leaving one running child and one queued child alive.
  assert.deepEqual(await web.post(path + "/control", { kind: "stop", run_id: ref.run_id }), { accepted: true });
  await untilPasses(async () => assert.equal((await adapter.read(ref)).phase, "stopped"), { timeout: 10_000 });
  assert.deepEqual((await parts()).map(part => [part.state, Boolean(part.queued)]), [["running", false], ["running", true]]);

  // 1. Coding archive route must refuse with coding.server.stop-before-archive while subagents are running/queued.
  const refused = await patch(path, { archive: true });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "coding.lifecycle_conflict");
  assert.equal(refused.body.text_key, "coding.server.stop-before-archive");
  assert.deepEqual((await parts()).map(part => [part.state, Boolean(part.queued)]), [["running", false], ["running", true]]);

  // 2. Runtime sessionLifecycle.end (also called by archive/remove/removeProject) stops both running and queued subagents cleanly (`C-09`).
  await adapter.sessionLifecycle!.end({ runtime_id: "prologue", session_id: ref.session_id });
  assert.deepEqual((await parts()).map(part => [part.state, Boolean(part.queued)]), [["cancelled", false], ["cancelled", false]]);
  assert.deepEqual(started, ["FIRST_PART"], "queued child was withdrawn without ever starting");
  assert.equal((await adapter.collaboration!.read(f.projectId, ref.session_id))[0]?.wait, undefined, "no open wait remains after end");
  assert.equal((await adapter.readSession({ runtime_id: "prologue", session_id: ref.session_id })).runs.length, 1, "ending did not start a follow-up round");

  // 3. Once no active/queued subagents remain, Coding archive succeeds cleanly.
  const archived = await patch(path, { archive: true });
  assert.equal(archived.status, 200);
  assert.equal((archived.body.session as { archived: boolean }).archived, true);

  // 4. removeProject also drains surviving running and queued subagents across project conversations before purging.
  const { session: session2 } = await web.post<{ session: { session_id: string } }>(base + "/sessions", {});
  const path2 = base + "/sessions/" + session2.session_id;
  const { run: { ref: ref2 } } = await web.post<{ run: { ref: AgentRunRef } }>(path2 + "/runs", { task: "Run project-removal part", ...start });
  await untilPasses(async () => { assert.ok(replying2); assert.ok(started.includes("THIRD_PART")); assert.equal((await adapter.subagents!.list(ref2)).length, 2); }, { timeout: 40_000 });
  assert.deepEqual(await web.post(path2 + "/control", { kind: "stop", run_id: ref2.run_id }), { accepted: true });
  await untilPasses(async () => assert.equal((await adapter.read(ref2)).phase, "stopped"), { timeout: 10_000 });
  assert.deepEqual((await adapter.subagents!.list(ref2)).map(part => [part.state, Boolean(part.queued)]), [["running", false], ["running", true]]);
  await adapter.sessionLifecycle!.removeProject(f.projectId);
  held.THIRD_PART.resolve();
  held.FOURTH_PART.resolve();
  assert.ok(!started.includes("FOURTH_PART"), "queued child was withdrawn before purge and never started");
  assert.equal(await adapter.sessionLifecycle!.readOwner!({ runtime_id: "prologue", session_id: ref2.session_id }), undefined, "project session index was purged cleanly");
  assert.equal((await adapter.collaboration!.read(f.projectId, ref2.session_id))[0]?.wait, undefined, "no open wait remains after removeProject");
});

test("P2-2a: stop-subtasks cancels an older background_subtasks wait even when a newer non-subtask wait sits above it", { timeout: 120_000 }, async t => {
  const plugin = builtinPluginUuid("coding");
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("git"), plugin], pluginManifests: [codingManifest], host: { completeText: undefined } });
  const { web } = await serveTestHost(t, { home: f.home, host: f.host });
  const held = Promise.withResolvers<void>(), writing = Promise.withResolvers<void>();
  t.after(() => { held.resolve(); writing.resolve(); });
  let step = 0, round2Step = 0, replying = false, childStarted = false;
  await recordingTextModel(t, f.home, async body => {
    const user = JSON.stringify(body.messages.filter(one => one.role === "user"));
    const tools = (body.tools as Array<{ name: string }> | undefined)?.map(tool => tool.name) ?? [];
    if (tools.includes("board-wait") && user.includes("Arm non-subtask wait")) {
      round2Step++;
      const boardId = /Conversation board: ([\w-]+)/u.exec(JSON.stringify(body.messages))![1]!;
      if (round2Step === 1) return reply({ name: "board-open", input: { id: "other-step", title: "Other step", onFailure: "block-for-human" } });
      if (round2Step === 2) return reply({ name: "board-plan", input: { board: boardId, nodes: [{ id: "blocker-step", title: "Blocker step" }] } });
      if (round2Step === 3) return reply({ name: "board-wait", input: { on: [{ kind: "node", board: boardId, node: "blocker-step" }], until: "settled", onFailure: "continue", reason: "Waiting on blocker step" } });
      return "Waiting on blocker step.";
    }
    if (!tools.includes("delegate-work")) {
      if (user.includes("BG_PART")) {
        childStarted = true;
        await held.promise;
        return "BG_PART done.";
      }
      return "Session title";
    }
    step++;
    if (step === 1) return reply({ name: "board-open", input: { id: "module-check", title: "Module check", onFailure: "block-for-human" } });
    if (step === 2) return reply({ name: "delegate-work", input: { subagent: { tools: ["read"], instruction: "BG_PART", background: true, idempotencyKey: "bg-only" } } });
    if (step === 3) return (async function* () { replying = true; yield "Delegated"; await writing.promise; yield " part."; })();
    return "Done.";
  }, f.withCatalog);
  limit({ host: f.host }, 1);
  await f.agent.ready;
  const adapter = f.agent.agentHost.adapter("prologue"), base = "/projects/" + f.projectId + "/api/plugins/" + plugin;
  const { session } = await web.post<{ session: { session_id: string } }>(base + "/sessions", {});
  const path = base + "/sessions/" + session.session_id;
  const start = { workspace_id: f.workspaceId, intent: "execute", provider_id: "local-only", model_id: "fixture-model" };
  const { run: { ref } } = await web.post<{ run: { ref: AgentRunRef } }>(path + "/runs", { task: "Start background part", ...start });
  const parts = () => adapter.subagents!.list(ref);
  await untilPasses(async () => { assert.ok(replying && childStarted); assert.equal((await parts()).length, 1); }, { timeout: 40_000 });
  assert.deepEqual(await web.post(path + "/control", { kind: "stop", run_id: ref.run_id }), { accepted: true });
  await untilPasses(async () => assert.equal((await adapter.read(ref)).phase, "stopped"), { timeout: 10_000 });
  const bgWaitId = await untilPasses(async () => {
    const view = (await adapter.collaboration!.read(f.projectId, ref.session_id))[0];
    assert.ok(view?.wait?.background_subtasks);
    return view.wait.wait_id;
  }, { timeout: 10_000 });

  // Send Round 2 beside the open background_subtasks wait; Round 2 arms a newer non-subtask board-wait above it.
  await untilPasses(() => web.post(path + "/runs", { ...start, intent: "execute", task: "Arm non-subtask wait" }), { timeout: 20_000 });
  const newerWaitId = await untilPasses(async () => {
    const runs = (await adapter.readSession({ runtime_id: "prologue", session_id: ref.session_id })).runs;
    assert.equal(runs.length, 2);
    assert.equal((await adapter.read(runs[1]!)).phase, "completed");
    const view = (await adapter.collaboration!.read(f.projectId, ref.session_id))[0];
    assert.ok(view?.wait && view.wait.wait_id !== bgWaitId && !view.wait.background_subtasks);
    assert.equal(view.waits?.length, 2, "collaboration.read exposes both open waits");
    return view.wait.wait_id;
  }, { timeout: 20_000 });

  // stop-subtasks must still find and cancel the older background_subtasks wait beneath the newer non-subtask wait.
  assert.deepEqual(await web.post(path + "/queued", { action: "stop-subtasks" }), { stopped: 1 });
  await untilPasses(async () => assert.deepEqual((await parts()).map(part => part.state), ["cancelled"]), { timeout: 10_000 });
  const after = (await adapter.collaboration!.read(f.projectId, ref.session_id))[0];
  assert.equal(after?.wait?.wait_id, newerWaitId, "newer non-subtask wait remains open");
  assert.equal(after?.waits, undefined, "older background_subtasks wait was cancelled");
  assert.equal((await adapter.readSession({ runtime_id: "prologue", session_id: ref.session_id })).runs.length, 2, "stopping subtasks started no follow-up round");
  const sessionView = await web.get<{ session: { state: string; queued: { wait_id: string } | null } }>(path);
  assert.equal(sessionView.session.queued?.wait_id, newerWaitId);
  const stateView = await web.get<{ sessions: Array<{ session_id: string; state: string; queued?: { wait_id: string } }> }>(base + "/state");
  const observed = stateView.sessions.find(entry => entry.session_id === session.session_id);
  assert.equal(observed?.state, "queued");
  assert.equal(observed?.queued?.wait_id, newerWaitId);
});
