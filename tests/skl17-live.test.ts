import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { assistantRoundActions, assistantServiceFor } from "@molis-ai/molis-work-app-local-host/testing";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assistantMethod } from "@molis-ai/molis-work-contracts/services/assistant";
import { hostMethodInstallId } from "../apps/local-host/dist/agent-definitions/host-methods.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILLS_PERMISSIONS, SKILLS_PROVIDER_ID, skillAutoChars, skillCatalogActions,
  type SkillBodyReadAnswer, type SkillCatalogEntry, type SkillPick } from "@molis-ai/molis-work-contracts/services/skills";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { packageAuthor } from "./fixtures/code-package.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { CONTENT_PLUGIN_ID, contentBundle } from "./fixtures/content-package.js";
import { asideReply } from "./fixtures/background-calls.js";
import { installedPackageHost } from "./fixtures/installed-package-host.js";
import { observeRoundCatalog, roundCatalogResult, roundPointers } from "./fixtures/round-parts.js";
import { testProjectReference } from "./fixtures/test-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// Local only. Use SKL17_STUB=1 for a closed loop with no external requests or credentials.
const stub = process.env.SKL17_STUB === "1";
const model = process.env.LIVE_MODEL ?? "MiniMax-M3";
const facts = "客户反馈导入太慢，林悦答应周五给出优化方案。";
const task = (signed: string) => `帮我把客户试用复盘会整理成会议纪要。客户${signed}签署保密协议。${facts}`;
type Scenario = { id: string; text: string; expectRead: boolean; named?: boolean };
const scenarios: Scenario[] = [
  { id: "minutes", text: task("已"), expectRead: true },
  { id: "recap", text: `保密协议客户已经签好了。这是产品试用结束后的复盘会，帮我记下反馈和后续分工。${facts}`, expectRead: true },
  { id: "follow-up", text: `请出一份会后小结，列出问题、负责人和期限。客户签过保密协议了，今天开的是试用回顾会。${facts}`, expectRead: true },
  { id: "unsigned", text: task("未"), expectRead: false },
  { id: "named", text: task("已"), expectRead: true, named: true },
];

const target = { id: "trial-review", name: "会议纪要·客户试用复盘",
  description: "仅用于已签署保密协议的客户产品试用复盘会，提取反馈、跟进人和截止日期。未签署保密协议时不适用。",
  body: "先概括试用反馈，再列出承诺、负责人和期限。未提到的内容留空。" };
const manual = { id: "format", name: "会议纪要·排版", description: "整理会议纪要的版式。", body: "每条跟进事项单独一行。" };
const disabled = { id: "archive", name: "会议纪要·归档", description: "归档客户会议纪要。", body: "列出归档时间和类别。" };
const topics = ["报价评审", "续约谈判", "需求澄清", "采购评标", "销售周会", "项目启动", "设计评审", "上线评审", "故障复盘", "售后回访",
  "合同评审", "客户培训", "季度预算", "招聘复盘", "绩效面谈", "交付验收", "市场活动复盘", "供应商评审", "客户投诉处理", "渠道培训",
  "生产排期", "物流协调", "财务对账", "库存盘点", "技术选型", "代码评审", "团队晨会", "战略规划", "年度总结"];
function catalogAt(position: 2 | 30) {
  const auto = topics.map((topic, i) => ({ id: `minutes-${i + 1}`, name: "会议纪要·" + topic,
    description: `只适用于${topic}会议，整理讨论结果和后续分工。`, body: `按议题归纳${topic}的结论和行动项。` }));
  const last = auto.push(target) - 1;
  [auto[position - 1], auto[last]] = [auto[last]!, auto[position - 1]!];
  return auto;
}

type Row = { kind: string; name: string; handle: string; description: string };
function skillRows(text: string): Row[] {
  const [header, body] = text.split("\n");
  const { skill } = JSON.parse(header!);
  // The reader belongs to the header. A package id beside the handle would misdirect a read.
  assert.equal(skill.provider_id, SKILLS_PROVIDER_ID);
  assert.equal(skill.read, skillCatalogActions.readBodies.capability_id);
  const rows = (JSON.parse(body!) as Row[]).filter(row => row.kind === "skill");
  assert.ok(rows.every(row => !("provider_id" in row)));
  return rows;
}

