import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { AssistantMaterial, AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { serveTestHost, type TestHostServer } from "./fixtures/test-home.js";
import { largePdf, pdf } from "./fixtures/material-pdf.js";
import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageText } from "./fixtures/page-text.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { roundsWithPicture } from "./fixtures/round-pictures.js";

// W3-02-G3-04: close the actual Home Host and reopen the same Home, rather than clearing an image Map. Since batch 35 (platform
// capability audit §6) a picture is a conversation attachment kept by the platform: after the restart it is still shown and can go again.
test("B35-R5 the same Home reopens its Assistant work with the picture and the original document", { timeout: 60_000 }, async t => {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-image-restart-"));
  let host: MolisWorkLocalHost | undefined, server: TestHostServer | undefined;
  t.after(async () => {
    const failures: unknown[] = [];
    for (const close of [() => server?.close(), () => host?.close(), () => rm(home, { recursive: true, force: true })]) {
      try { await close(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "Assistant restart test cleanup failed");
  });
  const model = await startModelStandIn("image-model-fixture-key", "这是一张图片");
  t.after(() => model.close());
  const start = async () => {
    host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    server = await serveTestHost(null, { home, host });
  };
  await start();
  const request = async (path: string, body?: object) => {
    assert.ok(server);
    return fetch(server.origin + path, body === undefined ? {} : { method: "POST",
      headers: { origin: server.origin, "content-type": "application/json", "x-molis-work-control-token": server.controlToken, "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify(body) });
  };
  const upload = (file: File) => {
    assert.ok(server);
    return fetch(server.origin + "/api/assistant/attachments", { method: "POST", body: file, headers: {
      origin: server.origin, "x-molis-work-control-token": server.controlToken, "x-molis-work-idempotency-key": randomUUID(),
      "x-molis-work-filename": encodeURIComponent(file.name),
    } });
  };
  const readText = pageText("zh");
  const make = assistantModule("attachments", { listArg, crypto }).createAttachments;
  const lifetime = new AbortController();
  const client = make({ readText, api: async (path: string, method: string, file: File, _options: unknown, signal: AbortSignal) => {
    assert.equal(signal, lifetime.signal);
    assert.deepEqual([path, method], ["/attachments", "POST"]);
    assert.ok(file instanceof File);
    const response = await upload(file);
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result).slice(0, 160));
    return result;
  } });
  const large = new File([new Uint8Array(pdf(["Assistant route keeps the entire PDF"])), new Uint8Array(9 * 1024 * 1024).fill(32)], "周报.pdf", { type: "application/pdf" });
  const read = await client.upload(large, lifetime.signal);
  assert.equal(read.state, "attached");
  const attached = client.material(read.ref);
  assert.match(attached.text, /keeps the entire PDF/);
  assert.equal(attached.title, large.name);
  assert.equal(attached.pages, 1);
  assert.equal(read.title, readText("workbench.assistant-attachments.title", {
    name: large.name, notes: listArg([readText("workbench.assistant-attachments.pages", { count: 1 })]),
  }));
  // A file too large for memory's bound goes to disk as it arrives and comes back whole; nothing it was received in stays behind.
  // The answer is sent before the working file goes, so its going is waited for.
  const cleared = async () => { const incoming = async () => (await readdir(join(home, "conversation-attachments", "blobs"))).filter(name => name.startsWith("."));
    for (let i = 0; i < 100 && (await incoming()).length; i++) await new Promise(resolve => setTimeout(resolve, 50)); assert.deepEqual(await incoming(), []); };
  const heavy = largePdf(["First page of the yearbook", "Last page of the yearbook"], 60 * 1024 * 1024);
  const yearbook = await client.upload(new File([new Uint8Array(heavy)], "yearbook.pdf", { type: "application/pdf" }), lifetime.signal);
  assert.equal(yearbook.state, "attached", yearbook.reason);
  assert.match(client.material(yearbook.ref).text, /First page of the yearbook[\s\S]*Last page of the yearbook/);
  assert.equal(client.material(yearbook.ref).pages, 2);
  await cleared();
  const tooBig = CONVERSATION_ATTACHMENT_LIMITS.document_bytes + 1;
  assert.equal((await client.upload({ name: "too-big.pdf", type: "application/pdf", size: tooBig }, lifetime.signal)).state, "failed");
  // Refused by the size it states, before its bytes are taken.
  assert.equal(await new Promise((resolve, reject) => {
    const sending = httpRequest(server!.origin + "/api/assistant/attachments", { method: "POST", headers: { origin: server!.origin, "x-molis-work-control-token": server!.controlToken,
      "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-filename": "too-big.pdf", "content-length": tooBig } }, answer => { answer.resume(); resolve(answer.statusCode); sending.destroy(); });
    sending.on("error", reject);
    sending.write("%PDF-1.4");
  }), 413);
  await cleared();
  const saved = await request("/api/settings/models/image-fixture", { display_name: "本机图片模型", base_url: model.baseUrl,
    api_format: "openai-chat-completions", prompt_cache: "off", enabled: true, api_key: "image-model-fixture-key", models: [{ model_id: "image-model", enabled: true, vision: true }] });
  assert.equal(saved.status, 200, await saved.text());
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const attachment = await request("/api/assistant/attachments", { name: "chart.png", data });
  assert.equal(attachment.status, 200);
  const { material }: { material: AssistantMaterial } = await attachment.json();
  assert.equal(material.kind, "image");
  const notes = Buffer.from("# Attached original\nThe launch is on Thursday.\n");
  const uploaded = await request("/api/assistant/attachments", { name: "team's notes.md", data: notes.toString("base64") });
  assert.equal(uploaded.status, 200);
  const { material: document }: { material: AssistantMaterial } = await uploaded.json();
  assert.ok(document.file_attachment);
  const sent = await request("/api/assistant/send", { text: "图里有什么？", request_id: "image-restart-send-1", scope: PERSONAL_SPACE_PROJECT_ID,
    materials: [material, { ...document, text: "WRONG_CLIENT_TEXT" }] });
  assert.equal(sent.status, 200);
  const started: AssistantSendResult = await sent.json();
  const path = `/api/assistant/works/${started.work.work_id}`;
  let before: AssistantWorkView | undefined;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const view: AssistantWorkView = await (await request(path)).json();
    if (view.work.state === "completed") { before = view; break; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(before, "the real image round completed");
  assert.ok(model.bodies.some(body => body.includes("The launch is on Thursday.") && !body.includes("WRONG_CLIENT_TEXT")));
  assert.equal(before.rounds[0]?.materials[0]?.material_id, material.material_id);
  const imagePath = `${path}/materials/${material.material_id}/image`;
  const image = await request(imagePath);
  assert.equal(image.status, 200); assert.deepEqual(await image.json(), { image: { media_type: "image/png", data } });
  assert.ok(server && host); await server.close(); await host.close();
  const database = new DatabaseSync(join(home, "home", "home.db"), { readOnly: true });
  try {
    assert.equal(database.prepare("PRAGMA user_version").get()?.user_version, 1);
    const row = database.prepare("SELECT body FROM assistant_rounds WHERE work_id=?").get(started.work.work_id) as { body: string };
    const stored = JSON.parse(row.body) as { materials: AssistantMaterial[] };
    assert.deepEqual(stored.materials[1]?.file_attachment, document.file_attachment);
    assert.equal(stored.materials[1]?.text, undefined, "the shared material service owns the extracted text");
  } finally { database.close(); }
  await start();
  const again = await request(imagePath);
  assert.equal(again.status, 200, "the picture is still kept after the Host restarted");
  assert.deepEqual(await again.json(), { image: { media_type: "image/png", data } });
  const reopened: AssistantWorkView = await (await request(path)).json();
  assert.equal(reopened.work.work_id, before.work.work_id);
  assert.equal(reopened.rounds[0]?.run_id, before.rounds[0]?.run_id);
  assert.equal(reopened.rounds[0]?.materials[0]?.material_id, material.material_id);
  assert.equal((reopened.rounds[0]?.materials[0] as { expired?: unknown } | undefined)?.expired, undefined, "the persisted material is not marked as gone");
  assert.equal(reopened.rounds[0]?.materials[1]?.material_id, document.material_id);
  const doc = `${path}/materials/${document.material_id}`;
  const preview = await (await request(doc)).json();
  assert.equal(preview.material.original_available, true);
  assert.match(preview.material.text, /The launch is on Thursday/);
  const original = await request(doc + "/original");
  assert.equal(original.headers.get("content-disposition"), "attachment; filename*=UTF-8''team%27s%20notes.md");
  assert.equal(original.headers.get("content-security-policy"), "sandbox");
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), notes);
  assert.equal((await request(`/api/assistant/works/other-work/materials/${document.material_id}/original`)).status, 404);
  // A picture a round took of a page is named on its view and read at its own address, by the round of the work it is in (S-round-pictures).
  const taken = roundsWithPicture(ensureSystemAgentService(host!, home).agentHost.adapter("prologue"), Buffer.from(data, "base64"));
  const run = reopened.rounds[0]!.run_id, shown: AssistantWorkView = await (await request(path)).json(), at = (work: string, round: string) => `${work}/rounds/${round}/pictures/${taken.picture_id}`;
  assert.deepEqual(shown.rounds[0]!.pictures, [taken]);
  assert.deepEqual(await (await request(at(path, run))).json(), { image: { media_type: "image/png", data } });
  assert.deepEqual([(await request(at(path, "another-round"))).status, (await request(at("/api/assistant/works/other-work", run))).status], [403, 404]);
  // The same picture goes with a new round after the restart; the model call carries it.
  const calls = model.requests.length;
  const resent = await request("/api/assistant/send", { text: "再看一眼", request_id: "image-restart-send-2", work_id: started.work.work_id, materials: [material] });
  assert.equal(resent.status, 200, await resent.clone().text());
  const until = Date.now() + 10_000;
  while (Date.now() < until && model.requests.length === calls) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(model.bodies.slice(calls).some(body => body.includes(data)), "the resent round carries the picture");
});
