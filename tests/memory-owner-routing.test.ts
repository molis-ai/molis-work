import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService, molisWorkHostProjectReference, workspaceRefFor } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PERMISSIONS, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { pluginReadsKind } from "@molis-ai/molis-work-service-memory";
import { projectGuidanceActions } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { grantMcpAction } from "@molis-ai/molis-work-test-kit/local-host-http";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { memorySelectionAnswer } from "./fixtures/memory-selection-answer.js";
import { isKnowledgeOrganize } from "./fixtures/knowledge-organize.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { compactionAnswer, toolField, untilSetup } from "./fixtures/connector-assistant-model.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { changeMemoryPrefs } from "./fixtures/memory-prefs.js";

// These are engineering checks of the existing public owners, grants, reviews and final SDK requests.
// The loopback Provider deliberately chooses every tool. This does NOT measure a real model's routing,
// Skill authoring, subjective reply quality, MEM-41–44 scope, paid-model quality or user acceptance.
const RULE = "OWNER_RULE_PNPM：本项目始终使用 pnpm 安装依赖。";
const PREF = "OWNER_PREF_CONCISE：回答先给简短结论。";
const BACKGROUND = "OWNER_REF_STUDIO：项目主要服务小型设计工作室。";
const OLD_BACKGROUND = "OWNER_REF_STUDIO：项目主要服务独立设计师。";
/** The person's correction as they typed it: a `remember` of the background line in it keeps this whole message (spoken.ts, decisions 90/91, #2798). */
const CORRECTION = "纠正背景为：" + BACKGROUND + "\n将旧规矩移到项目长期说明，并停用记忆副本。";
const METHOD = "OWNER_METHOD_RESEARCH：竞品研究依次收集来源、核对、比较。";
const ONCE = "OWNER_ONCE_NPM：今天只试一次 npm。";
/** The project's guidance is the platform's since batch 44 (contract-design §9). */
const guidanceProvider = "system.project-guidance";
const coding = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
type ModelRequest = CodingProviderRequest & { system?: unknown; tools?: Array<{ name: string; description?: string }> };
type ModelStep = (request: ModelRequest) => { name: string; input: unknown } | string | Promise<{ name: string; input: unknown } | string>;
const instructionText = (request: ModelRequest) => JSON.stringify(request.system ?? []);
const materialText = (request: ModelRequest) => JSON.stringify(request.messages);
const guidanceCall = (capability_id: string, input: unknown, write = false) => ({ name: write ? "change-capability" : "read-capability",
  input: { capability_id, provider_id: guidanceProvider, input } });
/** Only the person writes project guidance; the Assistant proposes it, without a review in the conversation (user 2026-12-06). */
const proposeCall = (input: unknown) => ({ name: "change-reversible", input: { capability_id: "projects.guidance.propose", provider_id: guidanceProvider, input } });
const proposeInput = (key: string) => ({ action: "add" as const, kind: "constraint" as const, content: RULE, reason: "项目持续协作约定", idempotency_key: key });

