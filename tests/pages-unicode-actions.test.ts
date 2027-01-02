import { installTextForTest, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { createPagesActionHandlers, createPagesContentHandlers, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, pagesActions as actions, pagesContentActions as content, pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const selection = (over: Record<string, unknown>, request_id = "req-1") => ({ request_id, fragment: {
  object: { kind: "pages_document", id: "doc-1", version: 3, title: "留存计划" }, granularity: "range",
  targets: [{ kind: "text_range", role: "paragraph", text: "接口先不改，只加一层适配。" }], ...over } }) as never;

const pagesText = () => pageTextForPacks("zh", chinesePagePacks("pages"));

async function fixture(run: (f: { bound: ReturnType<typeof bindActionClient> }) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "pages-unicode-"));
  const store = openPagesStore(home, "a");
  const restore = installTextForTest({ locale: "zh", packs: chinesePagePacks("pages") });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PAGES_ACTION_PERMISSIONS };
  const stores = ownPartitionStores<typeof store>(fn => fn(store));
  const handlers = new Map([...createPagesActionHandlers({
    ...stores,
    prepareImport: async () => { throw new Error("Import is not used by this fixture"); },
    modelAvailability: () => ({ available: false, code: "actions.model_required", reason: "No text model", text_key: "common.error.model-required" }),
  }), ...createPagesContentHandlers(stores)].map(handler => [handler.capability_id, handler]));
  const provider = { provider_id: PAGES_PLUGIN_ID, title: pagesManifest.name, kind: "plugin" as const, plugin_id: PAGES_PLUGIN_ID, project_id: "a" };
  const harness = createIsolatedPluginHarness({
    defaultCaller: caller,
    plugins: [{
      id: PAGES_PLUGIN_ID,
      actions: pagesManifest.actions!.map(definition => ({ ...definition, provider, availability: { available: true as const } })),
      invoke: (ref, input, who) => {
        const handler = handlers.get(ref.capability_id);
        if (!handler) throw new Error(`Missing Pages handler: ${ref.capability_id}`);
        return handler.handle({ ...who, beforeEffect: async () => { await who.validate_authority?.(ref); } }, input);
      },
    }],
  });
  try {
    await run({ bound: harness.boundActions });
  } finally {
    restore();
    store.close();
    await rm(home, { recursive: true, force: true });
  }
}

// What the person wrote is kept whole: titles, quotes and selections far past any old limit, emoji (two UTF-16 units each) included.
const wide = (count: number) => "🟢".repeat(count);
const longTitle = `题 ${wide(400)} 结尾`;

test("RAC-1857: 存为文档 titles the document with the whole first line, and names its source whole", async () => {
  await fixture(async ({ bound }) => {
    const offered = (await bound.invoke(actions.intakeOffers, selection({ object: { kind: "pages_document", id: "doc-1", version: 3, title: longTitle },
      targets: [{ kind: "text_range", role: "paragraph", text: `${longTitle}\n第二行` }] }, "req-long"))).offers[0]!.input as { title: string; body: { content: Array<{ content: Array<{ text: string }> }> } };
    assert.equal(offered.title, longTitle, "the whole first line is the title");
    assert.deepEqual(offered.body.content.map(block => block.content[0]!.text), [`${longTitle}\n第二行`, `摘自「${longTitle}」`]);
    assert.equal((await bound.invoke(actions.create, offered as never)).document.title, longTitle, "Pages stores the title as given");
  });
});

test("RAC-1625: a document's title is stored as given, however long, by create and update", async () => {
  await fixture(async ({ bound }) => {
    const { document } = await bound.invoke(actions.create, { title: longTitle });
    assert.equal(document.title, longTitle, "create keeps the whole title");
    const renamed = (await bound.invoke(actions.update, { id: document.id, title: "改" + longTitle })).document;
    assert.equal(renamed.title, "改" + longTitle, "update keeps the whole title");
    assert.equal((await bound.invoke(actions.get, { id: document.id })).document.title, "改" + longTitle, "the stored title reads back whole");
  });
});

test("RAC-1626: creating and renaming a folder preserves its whole Unicode title", async () => {
  await fixture(async ({ bound }) => {
    const { folder } = await bound.invoke(actions.createFolder, { title: longTitle });
    assert.equal(folder.title, longTitle);
    const title = `夹 ${wide(500)} 改名结尾`;
    const renamed = await bound.invoke(actions.updateFolder, { id: folder.id, title });
    assert.equal(renamed.folder.title, title);
    const directory = await bound.invoke(actions.folders, {});
    assert.equal(directory.items.find(item => item.id === folder.id)?.title, title);
  });
});

test("RAC-1627: a workflow hand-off's long headline is the document's whole title", async () => {
  await fixture(async ({ bound }) => {
    const received = await bound.invoke(content.receive, { title: "收" + longTitle, body: "正文", request_id: "workflow:unicode-title:1" });
    assert.equal((await bound.invoke(actions.get, { id: received.subject.id })).document.title, "收" + longTitle);
  });
});

