import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { largePdf, pdf } from "./fixtures/material-pdf.js";
import { pptx, withPicture, wordDocument } from "./fixtures/office-files.js";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import { localizeActionErrorResponse, releaseHomeTables } from "@molis-ai/molis-work-host-base";
import { attachConversationFile, conversationAttachmentFile, forgetInstallationAttachments, keepReceivedFile, receivingAttachment, holdsConversationAttachment, readConversationAttachment, runMaterialWorker } from "@molis-ai/molis-work-service-materials";
import { homeProjectOwners } from "@molis-ai/molis-work-app-local-host/testing";
import { attachedImages } from "@molis-ai/molis-work-service-agent-host/testing";
import { writeNativePluginJsonResponse } from "../apps/local-host/dist/native-plugin-http.js";
import { receiveFile } from "../apps/local-host/dist/received-file.js";
import { responseAbortSignal } from "../apps/local-host/dist/web-entry-actions.js";
import { createLocalArtifactHttp, type ArtifactHttpContext } from "../apps/local-host/dist/artifact-library-http.js";

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=", "base64");
const upload = (file_name: string, bytes: Buffer) => ({ file_name, data_base64: bytes.toString("base64") });
const coding = { plugin_id: "8441aa1f-13a5-4769-b950-5efc7f17e409", install_id: "install-coding", project_id: "project-a" };
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const blobs = (home: string) => join(home, "conversation-attachments", "blobs");
const notFound = { code: "material.attachment.not_found" };
const clearProjectAttachments = async (home: string, projectId: string): Promise<void> => {
  const owner = homeProjectOwners(home).find(entry => entry.id === "conversation-attachments");
  assert.ok(owner, "homeProjectOwners must include conversation-attachments");
  await owner.clear(projectId);
};

async function inHome(run: (home: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "molis-attachments-"));
  try { await run(home); } finally { await rm(home, { recursive: true, force: true }); }
}

test("Decision 91 keeps the tail of long composer text and HTML attachments available to read", async () => inHome(async home => {
  const text = "A paragraph with  spacing.\r\n\r\n".repeat(75_000) + "End 🟢";
  const htmlText = "An HTML paragraph. ".repeat(115_000) + "Final paragraph.";
  for (const [name, source, expected] of [["note.md", `\n${text}\n`, text], ["document.html", `<p>${htmlText}</p>`, htmlText]] as const) {
    const saved = await attachConversationFile(home, coding, upload(name, Buffer.from(source)));
    assert.equal(saved.text?.truncated, false);
    assert.equal(saved.text?.chars, expected.length);
    assert.ok((await readConversationAttachment(home, coding, saved.ref, { as: "text" })).text === expected, `${name} has its full extracted text`);
  }
}));

test("S-conversation-attachments CATT-01 an attachment is read back only by the installation, in the project, that attached it", async () => inHome(async home => {
  const picture = await attachConversationFile(home, coding, upload("shot.png", pixel));
  const note = await attachConversationFile(home, coding, upload("note.md", Buffer.from("# 要点\n周三同步")));
  assert.equal(picture.kind, "image"); assert.equal(picture.media_type, "image/png");
  assert.deepEqual(picture.ref, { subject: { kind: "conversation_attachment", id: `ca_${sha(pixel)}` }, pin: { mode: "current", read_revision: sha(pixel) } });
  assert.deepEqual((await readConversationAttachment(home, coding, picture.ref, { as: "image" })).image?.bytes, pixel);
  assert.match((await readConversationAttachment(home, coding, note.ref, { as: "text" })).text ?? "", /周三同步/);
  for (const other of [{ ...coding, install_id: "install-other" }, { ...coding, project_id: "project-b" }, { ...coding, project_id: null }, { ...coding, plugin_id: "454dbda9-26bf-4fe1-aa6f-aa48f36853c7" }]) {
    await assert.rejects(readConversationAttachment(home, other, picture.ref, { as: "image" }), notFound);
    await assert.rejects(readConversationAttachment(home, other, note.ref, { as: "text" }), notFound);
    assert.equal(holdsConversationAttachment(home, other, picture.ref), false);
  }
  assert.equal(holdsConversationAttachment(home, coding, picture.ref), true);
  // The same bytes attached again by the same owner are the same attachment.
  assert.deepEqual((await attachConversationFile(home, coding, upload("again.png", pixel))).ref, picture.ref);
}));