/** One real product Home and loopback Provider, shared by Assistant/Coding; reopening replaces the actual Host. */
async function ownerFixture(t: TestContext) {
  const script: ModelStep[] = [], seen: ModelRequest[] = [];
  const f = await codingProductHost(t, async given => {
    const request = given as ModelRequest, snapshot = compactionAnswer(request);
    if (snapshot !== undefined) return cogniaScriptedResponse(undefined, snapshot);
    const selection = memorySelectionAnswer(request);
    if (selection) return cogniaScriptedResponse({ name: "submit_answer", input: selection });
    // Automatic extraction has its own registered structured prompt; no incidental learning is scripted here.
    const last = request.messages.at(-1)?.content;
    const text = typeof last === "string" ? last : Array.isArray(last) ? last.map(block => block.text ?? "").join("\n") : "";
    const fenced = extractFencedMaterials(text)?.data as { sources?: unknown; destinations?: unknown } | undefined;
    if (fenced && Array.isArray(fenced.sources) && Array.isArray(fenced.destinations)) return cogniaScriptedResponse({ name: "submit_answer", input: { drafts: [] } });
    seen.push(request);
    const step = script.shift(); assert.ok(step, "only the declared main-task Provider calls may run");
    try {
      const next = await step(request);
      return cogniaScriptedResponse(typeof next === "string" ? undefined : next, typeof next === "string" ? next : "");
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code) ? error.code : undefined;
      t.diagnostic(JSON.stringify({ provider_script_step: seen.length, error_type: error instanceof Error ? error.constructor.name : typeof error, code }));
      throw error;
    }
  });
  let host = f.host, web = f.web, closeReopened: (() => Promise<void>) | undefined;
  const reference = (project = f.project) => molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const person = (project = f.project) => bindActionClient(host.actionClient(reference(project)), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id, permissions: [...MEMORY_PERMISSIONS, "goals:read", "goals:write", "projects:guidance-read", "projects:guidance"],
    user_action: { source: "management" as const, conversation_ref: "test://owner-routing", message_ref: randomUUID() } }));
  const assistant = async (text: string, steps: ModelStep[], options: { work_id?: string; project?: typeof f.project | null; decisions?: Array<"approve" | "reject">; expected_failure?: "memory-taken-back" } = {}) => {
    assert.equal(script.length, 0); const before = seen.length; script.push(...steps);
    const project = options.project === undefined ? f.project : options.project;
    const prefix = project ? `/projects/${project.project_id}` : "";
    const sent = await web.post<AssistantSendResult>(prefix + "/api/assistant/send", { text, request_id: randomUUID(),
      ...(options.work_id ? { work_id: options.work_id } : { scope: project?.project_id ?? PERSONAL_SPACE_PROJECT_ID }) });
    if (options.work_id !== undefined) assert.equal(sent.work.work_id, options.work_id, "the public Send continues the requested Work");
    const decisions = [...(options.decisions ?? [])], decided = new Set<string>();
    let failedRun: AgentRunView | undefined;
    const view = await untilSetup(async () => {
      const current = await web.get<AssistantWorkView>(`${prefix}/api/assistant/works/${sent.work.work_id}`);
      for (const review of current.reviews) if (!decided.has(review.review_id)) {
        const decision = decisions.shift(); assert.ok(decision, `unexpected review: ${review.summary}`); decided.add(review.review_id);
        await web.post(`${prefix}/api/assistant/works/${sent.work.work_id}/reviews/${review.review_id}`, { decision, version: review.version });
      }
      if (current.work.state === "failed" && options.expected_failure === "memory-taken-back") {
        const round = current.rounds.at(-1); assert.ok(round && current.work.session_id);
        const system = ensureSystemAgentService(host, f.home); await system.ready;
        failedRun = await system.agentHost.adapter("prologue").read({ session_id: current.work.session_id, run_id: round.run_id });
        assert.equal(failedRun.phase, "failed"); assert.match(failedRun.stop_reason ?? "", /A memory this round looked up was taken back/);
        assert.equal(failedRun.stop_category, "interrupted");
        assert.equal(round.stop_reason, readWorkbenchText("workbench.assistant-stop.interrupted", "zh"));
        assert.notEqual(round.stop_reason, failedRun.stop_reason, "the public reply keeps the runtime diagnostic private");
        return current;
      }
      assert.notEqual(current.work.state, "failed", JSON.stringify(current));
      if (current.work.state === "completed") assert.equal(options.expected_failure, undefined, "this exact revoked Context must fail, not dispatch another response");
      return current.work.state === "completed" ? current : undefined;
    }, "Assistant's real public work completes");
    assert.equal(script.length, 0); assert.equal(decisions.length, 0);
    return { view, requests: seen.slice(before), failedRun };
  };
  const codingRound = async (steps: ModelStep[], actions: Array<ActionReference & { provider_id: string }>, decisions: Array<"approve" | "reject"> = [], task = "核对项目长期说明与记忆参考资料。") => {
    assert.equal(script.length, 0); const before = seen.length; script.push(...steps);
    for (const action of actions) await grantMcpAction(web, { clientId: "agent:prologue", projectId: f.project.project_id, action });
    const prefix = `/projects/${f.project.project_id}`;
    const created = await web.post<{ session: { session_id: string } }>(prefix + coding + "/sessions", {});
    const started = await web.post<{ run: AgentRunView }>(`${prefix}${coding}/sessions/${created.session.session_id}/runs`, {
      task, intent: decisions.length ? "execute" : "discuss", workspace_id: f.workspaceId,
      provider_id: "fixture", model_id: "fixture-model",
    });
    const system = ensureSystemAgentService(host, f.home), adapter = system.agentHost.adapter("prologue");
    const pending = [...decisions], decided = new Set<string>();
    const view = await untilSetup(async () => {
      for (const review of system.agentHost.reviews.list(f.project.project_id, "pending")) if (!decided.has(review.review_id)) {
        const decision = pending.shift(); assert.ok(decision, "unexpected Coding write review"); decided.add(review.review_id);
        await system.agentHost.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision });
      }
      const current = await adapter.read(started.run.ref);
      assert.ok(!["failed", "cancelled"].includes(current.phase), JSON.stringify(current));
      return current.phase === "completed" ? current : undefined;
    }, "Coding's real public Run completes");
    assert.equal(script.length, 0); assert.equal(pending.length, 0);
    return { view, requests: seen.slice(before) };
  };
  const reopen = async () => {
    assert.equal(script.length, 0); await f.close();
    let withCatalog: ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]>;
    host = new MolisWorkLocalHost({ homeDirectory: f.home,
      workspacesFor: projectId => withCatalog({ homeDirectory: f.home }, catalog => catalog.listWorkspaceDirectory(projectId)),
      workspaceFor: projectId => withCatalog({ homeDirectory: f.home }, catalog => workspaceRefFor(catalog, projectId)),
    });
    withCatalog = host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
    const served = await serveTestHost(null, { home: f.home, host }); web = served.web;
    closeReopened = async () => { await served.close(); await host.close(); };
  };
  return { ...f, get host() { return host; }, get providerCalls() { return f.providerRequests.length; }, person, assistant, codingRound, reopen, closeCurrent: async () => { await closeReopened?.(); } };
}

