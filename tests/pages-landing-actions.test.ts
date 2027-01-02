import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, type ActionCallContext, type ActionClient, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { inspectActionDeclarations, ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createPagesActionHandlers, createPagesContentHandlers, pagesActions as actions, pagesManifest, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { handleContextualHttp } from "@molis-ai/molis-work-app-local-host/testing";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

// specs/context-program §21.8 step 4 (W3-B1): Pages' three 「放进左边」 writes at the landing the page reported.
const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]) => ({ type: "doc" as const, content: texts.map(paragraph) });
const landing = (mode: "insert" | "replace" | "quote"): ActionReference => ({ capability_id: `pages.landing.${mode}` });
type Block = { type: string; text?: string; content?: Block[] };
const inline = (node: Block): string => node.text ?? (node.content ?? []).map(inline).join("");
/** Each top-level block as its text; a quote as "> " and its paragraphs joined by " | ". */
const texts = (body: unknown) => ((body as Block).content ?? []).map(node => node.type === "blockquote" ? "> " + (node.content ?? []).map(inline).join(" | ") : inline(node));
type Written = { document: { id: string; version: number; body: unknown }; change_id: string };

async function fixture(run: (f: { client: ActionClient; caller: ActionCallContext; bound: ReturnType<typeof bindActionClient> }) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "pages-landing-"));
  const store = openPagesStore(home, "a");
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
    await run({ client: harness.actions, caller, bound: harness.boundActions });
  } finally { store.close(); await rm(home, { recursive: true, force: true }); }
}

test("Pages declares five attaches on its own documents, each taken back by pages.revert", async () => {
  await fixture(async ({ client, caller }) => {
    const pages = (await client.discover(caller)).filter(row => row.capability_id.startsWith("pages."));
    const attaches = pages.filter(row => row.action.attach).map(row => [row.capability_id, row.action.attach!.attach_id, row.action.attach!.positions, row.action.attach!.item_kind, row.action.undo?.capability_id]);
    assert.deepEqual(attaches.sort(), [
      // On the document itself, found by its name (119-2): there is no position in it.
      ["pages.landing.append", "append", undefined, "pages_document", "pages.revert"],
      ["pages.landing.insert", "insert", ["cursor", "end"], "pages_document", "pages.revert"],
      ["pages.landing.link", "link", ["cursor", "end"], "pages_document", "pages.revert"],
      ["pages.landing.quote", "quote", ["cursor", "end"], "pages_document", "pages.revert"],
      ["pages.landing.replace", "replace", ["selection"], "pages_document", "pages.revert"],
    ]);
    assert.deepEqual(inspectActionDeclarations(pages.map(({ capability_id, operation, action }) => ({ capability_id, operation, action })), undefined), []);
  });
});

test("insert, replace and quote write at the reported positions, and pages.revert takes the last one back", async () => {
  await fixture(async ({ client, caller, bound }) => {
    const { document } = await bound.invoke(actions.create, { title: "Notes", body: doc("Hello world", "Second") });
    // "Hello world" spans 1..12 inside the first paragraph; the cursor sits after "Hello".
    const inserted = await client.invoke(caller, landing("insert"), { id: document.id, expected_version: document.version, anchor: 6, head: 6, text: " brave" }) as Written;
    assert.deepEqual(texts(inserted.document.body), ["Hello brave world", "Second"]);
    const replaced = await client.invoke(caller, landing("replace"), { id: document.id, expected_version: inserted.document.version, anchor: 7, head: 12, text: "bold\nNew line" }) as Written;
    assert.deepEqual(texts(replaced.document.body), ["Hello bold", "New line world", "Second"]);
    const size = 12 + 16 + 8; // the end of the document: each paragraph is its text plus its two edges
    const quoted = await client.invoke(caller, landing("quote"), { id: document.id, expected_version: replaced.document.version, anchor: size, head: size,
      text: "They said so.", source: { title: "Interview", url: "https://example.com/interview" } }) as Written;
    assert.deepEqual(texts(quoted.document.body), ["Hello bold", "New line world", "Second", "> They said so. | — Interview"]);
    assert.match(JSON.stringify(quoted.document.body), /"link","attrs":\{"href":"https:\/\/example.com\/interview"\}/);
    await bound.invoke(actions.revert, { change_id: quoted.change_id });
    assert.deepEqual(texts((await bound.invoke(actions.get, { id: document.id })).document.body), ["Hello bold", "New line world", "Second"]);
    // An earlier write is not taken back over a later one, the same rule as an agent's update.
    await assert.rejects(bound.invoke(actions.revert, { change_id: inserted.change_id }), { code: "pages.conflict" });
  });
});

