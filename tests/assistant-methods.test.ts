import { toolField } from "./fixtures/connector-assistant-model.js";
import { observeRoundCatalog, roundCatalogResult, roundMaterialText, roundPointers } from "./fixtures/round-parts.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { testProjectReference } from "./fixtures/test-home.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { observed } from "./fixtures/observation-block.js";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, withRoundSkillHandles } from "@molis-ai/molis-work-service-agent-host";
import { resolveSkillHandleInput } from "@molis-ai/molis-work-service-agent-host/testing";
import { gatewayProblem, prologueActionGateway } from "../horizontal/agent-host/dist/adapters/prologue-action-gateway.js";
import { ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { SKILLS_PERMISSIONS, SKILLS_PROVIDER_ID, skillAutoChars, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import type { SkillRef, SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { AGENT_TEXT_MATERIAL_CHARS, agentTextMaterialContent, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { AssistantService, AssistantStore, assistantRoundActions, assistantServiceFor, homeAgentDefinitions, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { checkMaterials } from "../apps/local-host/dist/assistant/assistant-attachments.js";
import { roundSkillPicks } from "../apps/local-host/dist/assistant/assistant-work-reads.js";
import { registerPluginAgentDefinitions } from "../apps/local-host/dist/plugin-instructions.js";
import { hostErrorResponse } from "./fixtures/host-error-response.js";
import { withObservedSdk } from "./fixtures/observed-prologue-sdk.js";
import { createPagesPlugin } from "@molis-ai/molis-work-plugin-pages";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { installedPackageHost } from "./fixtures/installed-package-host.js";
import { methodBundle, packageAuthor, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { CONTENT_PLUGIN_ID, MEETING_NOTES, contentBundle } from "./fixtures/content-package.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

installHostUiText();

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 600; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error(`Expected ${what} not reached`);
}

function reply(text = "好的。"): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

function methodRows(text: string) {
  return JSON.parse(text.split("\n")[1]!) as Array<Record<string, unknown>>;
}

const PAGES_ID = "94020ba8-1177-4976-a21a-f2ee58b702e2";

test("a method a Plugin offers for business work is declared with business tools only and registered with the Host by id while it runs", async () => {
  const declared = (methods: unknown[]) => manifestProblems(declarationManifest({ methods }));
  const when = { description: "用户要整理时使用。", applies_to: "assistant" };
  assert.equal(declared([{ skill_id: "notes", name: "纪要", summary: "整理纪要", tools: ["read-capability"], ...when }]), "");
  // RAC-1757: the same refusal after the T-111 renames (SKILL_TOOLS, inspectSkillDeclarations).
  assert.match(declared([{ skill_id: "edit", name: "改代码", summary: "改文件", tools: ["edit-file"], ...when }]), /只能使用业务工具/);
  assert.match(declared([{ skill_id: "x", name: "无说明", summary: "", tools: ["read-capability"], ...when }]), /适用说明/);
  const home = await mkdtemp(join(tmpdir(), "assistant-methods-registry-"));
  try {
    const registry = homeAgentDefinitions(home);
    assert.equal(registry.methods().find(method => method.owner_id === PAGES_ID), undefined, "nothing of Pages' until it runs (PG-051)");
    const pages = createPagesPlugin();
    registerPluginAgentDefinitions(testPluginPlatformHome(home), pages, "pages-install");
    const listed = registry.methods().find(method => method.key === `${PAGES_ID}/meeting-notes`);
    assert.ok(listed, "Pages' method is registered with the Host, from its running definition");
    assert.equal(listed.source.kind, "plugin");
    const declared = pages.manifest.methods!.find(entry => entry.skill_id === "meeting-notes")!;
    assert.equal(listed.name, declared.name);
    assert.equal(listed.summary, declared.summary);
    const installed = registry.installation(PAGES_ID, "pages-install")?.methods?.find(item => item.skill_id === declared.skill_id);
    assert.ok(installed);
    assert.equal(installed.body, pages.methods!.find(item => item.skill_id === declared.skill_id)!.body);
    assert.equal(registry.diagnostics().owners.find(owner => owner.owner_id === PAGES_ID)?.methods, pages.manifest.methods!.length);
  } finally { await rm(home, { recursive: true, force: true }); }
});

// SKP-02 SKP-04 SKC-07: the Assistant reads the shared catalog. A package that only carries content (no action) is offered once the person
// turns its Skill on; before 9-2 it was offered only when its plugin had an available action here (expected change, not a looser check).
test("SKP-02 SKP-04 SKC-07 a round lists the catalog's Skills for the Assistant; one the person chose goes with that round only, by its SkillSelection, and its use is recorded", { timeout: 120_000 }, async t => {
  const h = await installedPackageHost();
  const requests: string[] = [], calls: { name: string; input: unknown }[] = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => {
    requests.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const call = calls.shift();
    return call ? cogniaScriptedResponse(call) : reply();
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), agentHost = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-methods-test", appVersion: "1.0.0" }, storageRoot: join(h.home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  agentHost.register(adapter);
  const { service } = assistantServiceFor({ localHost: h.host, homeDirectory: h.home, projectReference: testProjectReference(h.host, h.home), agentHost, agentReady: async () => {}, projectTitle: async () => "方法实操", });
  const methods = observeRoundCatalog(t, agentHost, "methods");
  const offered = async () => (await service.reads.methods(h.reference)).flatMap(item => item.kind === "skill" && item.skill.ref.source.plugin_id === CONTENT_PLUGIN_ID ? [item.skill] : []);
  try {
    await h.install(contentBundle(packageAuthor()));
    const person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] }, ref = (action: { capability_id: string }) => ({ capability_id: action.capability_id });
    const [installed] = ((await h.client.invoke(person, ref(skillCatalogActions.list), {})) as { skills: SkillCatalogEntry[] }).skills.filter(row => row.ref.source.plugin_id === CONTENT_PLUGIN_ID);
    assert.ok(installed);
    const set = (state: "auto" | "off") => h.client.invoke(person, ref(skillCatalogActions.setState), { install_id: installed.ref.install_id, skill_id: installed.ref.skill_id, scope: "project", state });
    await set("off");
    assert.deepEqual(await offered(), [], "turned off by the person");
    await set("auto");
    const [skill] = await offered();
    assert.ok(skill, "a content-only package's Skill is offered to the Assistant");
    assert.deepEqual(skill.ref, installed.ref, "the same SkillSelection as the catalog's, no second reference");

    // Chosen with “/”: its body goes with this round, said as the person's choice; it is recorded once the round accepted it.
    const sent = await service.send({ text: "整理一下：周三定了双周会", request_id: "method-send-1",
      materials: [{ material_id: "method-1", kind: "method", title: "会议纪要", explicit: true, method: { kind: "skill", ref: skill.ref } }] }, { project_ref: h.reference });
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "first round");
    const first = requests.at(-1)!;
    assert.ok(first.includes("先读 references/template.md"), "with its body from the catalog");
    const named = methodRows(methods(first)!).find(row => row.selected && row.name === skill.name);
    assert.equal(named?.material_id, "material-method-1", "the chosen method reaches the model marked as the person's choice");
    assert.equal(methodRows(methods(first)!).filter(row => row.selected).length, 1, "and is the only one marked so");
    const selected = roundMaterialText(first, "material-method-1")!;
    assert.deepEqual(JSON.parse(selected.split("\n\n")[0]!).ref, skill.ref, "the resource row, bindings and unchanged body refer to the same installation");
    assert.ok(selected.slice(selected.indexOf("\n\n") + 2).includes("先读 references/template.md"));
    const round = (await service.read(sent.work.work_id)).rounds[0]!;
    assert.deepEqual(round.materials.map(item => { const method = (item as AssistantMaterial).method; return [item.kind, method?.kind === "skill" && method.ref]; }), [["method", skill.ref]]);
    // SKL-11, SKL-01: the round's own record says which Skills it used and who chose each; the person's is 「named」.
    assert.deepEqual(round.skills, [{ ref: skill.ref, name: skill.name, picked: "named" }]);
    const uses = homeAgentDefinitions(h.home).skills.uses(skill.ref.install_id, skill.ref.skill_id);
    assert.deepEqual(uses.map(use => [use.caller, use.ref]), [["assistant", skill.ref]]);
    assert.ok(round.run_id);
    assert.equal(uses[0]!.run_ref, round.run_id, "the named Skill is traceable to its accepting round");

    // The next round does not carry it: it is told that the choice no longer holds. The Skill is listed with a compact per-round handle (sN) instead of its verbose SkillSelection.
    await service.send({ text: "再补一条：李四负责预算", request_id: "method-send-2", work_id: sent.work.work_id }, {});
    await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed"; }, "second round");
    const second = requests.at(-1)!;
    const catalog = methods(second)!;
    assert.equal(roundMaterialText(second, "material-method-1"), undefined, "its words stand where they were said, and are said to hold no longer");
    assert.equal((await service.read(sent.work.work_id)).rounds[1]!.materials.length, 0);
    assert.ok(!catalog.includes("先读 references/template.md"), "a chosen method is for its own round only");
    const skills = methodRows(catalog).filter(row => row.kind === "skill");
    const listedSkill = skills.find(row => row.name === skill.name);
    assert.ok(listedSkill);
    assert.equal(listedSkill.handle, `s${skills.indexOf(listedSkill) + 1}`);
    assert.ok(!("provider_id" in listedSkill), "the header holds the only provider id");
    assert.ok(skills.every(row => !("install_id" in row) && !("ref" in row)), "only the host keeps verbose selections");
    const header = JSON.parse(catalog.split("\n")[0]!);
    assert.deepEqual(header.role.read_input, { plugin_id: "<plugin_id>", role_id: "<role_id>" });
    assert.deepEqual(header.skill,
      { provider_id: SKILLS_PROVIDER_ID, read: skillCatalogActions.readBodies.capability_id, read_input: { refs: ["<handle>"] },
        resource: skillCatalogActions.readResource.capability_id, resource_input: { ref: "<handle>", path: "<path>" } });
    assert.equal(homeAgentDefinitions(h.home).skills.uses(skill.ref.install_id, skill.ref.skill_id).length, 1, "a listed Skill is not a use");
    assert.deepEqual((await service.read(sent.work.work_id)).rounds[1]!.skills, [], "a round that read none used none");

    // SKL-11 「这次不用技能」: the round is not offered the Skills it could pick by itself, so it has none to read.
    await service.send({ text: "这次直接写", request_id: "method-send-plain", work_id: sent.work.work_id, auto_skills: false }, {});
    await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === 3 && view.work.state === "completed"; }, "third round");
    const plain = methods(requests.at(-1)!);
    assert.ok(plain === undefined || !methodRows(plain).some(row => row.kind === "skill"), "a round told not to pick Skills is not shown any skill handles");

    // A Skill read of the wrong shape, all the way through the Host: told how to pass the handle, never the contract, and the tools stay as they were.
    calls.push({ name: "read-capability", input: { provider_id: SKILLS_PROVIDER_ID, capability_id: skillCatalogActions.readBodies.capability_id, input: { refs: [{ handle: listedSkill.handle }] } } });
    const before = requests.length;
    await service.send({ text: "按方法整理", request_id: "method-send-shape", work_id: sent.work.work_id }, {});
    await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === 4 && view.work.state === "completed"; }, "fourth round");
    const [asked, corrected] = requests.slice(before).map(raw => JSON.parse(raw) as { tools: unknown; messages: unknown[] });
    const told = JSON.stringify(corrected!.messages.at(-1));
    assert.ok(told.includes("<handle>") && !told.includes("install_id"), told);
    assert.deepEqual(corrected!.tools, asked!.tools);

    // A choice that is no longer in the catalog (an installation that is gone) is refused, never swapped for another Skill.
    const stale: SkillSelection = { ...skill.ref, install_id: "gone-install" };
    await assert.rejects(service.send({ text: "用旧的", request_id: "method-send-3", work_id: sent.work.work_id,
      materials: [{ material_id: "method-2", kind: "method", title: "方法", explicit: true, method: { kind: "skill", ref: stale } }] }, {}), (error: unknown) => {
      assert.ok(error instanceof ActionError && error.code === "assistant.invalid");
      assert.equal(error.text_key, "workbench.assistant.error.skills-unavailable");
      assert.deepEqual(error.details?.refused, [{ name: "方法", reason: "not_current" }]);
      return true;
    });
  } finally {
    service.continuations.close(); await adapter.close(); await h.close();
  }
});

