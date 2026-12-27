// W5-06 remainder, slice 4 (PG-088): Pages converts Markdown to a document body through a public action, so the first-run flow needs
// none of Pages' internals; the action reads and writes nothing, is offered to the person only, and never returns more than one
// document holds.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, type ActionAudience, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, initializeProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { openTestHome } from "./fixtures/test-home.js";

async function fixture(run: (f: { as(audience: ActionAudience): ReturnType<typeof bindActionClient>; home: string }) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "pages-body-from-markdown-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "project.sqlite"), projectId: "a" });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PAGES_ACTION_PERMISSIONS };
  try {
    await initializeProjectDatabase(join(home, "project.sqlite"), ref.project_id);
    await run({ home, as: audience => bindActionClient(host.actionClient(ref), () => ({ ...caller, audience })) });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
}

test("RAC-615 the action returns the document a Markdown text describes; text without structure becomes one paragraph", async () => {
  await fixture(async ({ as }) => {
    type Block = { type: string; text?: string; content?: Block[] };
    const seen = (block: Block): unknown => block.type === "text" ? block.text : [block.type, ...(block.content ?? []).map(seen)];
    const p = (text: string) => ["paragraph", text];
    const markdown = "# Title\n\n- one\n- two\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nplain closing line\n";
    const { body } = await as("user").invoke(pagesActions.bodyFromMarkdown, { markdown });
    assert.deepEqual((body.content as Block[]).map(seen), [
      ["heading", "Title"],
      ["bullet_list", ["list_item", p("one")], ["list_item", p("two")]],
      ["table", ["table_row", ["table_header", p("a")], ["table_header", p("b")]], ["table_row", ["table_cell", p("1")], ["table_cell", p("2")]]],
      p("plain closing line"),
    ]);
    // A body with the document shape the importer takes, so the first-run flow can hand it straight to `importDocuments`.
    const plain = "no structure here, just a sentence";
    const converted = (await as("user").invoke(pagesActions.bodyFromMarkdown, { markdown: plain })).body;
    assert.deepEqual(converted, { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: plain }] }] });
  });
});

test("RAC-615 the action reads and writes no document", async () => {
  await fixture(async ({ as, home }) => {
    const before = openPagesStore(home, "a");
    try { assert.equal(before.list().length, 0); } finally { before.close(); }
    await as("user").invoke(pagesActions.bodyFromMarkdown, { markdown: "# Only converted" });
    const after = openPagesStore(home, "a");
    try { assert.equal(after.list().length, 0, "no document was made"); } finally { after.close(); }
    assert.equal(pagesActions.bodyFromMarkdown.operation, "query");
    assert.deepEqual(pagesActions.bodyFromMarkdown.action.permissions, ["pages:read"]);
  });
});

test("RAC-616 RAC-617 only the person is offered it: workflows, agents and MCP do not see it and cannot call it", async () => {
  await fixture(async ({ as }) => {
    assert.deepEqual(pagesActions.bodyFromMarkdown.action.audiences, ["user"]);
    const capability = pagesActions.bodyFromMarkdown.capability_id;
    for (const audience of ["workflow", "agent", "mcp"] as const) {
      const rows = await as(audience).discover();
      assert.ok(!rows.some(row => row.capability_id === capability), `${audience}: not in its catalog`);
      await assert.rejects(as(audience).invoke(pagesActions.bodyFromMarkdown, { markdown: "# x" }), { code: "actions.forbidden" }, `${audience}: cannot call it`);
    }
    assert.ok((await as("user").discover()).some(row => row.capability_id === capability), "the person sees it");
  });
});

test("RAC-616 a conversion has no document subject in the user's live catalog", async () => {
  await fixture(async ({ as }) => {
    assert.deepEqual(pagesActions.bodyFromMarkdown.action.subject_kinds, []);
    const rows = await as("user").discover();
    const conversion = rows.find(row => row.capability_id === pagesActions.bodyFromMarkdown.capability_id);
    assert.ok(conversion, "the person can still discover the conversion");
    assert.deepEqual(conversion.action.subject_kinds, []);
    const documentActions = rows.filter(row => row.action.subject_kinds.includes("pages_document"));
    assert.ok(documentActions.some(row => row.capability_id === pagesActions.get.capability_id), "document actions keep their subject");
    assert.ok(!documentActions.some(row => row.capability_id === conversion.capability_id), "converting text is not an action on a document");
  });
});

test("RAC-617 a text that converts to more than one document holds gets pages.body_too_large, not a cut or a huge body", async () => {
  await fixture(async ({ as }) => {
    // Twenty-five thousand one-letter headings: a short text whose body is far over a document's 1,500,000 characters.
    const markdown = "# a\n\n".repeat(25_000);
    assert.ok(markdown.length < 1_000_000, "within what the action reads");
    await assert.rejects(as("user").invoke(pagesActions.bodyFromMarkdown, { markdown }), { code: "pages.body_too_large", text_key: "pages.error.body-too-large", text_args: { limit: 1_500_000 } });
    // Under the limit it converts, and the result never passes it.
    const { body } = await as("user").invoke(pagesActions.bodyFromMarkdown, { markdown: "# a\n\n".repeat(5_000) });
    assert.ok(JSON.stringify(body).length <= 1_500_000);
    // Over what the action reads at all, the input is refused before anything is converted.
    await assert.rejects(as("user").invoke(pagesActions.bodyFromMarkdown, { markdown: "a".repeat(1_000_001) }), { code: "pages.body_too_large", text_key: "pages.error.markdown-too-large", text_args: { limit: 1_000_000 } });
    await assert.rejects(as("user").invoke(pagesActions.bodyFromMarkdown, { markdown: "" }), { code: "actions.input_invalid" });
  });
});

test("an unsaved Pages draft larger than the old Assistant request buffer reaches the work whole", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Unsaved Pages material", [PAGES_PLUGIN_ID]);
  const endpoint = await loopbackModel(t, () => cogniaModelResponse("已收到文稿。"));
  await seedConfiguredModels(home.home, [{ provider_id: "fixture", model_id: "fixture" }], endpoint, home.withCatalog);
  const api = `/projects/${project.project_id}/api/assistant`;
  const text = '文稿 " 🟢\\\n'.repeat(45_000) + "最后一行";
  const { work } = await home.web.post<{ work: { work_id: string } }>(api + "/send", {
    text: "查看未保存文稿", scope: project.project_id, request_id: "read-pages-draft-001",
    materials: [{ material_id: "draft", kind: "text", title: "未保存文稿", explicit: false, draft: true, text }],
  });
  const { material } = await home.web.get<{ material: { text: string; draft: boolean } }>(`${api}/works/${work.work_id}/materials/draft`);
  assert.equal(material.draft, true);
  assert.ok(material.text === text);
});