test("119-4: a whole object goes into a document as a link back to it, once its owner says the person may use it", async () => {
  await fixture(async ({ client, caller, bound }) => {
    const { document } = await bound.invoke(actions.create, { title: "Notes", body: doc("Hello world") });
    const link = (await client.discover(caller)).find(view => view.capability_id === "pages.landing.link")!;
    const focus = { context_id: "carry:1", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", activity: "selecting", granularity: "object", place: "side",
      object: { kind: "goal", id: "V1/甲", title: "开放东门" }, targets: [{ kind: "object", role: "object", text: "开放东门" }] };
    const at = { pane_id: "p", plugin_id: link.provider.plugin_id ?? link.provider.provider_id, position: "cursor", version: document.version,
      object: { kind: "pages_document", id: document.id, title: "Notes" }, targets: [{ kind: "text_range", role: "paragraph", text: "", anchor: 6, head: 6 }] };
    let gone = "goal";
    const asked: unknown[] = [];
    const ports = { scope: "a", actor_id: "user", actions: () => ({ discover: async () => client.discover(caller), invoke: (reference: ActionReference, input: unknown) => client.invoke(caller, reference, input) }),
      confirmReferences: async (picked: readonly { kind: string; id: string }[]) => { asked.push(picked); return picked.map(one => one.kind !== gone); } };
    const server = createServer((request, response) => { void handleContextualHttp(request, response, new URL(request.url!, "http://local"), ports); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const post = async (path: string, body: unknown) => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/contextual/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as { code?: string; plan?: { candidates: { key: string; title: string; takes?: string }[] } } };
    };
    const stored = async () => (await bound.invoke(actions.get, { id: document.id })).document.body;
    try {
      const key = (await post("candidates", { pane_id: "p", focus, landing: at, request_id: "r1" })).body.plan!.candidates.find(item => item.takes === "object")!.key;
      assert.equal((await post("attach", { pane_id: "p", focus, landing: at, key, request_id: "r2" })).body.code, "contextual.reference_unavailable");
      assert.deepEqual([asked, texts(await stored())], [[[{ kind: "pages_document", id: document.id }, { kind: "goal", id: "V1/甲" }]], ["Hello world"]], "nothing written");
      gone = "";
      assert.equal((await post("attach", { pane_id: "p", focus, landing: at, key, request_id: "r3" })).status, 200);
      assert.deepEqual((((await stored()) as Block).content![0]!.content as (Block & { marks?: unknown })[]).map(node => [node.text, node.marks]), [["Hello", undefined],
        ["开放东门", [{ type: "link", attrs: { href: "/projects/a/?openObject=goal&openItem=V1%2F%E7%94%B2" } }]], [" world", undefined]]);
      // A page of the web has no owner to ask. A link to it is its address, and a quote from it leads back there; anything that is no address of the web is asked for like any object.
      const { version } = (await bound.invoke(actions.get, { id: document.id })).document, web = { kind: "web_page", id: "https://example.com/a?b=1", title: "报名说明" }, now = { ...at, version };
      asked.length = 0;
      const page = { ...focus, context_id: "carry:2", plugin_id: "browser", object: web, targets: [{ kind: "object", role: "object", text: web.title }] };
      assert.equal((await post("attach", { pane_id: "p", focus: page, landing: now, key, request_id: "r4" })).status, 200);
      assert.deepEqual(asked, [[{ kind: "pages_document", id: document.id }]]);
      assert.match(JSON.stringify(await stored()), /"href":"https:\/\/example\.com\/a\?b=1"/);
      gone = "web_page";
      assert.equal((await post("attach", { pane_id: "p", focus: { ...page, object: { ...web, id: "javascript:alert(1)" } }, landing: now, key, request_id: "r5" })).body.code, "contextual.reference_unavailable");
      const words = { ...page, context_id: "carry:3", activity: "selecting", granularity: "range", targets: [{ kind: "text_range", role: "paragraph", text: "东门集合。" }], selection_text: "东门集合。" };
      const quote = (await post("candidates", { pane_id: "p", focus: words, landing: now, request_id: "r6" })).body.plan!.candidates.find(item => item.title === "作为引用插入")!.key;
      const prepared = (await post("prepare", { pane_id: "p", focus: words, landing: now, key: quote, request_id: "r7" })).body as { input?: { source?: unknown } };
      assert.deepEqual(prepared.input?.source, { title: "报名说明", url: "https://example.com/a?b=1" });
      // However long it is: a sign-in or a search leaves addresses of any length.
      const long = "https://example.com/a?state=" + "x".repeat(2300);
      assert.equal((await post("attach", { pane_id: "p", focus: { ...words, object: { ...web, id: long } }, landing: now, key: quote, request_id: "r8" })).status, 200);
      assert.ok(JSON.stringify(await stored()).includes(long));
    } finally { server.close(); }
  });
});