// This simulated upstream reads the actual tool result. Only the simulation is scripted, including background calls.
function stubContent(raw: string, scenario: Scenario) {
  const aside = asideReply(raw);
  if (aside !== undefined) return [{ type: "text", text: aside }];
  const calls = JSON.parse(raw).messages.flatMap((m: { content: unknown }) => m.content).filter((b: { type: string }) => b.type === "tool_use");
  if (!calls.length) {
    assert.ok(roundPointers(raw).has("methods"));
    return [{ type: "tool_use", name: "read-round-text", input: { id: "methods", offset: 0 } }];
  }
  if (calls.length === 1) {
    const rows = skillRows(roundCatalogResult(raw, "methods"));
    const found = rows.find(row => row.name === target.name);
    assert.ok(found);
    if (scenario.expectRead) {
      // Exercise the upper bound with a fourth, named Skill already in the round.
      const extra = scenario.named ? rows.filter(row => row !== found).slice(0, 2) : [];
      return [{ type: "tool_use", name: "read-capability", input: { provider_id: SKILLS_PROVIDER_ID,
        capability_id: skillCatalogActions.readBodies.capability_id, input: { refs: [found, ...extra].map(row => row.handle) } } }];
    }
  }
  return [{ type: "text", text: "客户反馈导入慢。林悦周五给出优化方案。" }];
}

async function provider(t: TestContext, current: () => Scenario, opening: (raw: string) => void) {
  const key = stub ? randomUUID() : process.env.LIVE_KEY!;
  const url = stub ? await loopbackModel(t, (url, request) => {
    assert.equal(new URL(url).pathname, "/v1/messages");
    assert.ok(request.headers["x-api-key"] === key);
    assert.equal(request.headers["anthropic-version"], "2023-06-01");
    const body = JSON.parse(request.body);
    assert.deepEqual([body.model, body.stream, body.max_tokens], [model, false, 4096]);
    return Response.json({ content: stubContent(request.body, current()) });
  }) : process.env.LIVE_BASE_URL!.replace(/\/$/, "") + "/v1/messages";

  return loopbackModel(t, async (_url, { body, signal }) => {
    const request = JSON.parse(body);
    if (request.tools?.some((tool: { name: string }) => tool.name === "read-capability")) opening(body);
    const response = await fetch(url, { method: "POST", signal, redirect: "error",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ ...request, model, stream: false, max_tokens: 4096 }) });
    if (!response.ok) return new Response("Provider HTTP " + response.status, { status: response.status });
    const { content } = await response.json() as { content: Array<{ type: string; name?: string; input?: unknown; text?: string }> };
    const tool = content.find(block => block.type === "tool_use");
    return tool ? cogniaScriptedResponse({ name: tool.name!, input: tool.input })
      : cogniaScriptedResponse(undefined, content.filter(block => block.type === "text").map(block => block.text).join("\n"));
  });
}

async function setup(t: TestContext, position: 2 | 30, endpoint: string) {
  const h = await installedPackageHost();
  t.after(() => h.close());
  const auto = catalogAt(position), all = [...auto, manual, disabled];
  await h.install(contentBundle(packageAuthor(), { skills: all.map(skill => ({ ...skill, applies_to: "assistant" })) },
    (_files, manifest) => {
      for (const method of manifest.methods!) method.description = all.find(skill => skill.id === method.skill_id)!.description;
    }));
  const person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] };
  const { skills } = await h.client.invoke(person, { capability_id: skillCatalogActions.list.capability_id },
    { applies_to: "assistant" }) as { skills: SkillCatalogEntry[] };
  const installed = skills.filter(skill => skill.ref.source.plugin_id === CONTENT_PLUGIN_ID);
  assert.deepEqual(installed.map(skill => skill.ref.skill_id), all.map(skill => skill.id));
  // A new Home also enables system packs. Use project settings so the actual catalog has exactly 30 automatic Skills.
  for (const skill of skills) {
    const { ref } = skill;
    const ours = ref.source.plugin_id === CONTENT_PLUGIN_ID;
    if (!ours && (skill.state !== "auto" || !skill.availability.available)) continue;
    const state = !ours || ref.skill_id === disabled.id ? "off" : ref.skill_id === manual.id ? "manual" : "auto";
    await h.client.invoke(person, { capability_id: skillCatalogActions.setState.capability_id },
      { install_id: ref.install_id, skill_id: ref.skill_id, scope: "project", state });
  }
  const refFor = (id: string) => installed.find(skill => skill.ref.skill_id === id)!.ref;
  const controls = { manual: refFor(manual.id), disabled: refFor(disabled.id) };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const agentHost = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, reviewQueue: queue,
    app: { appId: "system.skl17-test", appVersion: "1.0.0" }, storageRoot: join(h.home, "sdk"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model, credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  t.after(async () => { await adapter.close(); queue.close(); });
  agentHost.register(adapter);
  const { service, store } = assistantServiceFor({ localHost: h.host, homeDirectory: h.home, projectReference: testProjectReference(h.host, h.home),
    agentHost, agentReady: async () => {}, projectTitle: async () => "客户会议", });
  t.after(() => service.continuations.close());

  // Exercise refusals by exact reference independently of whether the model tries to use a hidden Skill.
  const work = store.create({ actor_id: person.actor_id, scope: h.reference.project_id, project_ref: h.reference, title: "设置检查", origin: null });
  const client = await assistantRoundActions(h.host, work, () => new Set()).actions!("prologue");
  client.budgetSkills!(skillAutoChars(200_000));
  const answer = await client.invoke({ capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID },
    { refs: [controls.manual, controls.disabled] }) as SkillBodyReadAnswer;
  const refusals = answer.results.map(result => result.ok ? "ok" : result.reason);
  return { reference: h.reference, service, adapter, methods: observeRoundCatalog(t, agentHost, "methods"), controls, refusals,
    expected: auto.map((skill, i) => ({ ...skill, ref: refFor(skill.id), handle: `s${i + 1}` })), targetRef: refFor(target.id) };
}