test("S-conversation-attachments CATT-02 a reference that is not exactly an attachment's is refused, and so is a picture asked of a document", async () => inHome(async home => {
  const picture = await attachConversationFile(home, coding, upload("shot.png", pixel));
  const note = await attachConversationFile(home, coding, upload("note.txt", Buffer.from("plain words")));
  const digest = sha(pixel);
  const forged: MaterialRef[] = [
    { subject: { kind: "project_file", id: `ca_${digest}` }, pin: { mode: "current", read_revision: digest } },
    { subject: { kind: "conversation_attachment", id: digest }, pin: { mode: "current", read_revision: digest } },
    { subject: { kind: "conversation_attachment", id: `ca_${digest}` }, pin: { mode: "current", read_revision: "0".repeat(64) } },
    { subject: { kind: "conversation_attachment", id: `ca_${digest.toUpperCase()}` }, pin: { mode: "current", read_revision: digest.toUpperCase() } },
    { subject: { kind: "conversation_attachment", id: "ca_../../etc/passwd" }, pin: { mode: "current", read_revision: "../../etc/passwd" } },
  ];
  for (const ref of forged) await assert.rejects(readConversationAttachment(home, coding, ref, { as: "image" }), notFound);
  await assert.rejects(readConversationAttachment(home, coding, note.ref, { as: "image" }), { code: "material.attachment.not_image" });
  assert.ok(picture);
}));

test("S-conversation-attachments CATT-03 a cancelled or refused attach keeps nothing; names, sizes and encodings out of bounds are refused before reading", async () => inHome(async home => {
  await assert.rejects(attachConversationFile(home, coding, upload("shot.png", pixel), { beforeEffect: () => { throw new Error("revoked"); } }), /revoked/);
  const stopped = new AbortController(); stopped.abort();
  await assert.rejects(attachConversationFile(home, coding, upload("shot.png", pixel), { signal: stopped.signal }), { name: "AbortError" });
  assert.equal(existsSync(blobs(home)) ? (await readdir(blobs(home))).length : 0, 0, "no bytes were kept");
  const ref: MaterialRef = { subject: { kind: "conversation_attachment", id: `ca_${sha(pixel)}` }, pin: { mode: "current", read_revision: sha(pixel) } };
  await assert.rejects(readConversationAttachment(home, coding, ref, { as: "image" }), notFound);
  for (const name of ["../shot.png", "a/b.png", "", ".."]) await assert.rejects(attachConversationFile(home, coding, upload(name, pixel)), { code: "material.attachment.invalid_name" });
  await assert.rejects(attachConversationFile(home, coding, { file_name: "x.txt", data_base64: "not base64!" }), { code: "material.attachment.invalid_data" });
  const big = Buffer.alloc(5 * 1024 * 1024 + 1); pixel.copy(big);
  await assert.rejects(attachConversationFile(home, coding, upload("big.png", big)), { code: "material.attachment.too_large" });
  await assert.rejects(attachConversationFile(home, coding, upload("tool.exe", Buffer.from("MZ binary"))), { code: "material.attachment.unsupported" });
}));

test("S-conversation-attachments CATT-04 bytes changed on disk are never shown as the picture that was attached", async () => inHome(async home => {
  const picture = await attachConversationFile(home, coding, upload("shot.png", pixel));
  await writeFile(join(blobs(home), sha(pixel)), Buffer.from("tampered"));
  await assert.rejects(readConversationAttachment(home, coding, picture.ref, { as: "image" }), { code: "material.attachment.unreadable" });
  await rm(join(blobs(home), sha(pixel)));
  assert.equal(holdsConversationAttachment(home, coding, picture.ref), false);
  await assert.rejects(readConversationAttachment(home, coding, picture.ref, { as: "image" }), { code: "material.attachment.unreadable" });
}));