/** Since the user's 2026-11-12 decision (BL-1073) every plugin reads the project's approved facts by default; no configuration is needed. */
async function allowCodingFacts(f: Awaited<ReturnType<typeof ownerFixture>>) {
  const readers = await f.person().invoke(memoryActions.readers, { scope: "project" });
  assert.equal(readers.plugins, true, "plugins may use the project's memories by default");
  assert.equal(readers.plugin["4195638c-0ef3-4d89-9f95-e97baad5e8c8"], undefined, "the person set nothing for Coding");
  const project = f.project.project_id;
  assert.ok(pluginReadsKind("fact", [project], project), "a plugin's AI reads the project's approved facts");
  assert.equal(pluginReadsKind("fact", ["*"], project), false, "personal facts stay out of every plugin's reading");
}

/** A change of the project guidance as a Coding round makes it: through the gateway, which finds the action in the round's own grants. */
function changeGuidance(capability_id: string, input: unknown) {
  return { name: "change-capability", input: { capability_id, provider_id: guidanceProvider, input } };
}

async function assertConsumption(f: Awaited<ReturnType<typeof ownerFixture>>, wanted: string, absent?: string) {
  // A request is read as JSON text, and a recalled memory is a JSON line inside it: a reference is looked for as it is written at either
  // depth (a line break as \n or \\n).
  const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
  const carries = (seen: string, text: string) => [text, inJson(text), inJson(inJson(text))].some(form => seen.includes(form));
  const own = await f.assistant("核对本项目约定与参考资料。", [() => ({ name: "list-memories", input: { card_id: "unfiled" } }), request => {
    assert.match(instructionText(request), new RegExp(RULE));
    assert.ok(carries(materialText(request), wanted)); assert.ok(materialText(request).includes("memory-recall"));
    assert.ok(!materialText(request).includes(RULE), "project instructions have no live Memory duplicate");
    assert.ok(!carries(instructionText(request), wanted), "reference memory is data, never a project instruction");
    if (absent) assert.ok(!carries(materialText(request), absent));
    return "已核对当前项目规则和参考资料。";
  }]);
  assert.ok(own.view.rounds.at(-1)?.memories_used?.used.some(item => item.text === wanted));
  for (const project of [f.other, null]) await f.assistant("核对当前范围资料。", [() => ({ name: "list-memories", input: { card_id: "unfiled" } }), request => {
    assert.ok(!instructionText(request).includes(RULE)); assert.ok(!materialText(request).includes(RULE));
    // All references passed to this helper are project-scoped. Personal preferences are checked separately.
    assert.ok(!carries(materialText(request), wanted)); return "这个范围没有该项目的资料。";
  }], { project });
  const reference = (await f.person().invoke(memoryActions.list, { spaces: [f.project.project_id] })).items.find(item => item.state === "active" && item.text === wanted);
  assert.ok(reference);
  // A real task asks about the topic, without supplying the stored answer, marker or ID. Coding's production recall supplies it.
  const task = "为本项目准备介绍，先核对服务对象与长期约定。";
  assert.doesNotMatch(task, /OWNER_/);
  for (const answer of [wanted, absent, reference.memory_id]) if (answer) assert.ok(!task.includes(answer));
  const codingRun = await f.codingRound([request => {
    assert.ok(instructionText(request).includes(RULE)); assert.ok(carries(materialText(request), wanted));
    assert.ok(!materialText(request).includes(RULE), "Coding receives rules only from the Goals project layer");
    assert.ok(materialText(request).includes("memory-recall")); assert.ok(!carries(instructionText(request), wanted));
    if (absent) assert.ok(!carries(materialText(request), absent));
    const recalled = request.messages.flatMap(message => {
      const texts = typeof message.content === "string" ? [message.content] : message.content.filter(block => block.type === "text").map(block => block.text ?? "");
      return texts.flatMap(text => text.split("\n").filter(line => line.startsWith('{"source":"memory-recall"')).map(line => JSON.parse(line)));
    }).filter(item => item.text === wanted);
    assert.equal(recalled.length, 1, "one canonical reference supplies this background fact");
    // A gateway round can address a memory (the Memory actions are in its directory), so the value arrives with its identity (BL-1073).
    assert.ok(JSON.stringify(recalled[0].memory).includes(reference.memory_id), "the identity is the canonical one");
    return "已按长期说明核对记忆参考资料。";
  }], [], [], task);
  const receipt = codingRun.view.memory_recalled; assert.ok(receipt, "real Run retains a recall receipt");
  assert.ok(receipt.injected?.some(item => item.memory_id === reference.memory_id && item.version === reference.version));
  assert.ok(receipt.contexts?.some(context => context.status === "response-observed"
    && context.references.some(item => item.memory_id === reference.memory_id && item.version === reference.version)), "the final observed dispatch confirms the current canonical version");
}

