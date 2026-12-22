import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { createPagesActionHandlers, pagesActions, PagesStore, PAGES_ACTION_PERMISSIONS, PAGES_DATABASE, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import type { PagesBody } from "@molis-ai/molis-work-plugin-pages/contract";

const { unzipSync, strFromU8 } = createRequire(new URL("../plugins/native/pages/package.json", import.meta.url))("fflate") as {
  unzipSync(bytes: Uint8Array): Record<string, Uint8Array>; strFromU8(bytes: Uint8Array): string;
};
const UUID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
/** One red pixel. */
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const text = (value: string, ...marks: object[]) => ({ type: "text", text: value, ...(marks.length ? { marks } : {}) });
const p = (...content: object[]) => ({ type: "paragraph", ...(content.length ? { content } : {}) });
const item = (...content: object[]) => ({ type: "list_item", content });

function exporter(t: TestContext, title: string, content: readonly object[]) {
  const db = openTestSqlite(":memory:");
  t.after(() => { db.close(); });
  db.exec(PAGES_DATABASE.schema);
  const store = new PagesStore({
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  }, "project");
  const { id } = store.create({ title: "The draft, which is never exported" });
  const service = new ActionService(), action = pagesActions.docx;
  service.registerProvider({ provider: { provider_id: PAGES_PLUGIN_ID, title: "Pages", kind: "plugin", project_id: "project" }, definitions: [action],
    handlers: createPagesActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }), prepareImport: () => assert.fail("nothing is imported"),
      readFixedVersion: async (_id, uuid) => uuid === UUID ? { title, body: { type: "doc", content } as PagesBody, ordinal: 3, fixed_at: "2026-12-21T08:00:00.000Z" } : null })
      .filter(handler => handler.capability_id === action.capability_id) });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PAGES_ACTION_PERMISSIONS };
  const harness = createIsolatedPluginHarness({ plugins: [{ id: PAGES_PLUGIN_ID, actions: service.discover(caller), invoke: (ref, input, who) => service.invoke(who, ref, input) }] });
  return async (version_uuid = UUID) => {
    const file = await harness.actions.invoke(caller, { capability_id: action.capability_id }, { id, version_uuid }) as { filename: string; content_base64: string; pictures_left_out: number };
    const parts = unzipSync(Buffer.from(file.content_base64, "base64"));
    return { file, parts, part: (name: string) => strFromU8(parts[name]!), all: Object.entries(parts).filter(([name]) => !name.startsWith("word/media/")).map(([, bytes]) => strFromU8(bytes)).join("\n") };
  };
}
const words = (xml: string) => [...xml.matchAll(/<w:t [^>]*>([^<]*)<\/w:t>/gu)].map(match => match[1]).join("|");

test("a Word file holds the chosen version's text, structure and pictures", async t => {
  const run = exporter(t, "A & <B>", [
    { type: "heading", attrs: { level: 2 }, content: [text("Doors")] },
    p(text("East gate "), text("18:30", { type: "strong" }), text(" site", { type: "link", attrs: { href: "https://example.com/?a=1&b=2" } })),
    { type: "ordered_list", attrs: { order: 3 }, content: [item(p(text("three"))), item(p(text("four")), { type: "bullet_list", content: [item(p(text("inside")))] })] },
    { type: "ordered_list", attrs: { order: 1 }, content: [item(p(text("one again")))] },
    { type: "table", content: [{ type: "table_row", content: [{ type: "table_header", content: [p(text("Show"))] }, { type: "table_header", content: [p(text("People"))] }] },
      { type: "table_row", content: [{ type: "table_cell", content: [p(text("Night"))] }, { type: "table_cell", content: [p(text("96"))] }] }] },
    { type: "toggle", attrs: { open: false }, content: [p(text("Folded")), p(text("still in the file"))] },
    { type: "image", attrs: { src: PNG, alt: "Plan", caption: "Figure 1" } },
    { type: "image", attrs: { src: "https://example.com/a.png", alt: "On the web" } },
  ]);
  const { file, parts, part } = await run();
  assert.equal(file.filename, "A & _B_ · Version 3.docx");
  assert.equal(file.pictures_left_out, 1, "a web picture is not fetched");
  const document = part("word/document.xml");
  assert.equal(words(document), "A &amp; &lt;B&gt;|Doors|East gate |18:30| site|three|four|inside|one again|Show|People|Night|96|Folded|still in the file|Figure 1|On the web");
  assert.match(document, /<w:pStyle w:val="Heading2"\/>/u);
  assert.match(document, /<w:tblHeader\/>/u);
  assert.deepEqual(Object.keys(parts).filter(name => name.startsWith("word/media/")), ["word/media/image1.png"]);
  assert.match(part("word/_rels/document.xml.rels"), /Target="https:\/\/example\.com\/\?a=1&amp;b=2" TargetMode="External"/u);
  // The two numbered lists count for themselves: one from three, one from the start.
  const lists = [...document.matchAll(/<w:numId w:val="(\d+)"\/>/gu)].map(match => match[1]!), numbering = part("word/numbering.xml");
  const startOf = (id: string) => /<w:start w:val="(\d+)"\/>/u.exec(numbering.split(`<w:abstractNum w:abstractNumId="${Number(id) - 1}">`)[1]!)![1];
  assert.equal(lists[0], lists[1]);
  assert.deepEqual([startOf(lists[0]!), startOf(lists[3]!)], ["3", "1"]);
});

test("nothing internal leaves with the file: comments, notes, identities, in-app addresses or who wrote it", async t => {
  const { all, part } = await exporter(t, "Guide", [
    { type: "paragraph", attrs: { note: "PRIVATE-note", id: "PRIVATE-block", copy_of: "PRIVATE-copy" }, content: [
      text("kept", { type: "comment", attrs: { id: "PRIVATE-mark", text: "PRIVATE-comment" } }),
      text(" link", { type: "link", attrs: { href: "/projects/PRIVATE-project/?openPlugin=x" } }), { type: "page_mention", attrs: { page_id: "PRIVATE-page", title: "Venue" } }] },
    { type: "page_ref", attrs: { page_id: "PRIVATE-page", title: "Roster" } },
  ])();
  assert.equal(words(part("word/document.xml")), "Guide|kept link|Venue|Roster");
  assert.doesNotMatch(all, /PRIVATE|Molis|creator|lastModifiedBy/u);
});

test("a version that is gone, or holds what Pages cannot read, is refused instead of written in part", async t => {
  await assert.rejects(exporter(t, "Guide", [p(text("x"))])("aaaaaaaa-aaaa-4aaa-8aaa-000000000002"), { code: "pages.not_found" });
  await assert.rejects(exporter(t, "Guide", [p(text("x")), { type: "from_a_later_pages" }])(), { code: "pages.unsupported" });
});