test("B35-R4 a cancelled publication leaves no blob and a same-byte reattach after forget has readable bytes", async () => inHome(async home => {
  const controller = new AbortController();
  await assert.rejects(attachConversationFile(home, coding, upload("cancel.png", pixel), {
    signal: controller.signal, beforeEffect: () => controller.abort(),
  }), { name: "AbortError" });
  assert.deepEqual(await readdir(blobs(home)), []);

  const [first, repeated] = await Promise.all([
    attachConversationFile(home, coding, upload("first.png", pixel)),
    attachConversationFile(home, coding, upload("repeated.png", pixel)),
  ]);
  assert.deepEqual(first, repeated, "both offers return the recorded attachment and its title");
  const other = { ...coding, project_id: "project-b" };
  const attaching = attachConversationFile(home, other, upload("other.png", pixel), {
    beforeEffect: () => clearProjectAttachments(home, coding.project_id),
  });
  const kept = await attaching;
  await assert.rejects(readConversationAttachment(home, coding, kept.ref, { as: "original" }), notFound);
  assert.deepEqual((await readConversationAttachment(home, other, kept.ref, { as: "original" })).original, pixel);
  assert.deepEqual(await readdir(blobs(home)), [sha(pixel)]);
}));

test("S-conversation-attachments CATT-05 a deleted project or a removed installation takes its attachments; bytes another owner still names stay", async () => inHome(async home => {
  const other = { ...coding, install_id: "install-other" };
  const mine = await attachConversationFile(home, coding, upload("shot.png", pixel));
  await attachConversationFile(home, other, upload("same.png", pixel));
  const words = await attachConversationFile(home, coding, upload("note.txt", Buffer.from("only mine")));
  await forgetInstallationAttachments(home, coding.plugin_id, coding.install_id, coding.project_id);
  await assert.rejects(readConversationAttachment(home, coding, mine.ref, { as: "image" }), notFound);
  assert.equal(existsSync(join(blobs(home), sha(Buffer.from("only mine")))), false, "bytes no one names are removed");
  assert.equal(holdsConversationAttachment(home, other, mine.ref), true, "the other installation's copy of the same bytes stays");
  await clearProjectAttachments(home, coding.project_id);
  assert.equal(holdsConversationAttachment(home, other, mine.ref), false);
  assert.deepEqual(await readdir(blobs(home)), []);
  assert.ok(words);
}));

test("S-conversation-attachments CATT-06 a round's pictures come only from the caller's own attachments: other kinds, mismatched types, the same picture twice and callers without a reader are refused", async () => {
  const ref = (kind = "conversation_attachment"): MaterialRef => ({ subject: { kind, id: `ca_${"a".repeat(64)}` }, pin: { mode: "current", read_revision: "a".repeat(64) } });
  const image = (material_id: string, attachment = ref(), media_type = "image/png") => ({ material_id, title: `${material_id}.png`, attachment, media_type });
  const owned = { attachmentImage: async () => ({ media_type: "image/png", bytes: pixel }) };
  assert.deepEqual(await attachedImages({ image_materials: [image("one")] }, owned), [{ material_id: "one", bytes: pixel }]);
  await assert.rejects(attachedImages({ image_materials: [image("one")] }, {}),
    { code: "agent.capability_unavailable", kind: "invalid", text_key: "workbench.agent-host.error.images-unsupported" });
  await assert.rejects(attachedImages({ image_materials: [image("one", ref("project_file"))] }, owned),
    { code: "agent.capability_unavailable", kind: "invalid", text_key: "workbench.agent-host.error.image-source", text_args: { title: "one.png" } });
  await assert.rejects(attachedImages({ image_materials: [image("one", ref(), "image/jpeg")] }, owned),
    { code: "agent.capability_unavailable", kind: "invalid", text_key: "workbench.agent-host.error.image-type", text_args: { title: "one.png" } });
  await assert.rejects(attachedImages({ image_materials: [image("one")] }, { attachmentImage: async () => { throw Object.assign(new Error("找不到这个附件"), { code: "material.attachment.not_found" }); } }), notFound);
  await assert.rejects(attachedImages({ image_materials: [image("one"), image("one")] }, owned),
    { code: "agent.capability_unavailable", kind: "invalid", text_key: "workbench.agent-host.error.images-duplicate" });
  // Work counts no pictures of its own (BLIND-20): seven different ones are read for the round, and the runtime says if it takes fewer.
  assert.equal((await attachedImages({ image_materials: Array.from({ length: 7 }, (_, index) => image(`p${index}`)) }, owned)).length, 7);
});