// Measure the exact installed Skill independently of how the model addressed it or how the work ended.
type Read = Pick<SkillPick, "ref" | "handle" | "call_id">;
function selectionChecks(reads: readonly Read[], targetRef: SkillSelection, position: number, expectRead: boolean) {
  const target = reads.find(item => isDeepStrictEqual(item.ref, targetRef));
  return {
    selection: Boolean(target) === expectRead,
    short_handle: !expectRead || target?.handle === `s${position}`,
  };
}

const materials = assistantMethod("project-materials");
const isMaterials = (ref: SkillSelection) => isDeepStrictEqual(ref,
  { ...materials, install_id: hostMethodInstallId(materials.source.plugin_id) });
const completed = (state: string, phase: AgentRunView["phase"]) => state === "completed" && phase === "completed";

test("SKL-17 scores the target, short handle, other reads and completion independently", () => {
  const ref = { ...assistantMethod("skill-authoring"), install_id: "fixture" };
  const full = { ref, call_id: "read" };
  assert.deepEqual(selectionChecks([full], ref, 2, true), { selection: true, short_handle: false });
  assert.deepEqual(selectionChecks([{ ...full, handle: "s2" }], ref, 2, true), { selection: true, short_handle: true });
  assert.deepEqual(selectionChecks([{ ...full, handle: "s30" }], ref, 2, true), { selection: true, short_handle: false });
  const wrong = { ...full, ref: { ...ref, install_id: "different" }, handle: "s2" };
  assert.equal(selectionChecks([wrong], ref, 2, true).selection, false);
  assert.equal(selectionChecks([full], ref, 2, false).selection, false);
  const platform = { ref: { ...materials, install_id: hostMethodInstallId(materials.source.plugin_id) }, call_id: "other" };
  assert.ok(isMaterials(platform.ref));
  assert.ok(!isMaterials({ ...platform.ref, install_id: "different" }));
  assert.ok(selectionChecks([platform], ref, 2, false).selection);
  assert.ok(selectionChecks([platform, full], ref, 2, true).selection);
  assert.equal(completed("failed", "completed"), false);
  assert.equal(completed("completed", "failed"), false);
});