test("119-4: let go in code, which keeps no links, the link stands in a line of its own after it and the code stays as it was", async () => {
  await fixture(async ({ client, caller, bound }) => {
    const code = { type: "code_block", content: [{ type: "text", text: "const a = 1" }] }, object = { kind: "goal", id: "V1", title: "开放东门" };
    const body = { type: "doc" as const, content: [code, paragraph("After"), { type: "bullet_list", content: [{ type: "list_item", content: [paragraph("Item"), code] }] }] };
    const { document } = await bound.invoke(actions.create, { title: "Notes", body });
    const put = async (version: number, at: number) => await client.invoke(caller, { capability_id: "pages.landing.link" }, { id: document.id, expected_version: version, anchor: at, head: at, object }) as Written;
    const linked = (node: Block): boolean => (node as { marks?: { type: string }[] }).marks?.some(mark => mark.type === "link") === true || (node.content ?? []).some(linked);
    const first = await put(document.version, 4), blocks = (first.document.body as Block).content!;
    assert.deepEqual(blocks.slice(0, 3).map(node => [node.type, inline(node), linked(node)]), [["code_block", "const a = 1", false], ["paragraph", "开放东门", true], ["paragraph", "After", false]]);
    // At the end of the document, and the end is code in a list: beside it, in the same item.
    const nested = await put(first.document.version, 13 + 6 + 7 + 2 + 6 + 3), item = (nested.document.body as Block).content![3]!.content![0]!;
    assert.deepEqual(item.content!.map(node => [node.type, inline(node), linked(node)]), [["paragraph", "Item", false], ["code_block", "const a = 1", false], ["paragraph", "开放东门", true]]);
  });
});

test("a long landed text keeps every line, blank ones too, and a long source name stays whole", async () => {
  await fixture(async ({ client, caller, bound }) => {
    const { document } = await bound.invoke(actions.create, { title: "Notes", body: doc("Hello") });
    const long = "😀长文".repeat(60_000), source = "来源 " + "🟢".repeat(500);
    const quoted = await client.invoke(caller, landing("quote"), { id: document.id, expected_version: document.version, anchor: 7, head: 7,
      text: `第一行  两个空格\n\n${long}\n\n\n最后`, source: { title: source } }) as Written;
    assert.deepEqual(texts(quoted.document.body), ["Hello", `> 第一行  两个空格 |  | ${long} |  |  | 最后 | — ${source}`]);
  });
});

test("a landing on a document changed since goes to its end; a position outside the document or a cancelled call writes nothing", async () => {
  await fixture(async ({ client, caller, bound }) => {
    const { document } = await bound.invoke(actions.create, { title: "Notes", body: doc("Hello") });
    const at = { id: document.id, expected_version: document.version, anchor: 6, head: 6, text: "!" };
    await bound.invoke(actions.update, { id: document.id, body: doc("Changed") });
    // Changed after the landing was read: the text goes to the end, so both the other edit and this one stay.
    assert.deepEqual(texts(((await client.invoke(caller, landing("insert"), at)) as Written).document.body), ["Changed", "!"]);
    const current = (await bound.invoke(actions.get, { id: document.id })).document;
    const fresh = { ...at, expected_version: current.version };
    await assert.rejects(client.invoke(caller, landing("insert"), { ...fresh, anchor: 99, head: 99 }), { code: "pages.invalid", text_key: "pages.error.position-outside" });
    await assert.rejects(client.invoke(caller, landing("replace"), fresh), { code: "pages.invalid", text_key: "pages.error.selection-required" }, "replacing needs a selection");
    await assert.rejects(client.invoke(caller, landing("insert"), { ...fresh, head: 3 }), { code: "pages.invalid", text_key: "pages.error.cursor-required" }, "inserting needs a cursor");
    await assert.rejects(client.invoke(caller, landing("quote"), fresh), { code: "actions.input_invalid" }, "a quote names its source");
    await assert.rejects(client.invoke({ ...caller, permissions: ["pages:read"] }, landing("insert"), fresh), { code: "actions.forbidden" });
    // Refused at its first authority check, before Pages starts: nothing is written. A call accepted first and withdrawn
    // while it waits at the check before the write is tests/pages-landing-late-authority.test.ts (QA-015).
    const cancelled: ActionCallContext = { ...caller, validate_authority: async () => { throw new Error("revoked"); } };
    await assert.rejects(client.invoke(cancelled, landing("insert"), fresh), /revoked/);
    assert.deepEqual((await bound.invoke(actions.get, { id: document.id })).document, current);
  });
});

