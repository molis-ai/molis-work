import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { roundMaterialText } from "./fixtures/round-parts.js";
import { pickEnvelope } from "./coding-request-data.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { formActions } from "@molis-ai/molis-work-plugin-form";
import { searchActions, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantService } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { answeringTitles } from "./fixtures/background-calls.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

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

test("an object picked with “@” is checked with its owner and read by it before the round; a pointer that no longer holds is refused", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "assistant-mentions-"));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "引用实操", actor_id: "owner" }));
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const local = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const owner = await local.localPersonContext(reference);
  const client = local.actionClient(reference);
  const form = (await client.invoke(owner, formActions.create, { title: "供应商准入问卷" }) as { form: { id: string; version: number } }).form;
  await client.invoke(owner, formActions.update, { id: form.id, read_version: form.version, description: "准入前需要核对营业执照与银行账户，逾期不补齐的暂停合作" });

  const requests: string[] = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => {
    requests.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    return reply();
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), agentHost = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-mentions-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  agentHost.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => agentHost,
    authority: async work => assistantRoundActions(local, work, () => store.disabledActions("web-user")),
    // The person's own authority in the work's scope, as the web Host gives it.
    scopeActions: async work => {
      const ref = work.project_ref;
      const scoped = ref ? local.actionClient(ref) : local.homeActionClient();
      return { discover: async () => scoped.discover(await local.localPersonContext(ref)),
        invoke: async (action, input) => scoped.invoke(await local.localPersonContext(ref), action, input) };
    },
    // A project-folder reference the side panel handed in: the platform's materials service answers as the Host's port does.
    readMaterial: async (_project, ref) => ({ ref, title: "plan.md", read_revision: ref.pin.mode === "snapshot" ? "b".repeat(64) : "a".repeat(64), comparable: true,
      state: ref.pin.mode === "current" && ref.pin.read_revision !== "a".repeat(64) ? "changed" as const : "ok" as const,
      text: ref.pin.mode === "snapshot" ? "要引用的那一段" : "整份文件", ...(ref.pin.mode === "snapshot" ? { selection: { start: 4, end: 11 } } : {}) }),
    projectTitle: async () => project.display_name, timeZone: "Asia/Shanghai" }, "web-user");
  try {
    // What the “@” list shows: a hit from the system search, found by the person.
    const found = await until(async () => {
      const result = await client.invoke(owner, searchActions.query, { query: "营业执照", scope: "all" }) as SearchQueryResponse;
      return result.hits.find(hit => hit.subject.id === form.id);
    }, "search hit");
    const picked = { material_id: "ref-1", kind: "object" as const, title: found.title, explicit: true, reference: { hit_id: found.hit_id },
      object: { kind: found.subject.kind, id: found.subject.id, title: found.title }, source: { surface: found.open?.surface ?? found.plugin_id, plugin_id: found.plugin_id, title: found.plugin_title },
      text: found.snippet };

    const sent = await service.send({ text: "按「供应商准入问卷」整理一份清单", request_id: "mention-send-1", materials: [picked] }, { project_ref: reference });
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "round");
    const request = requests.at(-1)!;
    assert.ok(request.includes("逾期不补齐的暂停合作"), "the owner's full text reaches the model, not only the snippet");
    const ownerText = roundMaterialText(request, "material-ref-1")!;
    assert.equal(JSON.parse(ownerText.split("\n\n", 1)[0]!).reading.source, "subject-owner");
    assert.ok(ownerText.includes("逾期不补齐的暂停合作"));
    const view = await service.read(sent.work.work_id);
    assert.deepEqual(view.rounds[0]!.materials.map(item => [item.kind, item.object?.kind, item.object?.id]), [["object", found.subject.kind, form.id]]);
    assert.ok(view.objects.some(object => object.relation === "material" && object.subject.id === form.id), "the picked object is this work's material");

    const readOriginal = (runId: string, id: string) => service.materialAccess.material(sent.work.work_id, id, { runId });
    assert.equal((await readOriginal(view.rounds[0]!.run_id, picked.material_id)).text, ownerText.slice(ownerText.indexOf("\n\n") + 2));
    assert.ok(!("reading" in view.rounds[0]!.materials[0]!), "the answer never gives out its private reader binding");
    // A pointer that no longer holds is refused before anything starts, and the words say which one.
    const before = requests.length;
    await assert.rejects(service.send({ text: "再看看这个", request_id: "mention-send-2", work_id: sent.work.work_id, materials: [{ ...picked, reference: { hit_id: "forged-hit" } }] }, {}),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.invalid" && error.text_key === "workbench.assistant-reference.unreadable" && error.text_args?.title === picked.title);
    assert.equal(requests.length, before, "no model call ran");

    // PMAT-17 / PMAT-23: a piece chosen in the project-knowledge picker names only its subject; the Host reads it through
    // knowledge.read, with the person's authority, before the round, and the model is told where the text came from.
    const piece = { material_id: "ref-2", kind: "object" as const, title: "供应商准入问卷", explicit: true,
      reference: { subject: { kind: found.subject.kind, id: form.id } }, object: { kind: found.subject.kind, id: form.id, title: "供应商准入问卷" } };
    await service.send({ text: "这份还要补什么", request_id: "mention-send-3", work_id: sent.work.work_id, materials: [piece] }, {});
    await until(async () => requests.length > before && (await service.read(sent.work.work_id)).work.state === "completed", "round with a picked piece");
    const pieceText = roundMaterialText(requests.at(-1)!, "material-ref-2")!;
    assert.equal(JSON.parse(pieceText.split("\n\n", 1)[0]!).reading.source, "project-knowledge");
    assert.ok(pieceText.includes("逾期不补齐的暂停合作"));
    const pieceRound = (await service.read(sent.work.work_id)).rounds.at(-1)!;
    assert.equal((await readOriginal(pieceRound.run_id, piece.material_id)).text, pieceText.slice(pieceText.indexOf("\n\n") + 2));
    const afterPiece = requests.length;
    await assert.rejects(service.send({ text: "还有这个", request_id: "mention-send-4", work_id: sent.work.work_id,
      materials: [{ ...piece, reference: { subject: { kind: found.subject.kind, id: "missing-form" } } }] }, {}),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.invalid" && error.text_key === "workbench.assistant.error.material-unread" && error.text_args?.title === piece.title
        && localizeActionErrorResponse(error, "zh").body.error === "无法读取「供应商准入问卷」：找不到这份问卷。"
        && !error.message.includes(piece.title)
        && localizeActionErrorResponse(error, "ja").body.error.includes(piece.title)
        && localizeActionErrorResponse(error, "en").body.error.includes(piece.title));
    assert.equal(requests.length, afterPiece, "a piece that cannot be read stops the round before any model call");

    // B10-R5: the shared + picker keeps its revision, uses the final work's project, and gives only resolved text to the round.
    const pinned = { ...piece, reference: { material: { subject: piece.reference.subject, pin: { mode: "current" as const, read_revision: found.revision } } } };
    await service.send({ text: "再核对选中的版本", request_id: "mention-pinned-1", work_id: sent.work.work_id, materials: [pinned] }, {});
    await until(async () => requests.length > afterPiece && (await service.read(sent.work.work_id)).work.state === "completed", "pinned round");
    assert.ok(requests.at(-1)!.includes("逾期不补齐的暂停合作"));
    const resolved = (await service.read(sent.work.work_id)).rounds.at(-1)!.materials[0]!;
    assert.equal((resolved as Record<string, unknown>).reference, undefined, "input-only MaterialRef does not create another persisted format");
    assert.equal(String(resolved.object?.version), found.revision);
    // Decision 70: a single-user "current" pin reads the latest revision cleanly instead of failing with a CAS conflict.
    const beforeLatest = requests.length;
    await service.send({ text: "带上最新正文", request_id: "mention-pinned-2", work_id: sent.work.work_id,
      materials: [{ ...pinned, reference: { material: { ...pinned.reference.material, pin: { mode: "current", read_revision: "old" } } } }] }, {});
    await until(async () => requests.length > beforeLatest && (await service.read(sent.work.work_id)).work.state === "completed", "current pin reads latest revision");
    const latestResolved = (await service.read(sent.work.work_id)).rounds.at(-1)!.materials[0]!;
    assert.equal(String(latestResolved.object?.version), found.revision);
    // Missing/unreadable material still stops before any work write or model call.
    const beforeRefusal = store.get("web-user", sent.work.work_id);
    await assert.rejects(service.send({ text: "不要保存这次失败输入", request_id: "mention-pinned-missing", work_id: sent.work.work_id,
      materials: [{ ...pinned, reference: { material: { subject: { kind: found.subject.kind, id: "missing-form" }, pin: { mode: "current", read_revision: found.revision } } } }] }, {}),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.invalid" && Boolean(error.details?.unreadable));
    assert.deepEqual(store.get("web-user", sent.work.work_id), beforeRefusal, "refusal leaves the existing work, draft and continuation unchanged");

    // Files retirement S5: a quote of a project-folder file (the side panel's 「加入任务」) is read back through the platform's
    // materials service before the round; a current pin reads the latest file content without single-user CAS refusal.
    const quote = { material_id: "mat-1", kind: "object" as const, title: "plan.md · 第 2 行", explicit: true,
      reference: { material: { subject: { kind: "workspace_file", id: "ws-1:plan.md" }, pin: { mode: "snapshot" as const, version: { version_uuid: crypto.randomUUID() } } } },
      object: { kind: "workspace_file", id: "ws-1:plan.md", title: "plan.md · 第 2 行" } };
    const beforeQuote = requests.length;
    await service.send({ text: "按这段改", request_id: "mention-quote-1", work_id: sent.work.work_id, materials: [quote] }, {});
    await until(async () => requests.length > beforeQuote && (await service.read(sent.work.work_id)).work.state === "completed", "round with a quote");
    // 62-4B-1a: a pick goes in the platform's one envelope for picks, read as the snapshot it is, whole, with where the answer cites its lines.
    const quoteData = pickEnvelope(roundMaterialText(requests.at(-1)!, "material-mat-1")!, "materials.read");
    assert.deepEqual([quoteData.ref.pin.mode, quoteData.clipped, Boolean(quoteData.selection), quoteData.text], ["snapshot", false, true, "要引用的那一段"]);
    assert.match(quoteData.cite.first_line, /^#ref-[0-9a-f]+-\d+-L1$/u); assert.equal(quoteData.cite.lines, 1);
    assert.equal(quoteData.text.split("\n").length, quoteData.cite.lines, "the cited lines are the entries the model counts");
    const original = quoteData.text as string;
    const quoted = (await service.read(sent.work.work_id)).rounds.at(-1)!.materials[0]!;
    assert.deepEqual([quoted.title, quoted.object?.id, String(quoted.object?.version), (quoted as Record<string, unknown>).reference], ["plan.md · 第 2 行", "ws-1:plan.md", "b".repeat(64), undefined]);
    assert.equal((await readOriginal((await service.read(sent.work.work_id)).rounds.at(-1)!.run_id, quote.material_id)).text, original);
    const afterQuote = requests.length;
    await service.send({ text: "再看整份", request_id: "mention-quote-2", work_id: sent.work.work_id,
      materials: [{ ...quote, reference: { material: { subject: quote.reference.material.subject, pin: { mode: "current" as const, read_revision: "c".repeat(64) } } } }] }, {});
    await until(async () => requests.length > afterQuote && (await service.read(sent.work.work_id)).work.state === "completed", "current file pin reads latest content");
    const updatedFile = (await service.read(sent.work.work_id)).rounds.at(-1)!.materials[0]!;
    assert.equal(String(updatedFile.object?.version), "a".repeat(64), "current pin resolves to the latest file revision");

    const edited = await client.invoke(owner, formActions.update, { id: form.id, read_version: form.version + 1, description: "已取消准入" });
    assert.ok(edited);
    await assert.rejects(readOriginal(view.rounds[0]!.run_id, picked.material_id), { code: "assistant.stale" });
    await assert.rejects(readOriginal(pieceRound.run_id, piece.material_id), { code: "assistant.stale" });
    // Which kind an open tab is, from what plugins declare for their searchable objects.
    // M8: the kind of a surface's tab item and the kind's icon both come from what the plugin declares, never a list in the shell.
    const { kinds, glyphs } = await service.reads.surfaceKinds(reference);
    assert.equal(kinds[builtinPluginUuid("lingguang")], "lingguang_spark");
    assert.equal(glyphs.lingguang_spark, "idea");
    assert.equal(kinds[found.open?.surface ?? ""], found.subject.kind);
  } finally {
    service.continuations.close(); await adapter.close();
    await local.close();
    await rm(home, { recursive: true, force: true });
  }
});