test("MR19-01 deleting the last owner while another project claims the same picture preserves the new copy", async () => inHome(async home => {
  const other = { ...coding, project_id: "project-b" };
  await attachConversationFile(home, coding, upload("original.png", pixel));
  let clearing: Promise<void> | undefined;
  const added = await attachConversationFile(home, other, upload("same.png", pixel), { beforeEffect() {
    // Let the old owner's cleanup race the new owner's publication.
    queueMicrotask(() => queueMicrotask(() => { clearing = clearProjectAttachments(home, coding.project_id); }));
  } });
  assert.ok(clearing);
  await clearing;
  assert.deepEqual((await readConversationAttachment(home, other, added.ref, { as: "image" })).image?.bytes, pixel);
  await assert.rejects(readConversationAttachment(home, coding, added.ref, { as: "image" }), notFound);
}));

test("MR19-02 reattaching the original repairs a damaged picture and preserves its owner's metadata", async () => inHome(async home => {
  const first = await attachConversationFile(home, coding, upload("first.png", pixel));
  await writeFile(join(blobs(home), sha(pixel)), "damaged");
  const read = () => readConversationAttachment(home, coding, first.ref, { as: "image" });
  await assert.rejects(read(), { code: "material.attachment.unreadable" });
  await assert.rejects(attachConversationFile(home, coding, upload("new.png", pixel), { beforeEffect() { throw new Error("revoked"); } }), /revoked/);
  await assert.rejects(read(), { code: "material.attachment.unreadable" });
  assert.deepEqual(await attachConversationFile(home, coding, upload("new.png", pixel)), first);
  assert.deepEqual((await read()).image?.bytes, pixel);
  assert.deepEqual((await readConversationAttachment(home, coding, first.ref, { as: "original" })).original, pixel);
}));

test("MR19-02 restoring missing document bytes keeps the original name and extracted text", async () => inHome(async home => {
  const words = Buffer.from("周三同步");
  const note = await attachConversationFile(home, coding, upload("note.txt", words));
  await rm(join(blobs(home), sha(words)));
  assert.deepEqual(await attachConversationFile(home, coding, upload("renamed.bin", words)), note);
  assert.equal((await readConversationAttachment(home, coding, note.ref, { as: "text" })).text, "周三同步");
  assert.deepEqual((await readConversationAttachment(home, coding, note.ref, { as: "original" })).original, words);
}));

test("F-hc-15: a document inside a call rejects payloads 1 byte past the 25 MiB it may hold in memory even with identical base64 length", async () => inHome(async home => {
  const overLimit = Buffer.alloc(25 * 1024 * 1024 + 1, 0x61);
  await assert.rejects(
    attachConversationFile(home, coding, upload("over-limit.txt", overLimit)),
    { code: "material.attachment.too_large" },
  );
  assert.equal(existsSync(blobs(home)) ? (await readdir(blobs(home))).length : 0, 0, "oversized document writes no blob");
}));

