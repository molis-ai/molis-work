// Another device on a newer version adds fields to a Shelf copy (user decision 2026-12-05): this version takes the copy, keeps what it does
// not know, and sends it back unchanged with its own edits.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { syncDocumentFiles } from "@molis-ai/molis-work-app-local-host/testing";
import { createShelfSyncContent, hashBytes, openShelfService, SHELF_DOCUMENT_PATH } from "@molis-ai/molis-work-module-shelf";
import { SHELF_OWNER_FILES } from "@molis-ai/molis-work-module-shelf/surface";
import { createAtomicFileDocument } from "@molis-ai/molis-work-storage";
import { openTestShelfFiles, testShelfRoot } from "./shelf-direct-actions.js";
import { shelfTestAi } from "./shelf-test-ai.js";

const spaceId = "personal:alice", authorize = () => {};
function shelf(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "shelf-newer-fields-")), root = testShelfRoot(home);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(root, { recursive: true });
  const storage = { ...createAtomicFileDocument(join(root, SHELF_DOCUMENT_PATH), authorize), files: syncDocumentFiles(root, SHELF_OWNER_FILES, authorize, authorize) };
  return () => openShelfService(root, openTestShelfFiles(home), {}, shelfTestAi(), { spaceId, authorize, storage });
}
type Row = Record<string, unknown>;
type Wire = Row & { items: { record: Row & { children: Row[]; artifact_source?: Row & { reference: Row } }; files: Row[] }[]; jobs: Row[] };
const wireOf = (value: unknown) => structuredClone(value) as Wire;

test("sync preserves the full title while keeping the disk copy in its own item folder", async t => {
  const title = "新项目 / " + "计划📄".repeat(400);
  const [source, target] = [shelf(t)(), shelf(t)()];
  const item = await source.admitText("a note", title);
  const change = source.replica().next()!;
  const content = createShelfSyncContent({ spaceId, authorize });
  const sent = content.encode(change.key, change.value);
  const arrived = await content.decode(change.key, sent.value, async ({ digest }) => sent.blobs.find(blob => blob.digest === digest)!.bytes);
  target.replica().receive({ ...change, value: arrived, revision: 1 });
  assert.deepEqual(target.replica().conflicts(), []);
  const copy = target.readFile(item.item_id);
  assert.equal(copy.item.name, title + ".md");
  assert.equal(copy.bytes.toString(), "a note");
  assert.equal(copy.item.relative_path.startsWith(`files/${item.item_id}/versions/`), true);
  assert.ok(Buffer.byteLength(copy.item.relative_path.split("/").at(-1)!) <= 255);
});

test("a Shelf copy with fields from a newer version is taken in, edited here, and sent back with every one of them", async t => {
  const [openA, openB] = [shelf(t), shelf(t)], bytes = Buffer.from("body");
  await openA().admit({ filename: "one.md", bytes, artifact_source: { project_id: "project", project_path: "/projects/project",
    reference: { version_uuid: "92a08b6f-0e45-43b2-b493-d5701c6d891c" }, producer_plugin_id: "producer", content_hash: hashBytes(bytes) } } as never);
  await openA().admitFolder({ name: "folder", entries: [{ relative: "nested/a.bin", bytes: Buffer.from([1, 2]) }, { relative: "b.txt", bytes: Buffer.from("b") }] });
  for (let revision = 1, change = openA().replica().next(); change; change = openA().replica().next(), revision += 1) {
    openA().replica().acknowledge(change.key, change.operationId, revision);
    const newer = wireOf(change.value), item = newer.items[0]!;
    newer.future = { envelope: 1 };
    (item as Row).future = "entry";
    item.record.labels = ["one", { deep: true }];
    item.files[0]!.executable = true;
    if (item.record.children.length) item.record.children[1]!.executable = true;
    if (item.record.artifact_source) { item.record.artifact_source.role = "front-page"; item.record.artifact_source.reference.range = [1, 2]; }
    // The codec every Shelf copy passes on its way out and in carries them too.
    const codec = createShelfSyncContent({ spaceId, authorize }), stored = new Map<string, Uint8Array>();
    const sent = codec.encode(change.key, newer);
    for (const blob of sent.blobs) stored.set(blob.digest, blob.bytes);
    const arrived = await codec.decode(change.key, JSON.parse(JSON.stringify(sent.value)), async reference => stored.get(reference.digest)!);
    assert.deepEqual(arrived, newer);
    openB().replica().receive({ ...change, value: arrived, revision });
    assert.deepEqual(openB().replica().conflicts(), []);

    const { kind, item_id } = openB().findItem(String(item.record.item_id))!;
    assert.deepEqual(kind === "folder" ? openB().readChild(item_id, "nested/a.bin").bytes : openB().readFile(item_id).bytes, kind === "folder" ? Buffer.from([1, 2]) : bytes);
    assert.doesNotMatch(JSON.stringify(openB().snapshot()), /labels|executable|"future"|front-page|"range"/, "no reader on this version is handed a field it does not know");
    assert.equal(openB().replica().next(), null, "taking the copy in is not a change of this device");
    await openB().hide(item_id);
    const back = openB().replica().next()!;
    item.record.hidden = true;
    assert.deepEqual(back.value, newer);
    openB().replica().acknowledge(back.key, back.operationId, revision + 100);

    // Deleting the copy takes them along.
    await openB().deleteCopy(item_id);
    assert.equal(openB().replica().next()!.value, null);
    openB().replica().acknowledge(back.key, openB().replica().next()!.operationId, revision + 200);
    assert.doesNotMatch(readFileSync(join(openB().root, SHELF_DOCUMENT_PATH), "utf8"), /front-page|"labels"/);
  }
});