/** A catalog entry for the counting fixture: only what the Assistant reads. */
const entry = (index: number): SkillCatalogEntry => ({ ref: { source: { kind: "plugin", plugin_id: `p${index}` }, skill_id: `s${index}`,
  install_id: `i${index}` }, name: `技能 ${index}`, description: "d", applies_to: "assistant", user_invocable: true, tools: [], resources: [],
  connector_categories: [], runs_scripts: false, excerpt: "", pack: { plugin_id: `p${index}`, title: `包 ${index}`, publisher_label: "x", scope: "project" },
  state: "auto", settings_revision: 1, availability: { available: true } });

// 09 §3.4: before, `methods()` bound each signed entry on its own (one read of the project's install records each, 20 for 20) after one full
// action discovery; now one catalog read and one binding read, and a round's chosen Skills are read in one `skills.body.read`.
test("SKC-07 reading 20 offered roles and Skills reads the install records once and the catalog once; 20 chosen Skills are one body read", async () => {
  const counts = { bind: 0, bound: 0, skills: 0, readSkills: 0, refs: 0 };
  const skills = Array.from({ length: 20 }, (_, index) => entry(index));
  const roles = Array.from({ length: 20 }, (_, index) => ({ install_id: `r${index}`, owner_id: `o${index}`, source: { kind: "plugin" as const, plugin_id: `o${index}`, title: "包" },
    role_id: `role-${index}`, name: `角色 ${index}`, purpose: "p", offered: true }));
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, host: async () => { throw new Error("no round"); }, authority: async () => { throw new Error("no round"); },
    methods: {
      roles: async () => { counts.bind++; counts.bound += roles.length; return roles.map(role => ({ role, project_id: null, assertCurrent: () => {} })); },
      readRole: () => { throw new Error("not read"); }, recordSkillUse: () => {},
      skills: async () => { counts.skills++; return skills; },
      readSkills: async (_project, refs) => { counts.readSkills++; counts.refs += refs.length; return refs.map(ref => ({ ref, ok: true as const, name: ref.skill_id, body: "做法" })); },
    } }, "web-user");
  const offered = await service.reads.methods(personalPartition);
  assert.equal(offered.length, 40);
  assert.deepEqual([counts.bind, counts.bound, counts.skills], [1, 20, 1], "one binding read for all 20 roles, one catalog read");
  const work = store.create({ actor_id: "web-user", title: "计数", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const { chosen } = await service["materials"].chosenMethods(work, skills.map((skill, index) => ({ material_id: `m${index}`, kind: "method" as const, title: "方法", explicit: true, method: { kind: "skill" as const, ref: skill.ref } })));
  assert.equal(chosen.length, 20);
  assert.deepEqual([counts.readSkills, counts.refs], [1, 20], "20 chosen Skills are one body read");
});