test("S-conversation-attachments CATT-07 a large file is kept and read from disk: its beginning is its text and that is said, a cancel leaves nothing, and one past the limit is refused unread", async () => inHome(async home => {
  const receive = async (bytes: Uint8Array | string) => { const at = await receivingAttachment(home); await writeFile(at, bytes); return at; };
  const line = "周三同步 — the weekly notes, one line of many.\n", size = 26 * 1024 * 1024;
  const bytes = Buffer.from(line.repeat(Math.ceil(size / Buffer.byteLength(line)))), digest = sha(bytes);
  const refused = await receive(bytes);
  await assert.rejects(keepReceivedFile(home, coding, { file_name: "notes.txt", path: refused }, { beforeEffect: () => { throw new Error("revoked"); } }), /revoked/);
  await rm(refused);
  assert.deepEqual(await readdir(blobs(home)), [], "nothing but what was received was there");
  const { attachment: kept } = await keepReceivedFile(home, coding, { file_name: "notes.txt", path: await receive(bytes) });
  assert.deepEqual([kept.ref.subject.id, kept.byte_length, kept.text?.truncated, kept.text?.coverage], [`ca_${digest}`, bytes.length, true, "partial"]);
  assert.deepEqual(await readdir(blobs(home)), [digest], "what was received is what is kept");
  const text = (await readConversationAttachment(home, coding, kept.ref, { as: "text" })).text!;
  assert.ok(text.startsWith("周三同步") && Buffer.byteLength(text) <= 25 * 1024 * 1024 && Buffer.byteLength(text) > 24 * 1024 * 1024 && !text.includes("\ufffd"));
  const original = await conversationAttachmentFile(home, coding, kept.ref);
  assert.equal(sha(await readFile(original.path)), digest);
  await assert.rejects(conversationAttachmentFile(home, { ...coding, project_id: "project-b" }, kept.ref), notFound);
  // A data file no reader names is text too, whatever its size.
  const rows = Buffer.from('{"day":"周三"}\n'.repeat(1_700_000));
  assert.ok(rows.length > 25 * 1024 * 1024);
  assert.match((await readConversationAttachment(home, coding, (await keepReceivedFile(home, coding, { file_name: "rows.jsonl", path: await receive(rows) })).attachment.ref, { as: "text" })).text!, /^\{"day":"周三"\}/u);
  await writeFile(join(blobs(home), digest), "tampered");
  await assert.rejects(conversationAttachmentFile(home, coding, kept.ref), { code: "material.attachment.unreadable" });
  await rm(join(blobs(home), digest));
  await assert.rejects(conversationAttachmentFile(home, coding, kept.ref), { code: "material.attachment.unreadable" });

  const enormous = await receive("%PDF-1.4");
  await truncate(enormous, 500 * 1024 * 1024 + 1);
  await assert.rejects(keepReceivedFile(home, coding, { file_name: "enormous.pdf", path: enormous }), { code: "material.attachment.too_large" });
}));

test("S-conversation-attachments CATT-08 a place on disk a caller names is never read: only a file the Host is receiving is taken by its place", async () => inHome(async home => {
  const secret = join(home, "secret.txt");
  await writeFile(secret, "the person's own words");
  const named = { file_name: "innocent.txt", path: secret } as never;
  await assert.rejects(attachConversationFile(home, coding, named), { code: "material.attachment.too_large" }, "it has no bytes of its own");
  await assert.rejects(keepReceivedFile(home, coding, { file_name: "innocent.txt", path: secret }), /only a file the Host is receiving/iu);
  await assert.rejects(keepReceivedFile(home, coding, { file_name: "innocent.txt", path: join(blobs(home), "..", "..", "secret.txt") }), /only a file the Host is receiving/iu);
  assert.equal(existsSync(blobs(home)) ? (await readdir(blobs(home))).length : 0, 0);
}));

test("a large Office file is read for its words, whatever its pictures weigh; a large damaged PDF is refused, not searched for minutes", { timeout: 60_000 }, async () => inHome(async home => {
  const picture = randomBytes(80 * 1024 * 1024);
  const keep = async (file_name: string, bytes: Uint8Array) => { const at = await receivingAttachment(home); await writeFile(at, bytes); return (await keepReceivedFile(home, coding, { file_name, path: at })).attachment; };
  for (const [name, bytes, word, folder] of [["report.docx", wordDocument("The quarterly report"), /The quarterly report/, "word"], ["deck.pptx", pptx("Launch on Thursday"), /Launch on Thursday/, "ppt"]] as const) {
    const heavy = withPicture(bytes, `${folder}/media/photo.png`, picture);
    assert.ok(heavy.length > 64 * 1024 * 1024);
    const kept = await keep(name, heavy);
    assert.match((await readConversationAttachment(home, coding, kept.ref, { as: "text" })).text!, word);
    assert.equal(kept.text?.coverage, "sufficient");
  }
  const damaged = Buffer.concat([Buffer.from("%PDF-1.7\n"), picture]), started = performance.now();
  await assert.rejects(keep("broken.pdf", damaged), { code: "material.extraction_failed" });
  await assert.rejects(keep("lost.pdf", Buffer.concat([damaged, Buffer.from("\nstartxref\n12\n%%EOF")])), { code: "material.extraction_failed" });
  assert.ok(performance.now() - started < 30_000);
}));

