import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { roundMaterial, roundSourceTexts } from "./fixtures/round-parts.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { localizeActionErrorResponse, runWithLocale } from "@molis-ai/molis-work-host-base";
import { ActionError, defineSubjectContextAction, subjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import test from "node:test";

// Only display captions for the person use the language of this page.
installHostUiText();
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, UNMARKED_IMAGES } from "@molis-ai/molis-work-service-agent-host";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { homePrompts, LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantService } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantAttachmentImage, assistantAttachments, assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { createHash } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";
import { answeringTitles } from "./fixtures/background-calls.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";
import { AssistantMaterialAccess } from "../apps/local-host/dist/assistant/assistant-attachments.js";
import { readComposerMaterials } from "../apps/local-host/dist/assistant/assistant-attachments.js";
import { earlierAttachments } from "../apps/local-host/dist/assistant/assistant-earlier-attachments.js";
import { composeAssistantInput } from "../apps/local-host/dist/assistant/assistant-inputs.js";
import { formatSentMaterialBlock, sourceMaterials } from "../apps/local-host/dist/assistant/assistant-external-sessions.js";
import { pageText } from "./fixtures/page-text.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";

test("the same file reads in the page language while what the model reads stays the same in every page language", () => {
  const file = { material_id: "doc", title: "Q1, 2026.pdf", kind: "file" as const, explicit: true, text: "Report", pages: 3, chunks: 2, truncated: true };
  for (const locale of ["zh", "ja", "en"] as const) {
    const read = pageText(locale);
    const notes = listArg([read("workbench.assistant-attachments.pages", { count: 3 }), read("workbench.assistant-attachments.chunks", { count: 2 }), read("workbench.assistant-attachments.partial")]);
    const title = assistantModule("attachments", { listArg }).createMaterialTitle(read);
    assert.equal(title(file), read("workbench.assistant-attachments.title", { name: file.title, notes }));
  }
  // Reuse the same input identity so the evidence fence is deterministic across these requests.
  const sent = (["zh", "en", "ja"] as const).map(locale => runWithLocale(locale, () => ({
    block: formatSentMaterialBlock(file),
    supplement: composeAssistantInput("", [file], null, { key: "same-input" }).text,
  })));
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(sent[0], sent[2]);
  const { block, supplement } = sent[0]!;
  assert.equal(block.title, file.title);
  assert.equal(block.text.split("\n\n").at(-1), file.text);
  assert.ok(supplement.includes(file.title) && supplement.includes(file.text));
  for (const text of [block.text, supplement]) {
    for (const [name, value] of Object.entries({ pages: 3, chunks: 2, truncated: true })) {
      assert.ok(text.includes(`"${name}":${value}`), text);
    }
  }
});

test("CUI-11: only supplied editions get destinations, regardless of page claims, names, pasted markers or newlines", () => {
  const raw = "计划未变\r\n\r\n不含撤回的记录。\r另见附页。";
  const original = { title: "上线复盘", material_id: "picked", explicit: true, kind: "text" as const, text: raw };
  const materials = sourceMaterials([
    { ...original, citation: { anchor: "#claim", lines: 1 } }, { ...original, material_id: "old", truncated: true },
    { ...original, reading: { source: "search-snippet", excerpt: true } },
    { ...original, source: { surface: "sessions" } }, { ...original, text: undefined },
  ]);
  const [current, prior] = materials;
  assert.notEqual(current!.citation!.anchor, "#claim");
  assert.notEqual(current!.citation!.anchor, prior!.citation!.anchor);
  // Lines end at line feeds, as the platform gives a pick's `lines`: a CRLF ends one, a lone carriage return stays in its line.
  assert.equal(current!.citation!.lines, raw.split("\n").length);
  assert.deepEqual(materials.slice(2).map(item => item.citation), [undefined, undefined, undefined]);
  for (const [i, material] of [current!, prior!].entries()) {
    const block = formatSentMaterialBlock(material);
    const split = block.text.indexOf("\n\n");
    assert.equal(block.text.slice(split + 2), raw);
    const head = JSON.parse(block.text.slice(0, split));
    assert.equal(head.content, i === 0 ? "provided" : "excerpt");
    assert.deepEqual(head.cite, { first_line: material.citation!.anchor + "-L1", lines: 3 });
  }
});