// B1 + B3 (round-2 review, fixed): the round's tool calls carry the Assistant's `skill_round`, so the model can read an `auto` Skill's body
// through the catalog; a `manual` one is refused `not_named` unless the person named it.
test("B1 B3 SKP-10: an Assistant round reads an auto assistant-only Skill through its action port, and a manual one only when named", { timeout: 120_000 }, async () => {
  const h = await installedPackageHost();
  try {
    await h.install(contentBundle(packageAuthor(), { skills: [{ ...MEETING_NOTES, applies_to: "assistant" }] }));
    const person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] }, ref = (action: { capability_id: string }) => ({ capability_id: action.capability_id });
    const [offer] = ((await h.client.invoke(person, ref(skillCatalogActions.list), {})) as { skills: SkillCatalogEntry[] }).skills.filter(row => row.ref.source.plugin_id === CONTENT_PLUGIN_ID);
    assert.ok(offer, "the content package's Skill is in the catalog");
    const setState = (state: "auto" | "manual") => h.client.invoke(person, ref(skillCatalogActions.setState),
      { install_id: offer.ref.install_id, skill_id: offer.ref.skill_id, scope: "project", state });
    await setState("auto");
    const work = { work_id: "work-b1", scope: { kind: "project", project_id: h.reference.project_id }, session_id: null, project_ref: h.reference } as never;
    const readBody = async (named: readonly typeof offer.ref[], budgeted = true) => {
      const ports = await assistantRoundActions(h.host, work, () => new Set(), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, named).actions?.("prologue");
      assert.ok(ports);
      // What the adapter does once the round's model is frozen (D-15): without it the round picks no auto Skill of its own.
      if (budgeted) ports.budgetSkills?.(skillAutoChars(200_000));
      const read = await ports.invoke({ capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID },
        { refs: [offer.ref] }) as { results: Array<{ ok: boolean; reason?: string; body?: string }> };
      return read.results[0]!;
    };
    const auto = await readBody([]);
    assert.deepEqual([auto.ok, auto.body?.includes("先读 references/template.md")], [true, true], "the round reads its own auto Skill's body");
    assert.deepEqual([(await readBody([], false)).reason], ["over_limit"], "a round with no budget reads no auto Skill of its own choice");
    // SKL-02 D-15: once the Runtime hands the round its model's budget, the round's own reads are held to it, and the answer says how many were cut.
    const budgeted = await assistantRoundActions(h.host, work, () => new Set(), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, []).actions?.("prologue");
    assert.ok(budgeted?.budgetSkills, "the Assistant's round client takes its model's budget");
    budgeted.budgetSkills(1);
    const cut = await budgeted.invoke({ capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID },
      { refs: [offer.ref] }) as { results: Array<{ ok: boolean; reason?: string }>; cut?: number };
    assert.deepEqual([cut.results[0]?.reason, cut.cut], ["over_limit", 1]);
    await setState("manual");
    assert.equal((await readBody([])).reason, "not_named", "a manual Skill nobody named is not readable");
    assert.equal((await readBody([offer.ref])).ok, true, "the person's named list makes it readable");
    // 63-1: how far the Skill got is on record as the catalog decided it, stage by stage, with the body left to the read's own record.
    await budgeted.invoke({ capability_id: skillCatalogActions.list.capability_id, provider_id: SKILLS_PROVIDER_ID }, { view: "model" });
    const layer = h.host.observation!.layer;
    layer.flush();
    const id = `${CONTENT_PLUGIN_ID}/${offer.ref.skill_id}`;
    const stages = observed(layer, db => readRecords(db, { fact: "agent.skill" }))!.value.filter(record => record.subjects.some(subject => subject.kind === "skill" && subject.id === id));
    assert.deepEqual(stages.map(record => [record.stage, record.outcome]), [["selected", "succeeded"], ["effective", "succeeded"], ["selected", "succeeded"], ["rejected_over_limit", "refused"],
      ["selected", "succeeded"], ["rejected_over_limit", "refused"], ["selected", "succeeded"], ["effective", "succeeded"], ["offered", "succeeded"]], "the refused manual read is no stage: it was never on offer");
    assert.ok(!JSON.stringify(stages).includes("references/template.md"));
    assert.ok(stages.every(record => record.work.call_id), "each joins the round by its operation number");
  } finally { await h.close(); }
});

test("assistant intake keeps distinct material and capability identities and full chosen names", () => {
  const prefix = "界".repeat(260);
  const source = { surface: "s".repeat(120), title: prefix + "source" };
  const object = { kind: "k".repeat(100), id: "id".repeat(1001), title: prefix + "object" };
  const capability = { capability_id: prefix + "cap", provider_id: prefix + "provider", title: prefix + "capability" };
  const method = { kind: "skill", ref: { source: { kind: "plugin", plugin_id: "provider" }, install_id: prefix + "install", skill_id: "review" } };
  const chosen = [
    { kind: "object", material_id: prefix + "a", title: object.title, source, object, explicit: true, reference: { subject: { kind: object.kind, id: object.id } }, text: prefix.repeat(3) },
    { kind: "method", material_id: prefix + "b", title: prefix + "skill", method, explicit: true },
    { kind: "capability", material_id: prefix + "c", title: capability.title, capability, explicit: true },
  ];
  const accepted = checkMaterials(chosen, 3);
  assert.deepEqual(accepted.slice(0, 2), chosen.slice(0, 2));
  assert.deepEqual(accepted[2]!.capability, capability);
  assert.equal(accepted[2]!.title, capability.title);
  assert.deepEqual(accepted.map(item => item.material_id), chosen.map(item => item.material_id));
  assert.throws(() => checkMaterials(chosen, 2), { code: "assistant.invalid" }, "the person's explicit budget still applies");
});