test("existing owners: mixed Assistant save keeps candidate/confirmation/unavailable separate; Coding can select the same Goals write; reopen preserves data layers and scope", { timeout: 120_000 }, async t => {
  const f = await ownerFixture(t);
  try {
    const manager = f.person(), original = [PREF, RULE, ONCE, METHOD].join("\n"), input = proposeInput("owner-mixed-rule");
    await changeMemoryPrefs(manager, { scope: "personal", preset: "reviewed" });
    await changeMemoryPrefs(manager, { scope: "project", preset: "reviewed" });
    await allowCodingFacts(f);
    const catalog = await f.web.get<{ capabilities: Array<{ capability_id: string }> }>(`/projects/${f.project.project_id}/api/assistant/capabilities`);
    // S-skill-authoring: the Assistant has no write to Skills at all (decision 70): no capability that saves a Skill, keeps its known
    // answers, tries or revises it, or writes a method is offered to it.
    const skillWrite = /skill.*(create|update|save)|method.*(create|update)|^skills\.(authored|cases|trials|sources|lineage)\./i;
    assert.ok(!catalog.capabilities.some(item => skillWrite.test(item.capability_id)), "the Assistant writes no Skill, known answer or method");
    const mixed = await f.assistant(original, [
      () => ({ name: "find-capabilities", input: { page_size: 8 } }),
      () => guidanceCall("projects.guidance.read", {}),
      // The message mixes four things and asks to keep none of them, so the Assistant suggests the preference rather than keeping it: a
      // `remember` of a line found in the person's message keeps that whole message as theirs (spoken.ts, decisions 90/91, #2798).
      () => ({ name: "suggest-memory", input: { text: PREF, why: "用户在这条消息里说了回答方式", applies: "回答用户的问题时" } }),
      request => { assert.equal(toolField(request.messages, "memory_id"), undefined, "nothing was kept"); assert.equal(typeof toolField(request.messages, "candidate_id"), "string"); return proposeCall(input); },
      request => {
        assert.equal(typeof toolField(request.messages, "proposal_id"), "string", "the rule waits as a proposal");
        return { name: "find-capabilities", input: { page_size: 8 } };
      },
      request => {
        assert.equal(typeof toolField(request.messages, "found"), "number", "the Skill query really returned a directory result");
        const capabilities = toolField(request.messages, "capabilities");
        // No Skill write may be found (S-skill-authoring).
        assert.ok(Array.isArray(capabilities));
        assert.ok(capabilities.every(item => !skillWrite.test(String(item.capability_id))));
        return "偏好待你认可；项目规则已提议，等你在项目说明页确认；方法未保存（没有创作能力）；今天的要求只留本次会话。";
      },
    ]);
    assert.match(JSON.stringify(mixed.view.rounds), /偏好待你认可/);
    const proposed = await manager.invoke(projectGuidanceActions.read, {});
    assert.deepEqual(proposed.entries, [], "a proposal is not in force");
    assert.equal(proposed.proposals.length, 1);
    // The person dismisses it: nothing is written.
    await manager.invoke(projectGuidanceActions.decide, { proposal_id: proposed.proposals[0]!.proposal_id, decision: "dismiss" });
    assert.deepEqual((await manager.invoke(projectGuidanceActions.read, {})).entries, []);
    assert.deepEqual((await manager.invoke(memoryActions.list, {})).items, []);
    const pending = (await manager.invoke(memoryActions.candidates, {})).candidates;
    assert.equal(pending.length, 1); assert.equal(pending[0]!.text, PREF); assert.equal(pending[0]!.state, "pending");
    const accepted = await manager.invoke(memoryActions.accept, { candidate_id: pending[0]!.candidate_id, expected_version: pending[0]!.version });
    assert.equal(accepted.memory?.text, PREF);
    // Suggested in the project's work, so it is used there; the person makes it used everywhere.
    assert.deepEqual(accepted.memory?.spaces, [f.project.project_id]);
    await manager.invoke(memoryActions.change, { memory_id: accepted.memory!.memory_id, expected_version: accepted.memory!.version, action: "spaces", spaces: ["*"] });
    await f.assistant("确认将这条保存为本项目长期说明：" + RULE, [() => guidanceCall("projects.guidance.read", {}),
      () => proposeCall(proposeInput("owner-mixed-rule-again")), request => {
        assert.equal(typeof toolField(request.messages, "proposal_id"), "string"); return "已提议，请在项目说明页采用。";
      }]);
    const acceptedGuidance = await manager.invoke(projectGuidanceActions.decide, { proposal_id: (await manager.invoke(projectGuidanceActions.read, {})).proposals[0]!.proposal_id, decision: "accept" });
    assert.equal(acceptedGuidance.applied, "add");
    const saved = await manager.invoke(projectGuidanceActions.read, {}); assert.equal(saved.entries.length, 1); assert.equal(saved.proposals.length, 0);
    // Coding has its own actor and cannot write the person's guidance either: it proposes, and the guidance in force stays as it was.
    const write = { capability_id: projectGuidanceActions.propose.capability_id, provider_id: guidanceProvider };
    await f.codingRound([() => changeGuidance(projectGuidanceActions.propose.capability_id, proposeInput("coding-rule")), request => {
      assert.equal(typeof toolField(request.messages, "proposal_id"), "string");
      return "已提议同一条说明，等你确认。";
    }], [write], ["approve"]);
    const afterCoding = await manager.invoke(projectGuidanceActions.read, {});
    assert.deepEqual([afterCoding.entries, afterCoding.revisions], [saved.entries, saved.revisions], "a proposal leaves the guidance in force as it was");
    await manager.invoke(projectGuidanceActions.decide, { proposal_id: afterCoding.proposals[0]!.proposal_id, decision: "dismiss" });
    assert.deepEqual(await manager.invoke(projectGuidanceActions.read, {}), saved);
    await manager.invoke(memoryActions.write, { kind: "fact", text: BACKGROUND, classification: { scenes: ["common"], lifecycle: "long-term" } });
    const all = (await manager.invoke(memoryActions.list, {})).items;
    assert.ok(all.every(item => ![RULE, ONCE, METHOD].includes(item.text)), "no fallback storage for rejected rules, methods or one-off choices");
    await f.reopen();
    assert.deepEqual(await f.person().invoke(projectGuidanceActions.read, {}), saved);
    await assertConsumption(f, BACKGROUND);
    await f.assistant("显式查看我的偏好。", [() => ({ name: "list-memories", input: { card_id: "unfiled" } }), request => {
      assert.ok(materialText(request).includes(PREF)); assert.ok(!instructionText(request).includes(PREF)); return "个人偏好仍是参考资料。";
    }], { project: null });
  } finally { await f.closeCurrent(); }
});

