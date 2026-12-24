import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { promptLayerOf } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { MATERIALS_PROVIDER_ID, materialsActions, type MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { WorkspaceDocumentSymbol, WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { AGENT_PICK_HEAD_CHARS, AGENT_PICK_TEXT_CHARS, agentHostCapabilities, agentPickedMaterialKey, type AgentFrozenRole, type AgentMaterialsCheckRequest, type AgentPickChangedPolicy,
  type AgentPickedMaterial, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions, type KnowledgeReadRequest, type KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import {
  AgentHost,
  pickedTextMaterial,
  readPickedMaterials,
  registerAgentHostCapabilities,
  type AgentMaterialReaders,
} from "@molis-ai/molis-work-service-agent-host";
import {
  assertPinnedMaterialResult,
  emptyCapabilityMatrix,
  pickedTextMaterials,
  pinnedMaterialRevisions,
  withPickedMaterials,
  withPinnedKnowledgeRevision,
} from "@molis-ai/molis-work-service-agent-host/testing";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { pickEnvelope, requestData, requestEnvelope } from "./coding-request-data.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// 62-4B-1a: the person's picks for a round travel as references in the start request; the agent-host reads each one as the round
// starts, with the readers the Host gave the caller, and puts them among the caller's own materials where it said.

const owner = { project_id: "board-1", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install-1", actor_id: "tester" };
const session = { session_id: "session-1", runtime_id: "probe" };
const directory = { canonical_path: "/tmp/ws", realpath_verified: true };

/** A Host with a probe runtime that keeps what each start hands it. */
function probeHost() {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
  const started: AgentStartRequest[] = [];
  const capabilities = Object.fromEntries(["session.create", "session.read", "run.start", "run.observe", "run.control"].map(key => [key, "supported"]));
  host.register({
    descriptor: { runtime_id: "probe", display_name: "probe", provider_version: "1.0.0", capabilities: { ...emptyCapabilityMatrix(), ...capabilities } },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    async createSession() { return session; },
    async readSession(ref: unknown) { return { session: ref, owner, title: "probe", runs: [], latest_run: null }; },
    async start(request: AgentStartRequest & { role: AgentFrozenRole }) {
      started.push(request);
      return { ref: { ...session, run_id: "run-1" }, frozen: { role_id: request.role.role_id, execution: request.role.execution, model_id: "m",
        prompts: request.role.prompts.map(prompt => ({ prompt_id: prompt.prompt_id, hash: prompt.hash, layer: promptLayerOf(prompt) })),
        skills: [], mcp_tools: [], host_tools: [...request.role.host_tools], text_materials: [], budget: null, directory } };
    },
  } as never);
  const start = (extra: Partial<AgentStartRequest>, readers?: AgentMaterialReaders) => host.start("probe",
    { session, ...owner, task: "读这些资料", role_id: "reader", directory, ...extra } as AgentStartRequest,
    { manifest: codingAgentManifest, authorizedDirectories: [directory.canonical_path], prompts: codingPrompts, ...(readers ? { materialReaders: readers } : {}) } as never);
  return { started, start };
}

const page = (id: string, title = id): AgentPickedMaterial => ({ ref: { subject: { kind: "page", id }, pin: { mode: "current", read_revision: "picked" } }, title });
const file = (id: string, revision: string): AgentPickedMaterial => ({ ref: { subject: { kind: "workspace_file", id: `ws:${id}` }, pin: { mode: "current", read_revision: revision } }, title: id });

/** The project's pieces as their readers answer, and each read asked of them. */
function readersOf(pieces: Record<string, { text: string; refuse?: ActionError }>, folder = { text: "文件正文", revision: "sha-now" }) {
  const reads: Array<["knowledge", KnowledgeReadRequest] | ["materials", { ref: MaterialRef; mode: string }]> = [];
  const readers: AgentMaterialReaders = {
    async knowledge(input) {
      reads.push(["knowledge", input]);
      const subject = input.subject as { kind: string; id: string }, piece = pieces[subject.id];
      if (!piece) throw new ActionError("knowledge.unknown", "No such piece", { kind: "not_found", text_key: "common.error.not-found" });
      if (piece.refuse) throw piece.refuse;
      const text = piece.text.slice(0, input.max_chars);
      return { subject, ref: null, revision: `r-${subject.id}`, title: `Title ${subject.id}`, layer: "original", text, start: 0, end: text.length,
        start_line: 1, end_line: 1, total_lines: 1, remaining: piece.text.length - text.length, owner_truncated: false, round_chars_left: null };
    },
    async materials(input) {
      reads.push(["materials", input]);
      const picked = input.ref.pin.mode === "current" ? input.ref.pin.read_revision : undefined;
      return { ref: { ...input.ref, pin: { mode: "current", read_revision: picked ?? folder.revision } }, title: "notes.md", read_revision: folder.revision, comparable: true,
        state: picked === folder.revision ? "ok" : "changed", ...(input.mode === "text" ? { text: folder.text } : {}) };
    },
  };
  return { reads, readers };
}

test("62-4B-1a the Host reads the first 30 picks inline and lists the rest pinned, where the caller put them", async () => {
  const { started, start } = probeHost();
  const pieces = Object.fromEntries(Array.from({ length: 30 }, (_, index): [string, { text: string }] => [`p${index + 1}`, { text: index === 0 ? "长".repeat(AGENT_PICK_TEXT_CHARS + 5) : `正文 ${index + 1}` }]));
  const { reads, readers } = readersOf(pieces);
  // A folder file first, 29 pages inline; one page and one more folder file past them.
  const picks = [file("a.md", "sha-now"), ...Array.from({ length: 30 }, (_, index) => page(`p${index + 1}`)), file("b.md", "sha-now")];
  const own = [{ material_id: "plan", title: "Plan", text: "计划" }, { material_id: "after", title: "After", text: "之后" }];
  await start({ text_materials: own, materials: picks, materials_at: 1 }, readers);
  const request = started[0]!, materials = request.text_materials ?? [];
  assert.equal(Object.hasOwn(request, "materials") || Object.hasOwn(request, "materials_at"), false, "the runtime gets materials, not the picks");
  assert.equal(materials.length, 33);
  assert.deepEqual([materials[0]!.material_id, materials.at(-1)!.material_id], ["plan", "after"], "the picks go where the caller put them");
  // Inline ones are read with their text, the rest only checked.
  assert.deepEqual(reads.map(([via, input]) => via === "materials" ? [via, (input as { mode: string }).mode] : [via, (input as KnowledgeReadRequest).max_chars]),
    [["materials", "text"], ...Array.from({ length: 29 }, () => ["knowledge", AGENT_PICK_TEXT_CHARS]), ["knowledge", AGENT_PICK_HEAD_CHARS], ["materials", "head"]]);
  const folder = materials[1]!;
  assert.deepEqual([folder.title, folder.read_revision, folder.delivery], ["notes.md", "sha-now", "full"]);
  // One header line, then the text exactly as read (62-4B-1a: lines stay countable for citations).
  assert.deepEqual(pickEnvelope(folder.text, "materials.read"), { ref: picks[0]!.ref, revision: "sha-now", title: "notes.md", clipped: false, text: "文件正文" });
  const long = materials[2]!;
  assert.deepEqual([long.material_id, long.title, long.delivery, long.read_revision], ["page:p1@r-p1", "Title p1", "clipped", "r-p1"]);
  assert.deepEqual(pickEnvelope(long.text, "knowledge.read").next, { subject: { kind: "page", id: "p1" }, expected_revision: "r-p1", offset: AGENT_PICK_TEXT_CHARS });
  assert.deepEqual(long.material_ref, { subject: { kind: "page", id: "p1" }, pin: { mode: "current", read_revision: "r-p1" } }, "a live pick keeps the revision it was read at");
  const list = materials[31]!;
  assert.equal(list.material_id, "selected-materials-overflow@2");
  assert.deepEqual(list.overflow_materials?.map(item => [item.title, item.read_revision, item.delivery]), [["Title p30", "r-p30", "on-demand"], ["notes.md", "sha-now", "on-demand"]]);
  assert.deepEqual(requestData(list.text, "selected_materials"), { total: 32, inline: 30, items: [
    { title: "Title p30", capability_id: "knowledge.read", input: { subject: { kind: "page", id: "p30" }, expected_revision: "r-p30" } },
    { title: "notes.md", capability_id: "materials.read", input: { ref: picks[31]!.ref, mode: "text" } },
  ] }, "each listed pick names the read that gets the revision it was checked at");
});

test("a round takes every pick the person made, however many", async () => {
  const { started, start } = probeHost();
  const ids = Array.from({ length: 201 }, (_, index) => `p${index}`);
  const { readers } = readersOf(Object.fromEntries(ids.map(id => [id, { text: id }])));
  await start({ materials: ids.map(id => page(id)) }, readers);
  const list = started[0]!.text_materials!.at(-1)!;
  const { total, inline, items } = requestData(list.text, "selected_materials") as { total: number; inline: number; items: unknown[] };
  assert.deepEqual([total, inline, items.length], [201, 30, 171]);
});

test("62-4B-1a an unreadable pick refuses the round before the runtime is asked, naming every such pick and why", async () => {
  const { started, start } = probeHost();
  const version = { version_uuid: "422cdc12-098e-5d53-b96f-e0261eb1f1cd" };
  const kept = new ActionError("knowledge.excluded", "Kept from agents", { kind: "forbidden", text_key: "common.error.forbidden" });
  const { readers } = readersOf({ ok: { text: "可读" }, kept: { text: "", refuse: kept }, report: { text: "", refuse: new ActionError("knowledge.unreadable", "Owner unavailable", { kind: "unavailable", text_key: "common.error.unavailable" }) } });
  const report: AgentPickedMaterial = { ref: { subject: { kind: "artifact", id: "report" }, pin: { mode: "fixed", version } }, title: "报告" };
  const picks = [page("ok"), page("kept", "不给 Agent 用"), page("gone"), file("c.md", "sha-before"), report];
  await assert.rejects(start({ materials: picks }, readers), (error: ActionError) => {
    assert.deepEqual([error.code, error.kind, error.text_key, error.text_args], ["agent.material_unreadable", "invalid", "workbench.agent-host.error.materials-unreadable", { title: "不给 Agent 用", count: 4 }]);
    assert.deepEqual((error.details as { failed_materials: unknown[] }).failed_materials, [
      { index: 1, key: agentPickedMaterialKey(picks[1]!.ref), title: "不给 Agent 用", failure_kind: "forbidden", error_code: "knowledge.excluded" },
      { index: 2, key: agentPickedMaterialKey(picks[2]!.ref), title: "gone", failure_kind: "not_found", error_code: "knowledge.unknown" },
      { index: 3, key: agentPickedMaterialKey(picks[3]!.ref), title: "c.md", failure_kind: "changed" },
      { index: 4, key: agentPickedMaterialKey(report.ref), title: "报告", failure_kind: "unavailable", error_code: "knowledge.unreadable", version_uuid: version.version_uuid },
    ]);
    return true;
  });
  await assert.rejects(start({ materials: [page("gone", "已删除")] }, readers),
    { code: "agent.material_unreadable", text_key: "workbench.agent-host.error.material-unreadable", text_args: { title: "已删除" } });
  // A caller the Host gave no readers cannot bring picks.
  await assert.rejects(start({ materials: [page("ok")] }), (error: ActionError) =>
    error.code === "agent.material_unreadable" && (error.details as { failed_materials: Array<{ failure_kind: string }> }).failed_materials[0]!.failure_kind === "unavailable");
  await assert.rejects(start({ materials: [page("ok"), page("ok")] }, readers), { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.materials-duplicate" });
  await assert.rejects(start({ materials: [page("ok")], materials_at: 1 }, readers), { code: "agent.capability_unavailable", text_key: "common.error.invalid" });
  assert.equal(started.length, 0, "no refused start reaches the runtime");
});

test("62-4B-1a the caller declares what a changed file does, and its own reader, room and citation anchor go in the one envelope", async () => {
  // `refuse` (Coding, C13) names the file changed since it was picked; `read-latest` (the Assistant, Decision 70) takes the latest and pins it.
  const { readers } = readersOf({});
  const picked = [file("c.md", "sha-before")];
  const refused = await readPickedMaterials(picked, readers, { changed: "refuse", with_text: 1 });
  assert.deepEqual([refused.reads.length, refused.failed.map(item => [item.index, item.failure_kind])], [0, [[0, "changed"]]]);
  const latest = await readPickedMaterials(picked, readers, { changed: "read-latest", with_text: 1 });
  assert.equal(latest.failed.length, 0);
  const pinned = { subject: { kind: "workspace_file", id: "ws:c.md" }, pin: { mode: "current", read_revision: "sha-now" } };
  assert.deepEqual([latest.reads[0]!.revision, latest.reads[0]!.ref, latest.reads[0]!.text], ["sha-now", pinned, "文件正文"]);
  // A plugin declares it with its start; the runtime gets the materials, not the policy.
  const { started, start } = probeHost();
  await start({ materials: picked, materials_changed: "read-latest" }, readers);
  assert.equal(started[0]!.text_materials![0]!.read_revision, "sha-now");
  assert.equal(Object.hasOwn(started[0]!, "materials_changed"), false);

  // The owner's own reader (how the Assistant reads as the person): whole, named by that reader; a refusal comes back as data with its cause.
  const reader = { capability_id: "notes.read", provider_id: "notes-provider", kind: "plugin" as const, plugin_id: "notes", plugin_install_id: "notes-1" };
  const whole = "第一行\r\n第二行\n" + "长".repeat(30_000);
  const owned: AgentMaterialReaders = { materials: readers.materials, async owner(pick) {
    if (pick.ref.subject.id === "gone") throw new ActionError("notes.not_found", "Gone", { kind: "not_found", text_key: "common.error.not-found" });
    return { context: { subject: pick.ref.subject, revision: "n2", title: "笔记", content: pick.ref.subject.id === "long" ? whole : "短笔记", truncated: false, next_cursor: null }, reader };
  } };
  const notes = await readPickedMaterials([page("short"), page("long"), page("gone")], owned, { changed: "read-latest", with_text: 3 });
  assert.deepEqual(notes.failed.map(({ index, failure_kind, error_code, cause }) => [index, failure_kind, error_code, (cause as ActionError).code]), [[2, "not_found", "notes.not_found", "notes.not_found"]]);
  const [short, long] = notes.reads;
  assert.deepEqual([short!.via, short!.revision, short!.text], ["owner", "n2", "短笔记"]);
  // The caller's room and its name for the pick: a short one inline with the caller's citation anchor; a long one whole on demand, never cut.
  const inline = pickedTextMaterial(short!, { material_id: "material-short", material_chars: 20_000, cite: "#ref-0000abcd-1" });
  assert.deepEqual([inline.material_id, inline.title, inline.delivery, inline.read_by_range], ["material-short", "笔记", "full", undefined]);
  assert.deepEqual(pickEnvelope(inline.text, "notes.read"), { subject: { kind: "page", id: "short" }, revision: "n2", title: "笔记", clipped: false,
    cite: { first_line: "#ref-0000abcd-1-L1", lines: 1 }, text: "短笔记" });
  assert.deepEqual(inline.cite, { anchor: "#ref-0000abcd-1", lines: 1 }, "the material records where its answer may cite it");
  const onDemand = pickedTextMaterial(long!, { material_id: "material-long", material_chars: 20_000 });
  assert.deepEqual([onDemand.read_by_range, onDemand.delivery], [true, "on-demand"]);
  assert.equal(pickEnvelope(onDemand.text, "notes.read").text, whole, "past the caller's room it goes whole, by reference");
  // Its text goes as lines: line N is entry N, a carriage return stays in its line, and nothing leaves the one fenced JSON line (S-13).
  const { lines } = requestEnvelope(onDemand.text, "notes.read") as Record<string, unknown>;
  assert.deepEqual((lines as string[]).slice(0, 2), ["第一行\r", "第二行"]);
  // A read the caller's call stopped fails as that stop, never as a pick that cannot be read.
  const stop = new AbortController();
  const stopping: AgentMaterialReaders = { materials: readers.materials, signal: stop.signal,
    async knowledge() { stop.abort(); throw new DOMException("The call stopped", "AbortError"); } };
  await assert.rejects(readPickedMaterials([page("p1")], stopping, { changed: "refuse", with_text: 1 }), { name: "AbortError" });
  // A caller that cuts one pick's text says how much went and where to read on.
  const cut = pickedTextMaterial(latest.reads[0]!, { pick_chars: 2 });
  assert.deepEqual(pickEnvelope(cut.text, "materials.read"), { ref: pinned, revision: "sha-now", title: "notes.md", clipped: true, next: { ref: pinned, mode: "text" }, text: "文件" });
  assert.deepEqual([cut.delivery, cut.total_chars, cut.delivered_chars], ["clipped", 4, 2]);
});

test("62-4B-1a a plugin checks the picks it carries with agent.materials.check: read as itself, refused as a start is, each reader and revision returned", async () => {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
  const kept = new ActionError("knowledge.excluded", "Kept from agents", { kind: "forbidden", text_key: "common.error.forbidden" });
  const { reads, readers } = readersOf({ p1: { text: "正文" }, kept: { text: "", refuse: kept } });
  let given: AgentMaterialReaders | undefined = readers;
  const handlers = new Map<string, Function>();
  registerAgentHostCapabilities({ register: (definition, handler) => { handlers.set(definition.capability_id, handler); return () => {}; } },
    { agentHost: () => host, projectId: () => owner.project_id,
      authority: () => ({ manifest: codingAgentManifest, authorizedDirectories: [], ...(given ? { materialReaders: given } : {}) }) });
  // The plugin's own call, as the Host issued its caller.
  const asPlugin = { consumer: "plugin", plugin: { ...owner, assertActive() {}, declaration: {} }, beforeEffect: async () => {}, assertAuthorityCurrent: () => {} };
  const check = (input: AgentMaterialsCheckRequest) => handlers.get(agentHostCapabilities.checkMaterials.capability_id)!({ project_id: owner.project_id }, input, asPlugin);

  // The first `inline` are read with their text, as the round will read them; the rest by their head.
  assert.deepEqual(await check({ materials: [page("p1"), file("a.md", "sha-now")], changed: "refuse", inline: 1 }), { materials: [
    { via: "knowledge.read", ref: { subject: { kind: "page", id: "p1" }, pin: { mode: "current", read_revision: "r-p1" } }, read_revision: "r-p1" },
    { via: "materials.read", ref: { subject: { kind: "workspace_file", id: "ws:a.md" }, pin: { mode: "current", read_revision: "sha-now" } }, read_revision: "sha-now" },
  ] });
  assert.deepEqual(reads.map(([via, input]) => via === "materials" ? [via, (input as { mode: string }).mode] : [via, (input as KnowledgeReadRequest).max_chars]),
    [["knowledge", AGENT_PICK_TEXT_CHARS], ["materials", "head"]]);
  // Refused as a start that brings them is: every unreadable pick named, a file changed since it was picked among them.
  await assert.rejects(check({ materials: [page("p1"), page("kept", "不给 Agent 用"), file("c.md", "sha-before")], changed: "refuse", inline: 30 }), (error: ActionError) => {
    assert.deepEqual([error.code, error.text_key, error.text_args], ["agent.material_unreadable", "workbench.agent-host.error.materials-unreadable", { title: "不给 Agent 用", count: 2 }]);
    assert.deepEqual((error.details as { failed_materials: Array<Record<string, unknown>> }).failed_materials.map(item => [item.index, item.failure_kind, Object.hasOwn(item, "cause")]),
      [[1, "forbidden", false], [2, "changed", false]], "a reader's own error never leaves the Host");
    return true;
  });
  // The caller's own policy decides a changed file.
  assert.equal((await check({ materials: [file("c.md", "sha-before")], changed: "read-latest", inline: 0 })).materials[0]!.read_revision, "sha-now");
  assert.deepEqual(await check({ materials: [], changed: "refuse", inline: 0 }), { materials: [] });
  await assert.rejects(check({ materials: [page("p1"), page("p1")], changed: "refuse", inline: 0 }), { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.materials-duplicate" });
  // A plugin the Host gave no readers checks nothing: each pick is one that cannot be read now.
  given = undefined;
  await assert.rejects(check({ materials: [page("p1")], changed: "refuse", inline: 1 }), (error: ActionError) =>
    error.code === "agent.material_unreadable" && (error.details as { failed_materials: Array<{ failure_kind: string }> }).failed_materials[0]!.failure_kind === "unavailable");
});

test("62-4B-1a a pick says its own changed policy, over the caller's, and keeps its key; a plugin's start and check carry it", async () => {
  const { readers } = readersOf({});
  // A pick that means the file as it is when the person sends is `read-latest`; one that means what they picked is `refuse` (C13).
  const latest: AgentPickedMaterial = { ...file("c.md", "sha-before"), changed: "read-latest" }, kept = file("d.md", "sha-before");
  const both = await readPickedMaterials([latest, kept], readers, { changed: "refuse", with_text: 2 });
  assert.deepEqual([both.reads.map(read => [read.pick.title, read.revision]), both.failed.map(item => [item.index, item.failure_kind])], [[["c.md", "sha-now"]], [[1, "changed"]]]);
  const refused = await readPickedMaterials([{ ...kept, changed: "refuse" }], readers, { changed: "read-latest", with_text: 1 });
  assert.deepEqual(refused.failed.map(item => item.failure_kind), ["changed"]);
  const { started, start } = probeHost();
  await assert.rejects(start({ materials: [latest, kept] }, readers), (error: ActionError) => {
    assert.deepEqual((error.details as { failed_materials: unknown[] }).failed_materials, [{ index: 1, key: agentPickedMaterialKey(kept.ref), title: "d.md", failure_kind: "changed" }]);
    return true;
  });
  await start({ materials: [latest] }, readers);
  assert.equal(started[0]!.text_materials![0]!.read_revision, "sha-now");
  assert.equal(agentPickedMaterialKey(latest.ref), agentPickedMaterialKey(file("c.md", "sha-before").ref), "the policy is not part of which pick it is");
  // The action inputs keep it: an undeclared field would be dropped before the Host saw it.
  const check = { materials: [latest], changed: "refuse", inline: 1 };
  assert.deepEqual(assertActionInput(agentHostCapabilities.checkMaterials.action.input_schema, check), check);
  assert.throws(() => assertActionInput(agentHostCapabilities.checkMaterials.action.input_schema, { ...check, materials: [{ ...latest, changed: "sometimes" }] }), { code: "actions.input_invalid" });
});

test("91-4 CUI-11 a send's picks get citation addresses: each with its text is its place among the picks, said alike to the model and on the material, and an address never names two texts", async () => {
  const { started, start } = probeHost();
  const pieces = Object.fromEntries(Array.from({ length: 31 }, (_, index): [string, { text: string }] => [`p${index + 1}`, { text: index === 1 ? "第一行\r\n\n第三行\n" : `正文 ${index + 1}` }]));
  const { readers } = readersOf(pieces);
  const own = [{ material_id: "plan", title: "Plan", text: "计划" }];
  await start({ text_materials: own, materials: Array.from({ length: 31 }, (_, index) => page(`p${index + 1}`)), materials_at: 1, materials_cite: true }, readers);
  const request = started[0]!, materials = request.text_materials ?? [];
  assert.equal(Object.hasOwn(request, "materials_cite"), false, "the runtime gets the addressed materials, not the wish");
  assert.equal(materials[0]!.cite, undefined, "the caller's own materials are not addressed");
  const second = materials[2]!;
  // Lines as the pick's `lines` has them: a CRLF's line keeps its carriage return, and a final line feed opens an empty last line.
  const name = /^#ref-([0-9a-f]{8})-2$/.exec(second.cite?.anchor ?? "")?.[1]; assert.ok(name);
  assert.equal(second.cite!.lines, 4);
  assert.deepEqual(pickEnvelope(second.text, "knowledge.read").cite, { first_line: `#ref-${name}-2-L1`, lines: 4 });
  assert.deepEqual(materials.slice(1, 31).map(item => item.cite?.anchor), Array.from({ length: 30 }, (_, index) => `#ref-${name}-${index + 1}`));
  assert.equal(materials[31]!.cite, undefined, "a pick past the inline ones travels without its text, so nothing in it can be cited");
  // The same texts keep their addresses, so they are the same words in the next round; one that reads otherwise now gives the send new ones.
  const live = { text: "文件正文", revision: "sha-now" }, { readers: reading } = readersOf(pieces, live);
  const send = async () => {
    await start({ materials: [page("p1"), { ...file("c.md", "sha-now"), changed: "read-latest" }], materials_cite: true }, reading);
    return started.at(-1)!.text_materials!.map(item => item.cite!.anchor);
  };
  const once = await send();
  assert.deepEqual(await send(), once);
  Object.assign(live, { text: "改过的正文", revision: "sha-later" });
  const changed = await send();
  assert.equal(changed.some(anchor => once.includes(anchor)), false);
  // Unasked, nothing is addressed; a name of the caller's own never reaches the Host.
  const { started: plain, start: startPlain } = probeHost();
  await startPlain({ materials: [page("p1")] }, readers);
  assert.equal(plain[0]!.text_materials![0]!.cite, undefined);
  const input = { session, task: "读", role_id: "reader", materials: [page("p1")], materials_cite: true };
  const checked = (value: unknown) => assertActionInput(agentHostCapabilities.startRun.action.input_schema, value) as [string, { materials_cite?: boolean; text_materials?: Array<Record<string, unknown>> }];
  assert.equal(checked(["probe", input])[1].materials_cite, true);
  assert.throws(() => checked(["probe", { ...input, materials_cite: "0a1b2c3d" }]), { code: "actions.input_invalid" });
  // A caller cannot address its own material: an undeclared field is dropped before the Host sees it.
  const forged = checked(["probe", { ...input, text_materials: [{ material_id: "own", title: "Own", text: "x", cite: { anchor: "#ref-0a1b2c3d-9", lines: 1 } }] }]);
  assert.equal(Object.hasOwn(forged[1].text_materials![0]!, "cite"), false);
});

const STREAK = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n");
const streakLines = (first: number, count: number) => STREAK.split("\n").slice(first - 1, first - 1 + count).join("\n");
/** A definition from line `first` to line `last` (1-based), as a language service gives it (0-based). */
const definition = (name: string, first: number, last: number): WorkspaceDocumentSymbol => ({ name, range: { start: { line: first - 1, character: 2 }, end: { line: last - 1, character: 1 } } });
const streakFile = { kind: "workspace_file", id: "ws:src/streak.ts" };
/** A definition the person picked: its name at its first line, in the revision they picked it in. */
const symbolPick = (revision: string, line = 5, changed?: AgentPickChangedPolicy): AgentPickedMaterial => ({ ref: { subject: streakFile, pin: { mode: "current", read_revision: revision },
  range: { anchor: "currentStreak", line } }, title: "currentStreak", ...(changed ? { changed } : {}) });

/** A file of the project's folders as its symbols reader and the materials service answer now; `read` is a revision the file moved on to in between. */
function symbolReaders(state: { revision: string; symbols: WorkspaceSymbols | WorkspaceDocumentSymbol[]; read?: string; missing?: boolean }) {
  const asked: string[] = [];
  const readers: AgentMaterialReaders = {
    async knowledge() { throw new Error("no pick here is read by knowledge.read"); },
    async symbols(input) {
      asked.push(`symbols ${input.workspace_id} ${input.path.join("/")}`);
      return Array.isArray(state.symbols) ? { outcome: "symbols", fingerprint: state.revision, symbols: state.symbols } : state.symbols;
    },
    async materials({ ref, mode }) {
      const range = ref.range, revision = state.read ?? state.revision;
      asked.push(`materials ${mode} ${range?.line ? `${range.line}+${range.length}` : "whole"}`);
      if (state.missing) throw new ActionError("actions.subject_unavailable", "File missing", { text_key: "workbench.native-files.file-no-longer-exists" });
      const text = range?.line ? streakLines(range.line, range.length ?? 1) : STREAK, start = range?.line ? STREAK.indexOf(text) : 0;
      return { ref, title: "streak.ts", read_revision: revision, comparable: true, state: ref.pin.mode === "current" && ref.pin.read_revision === revision ? "ok" : "changed",
        ...(range?.line ? { selection: { start, end: start + text.length } } : {}), ...(mode === "text" ? { text } : {}) };
    },
  };
  return { asked, readers };
}

test("62-4B-1a a picked definition is found through the caller's own symbols read, then read as the whole lines it spans in that revision", async () => {
  const state: Parameters<typeof symbolReaders>[0] = { revision: "sha-1", symbols: [definition("currentStreak", 5, 10), definition("longestStreak", 12, 14)] };
  const { asked, readers } = symbolReaders(state);
  const exact = await readPickedMaterials([symbolPick("sha-1")], readers, { changed: "refuse", with_text: 1 });
  const found: MaterialRef = { subject: streakFile, pin: { mode: "current", read_revision: "sha-1" }, range: { anchor: "currentStreak", line: 5, length: 6 } };
  assert.equal(exact.failed.length, 0);
  assert.deepEqual([exact.reads[0]!.ref, exact.reads[0]!.revision, exact.reads[0]!.text], [found, "sha-1", streakLines(5, 6)]);
  assert.deepEqual(asked.splice(0), ["symbols ws src/streak.ts", "materials text 5+6"], "found by the definitions of the file, then read by the materials service");
  // One envelope: the reference as read, with its lines and where they fall in the file.
  const start = STREAK.indexOf(streakLines(5, 6));
  assert.deepEqual(pickEnvelope(pickedTextMaterial(exact.reads[0]!).text, "materials.read"),
    { ref: found, revision: "sha-1", title: "streak.ts", selection: { start, end: start + streakLines(5, 6).length }, clipped: false, text: streakLines(5, 6) });
  // Cut short, it reads on by the same reference, range included: the same whole lines, in full, credited to this pick's read.
  const cut = pickedTextMaterial(exact.reads[0]!, { pick_chars: 4 });
  assert.deepEqual([pickEnvelope(cut.text, "materials.read").next, cut.delivery], [{ ref: found, mode: "text" }, "clipped"]);
  // Past the inline ones it is checked by its head, and listed with the read that gets the same lines.
  const listed = await readPickedMaterials([symbolPick("sha-1")], readers, { changed: "refuse", with_text: 0 });
  assert.deepEqual(asked.splice(0), ["symbols ws src/streak.ts", "materials head 5+6"]);
  assert.deepEqual(requestData(pickedTextMaterials(listed.reads, { inline: 0 })[0]!.text, "selected_materials").items[0].input, { ref: found, mode: "text" });

  // The file changed since the pick: refused under `refuse`, before anything is read for it.
  state.revision = "sha-2";
  state.symbols = [definition("currentStreak", 8, 9), definition("longestStreak", 12, 14)];
  const refused = await readPickedMaterials([symbolPick("sha-1")], readers, { changed: "refuse", with_text: 1 });
  assert.deepEqual([refused.failed.map(item => item.failure_kind), asked.splice(0)], [["changed"], ["symbols ws src/streak.ts"]]);
  // Under `read-latest`, its own or the caller's, the only definition of that name, wherever it went.
  for (const latest of [await readPickedMaterials([symbolPick("sha-1", 5, "read-latest")], readers, { changed: "refuse", with_text: 1 }),
    await readPickedMaterials([symbolPick("sha-1")], readers, { changed: "read-latest", with_text: 1 })]) {
    assert.deepEqual([latest.reads[0]!.ref.range, latest.reads[0]!.revision, latest.reads[0]!.text], [{ anchor: "currentStreak", line: 8, length: 2 }, "sha-2", streakLines(8, 2)]);
  }
  // More than one of that name: the one at the same line, else it cannot be told which.
  state.symbols = [definition("currentStreak", 5, 6), definition("currentStreak", 20, 22)];
  assert.deepEqual((await readPickedMaterials([symbolPick("sha-1", 5, "read-latest")], readers, { changed: "refuse", with_text: 1 })).reads[0]!.ref.range,
    { anchor: "currentStreak", line: 5, length: 2 });
  state.symbols = [definition("currentStreak", 15, 16), definition("currentStreak", 20, 22)];
  assert.deepEqual((await readPickedMaterials([symbolPick("sha-1", 5, "read-latest")], readers, { changed: "refuse", with_text: 1 })).failed.map(item => item.failure_kind), ["changed"]);
  // None of that name any more: gone. Nor in an unchanged file at the line the person picked.
  state.symbols = [definition("longestStreak", 12, 14)];
  assert.deepEqual((await readPickedMaterials([symbolPick("sha-1", 5, "read-latest")], readers, { changed: "refuse", with_text: 1 })).failed.map(item => item.failure_kind), ["not_found"]);
  state.symbols = [definition("currentStreak", 6, 9)];
  assert.deepEqual((await readPickedMaterials([symbolPick("sha-2")], readers, { changed: "refuse", with_text: 1 })).failed.map(item => item.failure_kind), ["not_found"]);
  asked.length = 0;

  // The file moved on between finding the definition and reading its lines: those are not the lines found, under either policy.
  state.symbols = [definition("currentStreak", 5, 10)];
  state.read = "sha-3";
  for (const changed of ["refuse", "read-latest"] as const) {
    assert.deepEqual((await readPickedMaterials([symbolPick("sha-2")], readers, { changed, with_text: 1 })).failed.map(item => item.failure_kind), ["changed"]);
  }
  delete state.read;
  // A file the service cannot read is refused by the file's own reader (gone, here); a file it can read without a service is unavailable now.
  state.symbols = { outcome: "unreadable" };
  state.missing = true;
  assert.deepEqual((await readPickedMaterials([symbolPick("sha-2")], readers, { changed: "refuse", with_text: 1 })).failed.map(item => [item.failure_kind, item.error_code]),
    [["not_found", "actions.subject_unavailable"]]);
  state.missing = false;
  state.symbols = { outcome: "no-service" };
  assert.deepEqual((await readPickedMaterials([symbolPick("sha-2")], readers, { changed: "refuse", with_text: 1 })).failed.map(item => item.failure_kind), ["unavailable"]);
  // A caller with no symbols reader of its own (the Assistant) cannot bring such a pick; nothing is read for it.
  asked.length = 0;
  const { symbols: _symbols, ...withoutSymbols } = readers;
  assert.deepEqual((await readPickedMaterials([symbolPick("sha-2")], withoutSymbols as AgentMaterialReaders, { changed: "read-latest", with_text: 1 })).failed.map(item => item.failure_kind), ["unavailable"]);
  assert.deepEqual(asked, []);
});

test("62-4B-1a a picked folder is read by the materials service as its listing; one the workspace read stopped short goes as clipped, with nowhere to read on", async () => {
  const folder: MaterialRef = { subject: { kind: "workspace_folder", id: "ws:src/lib" }, pin: { mode: "current", read_revision: "a".repeat(64) } };
  const asked: Array<{ ref: MaterialRef; mode: string }> = [];
  const readers: AgentMaterialReaders = {
    async knowledge() { throw new Error("a folder is not read by knowledge.read"); },
    async materials(input) {
      asked.push(input);
      return { ref: input.ref, title: "lib", read_revision: "a".repeat(64), comparable: true, state: "ok", truncated: true, ...(input.mode === "text" ? { text: "nested/\nindex.ts" } : {}) };
    },
  };
  const { reads, failed } = await readPickedMaterials([{ ref: folder, title: "src/lib/", changed: "read-latest" }], readers, { changed: "refuse", with_text: 1 });
  assert.deepEqual([failed, asked], [[], [{ ref: folder, mode: "text" }]]);
  const material = pickedTextMaterial(reads[0]!);
  assert.deepEqual(pickEnvelope(material.text, "materials.read"), { ref: folder, revision: "a".repeat(64), title: "lib", truncated: true, clipped: true, text: "nested/\nindex.ts" },
    "no `next`: reading it again gives the same listing");
  assert.deepEqual([reads[0]!.partial, material.delivery], [true, "clipped"], "the round's record says it is not all of the folder");
});

test("62-4B-1a only a live pick of a plugin's round pins it: a quote leaves its live file readable, a fixed version pins nothing, the Assistant's picks none", async () => {
  const version = { version_uuid: "9a3f2c1e-5b7d-4e8a-9c0b-1d2e3f4a5b6c" };
  const quote: AgentPickedMaterial = { ref: { subject: { kind: "workspace_file", id: "ws:plan.md" }, pin: { mode: "snapshot", version } }, title: "plan.md · 第 2 行" };
  const report: AgentPickedMaterial = { ref: { subject: { kind: "artifact", id: version.version_uuid }, pin: { mode: "fixed", version } }, title: "报告" };
  const piece = (subject: { kind: string; id: string }, text: string): KnowledgeReadResponse => ({ subject, ref: null, revision: `r-${subject.id}`, title: subject.id, layer: "original",
    text, start: 0, end: text.length, start_line: 1, end_line: 1, total_lines: 1, remaining: 0, owner_truncated: false, round_chars_left: null });
  const readers: AgentMaterialReaders = {
    // The quote is read as the snapshot it is: its own digest, never the live file's revision.
    async materials(input) { return { ref: input.ref, title: "plan.md · 第 2 行", read_revision: "digest-of-the-quote", comparable: true, state: "ok", text: "要引用的那一段", selection: { start: 4, end: 11 } }; },
    async knowledge(input) { return piece(input.subject as { kind: string; id: string }, "正文"); },
  };
  const { request } = await withPickedMaterials({ session, ...owner, task: "读这些资料", role_id: "reader", materials: [quote, page("p1"), report], materials_changed: "refuse" } as AgentStartRequest, readers);
  const pins = pinnedMaterialRevisions(request.text_materials);
  const files = { provider_id: MATERIALS_PROVIDER_ID, capability_id: materialsActions.read.capability_id };
  const knowledge = { provider_id: KNOWLEDGE_PROVIDER_ID, capability_id: knowledgeActions.read.capability_id };
  // Later in the round the unchanged live file is read as it is, through either reader, and nothing refuses it.
  const live = { ref: { subject: quote.ref.subject, pin: { mode: "current", read_revision: "sha-live" } }, mode: "text" };
  assert.deepEqual(withPinnedKnowledgeRevision(files, live, pins), live);
  assert.doesNotThrow(() => assertPinnedMaterialResult(files, live, { state: "ok", read_revision: "sha-live" }, pins));
  assert.equal((withPinnedKnowledgeRevision(knowledge, { subject: quote.ref.subject }, pins) as { expected_revision?: string }).expected_revision, undefined);
  // A fixed version names its own revision and pins nothing either; a live pick pins its piece to the revision it was read at (C13).
  assert.equal((withPinnedKnowledgeRevision(knowledge, { subject: report.ref.subject }, pins) as { expected_revision?: string }).expected_revision, undefined);
  assert.equal((withPinnedKnowledgeRevision(knowledge, { subject: { kind: "page", id: "p1" } }, pins) as { expected_revision?: string }).expected_revision, "r-p1");
  assert.throws(() => withPinnedKnowledgeRevision(knowledge, { subject: { kind: "page", id: "p1" }, expected_revision: "r-other" }, pins), { code: "agent.pinned_revision_mismatch" });

  // The Assistant's round keeps its picks without pinning: a round that changes a picked note reads it again as it is then.
  const { reads } = await readPickedMaterials([page("p1")], readers, { changed: "read-latest", with_text: 1 });
  const unpinned = pickedTextMaterial(reads[0]!, { material_id: "material-p1", pins_round: false });
  assert.deepEqual([Object.hasOwn(unpinned, "subject"), Object.hasOwn(unpinned, "read_revision"), Object.hasOwn(unpinned, "material_ref")], [false, false, false]);
  assert.equal(pinnedMaterialRevisions([unpinned]).size, 0);
  assert.equal(pickEnvelope(unpinned.text, "knowledge.read").revision, "r-p1", "the model is still told the revision it got");
});

test("62-4B-1a a revision no round can name is the pick's own failure, before anything is written", async () => {
  const long = "r".repeat(201);
  const readers: AgentMaterialReaders = {
    async materials(): Promise<never> { throw new Error("no file here"); },
    async knowledge(input) {
      const subject = input.subject as { kind: string; id: string }, revision = subject.id === "long" ? long : "r-ok";
      return { subject, ref: null, revision, title: subject.id, layer: "original", text: "正文", start: 0, end: 2, start_line: 1, end_line: 1, total_lines: 1,
        remaining: 0, owner_truncated: false, round_chars_left: null };
    },
  };
  const { reads, failed } = await readPickedMaterials([page("ok"), page("long", "过长的版本")], readers, { changed: "refuse", with_text: 2 });
  assert.equal(reads.length, 1);
  assert.deepEqual(failed.map(({ index, title, failure_kind, error_code, cause }) => [index, title, failure_kind, error_code, (cause as ActionError).text_key]),
    [[1, "过长的版本", "unavailable", "agent.material_unreadable", "workbench.agent-host.error.material-unreadable"]]);
  // A start refuses it as a pick that cannot be read, not later as a malformed material.
  const { started, start } = probeHost();
  await assert.rejects(start({ materials: [page("long", "过长的版本")] }, readers), { code: "agent.material_unreadable", text_args: { title: "过长的版本" } });
  assert.equal(started.length, 0);
});

test("62-4B-1a lines no longer in a file that changed since the pick are that pick changed, under either policy", async () => {
  const shrank: AgentMaterialReaders = {
    async knowledge() { throw new Error("no piece here is read by knowledge.read"); },
    // The materials service refuses whole lines that are gone from the file as it is now as that change.
    async materials() { throw new ActionError("actions.subject_changed", "Line range outside the file as it is now", { text_key: "workbench.materials-stage.error.selection-stale" }); },
  };
  const ranged: AgentPickedMaterial = { ref: { subject: { kind: "workspace_file", id: "ws:notes.md" }, pin: { mode: "current", read_revision: "a".repeat(64) }, range: { line: 40, length: 2 } }, title: "notes.md" };
  for (const changed of ["refuse", "read-latest"] as const) {
    const { reads, failed } = await readPickedMaterials([ranged], shrank, { changed, with_text: 1 });
    assert.deepEqual([reads.length, failed.map(item => [item.failure_kind, item.error_code])], [0, [["changed", "actions.subject_changed"]]], changed);
  }
});