test("a finished Shelf job keeps a newer version's fields, and what this version knows must stay on its device is still refused", async t => {
  const [openA, openB] = [shelf(t), shelf(t)];
  const item = await openA().admit({ filename: "one.md", bytes: Buffer.from("body") }), { job } = await openA().runJob({ recipe: "summarize", item_id: item.item_id });
  const key = JSON.stringify(["job", job.job_id]);
  let change = openA().replica().next()!;
  for (let revision = 1; change.key !== key; revision += 1) { openA().replica().acknowledge(change.key, change.operationId, revision); change = openA().replica().next()!; }
  const newer = wireOf(change.value);
  newer.jobs[0]!.cost = { currency: "CNY" };
  openB().replica().receive({ ...change, value: newer, revision: 1 });
  assert.deepEqual(openB().replica().conflicts(), []);
  const refused: ((wire: Wire) => void)[] = [
    wire => { wire.jobs[0]!.runtime = "local"; }, wire => { wire.jobs[0]!.execution = {}; }, wire => { wire.settings = {}; }, wire => { wire.clipboard = []; },
    wire => { delete wire.jobs[0]!.recipe; },
    wire => { wire.jobs[0]!.recipe = ["summarize"]; },
    wire => { wire.jobs[0]!.status = ["succeeded"]; },
  ];
  for (const [index, damage] of refused.entries()) {
    const wire = wireOf(newer); damage(wire);
    openB().replica().receive({ ...change, operationId: "refused-" + index, value: wire, revision: index + 2 });
    const held = openB().replica().inspectConflict!(key)!;
    assert.equal(held.revision, index + 2);
    assert.deepEqual(held.local, newer, "the job already here is unchanged, with the fields it came with");
    assert.throws(() => openB().replica().resolve(key, "remote", held.revision, held.state), { code: "shelf.invalid_file" });
  }

  const copy = openA().replica(), known = wireOf((copy.acknowledge(change.key, change.operationId, 50), await openA().hide(item.item_id), copy.next()!.value));
  for (const [index, field] of ["relative_path", "origin_realpath", "retained_paths", "sensitive", "reference_only", "failure_reason"].entries()) {
    const wire = wireOf(known); wire.items[0]!.record[field] = "local";
    openB().replica().receive({ operationId: "path-" + index, key: JSON.stringify(["item", item.item_id]), base: 0, revision: 60 + index, value: wire });
    assert.throws(() => openB().readFile(item.item_id), { code: "shelf.item_not_found" }, field);
  }
});

test("what a result says of its materials reaches the other device as a key, and a line that is no such thing is refused", async t => {
  const [openA, openB] = [shelf(t), shelf(t)];
  const item = await openA().admit({ filename: "one.md", bytes: Buffer.from("body") }), { result } = await openA().runJob({ recipe: "summarize", item_id: item.item_id });
  const key = JSON.stringify(["item", result!.item_id]);
  let change = openA().replica().next()!;
  for (let revision = 1; change.key !== key; revision += 1) { openA().replica().acknowledge(change.key, change.operationId, revision); change = openA().replica().next()!; }
  const sent = wireOf(change.value), line = { item_id: item.item_id, source: "one.md", used: false, reason: { text_key: "shelf.use.no-text" } };
  Object.assign(sent.items[0]!.record, { material_use: [line, { ...line, reason: { text_key: "shelf.use.from-a-newer-version" } }], output_truncated: true });
  openB().replica().receive({ ...change, value: sent, revision: 1 });
  assert.deepEqual(openB().replica().conflicts(), []);
  const kept = openB().findItem(result!.item_id)!;
  assert.deepEqual(kept.material_use!.map(({ source, used }) => [source, used]), [["one.md", false], ["one.md", false]]);
  assert.equal(kept.output_truncated, true);
  await openB().hide(result!.item_id);
  assert.deepEqual((wireOf(openB().replica().next()!.value).items[0]!.record).material_use, sent.items[0]!.record.material_use);
  for (const [index, bad] of [{ ...line, reason: { text_key: "common.error.forbidden" } }, { ...line, used: "no" }, { ...line, item_id: "../x" }, "one.md: not used"].entries()) {
    const wire = wireOf(sent), other = shelf(t)();
    wire.items[0]!.record.material_use = [bad];
    other.replica().receive({ operationId: "bad-" + index, key, base: 0, revision: 1, value: wire });
    assert.throws(() => other.readFile(result!.item_id), { code: "shelf.item_not_found" }, String(index));
  }
});