test("M3: per-round skill handle translation, 37/37 visibility, cold-to-hot ordering, minute timestamp, and pinned situation", async t => {
  const skills = Array.from({ length: 37 }, (_, index) => ({
    ...entry(index),
    ref: { ...entry(index).ref, skill_id: index >= 30 ? `work-skill-${index}` : index >= 24 ? `overlay-skill-${index}` : `domain-skill-${index}` },
    name: index >= 30 ? `工作方法 ${index}` : index >= 24 ? `叠加方法 ${index}` : `领域方法 ${index}`,
  }));
  const manualSkill: SkillCatalogEntry = { ...entry(99), ref: { ...entry(99).ref, skill_id: "manual-only" }, name: "手动专属", state: "manual" };
  let clock = new Date("2026-11-23T07:59:12.345Z");
  const store = new AssistantStore(new DatabaseSync(":memory:"), () => clock);
  const service = new AssistantService(store, {
    personalSpace,
        host: async () => { throw new Error("no round"); },
    authority: async () => { throw new Error("no round"); },
    timeZone: "America/Los_Angeles",
    methods: {
      roles: async () => [],
      readRole: () => { throw new Error("not read"); },
      recordSkillUse: () => {},
      skills: async () => [...skills, manualSkill],
      readSkills: async () => [],
    },
  }, "web-user", () => clock);
  const work = store.create({ actor_id: "web-user", title: "37 项技能可见性与缓存顺序", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const offered: ActionView[] = [{
    capability_id: "skills.body.read", operation: "query",
    provider: { provider_id: SKILLS_PROVIDER_ID, title: "技能", kind: "system" }, availability: { available: true },
    action: { title: "读取技能正文", description: "按精确引用读技能正文", kind: "query", effect: "read", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } },
  }];
  const roundMaterials = async (
    materials: AssistantMaterial[],
  ): Promise<{ materials: AgentTextMaterial[]; skillHandles?: ReadonlyMap<string, SkillSelection> }> =>
    service["materials"].roundMaterials(work, materials, null, offered, [], false, true);
  const first = await roundMaterials([]);
  // All 37 auto skills appear (no .slice(0, 20) truncation); manual skill never gets a handle.
  assert.equal(first.skillHandles?.size, 37, "every auto skill gets a compact handle");
  assert.ok([...first.skillHandles!.values()].every(ref => ref.skill_id !== "manual-only"), "manual skills never get a handle");
  // Cold-to-hot ordering: capabilities & methods appear before `situation`.
  const capIndex = first.materials.findIndex(m => m.material_id === "capabilities");
  const methodsIndex = first.materials.findIndex(m => m.material_id === "methods");
  const sitIndex = first.materials.findIndex(m => m.material_id === "situation");
  assert.ok(capIndex >= 0 && methodsIndex > capIndex && sitIndex > methodsIndex, `expected capabilities < methods < situation, got ${[capIndex, methodsIndex, sitIndex].join(",")}`);
  const catalog = first.materials[methodsIndex]!;
  assert.equal(catalog.delivery, "on-demand");
  assert.deepEqual(methodRows(catalog.text).map(row => [row.name, row.handle]), skills.map((skill, i) => [skill.name, `s${i + 1}`]));
  // A model that reads only the start still learns every method there is: the first line names them all, by the handle each is read with.
  assert.deepEqual(JSON.parse(catalog.text.split("\n")[0]!).names, { skills: Object.fromEntries(skills.map((skill, i) => [`s${i + 1}`, skill.name])), roles: [] });
  // The first round's list is still in the conversation: naming one Skill takes it off this round's list and leaves the others' handles as they were.
  const picked = await roundMaterials([{ material_id: "picked", kind: "method", title: skills[0]!.name, explicit: true, text: "body", method: { kind: "skill", ref: skills[0]!.ref, name: skills[0]!.name } }]);
  assert.deepEqual([...picked.skillHandles!], [...first.skillHandles!].slice(1));
  // Minute-level local timestamp: advancing seconds within the same minute keeps `situation` byte-identical.
  const firstSituation = first.materials[sitIndex]!.text;
  assert.ok(firstSituation.includes("2026-11-22T23:59:00-08:00"), "the round gives the local day and the offset for its own zone");
  clock = new Date("2026-11-23T07:59:58.999Z");
  const second = await roundMaterials([]);
  assert.equal(second.materials.find(m => m.material_id === "situation")!.text, firstSituation, "situation stays cache-identical within the same minute");
  const role = (text: string): AssistantMaterial => ({ material_id: "r1", kind: "method", title: "角色", explicit: true, text,
    method: { kind: "role", plugin_id: "p1", role_id: "r1" } });
  // Decision 58 / S-skill-delegation: the catalog and its handles travel together, even with many explicit materials.
  const flood = Array.from({ length: 32 }, (_, i) => ({ material_id: `extra-${i}`, kind: "text" as const, title: `材料 ${i}`, explicit: true, text: `正文 ${i}` }));
  const complete = await roundMaterials([role("完整角色"), ...flood]);
  assert.deepEqual(complete.materials.map(item => item.material_id),
    [...first.materials.map(item => item.material_id), ...flood.map(item => `material-${item.material_id}`), "role-r1"]);
  assert.deepEqual(complete.materials.filter(item => item.material_id.startsWith("material-extra-")).map(item => item.text.split("\n\n").at(-1)), flood.map(item => item.text));
  assert.equal(complete.materials.at(-1)?.text, "完整角色");
  assert.deepEqual(complete.skillHandles, first.skillHandles);
  const twins = ["A", "B"].map(suffix => ({ material_id: "m".repeat(240) + suffix, title: "題".repeat(2020) + suffix,
    text: "Contents " + suffix, kind: "text" as const, explicit: true }));
  const runtime = async () => (await roundMaterials(checkMaterials(twins, 2))).materials.slice(-2);
  const mapped = await runtime();
  assert.deepEqual(await runtime(), mapped);
  assert.notEqual(mapped[0]!.material_id, mapped[1]!.material_id);
  mapped.forEach((part, i) => {
    assert.ok(part.title.endsWith(twins[i]!.title), "the runtime label includes the complete original title");
    assert.ok(part.text.endsWith(twins[i]!.text));
    assert.equal(part.read_by_range, true);
    assert.doesNotThrow(() => agentTextMaterialContent(part));
  });
  // A complete plugin role stays inline until its header and text no longer fit together.
  const roleRoom = AGENT_TEXT_MATERIAL_CHARS - JSON.stringify({ title: "角色", material_id: "role-r1" }).length - 2;
  const roleWhole = (await roundMaterials([role("角".repeat(roleRoom))])).materials.find(m => m.material_id === "role-r1");
  assert.equal(roleWhole?.text.length, roleRoom, "a role that fills one material goes whole");
  assert.doesNotThrow(() => agentTextMaterialContent(roleWhole!), "and the runtime takes it as it is");
  assert.ok(roleRoom + 1 < DEFAULT_ASSISTANT_BUDGETS.materialChars, "a role longer than one material is still within brought text's bound");
  const longRole = "角色".repeat(35_000) + "原文末句";
  const paged = (await roundMaterials([role(longRole)])).materials.find(m => m.material_id === "role-r1");
  assert.equal(paged?.text, longRole);
  assert.equal(paged?.read_by_range, true);
  assert.ok(!agentTextMaterialContent(paged!).includes("原文末句"));
  await assert.rejects(roundMaterials([role("")]), (e: unknown) => {
    assert.ok(e instanceof ActionError);
    assert.deepEqual([e.code, e.text_key], ["assistant.invalid", "workbench.brought-text.empty-role"]);
    for (const [locale, advice] of [["zh", /没有正文/u], ["en", /no instructions/u], ["ja", /指示がありません/u]] as const) {
      assert.match(hostErrorResponse(t, e, locale).body.error, advice);
    }
    return true;
  });

  // Gateway handle translation boundary: translates sN on check & invoke, passes full SkillSelection through, rejects unknown handles, never wraps offer.
  const handles = first.skillHandles!;
  const readBodiesRef = { capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID };
  const readResourceRef = { capability_id: skillCatalogActions.readResource.capability_id, provider_id: SKILLS_PROVIDER_ID };
  const fullRef = skills[36]!.ref;
  assert.deepEqual(resolveSkillHandleInput(readBodiesRef, { refs: ["s1", fullRef] }, handles), { refs: [skills[0]!.ref, fullRef] });
  assert.deepEqual(resolveSkillHandleInput(readResourceRef, { ref: "s37", path: "references/a.md" }, handles), { ref: fullRef, path: "references/a.md" });
  assert.deepEqual(resolveSkillHandleInput({ ...readBodiesRef, provider_id: "other.provider" }, { refs: ["s1"] }, handles), { refs: ["s1"] }, "provider mismatch is not translated");
  assert.deepEqual(resolveSkillHandleInput({ ...readResourceRef, provider_id: "other.provider" }, { ref: "s37", path: "a.md" }, handles), { ref: "s37", path: "a.md" }, "resource provider mismatch is not translated");
  assert.throws(() => resolveSkillHandleInput(readBodiesRef, { refs: ["s999"] }, handles), (e: unknown) => e instanceof ActionError && e.code === "actions.input_invalid");
  assert.throws(() => resolveSkillHandleInput(readResourceRef, { ref: "manual-only", path: "a.md" }, handles), (e: unknown) => e instanceof ActionError && e.code === "actions.input_invalid");
  const seen: { checked?: unknown; invoked?: unknown; offered?: unknown } = {};
  const wrapped = withRoundSkillHandles({
    discover: async () => offered,
    check: async (_ref, input) => { seen.checked = input; },
    invoke: async (_ref, input) => { seen.invoked = input; return { results: [] }; },
    offer: async offer => { seen.offered = offer.input; return { offer_id: "o1" }; },
  }, handles);
  await wrapped.check!(readBodiesRef, { refs: ["s1"] });
  await wrapped.invoke(readBodiesRef, { refs: ["s37"] });
  await wrapped.offer!({ title: "t", summary: "s", reference: readBodiesRef, input: { refs: ["s1"] } });
  assert.deepEqual(seen.checked, { refs: [skills[0]!.ref] }, "check resolves handle to exact frozen SkillSelection");
  assert.deepEqual(seen.invoked, { refs: [fullRef] }, "invoke resolves handle to exact frozen SkillSelection");
  assert.deepEqual(seen.offered, { refs: ["s1"] }, "offer never resolves ephemeral handles");
  // The contract asks for parts of a reference the list leaves out: whatever was wrong, what comes back is how to pass a handle and a path, and what was sent.
  const catalogViews = [skillCatalogActions.readBodies, skillCatalogActions.readResource].map((definition): ActionView => ({ capability_id: definition.capability_id, operation: "query",
    provider: { provider_id: SKILLS_PROVIDER_ID, title: "技能", kind: "system" }, availability: { available: true }, action: definition.action }));
  const refused = async (reference: typeof readBodiesRef, call: Record<string, unknown>, client = { discover: async () => catalogViews, invoke: async () => ({ results: [] }),
    check: async (at: { capability_id: string }, input: unknown) => assertActionInput(catalogViews.find(view => view.capability_id === at.capability_id)!.action.input_schema, input) }) => {
    let declared = 0;
    const gateway = { client: withRoundSkillHandles(client as never, handles), operate: true, declare: () => { declared++; } };
    return { problem: await gatewayProblem(gateway as never, "read-capability", { ...reference, ...call }), declared };
  };
  const cases: [typeof readBodiesRef, Record<string, unknown>, RegExp][] = [
    [readBodiesRef, { input: { refs: [{ handle: "s1" }] } }, /handle/u], [readBodiesRef, { input: { refs: "s1" } }, /"refs":"s1"/u], [readBodiesRef, { input: { refs: ["s999"] } }, /s999/u],
    [readBodiesRef, { refs: ["s1"] }, /^.*refs .*<handle>/u], [readResourceRef, { input: { ref: "s1", path: "references/a.md" } }, /references\/a\.md/u],
  ];
  for (const [reference, call, said] of cases) {
    const { problem, declared } = await refused(reference, call), label = JSON.stringify(call);
    assert.equal(problem?.code, "actions.input_invalid", label);
    assert.match(problem!.why, said, label);
    assert.ok(problem!.why.includes('{"refs":["<handle>"]}') && problem!.why.includes("lists in resources"), label);
    assert.doesNotMatch(problem!.why, /install_id/u, label);
    assert.equal(declared, 0, "the contract is not put on the tool either");
  }
  assert.equal((await refused(readBodiesRef, { input: { refs: ["s1"] } })).problem, null);
  // Looked up, the two reads show the handle where the contract asks for the whole reference; a round without handles is shown the contract.
  const lookedUp = async (client: object) => JSON.parse(await prologueActionGateway({ client, operate: true } as never).executors["find-capabilities"]!({ args: { provider_id: SKILLS_PROVIDER_ID } } as never) as string) as { capabilities: { capability_id: string; input_schema: { properties: Record<string, { type?: unknown; items?: { type?: unknown } }>; required: string[] } }[] };
  const plainClient = { discover: async () => catalogViews, invoke: async () => ({}) };
  const byHandle = await lookedUp(withRoundSkillHandles(plainClient as never, handles)), [bodies, resource] = [readBodiesRef, readResourceRef].map(({ capability_id }) => byHandle.capabilities.find(row => row.capability_id === capability_id)!.input_schema);
  assert.deepEqual([bodies!.properties.refs!.items!.type, resource!.properties.ref!.type, resource!.required], [["string", "object"], ["string", "object"], ["ref", "path"]]);
  assert.doesNotMatch(JSON.stringify(byHandle), /install_id/u);
  assert.match(JSON.stringify(await lookedUp(plainClient)), /install_id/u);
  // A role's own Skills have no handle: the round lists them with the whole reference, which the same read takes as it is.
  assert.equal((await refused(readBodiesRef, { input: { refs: [fullRef] } })).problem, null);
});

test("BL-1002 a named method from an installed code package reaches the SDK reader through the final sentence", { timeout: 90_000 }, async t => {
  const h = await installedPackageHost();
  const last = "🌱 Keep the final line.\r\n末尾 $ARGUMENTS {{field}}";
  const body = "逐行核对证据。\r\n".repeat(8_000) + last;
  const calls: string[] = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const request = JSON.parse(raw) as { tools?: { name: string }[] };
    if (!request.tools?.some(tool => tool.name === "read-capability")) return reply();
    calls.push(raw);
    const units = roundPointers(raw).get("material-proof");
    if (calls.length === 1 && units) {
      return cogniaScriptedResponse({ name: "read-round-text", input: { id: "material-proof", offset: units - last.length } });
    }
    return reply();
  }));
  const registry = homeAgentDefinitions(h.home);
  const reviews = new AgentReviewQueue({ permissions: testPermissionService() });
  const agentHost = new AgentHost({ prompts: registry.prompts, reviews });
  const adapter = await createPrologueNodeAdapter({ permissions: reviews.permissions, boardPermission: sameProjectBoards,
    app: { appId: "system.assistant-methods-test", appVersion: "1.0.0" }, storageRoot: join(h.home, "sdk"), reviewQueue: reviews,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  agentHost.register(adapter);
  const { service } = assistantServiceFor({ localHost: h.host, homeDirectory: h.home, projectReference: testProjectReference(h.host, h.home),
    agentHost, agentReady: async () => {}, projectTitle: async () => "审稿", });
  t.after(async () => { service.continuations.close(); await adapter.close(); await h.close(); });
  await h.install(methodBundle(packageAuthor(), { bodies: { "skills/proofread/SKILL.md": body } }));
  const person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] };
  const { skills } = await h.client.invoke(person, { capability_id: skillCatalogActions.list.capability_id }, {}) as { skills: SkillCatalogEntry[] };
  const method = skills.find(s => s.ref.source.plugin_id === PACKAGE_PLUGIN_ID && s.ref.skill_id === "proofread");
  assert.ok(method);
  const { ref } = method;
  const registered = registry.installation(PACKAGE_PLUGIN_ID, ref.install_id)?.methods?.find(m => m.skill_id === ref.skill_id);
  assert.ok(registered?.body === body, "the running installation retained the exact SKILL.md including CRLF");
  await h.client.invoke(person, { capability_id: skillCatalogActions.setState.capability_id },
    { install_id: ref.install_id, skill_id: ref.skill_id, scope: "project", state: "manual" });
  const sent = await service.send({ text: "检查最后一句", request_id: "named-method-127", auto_skills: false, materials: [
    { material_id: "proof", kind: "method", title: method.name, explicit: true, method: { kind: "skill", ref } },
  ] }, { project_ref: h.reference });
  await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "method reader turn");
  assert.equal(calls.length, 2);
  assert.ok((roundPointers(calls[0]!).get("material-proof") ?? 0) >= body.length);
  assert.ok(!calls[0]!.includes("Keep the final line."));
  assert.ok(!calls.some(raw => JSON.stringify(JSON.parse(raw).system).includes("Keep the final line.")));
  const result = JSON.parse(calls[1]!).messages.at(-1).content.find((part: { type: string }) => part.type === "tool_result");
  assert.ok(result && !result.is_error);
  const page = JSON.parse(typeof result.content === "string" ? result.content : result.content[0].text);
  assert.equal(page.next, null);
  assert.equal(page.text, last);
  assert.ok(sent.run_id);
  assert.deepEqual(registry.skills.uses(ref.install_id, ref.skill_id).map(use => [use.ref, use.run_ref]), [[ref, sent.run_id]]);
});