// §21.8 step 6 (W3-B1): the Host reads the landing object again from its owner right before it runs the confirmed attach
// (H3's confirmReferences). Gone or not the person's to use now, and nothing is written; a Host without the check writes
// nothing either. The version is still Pages' own to compare.
test("W3-B1 step 6: /api/contextual/attach writes only once the landing object is confirmed with its owner", async () => {
  await fixture(async ({ client, caller, bound }) => {
    const { document } = await bound.invoke(actions.create, { title: "Notes", body: doc("Hello world") });
    const views = await client.discover(caller);
    const insert = views.find(view => view.capability_id === "pages.landing.insert")!;
    const focus = { context_id: "side:1", plugin_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93", activity: "selecting", granularity: "range", place: "side",
      object: { kind: "file", id: "f1", title: "Interview" }, targets: [{ kind: "text_range", role: "paragraph", text: " brave" }] };
    const at = { pane_id: "p", plugin_id: insert.provider.plugin_id ?? insert.provider.provider_id, position: "cursor", version: document.version,
      object: { kind: "pages_document", id: document.id, title: "Notes" }, targets: [{ kind: "text_range", role: "paragraph", text: "", anchor: 6, head: 6 }] };
    const asked: unknown[] = [];
    const serve = async (confirm: ((picked: readonly { kind: string; id: string }[], kinds: readonly string[]) => Promise<boolean[]>) | undefined) => {
      const ports = { scope: "a", actor_id: "user", actions: () => ({ discover: async () => client.discover(caller), invoke: (reference: ActionReference, input: unknown) => client.invoke(caller, reference, input) }),
        ...(confirm ? { confirmReferences: async (picked: readonly { kind: string; id: string }[], kinds: readonly string[]) => { asked.push([picked, kinds]); return confirm(picked, kinds); } } : {}) };
      const server = createServer((request, response) => { void handleContextualHttp(request, response, new URL(request.url!, "http://local"), ports); });
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const post = async (path: string, body: unknown) => {
        const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() as { code?: string; plan?: { candidates: { key: string; origin?: string; title: string }[] } } };
      };
      return { post, close: () => server.close() };
    };
    const stored = async () => texts((await bound.invoke(actions.get, { id: document.id })).document.body);

    const refusing = await serve(async picked => picked.map(() => false));
    try {
      const { body } = await refusing.post("/api/contextual/candidates", { pane_id: "p", focus, landing: at, request_id: "r1" });
      const key = body.plan!.candidates.find(item => item.origin === "attach" && item.title === "插入到光标处")!.key;
      const refused = await refusing.post("/api/contextual/attach", { pane_id: "p", focus, landing: at, key, request_id: "r2" });
      assert.deepEqual([refused.status, refused.body.code], [409, "contextual.reference_unavailable"]);
      assert.deepEqual(asked, [[[{ kind: "pages_document", id: document.id }], ["pages_document"]]], "the landing object, of the kind the attach declares");
      assert.deepEqual(await stored(), ["Hello world"], "nothing written");
    } finally { refusing.close(); }

    const unchecked = await serve(undefined);
    try {
      const { body } = await unchecked.post("/api/contextual/candidates", { pane_id: "p", focus, landing: at, request_id: "r3" });
      const key = body.plan!.candidates.find(item => item.origin === "attach" && item.title === "插入到光标处")!.key;
      assert.equal((await unchecked.post("/api/contextual/attach", { pane_id: "p", focus, landing: at, key, request_id: "r4" })).body.code, "contextual.reference_unavailable", "no check, no write");
      assert.deepEqual(await stored(), ["Hello world"]);
    } finally { unchecked.close(); }

    const confirming = await serve(async picked => picked.map(() => true));
    try {
      const { body } = await confirming.post("/api/contextual/candidates", { pane_id: "p", focus, landing: at, request_id: "r5" });
      const key = body.plan!.candidates.find(item => item.origin === "attach" && item.title === "插入到光标处")!.key;
      assert.equal((await confirming.post("/api/contextual/attach", { pane_id: "p", focus, landing: at, key, request_id: "r6" })).status, 200);
      assert.deepEqual(await stored(), ["Hello brave world"]);
      // The landing is now a version behind: after the owner check passed, Pages puts the text at the end instead of where it was read.
      assert.equal((await confirming.post("/api/contextual/attach", { pane_id: "p", focus, landing: at, key, request_id: "r7" })).status, 200);
      assert.deepEqual(await stored(), ["Hello brave world", " brave"]);
    } finally { confirming.close(); }
  });
});
