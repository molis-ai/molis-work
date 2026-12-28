import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { attachConversationFile, holdsConversationAttachment, keepConversationFile, keepServiceMaterial, readConversationAttachment } from "@molis-ai/molis-work-service-materials";

const owner = { plugin_id: "reader", install_id: "local", project_id: "alpha" };
const file = (text: string) => ({ file_name: "log.txt", data_base64: Buffer.from(text).toString("base64") });

async function local(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), "material-owner-"));
  t.after(() => rm(path, {recursive:true, force:true}));
  return path;
}

test("an empty attachment reports an empty file and a plain document has no page count", async t => {
  const home = await local(t);
  const stored = await attachConversationFile(home, owner, file("a\nb"));
  assert.equal(stored.text?.pages, null);
  await assert.rejects(attachConversationFile(home, owner, file("")), { code: "material.attachment.invalid_data", text_key: "common.error.empty-upload-data" });
});

test("a selection range cannot silently read an entire attachment", async t => {
  const home = await local(t);
  const { ref } = await attachConversationFile(home, owner, file("a\nb"));
  const range = { ...ref, range: {line: 2, length: 1} };
  await assert.rejects(readConversationAttachment(home, owner, range, {as:"text"}), {code:"material.attachment.not_found"});
  assert.equal(holdsConversationAttachment(home, owner, range), false);
});

test("the scope of a queued attachment does not change with the caller's object", async t => {
  const home = await local(t), first = {...owner};
  const recording = attachConversationFile(home, first, file("for alpha"));
  first.project_id = "beta";
  const { ref } = await recording;
  assert.equal(holdsConversationAttachment(home, first, ref), false);
  assert.equal((await readConversationAttachment(home, owner, ref, {as:"text"})).text, "for alpha");
});

test("releasing a pending offer keeps identical bytes permanently accepted from a service", async t => {
  const home = await local(t);
  const offered = await keepConversationFile(home, owner, file("report"));
  const ref = await keepServiceMaterial(home, owner, "data.txt", Buffer.from("report"), {});
  await offered.letGo();
  assert.equal((await readConversationAttachment(home, owner, ref, {as:"original"})).original?.toString(), "report");
});

test("a queued service save owns the submitted bytes, including when the source reuses its buffer", async t => {
  const home = await local(t), bytes = Buffer.from("first");
  const saving = keepServiceMaterial(home, owner, "data.bin", bytes, {});
  bytes.write("other");
  assert.equal((await readConversationAttachment(home, owner, await saving, {as:"original"})).original?.toString(), "first");
});

test("a service copy is readable as text after the person attaches the same document", async t => {
  const home = await local(t);
  const ref = await keepServiceMaterial(home, owner, "data.bin", Buffer.from("steps"), {});
  const offered = await keepConversationFile(home, owner, file("steps"));
  assert.equal(offered.created, false);
  assert.deepEqual(offered.attachment.ref, ref);
  assert.equal((await readConversationAttachment(home, owner, ref, {as:"text"})).text, "steps");
  await offered.letGo();
  assert.ok(holdsConversationAttachment(home, owner, ref));
});