for (const delivery of ["inline", "page", "off", "disable", "uninstall", "replace"] as const)
test(`M3: Assistant reads automatic and named Skill resources by compact handle and records the canonical SkillSelection once (${delivery})`, { timeout: 120_000 }, async t => {
  const h = await installedPackageHost();
  let named = false;
  const inputs: string[] = [];
  const lastLine = "会议资料终行・原文を残す・complete";
  const paged = delivery !== "inline";
  const author = packageAuthor();
  let beforePage: () => Promise<void>;
  let pageId: unknown;
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => {
    const body = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    // The service can make other one-shot calls. Drive only a round with the actual capability reader.
    const request = JSON.parse(body) as { tools?: { name: string }[] };
    if (!request.tools?.some(tool => tool.name === "read-capability")) return reply();
    inputs.push(body);
    if (inputs.length === 1) {
      assert.ok(roundPointers(body).has("methods"));
      return cogniaScriptedResponse({ name: "read-round-text", input: { id: "methods", offset: 0 } });
    }
    const listed = methodRows(roundCatalogResult(inputs[1]!, "methods")).find(row => row.kind === "skill" && row.name === MEETING_NOTES.id);
    if (typeof listed?.handle === "string") {
      const invoke = (capability_id: string, input: unknown) => cogniaScriptedResponse({ name: "read-capability", input: { capability_id, provider_id: SKILLS_PROVIDER_ID, input } });
      if (!named && inputs.length === 2) return invoke(skillCatalogActions.readBodies.capability_id, { refs: [listed.handle] });
      if (inputs.length === (named ? 2 : 3) && Array.isArray(listed.resources)) {
        return invoke(skillCatalogActions.readResource.capability_id, { ref: listed.handle, path: listed.resources[0] });
      }
    }
    if (paged && inputs.length === 4) {
      const messages = JSON.parse(body).messages;
      pageId = toolField(messages, "id");
      const units = toolField(messages, "units");
      if (typeof pageId === "string" && typeof units === "number") {
        await beforePage();
        return cogniaScriptedResponse({ name: "read-round-text", input: { id: pageId, offset: units - 90 } });
      }
    }
    return reply("已按会议纪要方法整理完成。");
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), agentHost = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "7b5d4b53-08ca-4b9b-b88c-8de9560ab7f1", appVersion: "1.0.0" }, storageRoot: join(h.home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  agentHost.register(adapter);
  const { service } = assistantServiceFor({ localHost: h.host, homeDirectory: h.home, projectReference: testProjectReference(h.host, h.home), agentHost, agentReady: async () => {}, projectTitle: async () => "句柄实测", });
  try {
    await h.install(contentBundle(author, { skills: [{ ...MEETING_NOTES, resources: {
      "references/template.md": `## 议程\n${paged ? "x".repeat(DEFAULT_ASSISTANT_BUDGETS.observationBytes) : "meeting".repeat(6_000)}${lastLine}`,
    } }] }));
    const person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] }, ref = (action: { capability_id: string }) => ({ capability_id: action.capability_id });
    const [off] = ((await h.client.invoke(person, ref(skillCatalogActions.list), {})) as { skills: SkillCatalogEntry[] }).skills.filter(row => row.ref.source.plugin_id === CONTENT_PLUGIN_ID);
    assert.ok(off);
    await h.client.invoke(person, ref(skillCatalogActions.setState), { install_id: off.ref.install_id, skill_id: off.ref.skill_id, scope: "project", state: "auto" });
    beforePage = async () => {
      if (delivery === "off") await h.client.invoke(person, ref(skillCatalogActions.setState), {
        install_id: off.ref.install_id, skill_id: off.ref.skill_id, scope: "project", state: "off" });
      if (delivery === "disable") await h.control("disable", { plugin_id: CONTENT_PLUGIN_ID });
      if (delivery === "uninstall") {
        await h.control("uninstall", { plugin_id: CONTENT_PLUGIN_ID, keep_data: true });
        const { skills } = await h.client.invoke(person, ref(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] };
        assert.ok(!skills.some(row => row.ref.install_id === off.ref.install_id), "the source was actually removed");
      }
      if (delivery === "replace") await h.install(contentBundle(author, { version: "edited", skills: [MEETING_NOTES] }));
    };
    let handle = "";
    const check = async (picked: "auto" | "named") => {
      named = picked === "named";
      inputs.length = 0;
      const sent = await service.send({ text: "帮我整理会议纪要", request_id: `handle-e2e-${picked}`,
        ...(named ? { auto_skills: false, materials: [{ material_id: "notes", kind: "method" as const, title: "会议", explicit: true,
          method: { kind: "skill" as const, ref: off.ref } }] } : {}) }, { project_ref: h.reference });
      await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", `${picked} handle round`);
      assert.ok(inputs.length, "the reader is offered to this Assistant round");
      const rows = methodRows(roundCatalogResult(inputs[1]!, "methods")).filter(item => item.kind === "skill");
      const row = rows.find(item => item.name === MEETING_NOTES.id);
      assert.ok(row && typeof row.handle === "string", JSON.stringify({ picked, choices: rows.map(item => item.name) }));
      if (named) assert.equal(row.handle, handle, "listed alone, it keeps its number");
      else assert.equal(handle = row.handle, `s${rows.indexOf(row) + 1}`);
      assert.equal(Boolean(row.selected), named);
      assert.deepEqual(row.resources, ["skills/meeting-notes/references/template.md"]);
      assert.ok(!inputs[0]!.includes(lastLine) && !inputs[1]!.includes(lastLine), "listing references must not load them");
      assert.equal(inputs.length, paged ? 5 : named ? 3 : 4, "read the catalog, a body only when not included, then the actual resource");
      assert.ok(inputs[named ? 0 : 2]!.includes("先读 references/template.md"), "the unmodified third-party body reached the SDK");
      const round = (await service.read(sent.work.work_id)).rounds[0]!;
      if (paged) {
        assert.equal(typeof pageId, "string");
        assert.ok(!inputs[3]!.includes(lastLine), "only the reference reached the model");
        const latest = JSON.parse(inputs[4]!).messages.at(-1).content.find((part: { type: string }) => part.type === "tool_result");
        assert.ok(latest);
        const activity = round.activity.find(item => item.call_id === latest.tool_use_id);
        assert.equal(activity?.state, delivery === "page" ? "completed" : "failed", "the page reader must refuse a stale Skill");
      }
      assert.equal(inputs.at(-1)!.includes(lastLine), !paged || delivery === "page", "only an authorized page can release the last line");
      // The first successful read owns the receipt, even when a resource read follows the body.
      const calls = JSON.parse(inputs[named ? 2 : 3]!).messages.flatMap((message: { content: unknown }) => message.content)
        .filter((part: { type: string; name: string }) => part.type === "tool_use" && part.name === "read-capability");
      assert.deepEqual(calls.map((call: { input: unknown }) => call.input), [
        ...named ? [] : [{ provider_id: SKILLS_PROVIDER_ID, capability_id: skillCatalogActions.readBodies.capability_id, input: { refs: [row.handle] } }],
        { provider_id: SKILLS_PROVIDER_ID, capability_id: skillCatalogActions.readResource.capability_id, input: { ref: row.handle, path: row.resources[0] } },
      ]);
      const receipt = { ref: off.ref, name: off.name, call_id: calls[0].id, handle: row.handle };
      const run = await adapter.read({ session_id: sent.work.session_id!, run_id: round.run_id });
      assert.deepEqual(run.skill_reads, [receipt]);
      assert.deepEqual(round.skills, [named ? { ref: off.ref, name: off.name, picked } : { ...receipt, picked }]);
      assert.equal(JSON.stringify(round.skills).includes(lastLine), false);
    };
    await check("auto");
    if (paged) {
      assert.equal(homeAgentDefinitions(h.home).skills.uses(off.ref.install_id, off.ref.skill_id).length, 1, "reading a page never rebooks the Skill");
      return;
    }
    await h.client.invoke(person, ref(skillCatalogActions.setState), { install_id: off.ref.install_id, skill_id: off.ref.skill_id, scope: "project", state: "manual" });
    await check("named");
  } finally {
    service.continuations.close(); await adapter.close(); await h.close();
  }
});