test("existing owners: correction reports partial success, refuses revoked memory change, retries the original Goals request and leaves no active duplicate after reopen", { timeout: 120_000 }, async t => {
  const f = await ownerFixture(t);
  try {
    const manager = f.person();
    await changeMemoryPrefs(manager, { scope: "project", preset: "reviewed" });
    await allowCodingFacts(f);
    const classification = { scenes: ["common"], lifecycle: "long-term" as const };
    const background = await manager.invoke(memoryActions.write, { kind: "fact", text: OLD_BACKGROUND, classification });
    const mistake = await manager.invoke(memoryActions.write, { kind: "convention", text: RULE, classification });
    assert.ok(background.memory && mistake.memory);
    const oldId = background.memory.memory_id, wrongId = mistake.memory.memory_id, input = proposeInput("owner-correction-original");
    let callsAtRevocation = 0;
    const assertRevokedWindow = () => {
      assert.ok(callsAtRevocation > 0);
      let allowed = 0, withGoalsRule = 0;
      for (const raw of f.providerRequests.slice(callsAtRevocation)) {
        assert.ok(isKnowledgeOrganize(raw), "only the registered independent Knowledge request may follow Assistant Memory revocation");
        const body: unknown = JSON.parse(raw);
        const strings = (value: unknown): string[] => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
        const text = JSON.stringify(body) + "\n" + strings(body).join("\n");
        for (const marker of [OLD_BACKGROUND, oldId, wrongId]) assert.ok(!text.includes(marker), "Knowledge cannot carry revoked Memory text or identity");
        assert.ok(!/"source"\s*:\s*"memory-recall"|"memory"\s*:\s*\{/.test(text), "Knowledge cannot carry a Memory recall wrapper or reference");
        if (text.includes(RULE)) withGoalsRule++;
        allowed++;
      }
      assert.equal(f.providerCalls - callsAtRevocation, allowed, "the complete Provider total includes exactly the independently allowed requests");
      t.diagnostic(JSON.stringify({ provider_total: f.providerCalls, at_revocation: callsAtRevocation, allowed_knowledge: allowed, with_goals_rule: withGoalsRule }));
    };
    const partial = await f.assistant(CORRECTION, [
      () => ({ name: "list-memories", input: { card_id: "unfiled" } }), request => {
        assert.ok(materialText(request).includes(oldId) && materialText(request).includes(OLD_BACKGROUND));
        return { name: "remember", input: { text: BACKGROUND, said: CORRECTION, kind: "fact", replaces: oldId } };
      },
      request => { assert.equal(typeof toolField(request.messages, "candidate_id"), "string"); return guidanceCall("projects.guidance.read", {}); },
      () => proposeCall(input),
      async request => {
        assert.equal(typeof toolField(request.messages, "proposal_id"), "string");
        // The person withdraws actual Assistant access after list/write but before the next tool is dispatched.
        await manager.invoke(memoryActions.saveReader, { scope: "project", reader: "assistant", allowed: false });
        callsAtRevocation = f.providerCalls;
        return { name: "forget-memory", input: { memory_id: wrongId } };
      },
    ], { expected_failure: "memory-taken-back" });
    assertRevokedWindow();
    const raw = partial.failedRun; assert.ok(raw);
    // Re-read the same failed round in the viewer's language without resuming it.
    const original = partial.view.rounds.at(-1)!;
    for (const locale of ["en", "ja"] as const) {
      const result = await f.call<AssistantWorkView>(f.project.project_id, `/api/assistant/works/${partial.view.work.work_id}`, undefined, locale);
      assert.equal(result.status, 200);
      const stopped = result.body.rounds.at(-1); assert.ok(stopped);
      assert.equal(stopped.run_id, original.run_id);
      assert.equal(stopped.phase, "failed");
      assert.equal(stopped.stop_reason, readWorkbenchText("workbench.assistant-stop.interrupted", locale));
      assert.notEqual(stopped.stop_reason, original.stop_reason);
    }
    assertRevokedWindow();
    const forget = raw.activity.filter(item => item.name === "forget-memory"), remember = raw.activity.filter(item => item.name === "remember");
    assert.equal(forget.length, 1); assert.equal(remember.length, 1);
    assert.equal(forget[0]!.output_truncated, false); assert.ok(forget[0]!.output);
    assert.match(forget[0]!.output, /No tool call was made/, "the change it asked for next is refused with the round");
    assert.equal(remember[0]!.output_truncated, false); assert.ok(remember[0]!.output);
    const held = JSON.parse(remember[0]!.output); assert.equal(held.memory_id, ""); assert.equal(typeof held.candidate_id, "string");
    const shown = partial.view.rounds[0]!.activity;
    assert.ok(shown.some(item => item.verb === "memory-suggest" && item.state === "completed" && item.target === ""));
    assert.ok(shown.some(item => item.verb === "memory-forget" && item.state === "failed"));
    assert.ok(!shown.some(item => item.verb === "memory-keep" && item.state === "completed"));
    const waiting = (await manager.invoke(projectGuidanceActions.read, {})).proposals; assert.equal(waiting.length, 1);
    await manager.invoke(projectGuidanceActions.decide, { proposal_id: waiting[0]!.proposal_id, decision: "accept" });
    const beforeRetry = await manager.invoke(projectGuidanceActions.read, {}); assert.equal(beforeRetry.entries.length, 1);
    assert.equal(beforeRetry.entries[0]!.content, RULE);
    const originals = (await manager.invoke(memoryActions.list, {})).items;
    const unchangedRule = originals.find(item => item.memory_id === wrongId), unchangedBackground = originals.find(item => item.memory_id === oldId);
    assert.ok(unchangedRule && unchangedBackground);
    assert.deepEqual([unchangedRule.state, unchangedRule.version, unchangedRule.text], ["active", mistake.memory.version, RULE]);
    assert.deepEqual([unchangedBackground.state, unchangedBackground.version, unchangedBackground.text], ["active", background.memory.version, OLD_BACKGROUND]);
    const candidate = (await manager.invoke(memoryActions.candidates, {})).candidates.find(item => item.candidate_id === held.candidate_id); assert.ok(candidate);
    assert.equal(candidate.text, CORRECTION, "the replacement waits as the person's whole message"); assert.equal(candidate.state, "pending");
    assertRevokedWindow();
    const correction = await manager.invoke(memoryActions.accept, { candidate_id: candidate.candidate_id, expected_version: candidate.version, expected_target_version: unchangedBackground.version });
    assert.equal(correction.memory?.text, CORRECTION);
    assertRevokedWindow();
    await manager.invoke(memoryActions.saveReader, { scope: "project", reader: "assistant", allowed: true });
    assertRevokedWindow();
    const retried = await f.assistant("保留已保存的项目说明，继续原请求，停用那份旧记忆。", [
      () => ({ name: "list-memories", input: { card_id: "unfiled" } }), request => {
        assert.ok(materialText(request).includes(wrongId) && materialText(request).includes(RULE)); return proposeCall(input);
      },
      request => { assert.equal(toolField(request.messages, "replayed"), true); return { name: "forget-memory", input: { memory_id: wrongId } }; },
      request => { assert.equal(toolField(request.messages, "forgotten"), true); return "规矩保留在项目长期说明，旧记忆已停用；背景更正已由你认可。可分别在项目长期说明和记忆设置纠正。"; },
    ], { work_id: partial.view.work.work_id });
    assert.equal(retried.view.work.work_id, partial.view.work.work_id);
    assert.equal(retried.view.work.session_id, partial.view.work.session_id);
    assert.equal(retried.view.rounds.length, partial.view.rounds.length + 1);
    assert.ok(!partial.view.rounds.some(round => round.run_id === retried.view.rounds.at(-1)!.run_id), "continuing the original Work starts a new Run in its original Session");
    assert.deepEqual(await manager.invoke(projectGuidanceActions.read, {}), beforeRetry, "the same idempotency key replays the original proposal and adds no new one");
    const items = (await manager.invoke(memoryActions.list, {})).items;
    assert.equal(items.find(item => item.memory_id === wrongId)?.state, "disabled");
    assert.equal(items.filter(item => item.state === "active" && item.text === CORRECTION).length, 1);
    assert.equal(items.filter(item => item.state === "active" && item.text === RULE).length, 0);
    await f.reopen();
    assert.deepEqual(await f.person().invoke(projectGuidanceActions.read, {}), beforeRetry);
    assert.equal((await f.person().invoke(memoryActions.list, {})).items.find(item => item.memory_id === wrongId)?.state, "disabled");
    // Compare the actual repeated body, not RULE itself: RULE belongs exactly once in the project layer now.
    await assertConsumption(f, CORRECTION, OLD_BACKGROUND);
  } finally { await f.closeCurrent(); }
});