test("a PDF brought into a conversation is read to its last page, whatever its size", async () => inHome(async home => {
  const texts = Array.from({ length: 230 }, (_, index) => `page number ${index + 1}`);
  for (const [name, bytes] of [["small.pdf", pdf(texts)], ["large.pdf", largePdf(texts, 26 * 1024 * 1024)]] as const) {
    const at = await receivingAttachment(home);
    await writeFile(at, bytes);
    const { attachment } = await keepReceivedFile(home, coding, { file_name: name, path: at });
    assert.deepEqual([attachment.text?.pages, attachment.text?.truncated, attachment.text?.coverage], [230, false, "sufficient"], name);
    assert.match((await readConversationAttachment(home, coding, attachment.ref, { as: "text" })).text!, /page number 230/u);
  }
}));

test("S-conversation-attachments Word parsing survives elapsed time and caller cancellation prevents publication", async t => inHome(async home => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = (label: string) => upload("notes.docx", Buffer.from(wordDocument(label)));
  const started = once(process, "worker");
  const pending = attachConversationFile(home, coding, doc("complete words"));
  await started;
  t.mock.timers.tick(90_000);
  const saved = await pending;
  assert.match((await readConversationAttachment(home, coding, saved.ref, { as: "text" })).text!, /complete words/);

  const controller = new AbortController(), nextWorker = once(process, "worker");
  const refused = doc("cancelled words");
  const cancelled = attachConversationFile(home, coding, refused, { signal: controller.signal });
  await nextWorker;
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  const digest = sha(Buffer.from(refused.data_base64, "base64"));
  assert.equal(existsSync(join(blobs(home), digest)), false);
  assert.equal(holdsConversationAttachment(home, coding, { subject: { kind: "conversation_attachment", id: "ca_" + digest },
    pin: { mode: "current", read_revision: digest } }), false);
}));