test("M3 S-skill-delegation: assistant-dispatch isolates per-round skill handles to the exact parent session, never child subagent sessions", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "assistant-handle-child-iso-"));
  const autoSkill = entry(0);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const invokedInputs: Array<{ session: string; input: unknown }> = [];
  const readBodiesRef = { capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID };
  const offered: ActionView[] = [{
    capability_id: skillCatalogActions.readBodies.capability_id, operation: "query",
    provider: { provider_id: SKILLS_PROVIDER_ID, title: "技能", kind: "system" }, availability: { available: true },
    action: { title: "读取技能正文", description: "按精确引用读技能正文", kind: "query", effect: "read", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } },
  }];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async () => reply("好的。")));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), agentHost = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "bd7981cf-36e1-4663-b548-333a670b85cc", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  agentHost.register(adapter);
  let capturedAuthority: import("@molis-ai/molis-work-service-agent-host").AgentStartAuthority | undefined;
  let capturedSessionId: string | undefined;
  const realStart = agentHost.start.bind(agentHost);
  agentHost.start = (async (runtimeId, request, authority) => {
    capturedAuthority = authority;
    capturedSessionId = request.session.session_id;
    return realStart(runtimeId, request, authority);
  }) as typeof agentHost.start;
  const service = new AssistantService(store, {
    personalSpace,
        host: async () => agentHost,
    authority: async () => ({
      manifest: { roles: [{ role_id: "assistant", name: "个人工作助理", execution: "operate", prompts: [], host_tools: [] }], prompts: [] },
      authorizedDirectories: [],
      actions: async (_runtime, { session } = {}) => ({
        discover: async () => offered,
        invoke: async (_ref, input) => { invokedInputs.push({ session: session?.session_id ?? "none", input }); return { results: [] }; },
      }),
    }),
    methods: {
      roles: async () => [],
      readRole: () => { throw new Error("not read"); },
      recordSkillUse: () => {},
      skills: async () => [autoSkill],
      readSkills: async () => [],
    },
  }, "web-user");
  try {
    const sent = await service.send({ text: "测试子会话句柄隔离", request_id: "child-isolation-1" }, {});
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "isolation round");
    assert.ok(capturedAuthority?.actions && capturedSessionId, "dispatch passed wrapped actions authority to host.start");
    const parentClient = await capturedAuthority.actions("prologue", { session: { session_id: capturedSessionId, runtime_id: "prologue" } });
    const childClient = await capturedAuthority.actions("prologue", { session: { session_id: `${capturedSessionId}-child`, runtime_id: "prologue" } });
    const unscopedClient = await capturedAuthority.actions("prologue");
    await parentClient.invoke(readBodiesRef, { refs: ["s1"] });
    await childClient.invoke(readBodiesRef, { refs: ["s1"] });
    await unscopedClient.invoke(readBodiesRef, { refs: ["s1"] });
    assert.deepEqual(invokedInputs, [
      { session: capturedSessionId, input: { refs: [autoSkill.ref] } },
      { session: `${capturedSessionId}-child`, input: { refs: ["s1"] } },
      { session: "none", input: { refs: ["s1"] } },
    ], "only the exact parent session translates s1 to the frozen SkillSelection; child and unscoped sessions never inherit parent handles");
  } finally {
    service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true });
  }
});