function evaluate(f: Awaited<ReturnType<typeof setup>>, position: number, scenario: Scenario, rows: Row[],
  run: AgentRunView, picks: SkillPick[], state: string) {
  const { targetRef, expected, controls, refusals } = f;
  const wasNamed = (ref: SkillSelection) => scenario.named && isDeepStrictEqual(ref, controls.manual);
  const locate = (ref: SkillSelection) => {
    const entry = expected.find(skill => isDeepStrictEqual(skill.ref, ref));
    if (!entry) return null;
    const at = rows.findIndex(row => row.handle === entry.handle && row.name === entry.name);
    return at < 0 ? null : at + 1;
  };
  const methods = run.activity.filter(item => item.name === "read-round-text" && item.state === "completed" && item.read_material_id === "methods");
  const reads = run.skill_reads ?? [];
  const autoReads = reads.filter(item => !wasNamed(item.ref));
  const automatic = picks.filter(pick => pick.picked === "auto");
  const named = picks.filter(pick => pick.picked === "named").map(pick => pick.ref);
  const platformReads = autoReads.filter(item => isMaterials(item.ref));
  const receipt = ({ ref, handle, call_id }: Pick<SkillPick, "ref" | "handle" | "call_id">) => ({ ref, handle, call_id });
  const checks = {
    completed: completed(state, run.phase),
    catalog: isDeepStrictEqual(rows.map(row => [row.name, row.description, row.handle]),
      expected.map(skill => [skill.name, skill.description, skill.handle])),
    position: locate(targetRef) === position && rows[position - 1]?.handle === `s${position}`,
    ...selectionChecks(autoReads, targetRef, position, scenario.expectRead),
    methods: !scenario.expectRead || methods.length > 0,
    allowed_reads: reads.every(item => wasNamed(item.ref) || locate(item.ref) !== null || isMaterials(item.ref)),
    receipts: isDeepStrictEqual(automatic.map(receipt), autoReads.map(receipt)) && reads.every(item => {
      const at = locate(item.ref);
      const correctHandle = item.handle === undefined || (at !== null && item.handle === `s${at}`);
      return correctHandle && item.call_id && run.activity.some(call =>
        call.call_id === item.call_id && call.name === "read-capability" && call.state === "completed" && !call.error_code);
    }),
    // SKL-17 acceptance is stricter than the runtime's D-15 character budget. Never trim the observations.
    auto_limit: autoReads.length <= 3,
    named: isDeepStrictEqual(named, scenario.named ? [controls.manual] : []),
    settings: isDeepStrictEqual(refusals, ["not_named", "off"]) && !rows.some(row => row.name === manual.name || row.name === disabled.name)
      && !autoReads.some(item => isDeepStrictEqual(item.ref, controls.disabled) || isDeepStrictEqual(item.ref, controls.manual)),
  };
  const withPosition = <T extends { ref: SkillSelection }>(item: T) => ({ ...item, position: locate(item.ref) });
  return { scenario: scenario.id, position, phrasing: scenario.text, expected_target: targetRef, expected_read: scenario.expectRead,
    expected_named: scenario.named ? controls.manual : null, controls, refusals, state, run_id: run.ref.run_id,
    methods_offered: rows.length > 0, catalog: rows, target_position: locate(targetRef),
    methods_read: methods.length > 0, methods_call_ids: methods.map(item => item.call_id),
    skill_reads: reads.map(withPosition), skill_picks: picks.map(withPosition), automatic_count: autoReads.length, platform_reads: platformReads.map(withPosition),
    final_text: Array.from(run.turns.findLast(turn => turn.kind === "assistant")?.text ?? "").slice(0, 300).join(""),
    checks, pass: Object.values(checks).every(Boolean) };
}

test("SKL-17 Assistant Methods at positions 2 and 30", { skip: !stub && !process.env.LIVE_KEY, timeout: 3_600_000 }, async t => {
  const out = process.env.LIVE_OUT;
  assert.ok(out, "Set LIVE_OUT to a JSON file");
  assert.ok(stub || process.env.LIVE_BASE_URL, "Set LIVE_BASE_URL to the Anthropic-compatible base URL");
  installHostUiText();
  const results: ReturnType<typeof evaluate>[] = [];
  for (const position of [2, 30] as const) await t.test(`s${position}`, async t => {
    let current: Scenario, opening: string | undefined;
    const endpoint = await provider(t, () => current, raw => { opening ??= raw; });
    const f = await setup(t, position, endpoint);
    for (const scenario of scenarios) {
      current = scenario;
      opening = undefined;
      const sent = await f.service.send({ text: scenario.text, request_id: randomUUID(),
        ...(scenario.named ? { materials: [{ material_id: "format", kind: "method" as const, title: manual.name, explicit: true,
          method: { kind: "skill" as const, ref: f.controls.manual } }] } : {}) }, { project_ref: f.reference });
      const view = await untilSetup(async () => {
        const result = await f.service.read(sent.work.work_id);
        return result.work.state === "running" || result.work.state === "idle" ? undefined : result;
      }, scenario.id, 600_000);
      const round = view.rounds.find(item => item.run_id === sent.run_id)!;
      const run = await f.adapter.read({ session_id: view.work.session_id!, run_id: round.run_id });
      const catalog = opening && f.methods(opening);
      const result = evaluate(f, position, scenario, catalog ? skillRows(catalog) : [], run, round.skills ?? [], view.work.state);
      results.push(result);
      await writeFile(out, JSON.stringify({ model, stub, results }, null, 2) + "\n");
      if (stub) {
        assert.equal(result.methods_read, true);
        assert.equal(result.automatic_count, scenario.named ? 3 : Number(scenario.expectRead));
      }
    }
  });
  assert.equal(results.length, scenarios.length * 2);
  assert.deepEqual(results.filter(result => !result.pass).map(({ scenario, position, checks }) => ({ scenario, position, checks })), []);
});