test("RAC-1688: a document created from Markdown takes its whole leading heading as its title and preserves it in the body (Dec 91)", async () => {
  await fixture(async ({ bound }) => {
    const { document } = await bound.invoke(actions.create, { markdown: "# " + longTitle + "\n\n正文" });
    assert.equal(document.title, longTitle);
    const first = document.body.content?.[0] as { type?: string; attrs?: { level?: number }; content?: Array<{ text?: string }> } | undefined;
    const second = document.body.content?.[1] as { type?: string; content?: Array<{ text?: string }> } | undefined;
    assert.equal(first?.type, "heading");
    assert.equal(first?.attrs?.level, 1);
    assert.equal(first?.content?.[0]?.text, longTitle);
    assert.equal(second?.type, "paragraph");
    assert.equal(second?.content?.[0]?.text, "正文");
  });
});

test("RAC-1688: extracting titles a task card with the whole task and a knowledge page with the whole source and heading, and extracting again adds nothing", async () => {
  await fixture(async ({ bound }) => {
    const text = (value: string) => [{ type: "text", text: value }];
    const task = "务" + wide(300) + " 完成";
    const content = [
      { type: "heading", attrs: { level: 2 }, content: text("节" + wide(200)) },
      { type: "paragraph", content: text("Enough original text to form a knowledge page.") },
      { type: "task_list", content: [{ type: "task_item", content: [{ type: "paragraph", content: text(task) }] }] },
    ];
    const { document } = await bound.invoke(actions.create, { title: longTitle, body: { type: "doc", content } });
    const result = await bound.invoke(actions.extract, { id: document.id });
    assert.equal(result.cards, 1);
    assert.equal(result.created.length, 1);
    assert.equal(result.created[0]!.title, `${longTitle} · 节${wide(200)}`, "the knowledge page's title is the whole source and heading");
    const cards = (result.document.body.content as readonly { type?: string; attrs?: { title?: string } }[]).filter((node) => node.type === "task_card");
    assert.equal(cards.length, 1);
    assert.equal(cards[0]!.attrs?.title, task, "the card's title is the whole task");
    const again = await bound.invoke(actions.extract, { id: document.id });
    assert.equal(again.cards, 0, "the same task is not carded twice");
    assert.equal(again.created.length, 0, "the same section is not paged twice");
  });
});

test("RAC-1689: the synthesis offered for several documents hands over every document whole, and its title and card keep every title whole", async () => {
  await fixture(async ({ bound }) => {
    const titles = Array.from({ length: 10 }, (_, index) => `${index}${longTitle}`);
    const texts = titles.map((title, index) => `${title}\n${"正文😀".repeat(20_000 + index)}\n最后`);
    const prepared = await bound.invoke(actions.fragmentOffers, { request_id: "wide-titles", fragment: {
      object: { kind: "pages_document", id: "d0", version: 1, title: titles[0]! },
      granularity: "objects",
      targets: titles.map((title, index) => ({ kind: "object" as const, role: "object" as const, text: texts[index]!,
        ref: { kind: "pages_document", id: `d${index}`, version: 1, title } })),
    } });
    const synthesize = prepared.offers.find((offer) => offer.offer_id === "synthesize");
    assert.ok(synthesize, "several documents offer a synthesis");
    const input = synthesize.input as { title: string; inputs: { body: string }[] };
    assert.deepEqual(input.inputs.map((item) => item.body), texts, "all ten documents, each whole");
    const listed = listArg(titles.slice(0, 3));
    assert.equal(input.title, pagesText()("pages.offer.synthesize-title", { titles: listed }), "the title keeps each title it names whole");
    for (const title of titles) assert.ok(synthesize.summary!.includes(`「${title}」`), "the card names every document whole");
  });
});

test("a synthesis review lists only the actual source documents while comparison keeps the full selection", async () => {
  await fixture(async ({ bound }) => {
    const titles = Array.from({ length: 21 }, (_, index) => `Page ${index + 1}`);
    const prepared = await bound.invoke(actions.fragmentOffers, { request_id: "many-pages", fragment: {
      object: { kind: "pages_document", id: "d0", version: 1, title: titles[0]! },
      granularity: "objects",
      targets: titles.map((title, index) => ({ kind: "object" as const, role: "object" as const, text: title,
        ref: { kind: "pages_document", id: `d${index}`, version: 1, title } })),
    } });
    const synthesis = prepared.offers.find(offer => offer.offer_id === "synthesize")!;
    const sent = (synthesis.input as { inputs: { title: string }[] }).inputs.map(item => item.title);
    assert.deepEqual(sent, titles.slice(0, 20));
    const text = pagesText();
    const names = listArg(sent.map(title => text("pages.offer.item-name", { title })));
    assert.equal(synthesis.summary, text("pages.offer.synthesize-subset", { count: 20, total: 21, names }));
    assert.ok(prepared.offers.find(offer => offer.offer_id === "compare")!.summary!.includes("Page 21"));
  });
});

test("RAC-1859: the writing assistant's input from a whole document is the whole text, far past the old 180000", async () => {
  await fixture(async ({ bound }) => {
    const text = "a" + wide(200_000) + "\n尾";
    const { document } = await bound.invoke(actions.create, { title: "长文", body: body(text) });
    const prepared = await bound.invoke(actions.fragmentOffers, { request_id: "long-text", fragment: {
      object: { kind: "pages_document", id: document.id, version: document.version, title: document.title },
      granularity: "object",
      targets: [{ kind: "object" as const, role: "object", text: "摘录" }],
    } });
    const summarize = prepared.offers.find((offer) => offer.offer_id === "summarize");
    assert.ok(summarize, "a whole document offers a summary");
    assert.ok((summarize.input as { text: string }).text.includes(text), "the whole text is handed over");
  });
});