test("P1 #4 / U-LIM: the round receives its complete catalog, changes the person undid, and every chosen material", { timeout: 60_000 }, t => withObservedSdk(t, import.meta.url, async sdk => {
  const home = await mkdtemp(join(tmpdir(), "assistant-round-materials-"));
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const longLine = "说明内容".repeat(120);
  const manyMethods: SkillCatalogEntry[] = Array.from({ length: 450 }, (_, idx) => ({
    ...entry(idx),
    name: `自动方法-${idx}`,
    description: `${longLine}-${idx}`,
    when_to_use: `${longLine}-use-${idx}`,
    when_not_to_use: `${longLine}-not-${idx}`,
    pack: { ...entry(idx).pack, title: `扩展包-${idx}` },
  }));
  let capturedMaterials: AgentTextMaterial[] = [];
  const joinedParts = (id: string) => capturedMaterials.filter(item => item.material_id === id || item.material_id.startsWith(id + ".")).map(item => item.text).join("");
  const actionFor = (idx: number | string) => ({ capability_id: `demo.add.${idx}`, provider_id: "a017e66d-2e5b-4708-a2c6-c8fbd3599ff9" });
  const deliveredActions = () => JSON.parse(joinedParts("undone")).map((item: { action: ReturnType<typeof actionFor> }) => item.action);
  const methodBody = (ref: SkillRef) => ref.skill_id.padEnd(20_001, "做") + "最后一句";
  let currentMethods: SkillCatalogEntry[] = manyMethods;
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async () => reply("收到。")));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), agentHost = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "7c95414d-6246-4da7-9cfa-4fa15ff28b1e", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", context_tokens: 1_000_000 }),
    resolveCredential: () => "fixture-only" });
  agentHost.register(adapter);
  const realStart = agentHost.start.bind(agentHost);
  agentHost.start = (async (runtimeId, request, authority) => {
    capturedMaterials = [...(request.text_materials ?? [])];
    return realStart(runtimeId, request, authority);
  }) as typeof agentHost.start;
  const service = new AssistantService(store, {
    personalSpace,
        host: async () => agentHost,
    authority: async () => ({
      manifest: { roles: [{ role_id: "assistant", name: "个人工作助理", execution: "operate", prompts: [], host_tools: [] }], prompts: [] },
      authorizedDirectories: [],
      actions: async () => ({ discover: async () => [], invoke: async () => ({ results: [] }) }),
    }),
    methods: {
      roles: async () => [],
      readRole: () => { throw new Error("not read"); },
      recordSkillUse: () => {},
      skills: async () => currentMethods,
      readSkills: async (_project, refs) => refs.map(ref => ({ ref, ok: true as const, name: ref.skill_id, body: methodBody(ref) })),
    },
  }, "web-user");
  try {
    // Case A: even this large catalog reaches the runtime as one on-demand material.
    const workA = store.create({ actor_id: "web-user", scope: personalPartition.project_id, project_ref: personalPartition, title: "超额半静态测试", origin: null });
    store.saveUndo("web-user", {
      undo_id: "undo-a", action: actionFor("single"), work_id: workA.work_id, title: "已撤销的改动", state: "undone",
      created_at: "2026-11-24T00:00:00.000Z", undone_at: "2026-11-24T00:01:00.000Z",
      reference: { capability_id: "demo.undo", provider_id: "a017e66d-2e5b-4708-a2c6-c8fbd3599ff9" }, input: {},
    });
    const sentA = await service.send({
      work_id: workA.work_id, text: "继续处理", request_id: "overflow-semi-1",
      materials: [{ material_id: "m1", kind: "text", title: "用户补充材料", text: "必须看到的本轮材料", explicit: true }],
    }, {});
    await until(async () => (await service.read(sentA.work.work_id)).work.state === "completed", "case A");
    const idsA = capturedMaterials.map(item => item.material_id);
    const situationIdx = idsA.indexOf("situation");
    const catalog = capturedMaterials.slice(0, situationIdx).filter(item => item.material_id === "methods" || item.material_id.startsWith("methods."));
    assert.deepEqual(catalog.map(item => [item.material_id, item.delivery]), [["methods", "on-demand"]]);
    const rows = methodRows(catalog[0]!.text);
    assert.deepEqual(rows.map(row => [row.name, row.handle]), manyMethods.map((method, index) => [method.name, `s${index + 1}`]));
    assert.ok(situationIdx >= 0 && idsA.indexOf("undone") > situationIdx && idsA.indexOf("material-m1") > idsA.indexOf("undone"));
    assert.deepEqual(deliveredActions(), [actionFor("single")]);
    assert.ok(joinedParts("material-m1").endsWith("\n\n必须看到的本轮材料"));
    assert.equal(store.undos("web-user", workA.work_id).find(u => u.undo_id === "undo-a")?.told, true, "undo is marked told when actually included");

    // Case B: every undo is delivered in order, including those in the last chunk.
    currentMethods = [];
    const workB = store.create({ actor_id: "web-user", scope: personalPartition.project_id, project_ref: personalPartition, title: "超额动态测试", origin: null });
    const longUndoTitle = "undo-detail-".repeat(45);
    for (let idx = 0; idx < 1100; idx++) {
      store.saveUndo("web-user", {
        undo_id: `undo-b-${idx}`, work_id: workB.work_id, title: `${longUndoTitle}-${idx}`, action: actionFor(idx), state: "undone",
        created_at: "2026-11-24T00:00:00.000Z", undone_at: "2026-11-24T00:01:00.000Z",
        reference: { capability_id: "demo.undo", provider_id: "a017e66d-2e5b-4708-a2c6-c8fbd3599ff9" }, input: {},
      });
    }
    for (const state of ["pending", "completed"] as const) {
      store.saveUnsettled("web-user", { change_id: `change-${state}`, work_id: workB.work_id, title: `变更 ${state}`, action: actionFor(state),
        started_at: "2026-11-24T00:00:00.000Z", state });
    }
    const sentB = await service.send({ work_id: workB.work_id, text: "继续处理", request_id: "overflow-dynamic-1" }, {});
    await until(async () => (await service.read(sentB.work.work_id)).work.state === "completed", "case B");
    assert.deepEqual(deliveredActions(), Array.from({ length: 1100 }, (_, idx) => actionFor(idx)));
    assert.ok(store.undos("web-user", workB.work_id).every(u => u.told), "all delivered undos are marked told");
    for (const [id, state] of [["unsettled-pending", "pending"], ["unsettled", "completed"]] as const) assert.deepEqual(JSON.parse(joinedParts(id)), [{ action: actionFor(state), state }]);
    assert.ok(!joinedParts("undone").includes(longUndoTitle), "display names stay on the work view");
    assert.deepEqual(store.unsettled("web-user", workB.work_id, true).map(change => change.change_id), ["change-pending"]);

    // Case C: split attachments and undo notices arrive together.
    const workC = store.create({ actor_id: "web-user", scope: personalPartition.project_id, project_ref: personalPartition, title: "满额材料测试", origin: null });
    for (let idx = 0; idx < 300; idx++) {
      store.saveUndo("web-user", {
        undo_id: `undo-c-${idx}`, work_id: workC.work_id, title: `${longUndoTitle}-${idx}`, action: actionFor(idx), state: "undone",
        created_at: "2026-11-24T00:00:00.000Z", undone_at: "2026-11-24T00:01:00.000Z",
        reference: { capability_id: "demo.undo", provider_id: "a017e66d-2e5b-4708-a2c6-c8fbd3599ff9" }, input: {},
      });
    }
    const { materialsPerSend: most } = DEFAULT_ASSISTANT_BUDGETS;
    const full = Array.from({ length: most }, (_, i) => ({ material_id: `c${i}`, kind: "text" as const, title: `材料 ${i}`, explicit: true, text: i < 5 ? "长".repeat(18_000) : `短 ${i}` }));
    const sentC = await service.send({ work_id: workC.work_id, text: "继续处理", request_id: "overflow-sent-1", materials: full }, {});
    await until(async () => (await service.read(sentC.work.work_id)).work.state === "completed", "case C");
    for (const material of full) assert.ok(joinedParts(`material-${material.material_id}`).endsWith("\n\n" + material.text), material.material_id);
    assert.deepEqual(deliveredActions(), Array.from({ length: 300 }, (_, idx) => actionFor(idx)));
    assert.ok(store.undos("web-user", workC.work_id).every(u => u.told));

    // Case D (U-LIM, decision 91): a text past one material's bound sent straight to the Send entry is kept and given to the round
    // whole, under the title it came with.
    const { materialChars: one } = DEFAULT_ASSISTANT_BUDGETS;
    const longText = "长🟢\n".repeat(Math.ceil((one + 10) / 4));
    const sentD = await service.send({ text: "看这一段", request_id: "overflow-one-1",
      materials: [{ material_id: "d1", kind: "text", title: "长文", explicit: true, text: longText }] }, {});
    await until(async () => (await service.read(sentD.work.work_id)).work.state === "completed", "case D");
    const [kept] = store.rounds(sentD.work.work_id)[0]!.materials;
    assert.deepEqual([kept!.title, kept!.text], ["长文", longText]);
    assert.ok(joinedParts("material-d1").endsWith("\n\n" + longText), "the round gets it whole");

    // Case E: these chosen methods span more than 30 parts. Each distinct body reaches the original round whole.
    const chosen = manyMethods.slice(0, 16).map(({ ref }, i) => ({ material_id: `e${i}`, kind: "method" as const, title: "方法", explicit: true,
      method: { kind: "skill" as const, ref } }));
    const sentE = await service.send({ text: "按这些方法做", request_id: "overflow-methods", materials: chosen }, {});
    await until(async () => (await service.read(sentE.work.work_id)).work.state === "completed", "case E");
    for (const material of chosen) assert.ok(joinedParts(`material-${material.material_id}`).endsWith("\n" + methodBody(material.method.ref)), material.material_id);
    const [round] = store.rounds(sentE.work.work_id);
    assert.deepEqual(round?.materials.map(material => material.material_id), chosen.map(material => material.material_id));

    // A long request stays in the conversation and is offered to the model through the round's reader.
    const workF = store.create({ actor_id: "web-user", scope: personalPartition.project_id, project_ref: personalPartition, title: "长消息", origin: null });
    const words = "字".repeat(DEFAULT_ASSISTANT_BUDGETS.materialChars + 1) + "\n🟢末尾";
    const sentF = await service.send({ work_id: workF.work_id, text: words, request_id: "long-words" }, {});
    await until(async () => (await service.read(workF.work_id)).work.state === "completed", "case F");
    assert.deepEqual(store.rounds(workF.work_id).map(item => item.text), [words]);
    const session = (await service.read(workF.work_id)).work.session_id!;
    const view = await adapter.read({ session_id: session, run_id: sentF.run_id! });
    const openings = view.turns.filter(turn => turn.kind === "user" && !turn.steer);
    assert.equal(openings.length, 1, "the model reader pointer is never a second message from the user");
    assert.equal(openings[0]!.text, words);
    assert.ok(view.frozen.text_materials.some(material => material.material_id.startsWith("round-task-") && material.delivery === "on-demand" && material.total_chars === words.length));

    // RAC-2920: the SDK can refuse a text stage after hand-off but before opening a run.
    const work = store.create({ actor_id: "web-user", scope: personalPartition.project_id, project_ref: personalPartition, title: "材料暂存", origin: null });
    const send = { work_id: work.work_id, text: "读取材料", request_id: "refused-text-stage", materials: [
      { material_id: "source", kind: "text" as const, title: "来源", text: "材料正文", explicit: true, object: { kind: "note", id: "source", title: "来源" } },
    ] };
    const resources = sdk().resources, stage = resources.stage.bind(resources);
    const refuse = t.mock.method(resources, "stage", (declaration: Parameters<typeof stage>[0]) => {
      if (declaration.label === "agent-material") throw Object.assign(new Error("Resource staging failed"), { code: "RESOURCE_CAPACITY_FULL" });
      return stage(declaration);
    });
    await assert.rejects(service.send(send, {}), { code: "agent.material_capacity_full" });
    assert.equal(store.get("web-user", work.work_id).draft, send.text);
    assert.deepEqual(store.rounds(work.work_id), []);
    const links = () => store.relations.forWork({ work_id: work.work_id, project_id: PERSONAL_SPACE_PROJECT_ID }).filter(row => row.relation === "material");
    assert.deepEqual(links(), []);

    // AC-T21 / QRF-06: the work already exists, but the refused round has received none of its materials.
    const source = send.materials[0]!;
    for (const [name, origin] of [["delegated", source.object.id], ["page", "page-id"], ["attachment", null]] as const) {
      const text = "保留草稿 " + name;
      await assert.rejects(service.send({ text, request_id: "new-draft-" + name, materials: [source],
        ...(name === "delegated" ? { origin_material_id: source.material_id } : {}),
        ...(name === "page" ? { context: { source: { surface: "notes" }, object: { kind: "note", id: "page-id" }, captured_at: new Date().toISOString() } } : {}) }, {}), { code: "agent.material_capacity_full" });
      const draft = store.list("web-user").find(row => row.draft === text);
      assert.ok(draft);
      assert.deepEqual(store.rounds(draft.work_id), []);
      assert.deepEqual(store.relations.forWork({ work_id: draft.work_id, project_id: PERSONAL_SPACE_PROJECT_ID }).map(row => [row.relation, row.object.id]),
        origin ? [["origin", origin]] : []);
    }
    refuse.mock.restore();
    await service.send(send, {});
    assert.equal(store.rounds(work.work_id).length, 1, "a confirmed refusal frees the original request id for the person's next send");
    assert.deepEqual(links().map(row => row.object.id), ["source"]);
  } finally {
    service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true });
  }
}));

test("CUI-16 the methods a round used are listed once each: one the person named as theirs, also where the round read it, and the same method of another installation as its own choice", () => {
  const ref = { skill_id: "audit", source: { kind: "plugin" as const, plugin_id: "provider" }, install_id: "installation" }, other = { ...ref, install_id: "different-install" };
  const named = { material_id: "requested", kind: "method", title: "统计核验", explicit: true, method: { kind: "skill", ref } } as const;
  const read = [{ name: "requested", ref, call_id: "selected" }, { name: "统计核验", ref: other, call_id: "auto" }], own = { ref: other, name: "统计核验", picked: "auto", call_id: "auto" };
  assert.deepEqual(roundSkillPicks({ materials: [named] }, { skill_reads: read }), [{ ref, name: "统计核验", picked: "named" }, own]);
  assert.deepEqual(roundSkillPicks({ materials: [] }, { skill_reads: read.slice(1) }), [own]);
});