test("CUI-11: reopening the second of two identical material ids uses its own round and checks its owner again", async t => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  t.after(() => store.close());
  const work = store.create({ actor_id: "web-user", title: "Sources", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const material = { material_id: "shared", kind: "text" as const, explicit: true, title: "复盘" };
  let allowed = true;
  const access = new AssistantMaterialAccess(store, "web-user", undefined, async (parent, item) => {
    assert.equal(parent.work_id, work.work_id);
    assert.equal(item.object?.version, "V2");
    if (!allowed) throw new ActionError("actions.denied", "Read access has ended", { text_key: "" });
  });
  for (const id of ["old", "second", "part"]) {
    const source = id === "old" ? { ...material, text: "one" } : { ...material, text: "two", object: { kind: "test", id: "doc", version: "V2" },
      reading: { source: "subject-owner" as const, reader: { capability_id: "fixture.doc.read", provider_id: "fixture", kind: "plugin" as const }, excerpt: id === "part" } };
    store.addRound(work.work_id, { run_id: id, text: id, materials: [source], context: null, started_at: new Date().toISOString() });
  }
  const read = (runId?: string) => access.material(work.work_id, material.material_id, { runId });
  assert.equal((await read("second")).text, "two");
  assert.ok(!(await read("second")).truncated);
  assert.equal((await read("part")).truncated, true, "the original reader returned only part of this source");
  assert.equal((await read("old")).text, "one");
  await assert.rejects(read(), { code: "assistant.stale", text_key: "workbench.assistant.error.source-ambiguous" });
  await assert.rejects(read("unknown"), { code: "assistant.not_found" });
  allowed = false;
  await assert.rejects(read("second"), { code: "actions.denied" });
  assert.equal((await read("old")).text, "one");
});

test("CUI-11: an identical object in another installation cannot stand in for the selected source", async t => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  t.after(() => store.close());
  const work = store.create({ actor_id: "web-user", title: "Sources", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const subject = { kind: "note", id: "shared" };
  const entry = (provider_id: string, plugin_install_id: string, capability_id = "fixture.notes.read"): ActionView => ({
    ...defineSubjectContextAction(capability_id, subject.kind, "Notes", ["notes:read"]),
    provider: { kind: "plugin", plugin_id: "notes", provider_id, plugin_install_id, title: "Notes" }, availability: { available: true },
  });
  const owner = entry("providerA", "original");
  let views = [owner], content = "周五上线", lastSignal: AbortSignal | undefined;
  const calls: string[] = [];
  const ports = {
    personalSpace, host: async () => { throw new Error("unused"); }, authority: async () => { throw new Error("unused"); },
    scopeActions: async (_work: unknown, _decision?: unknown, signal?: AbortSignal) => ({
      async discover() { return views; },
      async invoke(ref: { provider_id: string }) {
        calls.push(ref.provider_id); lastSignal = signal;
        return subjectContext({ subject, revision: "r1", title: "上线复盘", content });
      },
    }),
  };
  const service = new AssistantService(store, ports, "web-user");
  const materials = await readComposerMaterials([{ material_id: "picked", kind: "object", title: "复盘", explicit: true,
    reference: { material: { subject, pin: { mode: "current", read_revision: "r1" } } } }], work, ports);
  const header = JSON.parse(formatSentMaterialBlock(materials[0]!).text.split("\n\n")[0]!);
  assert.deepEqual(header.reading, { source: "subject-owner", excerpt: false });
  store.addRound(work.work_id, { run_id: "sent", text: "why", materials, context: null, started_at: new Date().toISOString() });
  const controller = new AbortController();
  const read = () => service.materialAccess.material(work.work_id, "picked", { runId: "sent", signal: controller.signal });
  for (const other of [entry("providerB", "copy"), entry("providerA", "replacement"), entry("providerA", "original", "fixture.notes.other")]) {
    views = [other];
    await assert.rejects(read(), { code: "assistant.scope" });
  }
  views = [owner, entry("providerB", "copy")];
  assert.equal((await read()).text, content);
  assert.deepEqual(calls, ["providerA", "providerA"]);
  assert.equal(lastSignal, controller.signal);
  content = "周四上线";
  await assert.rejects(read(), { code: "assistant.stale", text_key: "workbench.assistant-source.changed" });
  controller.abort();
  await assert.rejects(read(), { name: "AbortError" });
  assert.equal(calls.length, 3);
});

test("CUI-11: file reads skip plugin discovery and abort with their original preview", async t => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  t.after(() => store.close());
  const work = store.create({ actor_id: "web-user", title: "Sources", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const controller = new AbortController(), started = Promise.withResolvers<void>();
  const subject = { kind: "workspace_file", id: "work:notes.txt" }, pin = { mode: "current" as const, read_revision: "v" };
  const ref = { subject, pin };
  const ports: ConstructorParameters<typeof AssistantService>[1] = {
    personalSpace, host: async () => { throw new Error("unused"); }, authority: async () => { throw new Error("unused"); },
    scopeActions: async () => { throw new Error("directory not needed for files"); },
    async readMaterial(_scope, reference, signal) {
      if (signal) {
        assert.equal(signal, controller.signal);
        started.resolve();
        await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      }
      return { ref: reference, state: "ok", comparable: true, read_revision: "v", title: "notes.txt", text: "only here" };
    },
  };
  const service = new AssistantService(store, ports, "web-user");
  const materials = await readComposerMaterials([{ material_id: "file", kind: "object", title: "notes.txt", explicit: true, reference: { material: ref } }], work, ports);
  store.addRound(work.work_id, { run_id: "one", text: "summarise", materials, context: null, started_at: new Date().toISOString() });
  const preview = service.materialAccess.material(work.work_id, "file", { runId: "one", signal: controller.signal });
  await Promise.race([started.promise, preview.then(() => assert.fail("the preview finished without its signal"))]);
  controller.abort();
  await assert.rejects(preview, { name: "AbortError" });
});

test("web material source URLs survive round storage independently of localized or misleading text", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, host: async () => { throw new Error("unused"); }, authority: async () => { throw new Error("unused"); } }, "web-user");
  const work = store.create({ actor_id: "web-user", title: "Web materials", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const source = "https://example.test/日本語?part=2";
  const materials = service.materialAccess.checkSend([
    { material_id: "web-en", kind: "text", title: "English", explicit: true, text: "Source: https://other.test/\nWhole page", url: source },
    { material_id: "plain", kind: "text", title: "Plain text", explicit: true, text: "来源：https://spoof.test/\nOrdinary material" },
  ]);
  store.addRound(work.work_id, { run_id: "web", text: "Read", materials, context: null, started_at: new Date().toISOString() });
  assert.equal((await service.materialAccess.material(work.work_id, "web-en")).url, source);
  assert.equal((await service.materialAccess.material(work.work_id, "plain")).url, undefined);
  assert.throws(() => service.materialAccess.checkSend([{ material_id: "bad", kind: "text", title: "Bad", explicit: true, text: "Page", url: "javascript:alert(1)" }]), { code: "assistant.invalid" });
  store.close();
});

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

/** A small real PNG: a blue square on the left, a yellow one on the right. */
function png(): Buffer {
  const w = 96, h = 48, raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const colour = y > 8 && y < 40 && x > 6 && x < 40 ? [20, 60, 220] : y > 8 && y < 40 && x > 56 && x < 90 ? [240, 200, 20] : [255, 255, 255];
    raw.set(colour, y * (w * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer) => { const length = Buffer.alloc(4); length.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body) >>> 0); return Buffer.concat([length, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(w, 0); header.writeUInt32BE(h, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function reply(text = "左边是蓝色方块，右边是黄色方块。"): Response {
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

/** A one-page PDF with a real text layer, built byte by byte (offsets in the cross-reference table must be exact). */
function pdf(lines: string[]): Buffer {
  const text = lines.map((line, index) => `BT /F1 12 Tf 72 ${720 - index * 18} Td (${line}) Tj ET`).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(body)); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

test("B35-R5 a PDF the person brings is kept as a conversation attachment and read once by the platform's material readers into bounded text; what cannot be read says why", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-attachments-"));
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const attachments = assistantAttachments(home);
  const access = new AssistantMaterialAccess(store, "web-user", attachments);
  try {
    const brief = pdf(["Q4 plan brief", "Weekly sync moves to Wednesday"]);
    const material = await access.readAttachment({ name: "brief.pdf", data: brief.toString("base64") });
    assert.equal(material.kind, "file");
    const digest = createHash("sha256").update(brief).digest("hex");
    assert.equal(attachments.holds(material.file_attachment!), true);
    assert.equal(existsSync(join(home, "conversation-attachments", "blobs", digest)), true);
    assert.deepEqual((await attachments.read(material.file_attachment!, { as: "original" })).original, brief);
    assert.equal(material.explicit, true);
    assert.equal(material.title, "brief.pdf");
    const materials = await access.documentInputs(access.checkSend([material]));
    const work = store.create({ actor_id: "web-user", title: "Report", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    store.addRound(work.work_id, { run_id: "pdf", text: "Read", materials, context: null, started_at: new Date().toISOString() });
    const stored = store.rounds(work.work_id)[0]!.materials[0]!;
    assert.equal(stored.title, material.title);
    assert.equal(stored.pages, 1);
    const sent = formatSentMaterialBlock(stored);
    assert.equal(sent.title, "brief.pdf");
    assert.equal(JSON.parse(sent.text.split("\n\n")[0]!).pages, 1);
    assert.match(material.text ?? "", /Q4 plan brief[\s\S]*Weekly sync moves to Wednesday/);
    // The Assistant wraps the material refusal. Verify both the public code and the reason the reader supplied.
    for (const [name, bytes, outer, code, text_key] of [
      ["broken.pdf", Buffer.from("%PDF-1.4\nnot really a pdf"), "assistant.invalid", "material.extraction_failed", "workbench.material-native.error.invalid-pdf"],
      ["archive.zip", Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]), "assistant.unsupported", "material.attachment.unsupported", "workbench.material.error.attachment-format"],
      ["clip.mp3", Buffer.from([0x49, 0x44, 0x33, 4, 0, 0]), "assistant.unsupported", "material.attachment.unsupported", "workbench.material.error.attachment-format"],
    ] as const) {
      const data = bytes.toString("base64");
      await assert.rejects(access.readAttachment({ name, data }), (error: unknown) => error instanceof ActionError && error.code === outer);
      await assert.rejects(attachments.attach({ file_name: name, data_base64: data }), { code, text_key });
    }
    await assert.rejects(access.readAttachment({ name: "empty.pdf", data: "" }), { code: "assistant.invalid", text_key: "workbench.assistant.error.file-missing" });
  } finally { store.close(); await rm(home, { recursive: true, force: true }); }
});

test("a picture the person brings is kept by the platform's attachments and shown to the model in that round only; a model marked as not seeing images gets nothing", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-images-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const requests: string[] = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => {
    requests.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    return reply();
  }));
  let vision: boolean | undefined, configured = true;
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-images-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => configured ? { protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", ...(vision === undefined ? {} : { vision }) } : null,
    resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const attachments = assistantAttachments(home);
  const ports = { personalSpace, host: async () => host, attachments, timeZone: "Asia/Shanghai",
    authority: async (work: Parameters<typeof assistantRoundActions>[1]) => ({ ...assistantRoundActions(local, work, () => new Set()), attachmentImage: assistantAttachmentImage(attachments) }) };
  const service = new AssistantService(store, ports, "web-user");
  try {
    const image = png(), bytes = image.toString("base64");
    const material = await service.materialAccess.readAttachment({ name: "chart.png", data: bytes });
    assert.equal(material.kind, "image");
    assert.equal(material.image?.media_type, "image/png");
    assert.equal(material.text, undefined, "a picture never travels as text");

    // Unknown whether the model sees images: it gets the picture, and is told to say so rather than guess.
    const sent = await service.send({ text: "图里有什么？", request_id: "image-send-1", scope: personalPartition.project_id, materials: [material] }, {});
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "first round");
    const first = requests.at(-1)!;
    assert.ok(first.includes(bytes), "the model call carries the picture itself");
    assert.match(first, /"type":"image"/);
    const register = homePrompts(home);
    const round = register.inForce(ASSISTANT_PLUGIN_ID, "assistant-round");
    const { system } = JSON.parse(first);
    assert.equal(typeof system, "string");
    assert.ok(system.includes(round.body), "the round's registered rules about image access reach the model");
    assert.equal(system.split(UNMARKED_IMAGES.body).length, 2, "an unmarked model gets one request-specific instruction (decision 51)");
    const visionUses = () => register.uses(`${UNMARKED_IMAGES.owner_id}/${UNMARKED_IMAGES.prompt_id}`);
    assert.deepEqual(visionUses().map(row => row.call_id), register.uses(round.use.key).map(row => row.call_id));
    assert.equal((await service.read(sent.work.work_id)).rounds[0]!.materials[0]!.kind, "image");
    // The picture can be looked at again from the work (the side panel shows it), exactly as it was brought.
    assert.deepEqual(await service.materialAccess.materialImage(sent.work.work_id, material.material_id), { media_type: "image/png", data: bytes });
    // The platform keeps it: after a restart the work still shows it, and it is the same picture.
    const restarted = new AssistantService(store, ports, "web-user");
    assert.equal(((await restarted.read(sent.work.work_id)).rounds[0]!.materials[0]! as Record<string, unknown>).expired, undefined);
    assert.deepEqual(await restarted.materialAccess.materialImage(sent.work.work_id, material.material_id), { media_type: "image/png", data: bytes });

    // The next round of the same work does not carry it again.
    await service.send({ text: "继续说说颜色的含义", request_id: "image-send-2", work_id: sent.work.work_id }, {});
    await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed"; }, "second round");
    assert.ok(!requests.at(-1)!.includes(bytes), "a later round does not see the picture again");
    assert.ok(!requests.at(-1)!.includes(UNMARKED_IMAGES.body));
    assert.equal(visionUses().length, 1);
    assert.deepEqual(roundMaterial(requests.at(-1)!, "situation").previous_images, ["chart.png"], "it is told a picture came earlier, so it does not disown what it saw");

    // Marked as not seeing images: nothing is sent, the person hears why, and what they typed is kept.
    vision = false;
    const before = requests.length;
    await assert.rejects(service.send({ text: "再看这张", request_id: "image-send-3", work_id: sent.work.work_id, materials: [material] }, {}), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.vision-unsupported", kind: "invalid" });
    assert.equal(requests.length, before, "no model call ran");
    assert.equal(visionUses().length, 1, "a refused image has no usage receipt");
    assert.equal((await service.read(sent.work.work_id)).work.draft, "再看这张");
    // LH4C-1 a refusal of the Host's own, before the round is handed to the runtime, is a known no: the request is let go (not left
    // pending forever) and the same request can be sent again. So is a missing model, with no code of its own in the Assistant now.
    assert.equal(store.requests.workOf("web-user", "image-send-3"), undefined, "the picture refusal let the request go");
    const start = host.start.bind(host), handings: boolean[] = [];
    const watched = t.mock.method(host, "start", async (...args: Parameters<typeof start>) => {
      let handed = false; const [runtimeId, request, authority] = args;
      try { return await start(runtimeId, request, { ...authority, handing: () => { handed = true; authority.handing?.(); } }); } finally { handings.push(handed); }
    });
    await assert.rejects(service.send({ text: "再看这张", request_id: "image-send-3", work_id: sent.work.work_id, materials: [material] }, {}), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.vision-unsupported", kind: "invalid" });
    configured = false; vision = undefined;
    await assert.rejects(service.send({ text: "没模型时", request_id: "image-send-5", work_id: sent.work.work_id }, {}), (error: unknown) => error instanceof ActionError && error.code === "actions.model_required" && error.text_key === "common.error.model-required");
    assert.deepEqual(handings, [false, false], "neither round was handed to the runtime");
    assert.equal(store.requests.workOf("web-user", "image-send-3"), undefined);
    assert.equal(store.requests.workOf("web-user", "image-send-5"), undefined, "a missing model lets the request go too");
    configured = true;
    watched.mock.restore();
    // LH4C-1 once the round is handed over, whatever the runtime throws leaves the outcome unknown: the request stays pending and is
    // never replayed, its repeat answering that the original is unconfirmed.
    const lost = t.mock.method(host, "start", async (...args: Parameters<typeof start>) => { args[2].handing?.(); throw new Error("the runtime's answer was lost"); });
    await assert.rejects(service.send({ text: "交出去后没回音", request_id: "image-send-6", work_id: sent.work.work_id }, {}), (error: unknown) => error instanceof ActionError && error.code === "assistant.pending_request" && error.text_key === "workbench.assistant.error.pending-request" && error.recovery === "check_result");
    assert.equal(store.requests.workOf("web-user", "image-send-6"), sent.work.work_id, "still pending");
    await assert.rejects(service.send({ text: "交出去后没回音", request_id: "image-send-6", work_id: sent.work.work_id }, {}), (error: unknown) => error instanceof ActionError && error.code === "assistant.pending_request" && error.text_key === "workbench.assistant.error.pending-request" && error.recovery === "check_result");
    assert.equal(lost.mock.callCount(), 1, "the repeat is not handed over again");
    lost.mock.restore();
    // LH4C-2 a send refused while its new work's session was being made leaves that session with the work, and the next send uses it:
    // no session is left that nobody holds.
    let revoked = false;
    const createSession = host.createSession.bind(host);
    const creating = t.mock.method(host, "createSession", async (...args: Parameters<typeof createSession>) => { const made = await createSession(...args); revoked = true; return made; });
    const revokedGrant = new ActionError("actions.forbidden", "Revoked while creating the session", { kind: "forbidden", text_key: "common.error.forbidden" });
    const fence = { assertBeforeStart: () => { if (revoked) throw revokedGrant; } };
    const known = new Set((await service.list()).map(item => item.work_id));
    await assert.rejects(service.send({ text: "新的一件事", request_id: "session-made-1", scope: personalPartition.project_id }, fence), (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden" && error.text_key === "common.error.forbidden" && error.cause === revokedGrant);
    const made = (await service.list()).find(item => !known.has(item.work_id))?.work_id;
    assert.ok(made, "the refused send's work is there");
    const held = store.get("web-user", made).session_id;
    assert.ok(held, "the session made for it is the work's");
    revoked = false;
    await service.send({ text: "再来", request_id: "session-made-2", work_id: made }, {});
    assert.equal(creating.mock.callCount(), 1, "the next send makes no second session");
    assert.equal(store.get("web-user", made).session_id, held);
    creating.mock.restore();
    // LH4C-2 …but only while the work is still the Assistant's where it was: handed to another executor (or taken back, archived) while
    // the session was being made, the work gets no session made for the old one, and the send is refused.
    for (const [what, patch] of [["handed to a plugin", { executor: { kind: "plugin" as const, plugin_id: builtinPluginUuid("coding"), title: "Coding", session_id: null } }],
      ["archived", { archived: true }]] as const) {
      const all = () => store.list("web-user", { archived: "any" });
      const before = new Set(all().map(item => item.work_id));
      const fresh = () => all().find(item => !before.has(item.work_id))!;
      const moving = t.mock.method(host, "createSession", async (...args: Parameters<typeof createSession>) => {
        const made = await createSession(...args);
        store.update("web-user", fresh().work_id, null, patch, false);
        return made;
      });
      const requestId = `session-moved-${what.replace(/\W+/g, "-")}`;
      await assert.rejects(service.send({ text: `建会话时${what}`, request_id: requestId, scope: personalPartition.project_id }, {}),
        (error: unknown) => error instanceof ActionError && (error.code.startsWith("assistant.") || error.code.startsWith("actions.")));
      assert.equal(fresh().session_id, null, `${what}: no session recorded on the work`);
      moving.mock.restore();
    }

    // A reference the Assistant never attached is refused before anything starts.
    vision = undefined;
    const forged = "0".repeat(64);
    await assert.rejects(service.send({ text: "看这个", request_id: "image-send-4", scope: personalPartition.project_id, materials: [{ ...material,
      image: { ...material.image!, attachment: { subject: { kind: "conversation_attachment", id: `ca_${forged}` }, pin: { mode: "current", read_revision: forged } } } }] }, {}), { code: "assistant.invalid", text_key: "workbench.assistant.error.image-gone", text_args: { title: material.title } });
    // Cancelling an in-flight preview must not claim that the original image was deleted.
    const cancelled = AbortSignal.abort();
    await assert.rejects(service.materialAccess.materialImage(sent.work.work_id, material.material_id, sent.run_id, cancelled),
      error => error === cancelled.reason);
    const temporary = new Error("Storage busy");
    const interrupted = new AssistantMaterialAccess(store, "web-user", { ...attachments, async read() { throw temporary; } });
    await assert.rejects(interrupted.materialImage(sent.work.work_id, material.material_id, sent.run_id), error => error === temporary);
    // Bytes gone from the store: the work says so, and asking for it gives the way out instead of a picture.
    await rm(join(home, "conversation-attachments", "blobs", createHash("sha256").update(image).digest("hex")));
    assert.equal(((await service.read(sent.work.work_id)).rounds[0]!.materials[0]! as Record<string, unknown>).expired, true);
    await assert.rejects(service.materialAccess.materialImage(sent.work.work_id, material.material_id), (error: unknown) => error instanceof ActionError && error.code === "assistant.expired" && error.kind === "not_found"
      && error.text_key === "workbench.assistant-conversation.image-no-longer-kept-add-again"
      && /重新添加/.test(localizeActionErrorResponse(error, "zh").body.error)
      && /image/i.test(localizeActionErrorResponse(error, "en").body.error)
      && /画像/.test(localizeActionErrorResponse(error, "ja").body.error));

    // P2: a blank document rejected for empty text cleans up its unreferenced orphan blob immediately.
    const blankDoc = Buffer.from("   \n\t  ", "utf8");
    const blankBlob = join(home, "conversation-attachments", "blobs", createHash("sha256").update(blankDoc).digest("hex"));
    await assert.rejects(
      service.materialAccess.readAttachment({ name: "blank.txt", data: blankDoc.toString("base64") }),
      // The extraction itself reported "no readable text", so the refusal names the file with that issue (the key without issues is `file-empty`).
      { code: "assistant.invalid", text_key: "workbench.assistant.error.file-issues", text_args: { title: "blank.txt", issues: listArg(["未提取到可读文字"]) } },
    );
    assert.equal(existsSync(blankBlob), false, "unreferenced rejected empty document leaves no orphan blob on disk");
    // LH4C-3 a document kept but then not read is let go the same way.
    const unreadable = Buffer.from("读不出来的一份说明", "utf8");
    const unreadableBlob = join(home, "conversation-attachments", "blobs", createHash("sha256").update(unreadable).digest("hex"));
    const failing = t.mock.method(attachments, "read", async () => { throw new Error("reader crashed"); });
    await assert.rejects(service.materialAccess.readAttachment({ name: "notes.txt", data: unreadable.toString("base64") }), (error: unknown) => error instanceof ActionError && error.code === "assistant.invalid");
    failing.mock.restore();
    assert.equal(existsSync(unreadableBlob), false, "an attachment whose reading failed leaves no orphan blob on disk");
    const tooMuch = Buffer.from("多".repeat(1_001), "utf8");
    const fitting = await service.materialAccess.readAttachment({ name: "much.txt", data: tooMuch.toString("base64") });
    // The same bytes brought again, and this read stopped (the person cancels): the copy already on the strip is not this call's to let go.
    const stopped = t.mock.method(attachments, "read", async () => { throw new DOMException("stopped", "AbortError"); });
    await assert.rejects(service.materialAccess.readAttachment({ name: "much.txt", data: tooMuch.toString("base64") }),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.invalid");
    stopped.mock.restore();
    assert.equal(attachments.holds(fitting.file_attachment!), true, "a stopped second read does not let go of the first copy");
    assert.equal((await attachments.read(fitting.file_attachment!, { as: "text" })).text, "多".repeat(1_001), "the first copy still reads");
    // Two offers of the same new bytes at once, the first one's read failing: the copy it wrote is the second offer's too, and stays.
    const shared = Buffer.from("同一份新字节", "utf8");
    const read = attachments.read.bind(attachments);
    let reads = 0;
    const firstFails = t.mock.method(attachments, "read", async (...args: Parameters<typeof read>) => {
      if (reads++ === 0) throw new Error("reader crashed");
      return read(...args);
    });
    const [failed, other] = await Promise.allSettled([
      service.materialAccess.readAttachment({ name: "shared.txt", data: shared.toString("base64") }),
      service.materialAccess.readAttachment({ name: "shared.txt", data: shared.toString("base64") }),
    ]);
    firstFails.mock.restore();
    assert.ok(failed.status === "rejected" && failed.reason instanceof ActionError && failed.reason.code === "assistant.invalid");
    assert.ok(other.status === "fulfilled" && attachments.holds(other.value.file_attachment!), "the first offer letting go leaves the copy the second one found");
    assert.equal((await attachments.read(other.value.file_attachment!, { as: "text" })).text, "同一份新字节", "the second offer's copy still reads");
    // Both offers' reads failing: the last to let go takes the copy with it.
    const neither = Buffer.from("两份都读不出", "utf8");
    const neitherBlob = join(home, "conversation-attachments", "blobs", createHash("sha256").update(neither).digest("hex"));
    const bothFail = t.mock.method(attachments, "read", async () => { throw new Error("reader crashed"); });
    const failures = await Promise.allSettled([
      service.materialAccess.readAttachment({ name: "neither.txt", data: neither.toString("base64") }),
      service.materialAccess.readAttachment({ name: "neither.txt", data: neither.toString("base64") }),
    ]);
    bothFail.mock.restore();
    assert.deepEqual(failures.map(one => one.status), ["rejected", "rejected"]);
    assert.equal(existsSync(neitherBlob), false, "two offers that both let go leave no orphan blob on disk");
    // BLIND-20: the send keeps one original and the attachment reader can reach its last page.
    const longBody = "开".repeat(20_000) + "中".repeat(40_000) + "TAIL_MARKER_END";
    const long = await service.materialAccess.readAttachment({ name: "long.txt", data: Buffer.from(longBody, "utf8").toString("base64") });
    assert.equal(long.truncated, undefined);
    assert.equal(long.total_chars, longBody.length);
    assert.ok((long.chunks ?? 0) >= 4, "long text reports multiple readable chunks");
    assert.equal(long.text, longBody, "readAttachment keeps the full extracted text without silently cutting the tail");
    const inputs = await service.materialAccess.documentInputs(service.materialAccess.checkSend([long]));
    assert.equal(inputs[0]!.chunks, long.chunks);
    assert.deepEqual(inputs.map(item => item.text), [longBody]);
    const last = await service.materialAccess.readAttachmentChunks(long.file_attachment!, { index: long.chunks });
    assert.ok(last.chunk?.text.endsWith("TAIL_MARKER_END"));
    const [short] = await service.materialAccess.documentInputs([await service.materialAccess.readAttachment({ name: "short.txt", data: Buffer.from("短短一句", "utf8").toString("base64") })]);
    assert.equal(short!.truncated, undefined);
    assert.equal(short!.text, "短短一句");
    // Decision 91: the person's file name is kept as they gave it (here 244 UTF-16 units, every 🟢 whole).
    const name = `${"报告🟢".repeat(60)}.txt`;
    const named = await service.materialAccess.readAttachment({ name, data: Buffer.from("正文", "utf8").toString("base64") });
    assert.equal(named.title, name);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("assistant attachments client factory advertises HEIC/HEIF in accept and classifies .heic as an image", async () => {
  const createAttachments = assistantModule("attachments").createAttachments as (deps: {
    readText: (key: string) => string;
    api: () => Promise<unknown>;
  }) => { accept: string; upload: (file: { name: string; type: string; size: number }, signal: AbortSignal) => Promise<{ state: string; reason?: string }> };
  const client = createAttachments({ readText: key => key, api: async () => ({}) });
  const acceptTokens = client.accept.split(",");
  for (const token of [".heic", ".heif", "image/heic", "image/heif"]) {
    assert.ok(acceptTokens.includes(token), `expected accept list to include ${token}, got: ${client.accept}`);
  }
  // A .heic image passes `refused()` as an image (does not fail with unsupported-file refusal) and enters image transcoding.
  const result = await client.upload({ name: "photo.heic", type: "image/heic", size: 128 }, new AbortController().signal);
  assert.notEqual(result.reason, "workbench.assistant-attachments.only-text-documents-images-can-be-read");
});

test("L40: catalog-driven attachment factory preserves classification for dragged files without file.type across Office files old and new, images, and code/text", async () => {
  const uploaded: Array<{ name: string; data: string }> = [];
  let seq = 0;
  class StubFileReader {
    result = "";
    onload = () => {};
    onerror = () => {};
    error = null;
    readAsDataURL(file: Blob) {
      void file.arrayBuffer().then(bytes => {
        this.result = `data:;base64,${Buffer.from(bytes).toString("base64")}`;
        this.onload();
      });
    }
  }
  const createAttachments = assistantModule("attachments", {
    File, TextDecoder, FileReader: StubFileReader, crypto: { randomUUID: () => `uuid-${++seq}` }, listArg,
  }).createAttachments as (deps: {
    readText: (key: string) => string;
    api: (path: string, method: string, body: { name: string; data: string }) => Promise<unknown>;
  }) => {
    accept: string;
    upload: (file: File | { name: string; type: string; size: number }, signal: AbortSignal) => Promise<{ state: string; reason?: string; ref?: string; title?: string }>;
    material: (ref: string) => { kind: string; title: string; text?: string } | null;
  };
  const client = createAttachments({
    readText: key => key,
    api: async (_path, _method, body) => {
      uploaded.push(body);
      return {
        material: {
          material_id: `att-${++seq}`,
          kind: "file",
          title: body.name,
          image: { attachment: {}, media_type: "image/png", byte_length: 4 },
        },
      };
    },
  });

  const upload = (file: Parameters<typeof client.upload>[0]) => client.upload(file, new AbortController().signal);
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(client.upload(new File(["data"], "stopped.pdf"), stopped.signal), { name: "AbortError" });
  assert.equal(uploaded.length, 0, "a discarded attachment does not start a read");

  // 1. Dragged Office files & PDF without file.type post to /attachments as documents; one over the limit fails pre-upload.
  for (const docName of ["spec.docx", "budget.xlsx", "review.pptx", "paper.pdf", "old.doc", "old.xls", "old.ppt", "writer.odt", "table.ods", "slides.odp", "memo.rtf"]) {
    uploaded.length = 0;
    const res = await upload(new File([new Uint8Array([1, 2, 3, 4])], docName, { type: "" }));
    assert.equal(res.state, "attached", `${docName} with empty file.type attaches`);
    assert.equal(uploaded.length, 1, `${docName} sent to Host /attachments`);
    assert.equal(client.material(res.ref!)?.kind, "file", `${docName} treated as document, not image`);
  }
  const oversizedDoc = { name: "huge.docx", type: "", size: CONVERSATION_ATTACHMENT_LIMITS.document_bytes + 1 };
  assert.deepEqual(structuredClone(await upload(oversizedDoc)), {
    state: "failed",
    reason: "workbench.assistant-attachments.file-too-large-for-limit",
  });

  // 2. Office files no reader takes keep exact guidance keys.
  for (const sheetName of ["macro.xlsm", "apple.numbers"]) {
    assert.deepEqual(
      structuredClone(await upload(new File([new Uint8Array(4)], sheetName, { type: "" }))),
      { state: "failed", reason: "workbench.assistant-attachments.sheet-save-as-csv-or-pdf" },
      sheetName,
    );
  }
  for (const officeName of ["macro.docm", "talk.key", "essay.pages"]) {
    assert.deepEqual(
      structuredClone(await upload(new File([new Uint8Array(4)], officeName, { type: "" }))),
      { state: "failed", reason: "workbench.assistant-attachments.document-save-as-pdf-or-text" },
      officeName,
    );
  }

  // 3. Images without file.type: PNG/JPG/JPEG/GIF/WebP <= 5 MB attach directly; > 5 MB and HEIC/BMP/TIFF enter shrink() with exact failure keys.
  for (const imgName of ["shot.png", "photo.jpg", "photo.jpeg", "anim.gif", "hero.webp"]) {
    uploaded.length = 0;
    const res = await upload(new File([new Uint8Array(8)], imgName, { type: "" }));
    assert.equal(res.state, "attached", `${imgName} attaches directly`);
    assert.equal(uploaded.length, 1);
    assert.equal(client.material(res.ref!)?.kind, "image", `${imgName} stored as image`);
  }
  const oversizedPng = { name: "big.png", type: "", size: CONVERSATION_ATTACHMENT_LIMITS.image_bytes + 1 };
  assert.deepEqual(structuredClone(await upload(oversizedPng)), {
    state: "failed",
    reason: "workbench.assistant-attachments.image-still-over-5-mb",
  });
  for (const nonDirectImg of ["raw.heic", "raw.heif", "scan.tiff", "bitmap.bmp", "vector.svg"]) {
    assert.deepEqual(
      structuredClone(await upload(new File([new Uint8Array(8)], nonDirectImg, { type: "" }))),
      { state: "failed", reason: "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can" },
      nonDirectImg,
    );
  }

  // 4. Source code & text files without file.type read text directly in the browser without calling /attachments.
  for (const codeName of ["app.ts", "view.tsx", "comp.jsx", "main.py", "lib.rs", "cmd.go", "Main.java", "App.kt", "query.sql", "data.tsv", "events.jsonl", "README.md", "config.yaml", "Cargo.toml"]) {
    uploaded.length = 0;
    const body = `// content of ${codeName}`;
    const res = await upload(new File([body], codeName, { type: "" }));
    assert.equal(res.state, "attached", `${codeName} attaches as text`);
    assert.equal(uploaded.length, 0, `${codeName} read locally without /attachments upload`);
    assert.equal(client.material(res.ref!)?.text, body);
  }

  // 5. Unsupported binary / prototype-property suffixes fail pre-upload with the unsupported key.
  for (const unsupported of ["bundle.zip", "audio.mp3", "installer.exe", "proto.constructor"]) {
    assert.deepEqual(
      structuredClone(await upload(new File([new Uint8Array(8)], unsupported, { type: "" }))),
      { state: "failed", reason: "workbench.assistant-attachments.only-text-documents-images-can-be-read" },
      unsupported,
    );
  }
});

test("text the person attached earlier can be found and read in a later round; a withdrawn, turn-only or owned source cannot", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-earlier-text-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  type Earlier = { tool: string; attachments: Array<{ id: string; title: string; round: number }> };
  const requests: string[] = [];
  let readTitles: string[] = [], guessed: string[] = [], beforeRead: (() => Promise<void>) | undefined;
  const earlier = (raw: string) => roundMaterial(raw, "earlier-attachments") as Earlier | undefined;
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    requests.push(raw);
    const ids = [...(earlier(raw)?.attachments ?? []).filter(item => readTitles.includes(item.title)).map(item => item.id), ...guessed];
    readTitles = []; guessed = [];
    if (!ids.length) return reply("Done.");
    await beforeRead?.();
    return cogniaScriptedResponse(ids.map(id => ({ name: "read-round-text", input: { id, offset: 0 } })));
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-earlier-text-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:")), attachments = assistantAttachments(home);
  const service = new AssistantService(store, { personalSpace, host: async () => host, attachments, timeZone: "Asia/Shanghai",
    authority: async (work: Parameters<typeof assistantRoundActions>[1]) => assistantRoundActions(local, work, () => new Set()) }, "web-user");
  /** Sends one round and returns the requests it made, each as the model got it. */
  const round = async (request_id: string, input: Partial<Parameters<typeof service.send>[0]>) => {
    const from = requests.length;
    const { work } = await service.send({ text: "What is the phone number?", request_id, ...input }, {});
    await until(async () => (await service.read(work.work_id)).work.state === "completed", request_id);
    return { work_id: work.work_id, sent: requests.slice(from) };
  };
  try {
    const paper = await service.materialAccess.readAttachment({ name: "letter.pdf", data: pdf(["Call the office on 555-0142"]).toString("base64") });
    const first = await round("earlier-1", { scope: personalPartition.project_id, materials: [
      { material_id: "pasted", kind: "text", title: "Pasted letter", explicit: true, text: "The caretaker answers on 555-0177." },
      { material_id: "small", kind: "file", title: "note.txt", explicit: true, text: "The plumber answers on 555-0188." },
      paper,
      { material_id: "outside", kind: "selection", title: "Outside session", explicit: true, text: "SESSION_ONLY_TEXT", source: { surface: "sessions" } },
      { material_id: "owned", kind: "text", title: "Project knowledge", explicit: true, text: "OWNER_ONLY_TEXT", source: { surface: "knowledge" } },
      { material_id: "draft", kind: "text", title: "Unsaved edits", explicit: true, text: "DRAFT_ONLY_TEXT", draft: true },
    ] });
    const numbers = /555-01(42|77|88)/;
    assert.match(first.sent[0]!, numbers);
    assert.equal(earlier(first.sent[0]!), undefined, "the first round has nothing earlier");

    // The person's own copies stay in the conversation where they were given, and the next round lists all three by title, to be read again once
    // it was compacted. What was lent to its round alone (an outside session, another owner's text, unsaved edits) is gone.
    readTitles = ["Pasted letter", "note.txt", "letter.pdf"];
    const second = await round("earlier-2", { work_id: first.work_id });
    const list = earlier(second.sent[0]!);
    assert.ok(list, "the next round is told what was attached before");
    assert.equal(list.tool, "read-round-text");
    assert.deepEqual(list.attachments.map(({ title, round: at }) => [title, at]), [["Pasted letter", 1], ["note.txt", 1], ["letter.pdf", 1]]);
    for (const number of ["555-0177", "555-0188", "555-0142"]) assert.equal(second.sent[0]!.split(number).length, 2, `${number} is where it was given, and not given again`);
    for (const number of ["555-0177", "555-0188", "555-0142"]) assert.equal(second.sent.at(-1)!.split(number).length, 3, `${number} was read back`);
    const steps = async (at: number) => (await service.read(first.work_id)).rounds[at]!.activity.filter(item => item.verb === "read").map(item => [item.state, item.target]);
    assert.deepEqual(await steps(1), [["completed", "Pasted letter"], ["completed", "note.txt"], ["completed", "letter.pdf"]], "each step says which of them it read");
    for (const raw of second.sent) assert.doesNotMatch(raw, /SESSION_ONLY_TEXT|OWNER_ONLY_TEXT|DRAFT_ONLY_TEXT/);
    // What is listed changes from round to round, so it never reaches the stable part of the system prompt.
    // How to read it stands with the role, so a round with earlier attachments has the same instructions as one without.
    const system = (raw: string) => (JSON.parse(raw) as { system: string }).system;
    assert.equal(system(second.sent[0]!), system(first.sent[0]!));
    assert.match(system(first.sent[0]!), /Earlier attachments, when supplied/);

    // Numbering holds as the conversation goes on, and each round is listed under its own number.
    const third = await round("earlier-3", { work_id: first.work_id, materials: [{ material_id: "pasted", kind: "text", title: "Second letter", explicit: true, text: "The baker answers on 555-0199." }] });
    assert.deepEqual(earlier(third.sent[0]!)!.attachments, list.attachments, "this round's own attachment is not an earlier one");
    // Withdrawn between the list and the read: the read is refused, and the next round no longer lists it.
    readTitles = ["letter.pdf", "Second letter"];
    guessed = ["earlier-5", "earlier-999", "material-outside"];
    beforeRead = async () => { beforeRead = undefined; await attachments.forget!([paper.file_attachment!]); };
    const fourth = await round("earlier-4", { work_id: first.work_id });
    assert.deepEqual(earlier(fourth.sent[0]!)!.attachments.slice(0, 3), list.attachments);
    assert.deepEqual(earlier(fourth.sent[0]!)!.attachments.slice(3).map(({ title, round: at }) => [title, at]), [["Second letter", 3]]);
    const results = (JSON.parse(fourth.sent.at(-1)!) as { messages: Array<{ content: Array<{ type: string; content?: string }> }> }).messages.at(-1)!.content.filter(item => item.type === "tool_result");
    const refused = homePrompts(home).inForce("system:agent-host", "tool.feedback.round-missing").body.replace("{{last}}", "4");
    assert.deepEqual(results.map(item => String(item.content).includes(refused)), [true, false, true, true, true], JSON.stringify(results));
    assert.ok(String(results[1]!.content).includes("555-0199"), "the same material id in another round is that round's own text");
    assert.doesNotMatch(JSON.stringify(results), /555-0142|SESSION_ONLY_TEXT/);
    assert.deepEqual((await steps(3)).map(([state, target]) => state === "completed" ? target : ""), ["", "Second letter", "", "", ""], "what was refused, or never offered, is not named as read");
    const fifth = await round("earlier-5", { work_id: first.work_id });
    assert.deepEqual(earlier(fifth.sent[0]!)!.attachments.map(item => item.title), ["Pasted letter", "note.txt", "Second letter"]);
    assert.ok(!roundSourceTexts(fifth.sent[0]!).some(text => text.includes("555-0142")), "a document the person took away is no longer where it was given");
    assert.equal(earlier(fifth.sent[0]!)!.attachments[2]!.id, earlier(fourth.sent[0]!)!.attachments[3]!.id, "a withdrawn one leaves the other numbers as they were");

    // 120-3: "never opened" stands for the conversation, not for the round the attachment came with.
    const contract = await service.materialAccess.readAttachment({ name: "contract.txt", data: Buffer.from("The deposit is 5000.\n".repeat(20_000)).toString("base64") });
    const uses = async (id: string) => (await service.read(id)).rounds.map(one => one.materials.map(item => item.use));
    const given = await round("contract-1", { scope: personalPartition.project_id, materials: [contract] });
    await round("contract-2", { work_id: given.work_id });
    assert.deepEqual(await uses(given.work_id), [["unopened"], []], "a later round that read nothing leaves it so");
    const before = store.rounds(given.work_id)[1]!.run_id;
    assert.equal((await service.reads.assistantPart(store.get("web-user", given.work_id), before)).rounds[0]!.materials[0]!.use, undefined, "a page of older rounds knows nothing of the later ones");
    readTitles = ["contract.txt"];
    await round("contract-3", { work_id: given.work_id });
    assert.deepEqual(await uses(given.work_id), [[undefined], [], []], "a later round read it by itself");
    const asked = await round("contract-4", { scope: personalPartition.project_id, materials: [contract] });
    await round("contract-5", { work_id: asked.work_id, materials: [contract] });
    assert.deepEqual(await uses(asked.work_id), [[undefined], ["unopened"]], "sent once more, it is said where it was sent last");
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("only the person's own copies count as earlier attachments, and a failed read is not taken for a withdrawn one", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  try {
    const work = store.create({ actor_id: "web-user", title: "Letters", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    const text = (title: string, extra: object = {}) => ({ material_id: title, kind: "text" as const, title, explicit: true, text: `${title} text`, ...extra });
    const file = { subject: { kind: "conversation_attachment", id: `ca_${"a".repeat(64)}` }, pin: { mode: "current" as const, read_revision: "a".repeat(64) } };
    store.addRound(work.work_id, { run_id: "one", text: "Read", context: null, started_at: "2026-12-01T00:00:00.000Z", materials: [
      text("pasted", { truncated: true }), text("page", { url: "https://example.test/", source: { surface: "browser" } }),
      text("from a plugin", { url: "https://example.test/", source: { surface: "feed", plugin_id: "feed" } }), text("of an object", { object: { kind: "note", id: "n" } }),
      text("left in by the page", { explicit: false }), text("terminal", { terminal: { lines: 1 } }),
      { material_id: "file", kind: "file", title: "file", explicit: true, file_attachment: file },
    ] });
    let failure: Error | undefined;
    const list = earlierAttachments(store, { holds: () => true, read: async () => { throw failure!; } }, "web-user", work.work_id, "UTC")!;
    assert.deepEqual(JSON.parse(list.material.text).attachments.map((item: { id: string; title: string }) => [item.id, item.title]), [["earlier-1", "pasted"], ["earlier-2", "page"], ["earlier-3", "file"]]);
    assert.deepEqual(JSON.parse(list.material.text).attachments.map((item: { clipped?: boolean }) => item.clipped ?? false), [true, false, false], "one kept only in part is not read back as whole");
    const { signal } = new AbortController();
    assert.deepEqual(await list.read("earlier-2", signal), { text: "page text" });
    failure = Object.assign(new Error("gone"), { code: "material.attachment.not_found" });
    assert.equal(await list.read("earlier-3", signal), undefined);
    failure = Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR" });
    await assert.rejects(list.read("earlier-3", signal), { code: "ERR_SQLITE_ERROR" });

    store.addRound(work.work_id, { run_id: "two", text: "More", context: null, started_at: "2026-12-02T00:00:00.000Z", materials: [
      text("file", { text: "new copy" }), text("page", { text: "another page" }),
    ] });
    const kept = earlierAttachments(store, { holds: () => false, read: async () => assert.fail("withdrawn") }, "web-user", work.work_id, "UTC")!;
    assert.deepEqual(kept.material.listed_texts, [
      { id: "earlier-1", title: "pasted" }, { id: "earlier-2", title: "page", nth: 1 },
      { id: "earlier-4", title: "file", nth: 2 }, { id: "earlier-5", title: "page", nth: 2 },
    ]);
    assert.equal(await kept.read("earlier-3", signal), undefined);
    assert.deepEqual(await kept.read("earlier-4", signal), { text: "new copy" });
  } finally { store.close(); }
});
