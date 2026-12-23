import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { largePdf, pdf } from "./fixtures/material-pdf.js";
import { pptx, withPicture, wordDocument } from "./fixtures/office-files.js";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { attachConversationFile, conversationAttachmentFile, forgetInstallationAttachments, keepReceivedFile, receivingAttachment, holdsConversationAttachment, readConversationAttachment } from "@molis-ai/molis-work-service-materials";
import { homeProjectOwners } from "@molis-ai/molis-work-app-local-host";
import { attachedImages } from "@molis-ai/molis-work-service-agent-host/testing";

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
