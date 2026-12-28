import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { websiteFilename } from "@molis-ai/molis-work-module-shelf";
import { openTestShelfStore } from "./shelf-direct-actions.js";

/** A half of a two-unit character whose other half is missing: what a cut in the middle of one leaves at the end. */
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

const withShelf = async (run: (home: string) => Promise<void>) => {
  const home = mkdtempSync(join(tmpdir(), "shelf-item-names-"));
  try { await run(home); } finally { rmSync(home, { recursive: true, force: true }); }
};

test("决定 91: a file's name is stored whole, however long, and its copy on disk still fits the filesystem", () => withShelf(async (home) => {
  const store = openTestShelfStore(home);
  const long = `${"报价单".repeat(120)}🙂.pdf`;
  const item = await store.admit({ filename: long, bytes: Buffer.from("%PDF-1.4") });
  assert.equal(item.name, long, "the name the person sees is the file's own name, nothing cut");
  assert.equal(item.kind, "pdf");
  const onDisk = basename(item.relative_path);
  assert.ok(Buffer.byteLength(onDisk, "utf8") <= 255, "the copy's disk name fits one filesystem segment");
  assert.ok(onDisk.endsWith(".pdf") && !LONE_HALF.test(onDisk), "and keeps its extension, cut between whole characters");
  assert.ok(store.readFile(item.item_id).bytes.equals(Buffer.from("%PDF-1.4")), "the copy is readable");
  const again = (await openTestShelfStore(home).snapshot()).materials.find((entry) => entry.item_id === item.item_id);
  assert.equal(again?.name, long, "the whole name survives reopening the Home");
}));

test("决定 91: a typed title becomes the item's name as typed, slashes included; only the disk copy is renamed", () => withShelf(async (home) => {
  const store = openTestShelfStore(home);
  const title = `Q3/Q4 复盘：${"一句很长的标题".repeat(40)}`;
  const item = await store.admitText("正文", title, false);
  assert.equal(item.name, `${title}.md`, "the title the person typed is the name, whole");
  assert.equal(item.relative_path.split("/").length, 3, "the copy sits directly in its item folder: a typed slash makes no folder");
  assert.ok(Buffer.byteLength(basename(item.relative_path), "utf8") <= 255);
  assert.equal(store.readFile(item.item_id).bytes.toString("utf8"), "正文");
}));

test("决定 91: a folder keeps its whole name, its children stay readable, and a name is still never a path (C-03)", () => withShelf(async (home) => {
  const store = openTestShelfStore(home);
  const name = `${"资料".repeat(150)}.v2`;
  const folder = await store.admitFolder({ name, entries: [{ relative: "chapter.txt", bytes: Buffer.from("章") }] });
  assert.equal(folder.name, name);
  assert.ok(store.readChild(folder.item_id, "chapter.txt").bytes.equals(Buffer.from("章")));
  const traversal = await store.admit({ filename: "../../etc/notes.md", bytes: Buffer.from("正文") });
  assert.equal(traversal.name, "notes.md", "a file's name is its last segment: no folder rides along");
  assert.match(traversal.relative_path, /^files\/[^/]+\/notes\.md$/u);
}));

test("previews and captured page names stop at whole characters while the full text stays readable", () => withShelf(async home => {
  const store = openTestShelfStore(home), text = "x".repeat(19_999) + "🎄next";
  const item = await store.admitText(text);
  assert.doesNotMatch(item.preview_text!, LONE_HALF);
  assert.equal(store.readFile(item.item_id).bytes.toString("utf8"), text);
  assert.doesNotMatch(websiteFilename("x".repeat(59) + "🎄next", "https://example.test"), LONE_HALF);
}));

test("one invalid child rejects a folder before writing any copy", () => withShelf(async home => {
  const store = openTestShelfStore(home);
  const bytes = Buffer.from("one");
  for (const relative of ["./", "notes/C:private", "new/  ..  /secret"]) {
    await assert.rejects(store.admitFolder({ name: "drafts", entries: [{ relative: "ok.md", bytes }, { relative, bytes }] }),
      { code: "shelf.invalid", text_key: "shelf.error.folder-conflict" }, relative);
    assert.deepEqual(store.snapshot().materials, []);
  }
}));

test("a credential path keeps its sensitivity after Shelf derives a display name", () => withShelf(async home => {
  const store = openTestShelfStore(home), bytes = Buffer.from("fixture");
  for (const item of [
    await store.admit({ filename: "project/.ssh/config", bytes }),
    await store.admitFile({ filename: "project/.ssh/config", bytes }),
    await store.admitFile({ filename: "project/.ssh/config", reference_only: true, size_bytes: 123 }),
    await store.admitFolder({ name: "notes", entries: [{ relative: "drafts\\.ssh\\config", bytes }] }),
    await store.admitFolder({ name: "project/.ssh/nested", entries: [{ relative: "note", bytes }] }),
  ]) {
    assert.equal(item.sensitive, true, item.name);
    assert.equal(item.preview_text, null);
  }
}));

test("admitting a sensitive link never fetches the page", () => withShelf(async home => {
  let reads = 0;
  const store = openTestShelfStore(home, { readWebsite: async () => { reads++; return undefined; } });
  const item = await store.admitText("https://example.test", "note", true, undefined, { sensitive: true });
  assert.equal(reads, 0);
  assert.equal(item.kind, "url");
  assert.equal(item.sensitive, true);
  assert.equal(item.preview_text, null);
}));

test("draft recovery can reuse a visible copy, and recovers again when the first copy is hidden", () => withShelf(async home => {
  const store = openTestShelfStore(home);
  const input = { text: "unsent", source: { teamId: "t", spaceId: "s", userId: "u", owner: "p", projectId: null, key: "text", revision: 1 } };
  const saved = await store.recoverDraft(input);
  assert.equal((await store.recoverDraft(input)).item_id, saved.item_id);
  await store.hide(saved.item_id);
  const fresh = await store.recoverDraft(input);
  assert.notEqual(fresh.item_id, saved.item_id);
  assert.deepEqual(store.snapshot().materials.map(item => item.item_id), [fresh.item_id]);
  assert.ok(store.readFile(fresh.item_id).bytes.equals(store.readFile(saved.item_id).bytes));
}));