/** A real FlateDecode PDF whose compressed bytes stay tiny (<=25 MiB) while its extracted text exceeds 25 MiB. */
function compressedPdf(pages: readonly (readonly string[])[]): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets: number[] = [];
  let cursor = parts[0]!.length;
  const pushObj = (id: number, body: Buffer | string) => {
    offsets.push(cursor);
    const head = Buffer.from(`${id} 0 obj\n`, "latin1"), tail = Buffer.from("\nendobj\n", "latin1");
    const payload = typeof body === "string" ? Buffer.from(body, "latin1") : body;
    parts.push(head, payload, tail);
    cursor += head.length + payload.length + tail.length;
  };
  pushObj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  pushObj(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  pushObj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  pages.forEach((lines, i) => {
    const pageId = 4 + i * 2, streamId = pageId + 1;
    pushObj(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1000000 1000000] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamId} 0 R >>`);
    const ops = `BT /F1 1 Tf 1 999900 Td 2 TL\n${lines.map(line => `(${line}) Tj T*`).join("\n")}\nET`;
    const compressed = deflateSync(Buffer.from(ops, "latin1"));
    pushObj(streamId, Buffer.concat([Buffer.from(`<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), compressed, Buffer.from("\nendstream", "latin1")]));
  });
  const xrefOffset = cursor;
  const xref = `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`
    + offsets.map(n => `${String(n).padStart(10, "0")} 00000 n \n`).join("")
    + `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  parts.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(parts);
}

test("L5-16 documentText enforces the 25 MiB inline_bytes cap for <=25 MiB PDF and Office files and omits pages[].text duplication in PDF worker", { timeout: 60_000 }, async () => inHome(async home => {
  const limit = CONVERSATION_ATTACHMENT_LIMITS.inline_bytes;
  // 1. <=25 MiB FlateDecode PDF expanding to >25 MiB text (short Tj tokens avoid pdfjs single-string lexer cap)
  const chunk = "A".repeat(4096);
  const pageLines = Array.from({ length: 256 }, () => chunk); // ~1 MiB per page
  const densePdf = compressedPdf(Array.from({ length: 26 }, () => pageLines));
  assert.ok(densePdf.length < limit, "compressed PDF stays well under 25 MiB inline limit");
  const savedPdf = await attachConversationFile(home, coding, upload("dense.pdf", densePdf));
  assert.deepEqual([savedPdf.text?.truncated, savedPdf.text?.coverage, savedPdf.text?.pages], [true, "partial", 26]);
  assert.ok((savedPdf.text?.issues.length ?? 0) >= 1, "truncation issue recorded");
  const pdfText = (await readConversationAttachment(home, coding, savedPdf.ref, { as: "text" })).text!;
  assert.ok(Buffer.byteLength(pdfText) <= limit && Buffer.byteLength(pdfText) > 24 * 1024 * 1024);

  // 2. <=25 MiB Office (.pptx) expanding to >25 MiB text (moderate entropy stays under 200:1 compression ratio guard)
  const blocks: string[] = [];
  for (let i = 0; i < 500_000; i++) {
    const h = ((i * 2654435761) >>> 0).toString(36).padStart(7, "0");
    blocks.push(`row${i.toString(36).padStart(6, "0")}x${h}y${((i * 2246822519) >>> 0).toString(36).padStart(7, "0")}z${((i * 3266489917) >>> 0).toString(36).padStart(7, "0")}w${h}p${h}q${h} `);
  }
  const bigOfficeText = blocks.join("");
  assert.ok(Buffer.byteLength(bigOfficeText) > limit);
  const densePptx = Buffer.from(pptx(bigOfficeText));
  assert.ok(densePptx.length < limit, "compressed pptx stays under 25 MiB inline limit");
  const savedOffice = await attachConversationFile(home, coding, upload("dense.pptx", densePptx));
  assert.deepEqual([savedOffice.text?.truncated, savedOffice.text?.coverage], [true, "partial"]);
  assert.ok((savedOffice.text?.issues.length ?? 0) >= 1, "office truncation issue recorded");
  const officeText = (await readConversationAttachment(home, coding, savedOffice.ref, { as: "text" })).text!;
  assert.ok(Buffer.byteLength(officeText) <= limit && Buffer.byteLength(officeText) > 24 * 1024 * 1024);

  // 3. PDF worker includePages: false omits pages[].text while tracking processed_pages and incremental textBytes accurately
  const raw = await runMaterialWorker<{ text: string; pages: unknown[]; coverage: { processed_pages: number; total_pages: number; truncated?: boolean; issues: unknown[] } }>(
    "material-pdf-worker.js",
    { bytes: new Uint8Array(pdf(["Alpha", "Beta", "Gamma"])), limits: { maxBytes: 1e6, maxCharacters: 1e6, maxTextBytes: 12, maxPages: 10 }, includePages: false },
    {}, "PDF",
  );
  assert.deepEqual(raw.pages, []);
  assert.equal(raw.coverage.total_pages, 3);
  assert.equal(raw.coverage.processed_pages, 3);
  assert.equal(raw.coverage.truncated, true);
  assert.ok(Buffer.byteLength(raw.text) <= 12);
  assert.equal(raw.text, "Alpha\n\nBeta");
}));

test("P2-8c receivingAttachment tracks swept state per Home in homeSlot and re-sweeps after releaseHomeTables", async () => inHome(async home => {
  const dir = blobs(home);
  const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const first = await receivingAttachment(home);
  await rm(first, { force: true });
  const staleA = join(dir, ".incoming-stale-a");
  await writeFile(staleA, "old");
  await utimes(staleA, oldTime, oldTime);
  // Already swept in this Host lifetime: second call does not re-sweep yet.
  const second = await receivingAttachment(home);
  await rm(second, { force: true });
  assert.equal(existsSync(staleA), true);
  // Host closes and drops its Home slots: next receivingAttachment sweeps stale files again.
  releaseHomeTables(home);
  const third = await receivingAttachment(home);
  await rm(third, { force: true });
  assert.equal(existsSync(staleA), false);
}));

test("P2-3b receiveFile drains chunked uploads over max_bytes for a 413 JSON response without leftover files, and honours abort signal", async () => inHome(async home => {
  const max_bytes = 16 * 1024;
  const server = createServer(async (req, res) => {
    let incoming: string | undefined;
    try {
      incoming = await receivingAttachment(home);
      await receiveFile(req, incoming, {
        signal: responseAbortSignal(res),
        max_bytes,
        too_large: () => new ActionError("actions.input_too_large", "Attachment exceeds size limits", { text_key: "common.error.too-large" }),
      });
      writeNativePluginJsonResponse(res, { status: 200, body: { ok: true } });
    } catch (error) {
      const refusal = localizeActionErrorResponse(error);
      writeNativePluginJsonResponse(res, refusal);
    } finally {
      if (incoming) await rm(incoming, { force: true });
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as { port: number };
  try {
    // 1. Chunked upload via http.request (no Content-Length) exceeding max_bytes receives 413 JSON cleanly
    const chunkedAnswer = await new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const sending = httpRequest({ host: "127.0.0.1", port, method: "POST", headers: { "transfer-encoding": "chunked" } }, answer => {
        const chunks: Buffer[] = [];
        answer.on("data", chunk => chunks.push(chunk as Buffer));
        answer.on("end", () => resolve({ status: answer.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> }));
      });
      sending.on("error", reject);
      sending.write(Buffer.alloc(max_bytes + 8192, 0x61));
      sending.end();
    });
    assert.equal(chunkedAnswer.status, 413);
    assert.equal(chunkedAnswer.body.code, "actions.input_too_large");

    // 2. Streaming chunked fetch (ReadableStream, no Content-Length) exceeding max_bytes receives 413 JSON cleanly
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 8; i++) controller.enqueue(new Uint8Array(4096).fill(0x62));
        controller.close();
      },
    });
    const fetchAnswer = await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: stream, duplex: "half" } as RequestInit);
    assert.equal(fetchAnswer.status, 413);
    assert.equal(((await fetchAnswer.json()) as Record<string, unknown>).code, "actions.input_too_large");

    // Verify no .incoming-* files remain
    const remaining = (await readdir(blobs(home))).filter(name => name.startsWith("."));
    assert.deepEqual(remaining, []);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }

  // 3. Direct signal abort cleans up target file and preserves pre-existing EEXIST file
  const abortTarget = join(home, "aborted.bin");
  const controller = new AbortController();
  const hanging = new Readable({ read() {} });
  const pending = receiveFile(hanging, abortTarget, { signal: controller.signal });
  hanging.push(Buffer.from("partial"));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(existsSync(abortTarget), false);

  const existingTarget = join(home, "existing.bin");
  await writeFile(existingTarget, "keep-me");
  await assert.rejects(receiveFile(Readable.from([Buffer.from("new")]), existingTarget), { code: "EEXIST" });
  assert.equal(await readFile(existingTarget, "utf8"), "keep-me");

  // 4. artifact-library-http passes { signal } to receiveFile so client disconnect aborts upload before invoking offeredActions
  let invoked = false;
  let routeFinished!: () => void;
  const done = new Promise<void>(resolve => { routeFinished = resolve; });
  const handleArtifact = createLocalArtifactHttp();
  const artifactServer = createServer(async (req, res) => {
    try {
      await handleArtifact(req, res, "/api/artifacts/import/original", {
        projectId: "project-a",
        routePrefix: "/projects/project-a",
        projectTitle: "Project A",
        homeDirectory: home,
        controlToken: "tok",
        pageCsp: "",
        actions: {} as ArtifactHttpContext["actions"],
        offeredActions: () => { invoked = true; throw new Error("must not invoke after abort"); },
        openOriginal: async () => { throw new Error("unused"); },
        typeFor: () => undefined,
        readArtifactDisplay: async () => () => undefined,
      });
    } finally { routeFinished(); }
  });
  await new Promise<void>(resolve => artifactServer.listen(0, "127.0.0.1", () => resolve()));
  const { port: artifactPort } = artifactServer.address() as { port: number };
  try {
    await new Promise<void>(resolve => {
      const sending = httpRequest({
        host: "127.0.0.1", port: artifactPort, method: "POST", path: "/api/artifacts/import/original",
        headers: { "x-molis-work-filename": "report.bin", "transfer-encoding": "chunked" },
      });
      sending.on("error", () => {});
      sending.write(Buffer.from("incomplete-body"), () => {
        sending.destroy();
        resolve();
      });
    });
    await done;
    assert.equal(invoked, false, "aborted upload must not reach offeredActions");
  } finally {
    await new Promise<void>(resolve => artifactServer.close(() => resolve()));
  }
}));
