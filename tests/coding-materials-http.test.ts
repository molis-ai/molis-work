import { pickEnvelope } from "./coding-request-data.js";
import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { ActionError, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { artifactSubjectId } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { AGENT_PICK_HEAD_CHARS, agentHostCapabilities as agent, type AgentStartRequest, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import type { KnowledgeReadRequest, KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { checkPickedMaterials, withPickedMaterials } from "@molis-ai/molis-work-service-agent-host/testing";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { codingRunSummary } from "@molis-ai/molis-work-plugin-coding";

// specs/project-knowledge PMAT-18: what the person picks for Coding's next round is pieces of project knowledge, named by their
// subject, and each is read through `knowledge.read` as the round starts. Coding has no reader of its own by type any more: it sends
// the picks with the start, and the Host reads them as Coding's own call (62-4B-1a); before it opens anything, Coding has the Host check
// them (`agent.materials.check`). This test's Host reads and checks them with the agent-host's own core (`withPickedMaterials`,
// `checkPickedMaterials`) from the project's knowledge below.

type Piece = { title: string; text: string; revision: string; refuse?: string };
const REPORT = artifactSubjectId({ version_uuid: "422cdc12-098e-5d53-b96f-e0261eb1f1cd" });

test("RAC-2923 PMAT-18 Coding keeps fixed knowledge versions and live Page revisions without fake artifact sources", async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-materials-http-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); let store = new LocalProjectDatabase(dbPath);
  await codingSessions(root, DEMO_PROJECT_ID).create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "app", title: "项目资料", runtime_id: "prologue", at: new Date().toISOString() });
  // The project's knowledge, as the knowledge service answers for it (its own reads, refusals and receipts are tested in tests/knowledge-*.test.ts).
  const pieces = new Map<string, Piece>([
    ["page:p1", { title: "试用说明", text: "试用期两周。", revision: "4" }],
    [`artifact:${REPORT}`, { title: "执行报告", text: "三个测试通过。", revision: "2" }],
    ["page:long", { title: "长文", text: "长".repeat(20_000), revision: "1" }],
    ["page:kept", { title: "不给 Agent 用", text: "", revision: "1", refuse: "这份资料被设为不给 Agent 用" }],
  ]);
  const reads: KnowledgeReadRequest[] = [];
  const answer = (asked: KnowledgeReadRequest): KnowledgeReadResponse => {
    const subject = asked.subject as ActionSubject;
    const piece = pieces.get(`${subject.kind}:${subject.id}`);
    if (!piece) throw new ActionError("knowledge.unreadable", "这份资料现在读不到", { text_key: "common.error.unavailable" });
    if (piece.refuse) throw new ActionError("knowledge.excluded", piece.refuse, { text_key: "common.error.forbidden" });
    const text = piece.text.slice(0, asked.max_chars ?? 6_000);
    return { subject, ref: null, revision: piece.revision, title: piece.title, layer: "original", text, start: 0, end: text.length, start_line: 1, end_line: 1, total_lines: 1,
      remaining: piece.text.length - text.length, owner_truncated: false, round_chars_left: null };
  };
  // The Host's reads at the start, which `reads` records; the check Coding asks for before it opens anything reads the same pieces.
  const readPiece = async (asked: KnowledgeReadRequest): Promise<KnowledgeReadResponse> => { reads.push(asked); return answer(asked); };
  // No pick here is a file of the project's folders, a quote or a snapshot: the materials service is never asked.
  const notAFile = async (): Promise<never> => assert.fail("a knowledge pick was read through the materials service");
  const readers = { knowledge: readPiece, materials: notAFile }, checked: KnowledgeReadRequest[] = [];
  const checkReaders = { knowledge: async (asked: KnowledgeReadRequest) => { checked.push(asked); return answer(asked); }, materials: notAFile };
  const starts: AgentStartRequest[] = []; let created = 0, latest: AgentRunView | undefined;
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions: pluginActions(store, DEMO_PROJECT_ID), actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      if (definition.capability_id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root }] as Output;
      if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "reader", available: true }] as Output;
      if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
      if (definition.capability_id === agent.createSession.capability_id) { created++; return { runtime_id: "prologue", session_id: "sdk" } as Output; }
      if (definition.capability_id === agent.startRun.capability_id) {
        const { request } = await withPickedMaterials(structuredClone((args as [unknown, AgentStartRequest])[1]), readers); starts.push(request);
        latest = { ref: { session_id: "sdk", run_id: "run" }, phase: "completed", started_at: "2026-11-02T00:00:00Z", ended_at: "2026-11-02T00:00:01Z",
          frozen: { role_id: "reader", execution: "read-only", model_id: "m", directory: { canonical_path: root, realpath_verified: true },
            prompts: [], skills: [], mcp_tools: [], host_tools: [], budget: null, text_materials: (request.text_materials ?? []).map(({ text: _text, ...metadata }) => metadata) },
          turns: [{ turn_id: "t", kind: "user", text: request.task, at: null }], activity: [], usage: { tokens: { input: 0, output: 0 } }, awaiting_input: [] };
        return { ref: latest.ref, frozen: latest.frozen } as Output;
      }
      if (definition.capability_id === agent.checkMaterials.capability_id) return await checkPickedMaterials(args as never, checkReaders) as Output;
      if (definition.capability_id === agent.readSession.capability_id) return { runs: latest ? [latest.ref] : [] } as Output;
      if (definition.capability_id === agent.readRun.capability_id) return latest as Output;
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  });
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), withFakeAgentHost(host())).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const request = async (suffix = "", method = "GET", body?: unknown) => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app${suffix}`, {
      method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    }); return { status: result.status, body: await result.json() };
  };
  const start = (materials?: unknown) => request("/runs", "POST", { task: "看资料", intent: "discuss", workspace_id: "work", provider_id: "p", model_id: "m", ...(materials === undefined ? {} : { materials }) });
  // A pick is an exact reference (materials-ui-contract §2): a 成果 at its fixed version, any other piece as it was indexed.
  const pinOf = (kind: string, id: string) => {
    if (kind !== "artifact") return { mode: "current", read_revision: "picked" };
    return { mode: "fixed", version: { version_uuid: id } };
  };
  const pick = (kind: string, id: string, title = "") => ({ ref: { subject: { kind, id }, pin: pinOf(kind, id) }, title });
  try {
    // A piece its owner refuses, or that is gone, stops the round before anything starts, and says which piece.
    for (const [material, kind] of [[pick("page", "kept", "不给 Agent 用"), "forbidden"], [pick("page", "missing", "已删除的页"), "unavailable"]] as const) {
      const refused = await start([material]);
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.deepEqual([refused.body.code, refused.body.text_key, refused.body.text_args.title],
        ["agent.material_unreadable", "workbench.agent-host.error.material-unreadable", material.title]);
      assert.deepEqual(refused.body.details.failed_materials.map((item: { index: number; failure_kind: string }) => [item.index, item.failure_kind]), [[0, kind]]);
    }
    const title = "原文 {title}\n" + "資料📎".repeat(120);
    const multiple = await start([pick("page", "kept", title), pick("page", "p1", "试用说明"), pick("page", "missing", "已删除的页")]);
    assert.equal(multiple.status, 400);
    assert.deepEqual([multiple.body.code, multiple.body.text_key, multiple.body.text_args.title, multiple.body.text_args.count],
      ["agent.material_unreadable", "workbench.agent-host.error.materials-unreadable", title, 2]);
    assert.deepEqual(multiple.body.details.failed_materials.map((item: { index: number; title: string }) => [item.index, item.title]),
      [[0, title], [2, "已删除的页"]]);
    // Coding has the Host check the picks before it opens anything: no session is made and no round starts.
    assert.deepEqual([created, starts.length], [0, 0]);
    // Malformed or duplicated picks are refused as they are.
    for (const materials of [[{ kind: "page", id: "p1", title: "" }], [{ ref: { subject: { kind: "page", id: "p1" }, pin: { mode: "loose" } }, title: "" }], [pick("page", "p1"), pick("page", "p1")]]) {
      assert.equal((await request("", "PATCH", { materials })).status, 400, JSON.stringify(materials).slice(0, 80));
    }

    // The number of picks is the person's to choose.
    const many = Array.from({ length: 201 }, (_, index) => pick("page", `p${index}`, `资料 ${index}`));
    assert.equal((await request("", "PATCH", { materials: many, expected_input_revision: (await request()).body.input_revision })).status, 200);
    assert.deepEqual((await request()).body.materials, many);

    // The saved choice is kept with the draft and survives a restart; the round reads each piece now, through knowledge.read.
    const chosen = [pick("page", "p1", "试用说明"), pick("artifact", REPORT, "执行报告"), pick("page", "long", "长文")];
    assert.equal((await request("", "PATCH", { materials: chosen, draft: "保留草稿", expected_input_revision: (await request()).body.input_revision })).status, 200);
    await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); store = new LocalProjectDatabase(dbPath);
    assert.deepEqual((await request()).body.materials, chosen);
    reads.length = 0; checked.length = 0;
    const started = await start();
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.deepEqual(reads.map(read => { const s = read.subject as ActionSubject; return `${s.kind}:${s.id}`; }), ["page:p1", `artifact:${REPORT}`, "page:long"]);
    assert.deepEqual(checked.map(read => read.max_chars), [AGENT_PICK_HEAD_CHARS, AGENT_PICK_HEAD_CHARS, AGENT_PICK_HEAD_CHARS], "the early check reads only each pick's head");
    const materials = starts[0]!.text_materials ?? [];
    assert.deepEqual(materials.map(item => item.material_notice_offsets), [[0], [0], [0]]);
    assert.equal(starts[0]!.material_notice_offsets, undefined, "the request itself is ordinary text");
    assert.deepEqual(materials.map(item => [item.material_id, item.title, item.source_version_uuid]), [
      ["page:p1@4", "试用说明", undefined],
      [`artifact:${REPORT}@2`, "执行报告", REPORT],
      ["page:long@1", "长文", undefined],
    ], "a fixed version keeps its identity; a live object is named by its subject and revision");
    // The header also gives this send's address of the pick's first line and how many lines it has, for the answer to cite (CUI-11).
    const { cite, ...header } = pickEnvelope(materials[0]!.text, "knowledge.read") as { cite: { first_line: string; lines: number } };
    assert.deepEqual(header, { subject: { kind: "page", id: "p1" }, revision: "4", title: "试用说明", clipped: false, text: "试用期两周。" });
    assert.match(cite.first_line, /^#ref-[0-9a-f]{8}-1-L1$/u); assert.equal(cite.lines, 1);
    for (const item of [materials[0]!, materials[2]!]) {
      assert.equal(Object.hasOwn(item, "source_version_uuid"), false);
    }
    const partial = pickEnvelope(materials[2]!.text, "knowledge.read");
    assert.deepEqual(partial.next, { subject: { kind: "page", id: "long" }, expected_revision: "1", offset: partial.text.length });
    assert.equal(partial.text + "长".repeat(partial.remaining), "长".repeat(20_000));
    assert.ok(partial.remaining > 0);
    const summary = codingRunSummary(latest!);
    assert.deepEqual(summary.frozen.text_materials, materials.map(({ text: _text, ...metadata }) => metadata), "ordinary material ids and titles survive the lightweight projection");
    const read = await request();
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.deepEqual(read.body.round_plans, [], "mixed materials do not become fixed execution plans or crash their source filter");
    assert.deepEqual(read.body.runs[0].frozen.text_materials, summary.frozen.text_materials);

    const redo = { repeat_run_id: "run", auto_skills: false, intent: "discuss", workspace_id: "work", provider_id: "p", model_id: "m" };
    const page = pieces.get("page:p1")!;
    page.refuse = "不再供 Agent 使用";
    const refused = await request("/runs", "POST", redo);
    assert.equal(refused.body.code, "agent.material_unreadable");
    assert.equal(refused.body.details.failed_materials[0].failure_kind, "forbidden");
    assert.equal(starts.length, 1, "a stored round cannot bypass a revoked source");
    assert.equal((await request()).body.draft, "保留草稿");
    delete page.refuse;
    assert.notEqual((await request("/runs", "POST", { ...redo, repeat_run_id: "missing" })).status, 200);
    assert.equal(starts.length, 1, "a different run view does not establish a missing round");

    // Words the page sends with a pick are not the material: only what knowledge.read gives is.
    assert.equal((await start([{ ...pick("page", "p1", "伪造名称"), text: "伪造正文" }])).status, 200);
    assert.ok(!starts[1]!.text_materials?.some(item => item.text.includes("伪造正文") || item.title === "伪造名称"));
    assert.equal((await start([])).status, 200);
    assert.deepEqual(starts[2]!.text_materials, []);
    assert.equal((await request("", "PATCH", { materials: [] })).status, 200);
    assert.equal((await start([pick("page", "p1")])).status, 200, "a one-time pick is not a session selection");
    const orphaned = await request("/runs", "POST", redo);
    assert.equal(orphaned.status, 400);
    assert.equal(starts.length, 4, "a run id alone cannot re-grant or skip the one-time pick");
    assert.equal((await request("/runs", "POST", { ...redo, materials: [pick("page", "p1")] })).status, 200);
    assert.equal(pickEnvelope(starts[4]!.text_materials![0]!.text, "knowledge.read").text, page.text);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); }
});
