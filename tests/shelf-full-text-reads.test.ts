import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createShelfSearchHandlers } from "../modules/shelf/dist/surface/search.js";
import type { ShelfSnapshot } from "../modules/shelf/dist/contract.js";

// The catalog keeps a short display preview; an AI read of a text-shaped item gets the stored copy whole, in pages.
const whole = `${"第一部分。".repeat(5_000)}——结尾在这里`;
const preview = whole.slice(0, 200);
const item = (item_id: string, kind: "markdown" | "website") => ({
  item_id, group: "material", kind, name: `${item_id}.md`, mime: kind === "website" ? "text/x-shelf-website" : "text/markdown", size_bytes: Buffer.byteLength(whole),
  origin_hash: item_id, copy_hash: item_id, origin_realpath: null, hidden: false, created_at: "2026-12-11T00:00:00.000Z", source_item_id: null,
  source_item_ids: [], job_id: null, preview_text: preview, status: "done", failure_reason: null, children: [], relative_path: `${item_id}.md`,
}) as unknown as ShelfSnapshot["materials"][number];

const snapshot = { materials: [item("note", "markdown"), item("page", "website")], results: [], clipboard: [] } as unknown as ShelfSnapshot;
const handlers = createShelfSearchHandlers(() => snapshot, itemId => ({ item: snapshot.materials.find(one => one.item_id === itemId)!, bytes: Buffer.from(whole, "utf8") }));
const handler = (id: string) => handlers.find(one => one.capability_id === id)!;
const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "agent", principal: { kind: "agent" }, project_id: null, call_id: "shelf-full-text" } as never;

test("an AI read of a long Shelf note pages through the whole stored copy, not the display preview", async () => {
  let content = "", cursor: string | null = null, pages = 0;
  do {
    const page = await handler("shelf.subject.read").handle(caller, { subject_id: "note", page_size: 8_000, ...(cursor ? { cursor } : {}) }) as { content: string; next_cursor: string | null };
    content += page.content;
    cursor = page.next_cursor;
    pages++;
  } while (cursor);
  assert.ok(pages > 1, "more than one page");
  assert.equal(content, whole);
});

test("a captured web page's file content is the whole stored copy", async () => {
  const read = await handler("shelf.files.content").handle(caller, { subject: { kind: "shelf_item", id: "page" } }) as { data?: string };
  assert.equal(read.data, whole);
});

test("a spreadsheet read goes through the Office reader, with empty preview and visible coverage limits", async () => {
  const { xlsx } = await import("./fixtures/office-files.js");
  const { extractMaterial } = await import("../apps/local-host/dist/material-extraction.js");
  const file = { ...item("sheet", "markdown"), kind: "file" as const, name: "list.xlsx", mime: "application/octet-stream", preview_text: null };
  const bytes = Buffer.from(xlsx([["value"], ["TEST42"]]));
  const actions = createShelfSearchHandlers(() => ({ ...snapshot, materials: [file] }), () => ({ item: file, bytes }), extractMaterial);
  const read = actions.find(one => one.capability_id === "shelf.subject.read")!;
  const result = await read.handle(caller, { subject_id: "sheet" }) as { content: string };
  assert.ok(result.content.includes("TEST42"));
  const short = await extractMaterial({ file_name: file.name, bytes }, { limits: { maxCharacters: 3 } });
  assert.equal(short.coverage.truncated, true);
});
