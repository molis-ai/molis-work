import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { undoInput } from "./fixtures/declared-undo.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { pagesActions as actions, pagesCommentActions, pagesContentActions as content, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { pagesBodyContent } from "@molis-ai/molis-work-plugin-pages/contract";
import { body, fixture, selection } from "./fixtures/pages-action-host.js";
import { ActionError, bindActionClient, type ActionCallContext, type PersonIntake } from "@molis-ai/molis-work-contracts/platform/actions";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import type { HostCompleteText } from "@molis-ai/molis-work-service-models";
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { openPagesStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { openTestHome, type TestHome, type TestProject } from "./fixtures/test-home.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/** A catalog project with a Pages partition library, the Home blob store and the project index. */
async function catalogFixture(t: TestContext, run: (f: { home: string; host: TestHome["host"]; caller: ActionCallContext; client: ReturnType<TestHome["host"]["actionClient"]>;
  bound: ReturnType<typeof bindActionClient>; ref: TestProject["reference"]; reopen: () => Promise<void> }) => Promise<void>) {
  const f = await openTestHome(t), project = await f.createProject("Pages actions", [builtinPluginUuid("pages")]);
  const ref = project.reference, client = f.host.actionClient(ref);
  const person = async (): Promise<ActionCallContext> => ({ ...await f.host.localPersonContext(ref), actor_id: "owner", permissions: PAGES_ACTION_PERMISSIONS });
  let caller = await person();
  // The person's context names the open project's runtime; after the project closes, the next call carries a fresh one.
  const reopen = async () => { caller = await person(); };
  await run({ home: f.home, host: f.host, caller, client, ref, reopen, bound: bindActionClient(client, () => caller) });
}

test("Pages auto-registers all business contracts; HTTP and workflow use the same persisted operations", async t => {
  await catalogFixture(t, async ({ home, client, caller, bound, host, ref, reopen }) => {
    const discovered = await client.discover(caller);
    for (const action of Object.values(actions)) assert.ok(discovered.some(row => row.capability_id === action.capability_id));
    assert.equal(discovered.find(row => row.capability_id === actions.ai.capability_id)!.availability.available, false);
    const { folder } = await bound.invoke(actions.createFolder, { title: "Drafts" });
    const { document } = await bound.invoke(actions.create, { title: "Original", body: body("Original text"), folder_id: folder.id });
    await assert.rejects(client.invoke({ ...caller, project_id: "b" }, actions.list, {}), { code: "actions.scope_mismatch" });
    await assert.rejects(client.invoke({ ...caller, permissions: ["pages:read"] }, actions.create, { title: "Denied" }), { code: "actions.forbidden" });
    // W1-b: a project in the input is dropped before the handler, so the document is made in the caller's own project, never in b.
    const named = (await bound.invoke(actions.create, { title: "Named", project_id: "b" } as never)).document;
    assert.ok((await bound.invoke(actions.list, {})).items.some(row => row.id === named.id));
    await assert.rejects(client.invoke({ ...caller, project_id: "b" }, actions.get, { id: named.id }), { code: "actions.scope_mismatch" });
    await bound.invoke(actions.delete, { id: named.id });
    const delivery = { title: "Workflow", body: "# Shared\nActual content", request_id: "workflow:workflow-1:1" };
    const received = await bound.invoke(content.receive, delivery);
    assert.equal((await bound.invoke(content.receive, delivery)).subject.id, received.subject.id, "W4-6-02 the same request id returns the document it made");
    const receivedDocument = await bound.invoke(actions.get, { id: received.subject.id });
    assert.match(JSON.stringify(receivedDocument.document.body), /Actual content/);
    // Decision 119 ⑦: whoever was let take something in needs no other action for it, and still reaches no other.
    const receiver = (await bound.discover()).find(view => view.capability_id === content.receive.capability_id)!;
    const only = { ...caller, allowed_actions: [{ capability_id: receiver.capability_id, provider_id: receiver.provider.provider_id }] };
    const alone = await client.invoke(only, content.receive, { title: "Alone", body: "Taken in", request_id: "workflow:workflow-1:2" }) as { subject: { id: string } };
    assert.equal((await bound.invoke(actions.get, { id: alone.subject.id })).document.title, "Alone");
    await bound.invoke(actions.delete, { id: alone.subject.id });
    await assert.rejects(client.invoke(only, actions.create, { title: "Beside" }), { code: "actions.forbidden" });
    await assert.rejects(client.invoke({ ...only, permissions: ["pages:read"] }, content.receive, { title: "Denied", body: "No", request_id: "workflow:workflow-1:3" }), { code: "actions.forbidden" });
    const updated = (await bound.invoke(actions.update, { id: document.id, body: body("Edited"), read_version: document.version })).document;
    // Roadmap item 75 (保存合并): was "a save on an older read is refused (pages.conflict)". Now it lands on the latest body:
    // its block stands where the block it read stood, which another writer changed since, so both are kept, theirs marked as a copy.
    const merged = (await bound.invoke(actions.update, { id: document.id, body: body("Added on the older read"), read_version: document.version })).document;
    assert.deepEqual(pagesBodyContent(merged.body).content, [...body("Added on the older read").content, ...body("Edited").content]);
    const [mine, theirs] = merged.body.content as Array<{ attrs: { id: string; copy_of?: string } }>;
    assert.equal(theirs!.attrs.copy_of, mine!.attrs.id);
    assert.equal(merged.version, updated.version + 1);
    assert.equal(merged.title, "Original");
    const store = openPagesStore(home, "b");
    let foreign: string;
    try { foreign = store.create({ title: "Private" }).id; } finally { store.close(); }
    await assert.rejects(bound.invoke(actions.get, { id: foreign }), { code: "pages.not_found" });
    await assert.rejects(bound.invoke(actions.update, { id: foreign, title: "Leak" }), { code: "pages.not_found" });
    const pinned = await bound.invoke(actions.artifactPin, { subject_id: document.id });
    assert.equal(pinned.ordinal, 1);
    const indexed = await host.withProject(ref, runtime => runtime.artifacts.query.getArtifactVersion(ref.project_id, pinned.artifact));
    assert.ok(indexed);
    assert.deepEqual([indexed.content_ref, indexed.payload], [pinned.artifact.version_uuid, null]);
    assert.match((await bound.invoke(actions.artifactPreview, { artifact: indexed })).data, /Edited/);
    await bound.invoke(actions.updateFolder, { id: folder.id, title: "Moved" });
    const { document: elsewhere } = await bound.invoke(actions.create, { title: "Filed elsewhere later", folder_id: folder.id });
    const gone = await bound.invoke(actions.deleteFolder, { id: folder.id });
    assert.equal((await bound.invoke(actions.get, { id: document.id })).document.folder_id, "");
    // Its undo puts back the folder and the documents nobody filed elsewhere meanwhile.
    const { folder: other } = await bound.invoke(actions.createFolder, { title: "Other" });
    await bound.invoke(actions.update, { id: elsewhere.id, folder_id: other.id });
    const restored = await bound.invoke(actions.restoreFolder, undoInput(actions.deleteFolder, actions.restoreFolder, gone));
    assert.deepEqual([restored.folder.id, restored.folder.title], [folder.id, "Moved"]);
    assert.deepEqual([(await bound.invoke(actions.get, { id: document.id })).document.folder_id, (await bound.invoke(actions.get, { id: elsewhere.id })).document.folder_id], [folder.id, other.id]);
    await assert.rejects(bound.invoke(actions.restoreFolder, { folder: gone.removed }), { code: "pages.conflict" });
    await bound.invoke(actions.delete, { id: elsewhere.id });
    await bound.invoke(actions.deleteFolder, { id: folder.id });
    assert.equal((await bound.invoke(actions.get, { id: document.id })).document.folder_id, "");
    assert.equal((await bound.invoke(actions.get, { id: document.id })).document.body.content?.length, merged.body.content?.length);
    await host.closeProject(ref);
    await reopen();
    assert.equal((await bound.invoke(actions.get, { id: document.id })).document.fixed_ordinal, pinned.ordinal);
    assert.deepEqual((await bound.invoke(actions.artifactPin, { subject_id: document.id })).artifact, pinned.artifact);
    await bound.invoke(actions.delete, { id: received.subject.id });
    assert.deepEqual((await bound.invoke(actions.list, {})).items.map(row => row.id), [document.id]);
  });
});

test("extract rolls back both source and new knowledge pages when any insert fails, then retries without duplicates", async () => {
  await fixture(async ({ home, bound, ref }) => {
    const content = [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Knowledge" }] },
      { type: "paragraph", content: [{ type: "text", text: "Enough original text to form a knowledge page." }] },
      { type: "task_list", content: [{ type: "task_item", content: [{ type: "paragraph", content: [{ type: "text", text: "Ship it" }] }] }] },
    ];
    const { document } = await bound.invoke(actions.create, { title: "Source", body: { type: "doc", content } });
    const db = openPartitionLibraryDatabase(home, ref.project_id, PAGES_PLUGIN_ID);
    try {
      db.exec("CREATE UNIQUE INDEX fail_knowledge ON pages ((1))");
      await assert.rejects(bound.invoke(actions.extract, { id: document.id }), /UNIQUE constraint failed/);
      assert.deepEqual((await bound.invoke(actions.get, { id: document.id })).document, document);
      assert.equal((await bound.invoke(actions.list, {})).items.length, 1);
      db.exec("DROP INDEX fail_knowledge");
      const result = await bound.invoke(actions.extract, { id: document.id });
      assert.equal(result.cards, 1); assert.equal(result.created.length, 1);
      const retry = await bound.invoke(actions.extract, { id: document.id });
      assert.equal(retry.cards, 0); assert.equal(retry.created.length, 0);
      // S-agent-undo: the cards and the page it made go together.
      assert.equal(retry.undo, undefined);
      await bound.invoke(actions.revertBatch, undoInput(actions.extract, actions.revertBatch, result));
      assert.equal((await bound.invoke(actions.list, {})).items.length, 1);
      assert.deepEqual(pagesBodyContent((await bound.invoke(actions.get, { id: document.id })).document.body).content, pagesBodyContent(document.body).content);
    } finally { db.close(); }
  });
});

// BP pages shorter: a "shorter" rewrite that is not shorter still comes back, with `not_shorter` saying so.
// 104-1b: action items as the model's list, and the model's own flags for an answer that is not a list or was cut short.
test("pages.ai declares the candidate text, the command, the style, whether a shorter rewrite came out shorter and the model's flags, and no placeholder flag", () => {
  const output = actions.ai.action.output_schema as { properties: Record<string, unknown>; required?: string[] };
  assert.deepEqual(Object.keys(output.properties).sort(), ["command", "items", "json_invalid", "not_shorter", "style", "text", "truncated"]);
  assert.deepEqual([...(output.required ?? [])].sort(), ["command", "text"]);
});

test("a new document can be taken back only while unchanged: create names its undo, discard refuses once it was edited", async () => {
  assert.deepEqual(actions.create.action.undo, { capability_id: "pages.discard", input: { id: "document.id", creation_token: "creation_token" } });
  assert.deepEqual(inspectActionDeclarations([actions.create, actions.discard], undefined), []);
  assert.equal(actions.discard.action.effect, "local_write", "Decision 88 / Ruling 28 D1: taking back an unchanged new document with its one-time creation token is one-step local_write");
  await fixture(async ({ bound }) => {
    const created = await bound.invoke(actions.create, { title: "Draft", body: body("First draft") });
    assert.equal(typeof created.creation_token, "string");
    assert.ok(created.creation_token!.length >= 32, "creation token carries cryptographic entropy");
    const readBack = await bound.invoke(actions.get, { id: created.document.id });
    assert.equal("creation_token" in readBack.document, false, "reading a document never discloses its creation token");
    assert.equal(JSON.stringify(readBack).includes(created.creation_token!), false, "pages.get output never leaks creation_token");
    await bound.invoke(actions.discard, { id: created.document.id, creation_token: created.creation_token! });
    assert.equal((await bound.invoke(actions.list, {})).items.some(doc => doc.id === created.document.id), false, "taken back while unchanged");
    // Reusing a consumed token is refused with zero rows deleted.
    await assert.rejects(bound.invoke(actions.discard, { id: created.document.id, creation_token: created.creation_token! }), { code: "pages.not_found" });
    const title = "Plan  {version} 📄";
    const edited = await bound.invoke(actions.create, { title, body: body("v1") });
    assert.ok(edited.creation_token && edited.creation_token !== created.creation_token, "each creation issues a distinct token");
    await bound.invoke(actions.update, { id: edited.document.id, body: body("v2 by the person"), read_version: edited.document.version });
    await assert.rejects(bound.invoke(actions.discard, { id: edited.document.id, creation_token: edited.creation_token! }),
      { code: "pages.conflict", text_key: "pages.error.discard-changed", text_args: { title, version: edited.document.version + 1 } });
    assert.equal((await bound.invoke(actions.get, { id: edited.document.id })).document.version, edited.document.version + 1, "the edited document stays");
  });
});

test("C-08 pages.discard refuses non-creators, cross-document tokens, and replayed tokens with zero rows deleted", async () => {
  await fixture(async ({ bound, client, caller }) => {
    const victim = await bound.invoke(actions.create, { title: "Important doc", body: body("Long written content") });
    const decoy = await bound.invoke(actions.create, { title: "Decoy", body: body("Other page") });
    assert.ok(victim.creation_token && decoy.creation_token);

    // An agent, workflow, or MCP caller that only reads the document's id and version cannot discard it.
    const attackers: readonly ActionCallContext[] = [
      { ...caller, actor_id: "assistant", audience: "agent", principal: simulatedPrincipal("agent", "assistant") },
      { ...caller, actor_id: "mcp-ext", audience: "mcp", principal: simulatedPrincipal("mcp", "mcp-ext") },
      { ...caller, actor_id: "wf-1", audience: "workflow", principal: simulatedPrincipal("workflow", "wf-1") },
    ];
    for (const attacker of attackers) {
      // Legacy payload with matching expected_version but no creation_token is rejected before reaching the store.
      await assert.rejects(
        client.invoke(attacker, actions.discard, { id: victim.document.id, expected_version: victim.document.version } as never),
        { code: "actions.input_invalid" },
      );
      // Forged/guessed creation_token paired with matching expected_version is refused with 0 rows deleted.
      await assert.rejects(
        client.invoke(attacker, actions.discard, { id: victim.document.id, creation_token: "forged-token", expected_version: victim.document.version } as never),
        { code: "pages.not_found" },
      );
      // A valid creation_token issued for another document cannot discard the victim document.
      await assert.rejects(
        client.invoke(attacker, actions.discard, { id: victim.document.id, creation_token: decoy.creation_token! }),
        { code: "pages.not_found" },
      );
    }

    // Even the owner presenting a wrong/cross-document/blank token cannot delete the victim or decoy.
    await assert.rejects(bound.invoke(actions.discard, { id: victim.document.id, creation_token: decoy.creation_token! }), { code: "pages.not_found" });
    await assert.rejects(bound.invoke(actions.discard, { id: victim.document.id, creation_token: victim.document.id }), { code: "pages.not_found" });
    await assert.rejects(bound.invoke(actions.discard, { id: victim.document.id, creation_token: "   " }), { code: "actions.input_invalid" });
    assert.deepEqual((await bound.invoke(actions.list, {})).items.map(doc => doc.id).sort(), [decoy.document.id, victim.document.id].sort(), "0 rows deleted on every refused discard");

    // Deleting a page via pages.delete also invalidates its creation token.
    await bound.invoke(actions.delete, { id: decoy.document.id });
    await assert.rejects(bound.invoke(actions.discard, { id: decoy.document.id, creation_token: decoy.creation_token! }), { code: "pages.not_found" });

    // Only the holder of the victim's own creation token can discard it once, while unchanged.
    await bound.invoke(actions.discard, { id: victim.document.id, creation_token: victim.creation_token! });
    assert.deepEqual((await bound.invoke(actions.list, {})).items, []);
    await assert.rejects(bound.invoke(actions.discard, { id: victim.document.id, creation_token: victim.creation_token! }), { code: "pages.not_found" });
  });
});

test("an edit an agent made can be taken back while nothing changed since; the person's own edits keep no record", async () => {
  assert.deepEqual(actions.update.action.undo, { capability_id: "pages.revert", input: { change_id: "change_id" } });
  assert.deepEqual(inspectActionDeclarations([actions.update, actions.revert], undefined), []);
  await fixture(async ({ bound, client, caller }) => {
    const agent = { ...caller, audience: "agent" as const };
    const { document } = await bound.invoke(actions.create, { title: "Plan", body: body("v1") });
    // The person's edit (the Pages page): nothing kept.
    const own = await bound.invoke(actions.update, { id: document.id, body: body("v2 by the person"), read_version: document.version });
    assert.equal(own.change_id, null);
    // An agent's edit keeps what it replaced; taking it back restores the person's version.
    const edited = await client.invoke(agent, actions.update, { id: document.id, body: body("v3 by the assistant"), read_version: own.document.version }) as { document: { version: number }; change_id: string };
    assert.equal(typeof edited.change_id, "string");
    // 134-4: what the edit did can be read back by the person, wherever it is listed, and says in how many places it was.
    assert.deepEqual(actions.update.action.change_view, { capability_id: "pages.changes.read", input: { change_id: "change_id" }, places: "changed_places" });
    assert.equal((edited as { changed_places?: number }).changed_places, 1);
    const { changes: [change] } = await bound.invoke(actions.change, { change_id: edited.change_id });
    assert.match(change!.after, /v3 by the assistant/); assert.doesNotMatch(change!.before, /v3 by the assistant/);
    assert.equal(change!.before.split("\n")[0], change!.after.split("\n")[0], "the title stands first on both sides");
    await assert.rejects(client.invoke(agent, actions.change, { change_id: edited.change_id }), { code: "actions.forbidden" }, "only the person looks at a change here");
    const back = await bound.invoke(actions.revert, { change_id: edited.change_id });
    assert.match(JSON.stringify(back.document.body), /v2 by the person/);
    await assert.rejects(bound.invoke(actions.revert, { change_id: edited.change_id }), { code: "pages.not_found" }, "taken back once");
    await assert.rejects(bound.invoke(actions.change, { change_id: edited.change_id }), { code: "pages.not_found" }, "an edit taken back has nothing to show");
    // Edited again after the agent's change: the revert refuses and the newer text stays.
    const again = await client.invoke(agent, actions.update, { id: document.id, body: body("v5 by the assistant"), read_version: back.document.version }) as { document: { version: number }; change_id: string };
    await bound.invoke(actions.update, { id: document.id, body: body("v6 by the person"), read_version: again.document.version });
    await assert.rejects(bound.invoke(actions.revert, { change_id: again.change_id }),
      { code: "pages.conflict", text_key: "pages.error.revert-changed", text_args: { title: document.title, version: again.document.version + 1 } });
    assert.match(JSON.stringify((await bound.invoke(actions.get, { id: document.id })).document.body), /v6 by the person/);
  });
});

test("what an agent writes is what the editor can show: Markdown is converted by Pages, a body in another editor's structure is refused", async () => {
  await fixture(async ({ bound, client, caller }) => {
    const typed = typedActionClient(client);
    const agent: ActionCallContext = { ...caller, audience: "agent" };
    // Seen with MiniMax-M3: list and table nodes named the way another editor names them. Saved, it opened as an empty page.
    const foreign = { type: "doc" as const, content: [{ type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "项目创建于 9 月 28 日" }] }] }] }] };
    await assert.rejects(client.invoke(agent, actions.create, { title: "现状报告", body: foreign }),
      (error: unknown) => {
        assert.ok(error instanceof ActionError);
        assert.equal(error.code, "pages.invalid");
        assert.equal(error.text_key, "pages.error.body-format");
        assert.match(error.message, /bullet_list/);
        assert.match(error.message, /markdown/);
        return true;
      });
    assert.equal((await typed.invoke(caller, actions.list, {})).items.length, 0, "nothing was saved");
    const { document } = await typed.invoke(agent, actions.create, { markdown: "# Q4 plan 项目现状报告\n\n## 目标清单\n\n| 目标 | 状态 |\n| --- | --- |\n| 卡片测试 | 待开始 |\n\n- 进展一\n- 进展二" });
    assert.equal(document.title, "Q4 plan 项目现状报告", "the Markdown's own heading names the page");
    assert.equal((document.body.content?.[0] as { type?: string; attrs?: { level?: number }; content?: Array<{ text?: string }> })?.type, "heading");
    assert.equal((document.body.content?.[0] as { attrs?: { level?: number } })?.attrs?.level, 1);
    assert.equal((document.body.content?.[0] as { content?: Array<{ text?: string }> })?.content?.[0]?.text, "Q4 plan 项目现状报告");
    const types = JSON.stringify(document.body);
    for (const name of ["heading", "table", "bullet_list", "list_item"]) assert.match(types, new RegExp(`"type":"${name}"`));
    assert.match(types, /卡片测试/);
    const { document: updated } = await typed.invoke(agent, actions.update, { id: document.id, markdown: "## 下一步\n\n1. 补全目标定义", read_version: document.version });
    assert.match(JSON.stringify(updated.body), /"type":"ordered_list"/);
    await assert.rejects(client.invoke(agent, actions.update, { id: document.id, markdown: "x", body: foreign, read_version: updated.version }), { code: "pages.invalid" });
    // The person's own editor writes Pages' structure; its saves are not second-guessed.
    const own = await bound.invoke(actions.update, { id: document.id, body: body("我自己改的") });
    assert.match(JSON.stringify(own.document.body), /我自己改的/);
  });
});

test("rewriting a body from Markdown keeps the title the person gave; only a new document takes its title from the Markdown", async () => {
  await fixture(async ({ bound, caller, client }) => {
    const { document: titled } = await bound.invoke(actions.create, { title: "周会纪要" });
    const agent = bindActionClient(client, () => ({ ...caller, actor_id: "runtime:x", audience: "agent" }));
    for (const writer of [bound, agent]) {
      const current = (await bound.invoke(actions.get, { id: titled.id })).document;
      await writer.invoke(actions.update, { id: titled.id, read_version: current.version, markdown: "## 进展\n\n- 上线灰度\n" });
      assert.equal((await bound.invoke(actions.get, { id: titled.id })).document.title, "周会纪要");
    }
    const { document: fresh } = await bound.invoke(actions.create, { markdown: "# 来自 Markdown 的标题\n\n正文" });
    assert.equal(fresh.title, "来自 Markdown 的标题");
    assert.equal((fresh.body.content?.[0] as { type?: string; attrs?: { level?: number }; content?: Array<{ text?: string }> })?.type, "heading");
    assert.equal((fresh.body.content?.[0] as { content?: Array<{ text?: string }> })?.content?.[0]?.text, "来自 Markdown 的标题");

    // P0-34 (Dec 91): explicit title on create, update({ markdown }), and heading-only markdown never strip leading # H1.
    const { document: explicit } = await bound.invoke(actions.create, { title: "Q4 Plan", markdown: "# Executive Summary\n\nBody text" });
    assert.equal(explicit.title, "Q4 Plan");
    assert.equal((explicit.body.content?.[0] as { type?: string; attrs?: { level?: number }; content?: Array<{ text?: string }> })?.type, "heading");
    assert.equal((explicit.body.content?.[0] as { attrs?: { level?: number } })?.attrs?.level, 1);
    assert.equal((explicit.body.content?.[0] as { content?: Array<{ text?: string }> })?.content?.[0]?.text, "Executive Summary");
    assert.equal((explicit.body.content?.[1] as { type?: string; content?: Array<{ text?: string }> })?.content?.[0]?.text, "Body text");

    const { document: rewritten } = await bound.invoke(actions.update, { id: explicit.id, read_version: explicit.version, markdown: "# Chapter 1\n\nUpdated body" });
    assert.equal(rewritten.title, "Q4 Plan");
    assert.equal((rewritten.body.content?.[0] as { type?: string; attrs?: { level?: number }; content?: Array<{ text?: string }> })?.type, "heading");
    assert.equal((rewritten.body.content?.[0] as { attrs?: { level?: number } })?.attrs?.level, 1);
    assert.equal((rewritten.body.content?.[0] as { content?: Array<{ text?: string }> })?.content?.[0]?.text, "Chapter 1");
    assert.equal((rewritten.body.content?.[1] as { content?: Array<{ text?: string }> })?.content?.[0]?.text, "Updated body");

    const { document: onlyCreate } = await bound.invoke(actions.create, { title: "Only", markdown: "# Only Heading" });
    assert.equal(onlyCreate.body.content?.length, 1);
    assert.equal((onlyCreate.body.content?.[0] as { type?: string; attrs?: { level?: number }; content?: Array<{ text?: string }> })?.type, "heading");
    assert.equal((onlyCreate.body.content?.[0] as { attrs?: { level?: number } })?.attrs?.level, 1);
    assert.equal((onlyCreate.body.content?.[0] as { content?: Array<{ text?: string }> })?.content?.[0]?.text, "Only Heading");

    const { document: onlyUpdate } = await bound.invoke(actions.update, { id: onlyCreate.id, read_version: onlyCreate.version, markdown: "# Only Heading" });
    assert.equal(onlyUpdate.body.content?.length, 1);
    assert.equal((onlyUpdate.body.content?.[0] as { type?: string; attrs?: { level?: number }; content?: Array<{ text?: string }> })?.type, "heading");
    assert.equal((onlyUpdate.body.content?.[0] as { attrs?: { level?: number } })?.attrs?.level, 1);
    assert.equal((onlyUpdate.body.content?.[0] as { content?: Array<{ text?: string }> })?.content?.[0]?.text, "Only Heading");
  });
});

test("P1-57: create/update({ markdown }) preserves HTTPS images, #anchor and /path links, and aligns the 1M-char limit with body_from_markdown", async () => {
  await fixture(async ({ client, caller }) => {
    const typed = typedActionClient(client);
    const agent: ActionCallContext = { ...caller, audience: "agent" };
    const markdown = [
      "![arch](https://example.com/arch.png)",
      "",
      "See [jump](#sec) and [proj](/projects/p1) and [bad](javascript:alert(1)).",
      "",
      "| Col | Img |",
      "| --- | --- |",
      "| cell | ![thumb](https://example.com/thumb.png) |",
    ].join("\n");
    const { document } = await typed.invoke(agent, actions.create, { title: "Rich MD", markdown });
    const blocks = document.body.content as Array<{ type: string; attrs?: Record<string, unknown> }>;
    const image = blocks.find(block => block.type === "image");
    assert.ok(image, "HTTPS image becomes a native image block");
    assert.equal(image.attrs?.src, "https://example.com/arch.png");
    assert.equal(image.attrs?.alt, "arch");
    const serialized = JSON.stringify(document.body);
    assert.match(serialized, /"href":"#sec"/u);
    assert.match(serialized, /"href":"\/projects\/p1"/u);
    assert.doesNotMatch(serialized, /（#sec）|（\/projects\/p1）|javascript:/u);
    assert.match(serialized, /thumb\.png/u, "image inside a table cell is preserved as a safe link");

    const updated = await typed.invoke(agent, actions.update, {
      id: document.id,
      read_version: document.version,
      markdown: "![updated](https://example.com/v2.webp)\n\nRead [more](#top).",
    });
    const updatedBlocks = updated.document.body.content as Array<{ type: string; attrs?: Record<string, unknown> }>;
    assert.equal(updatedBlocks[0]?.type, "image");
    assert.equal(updatedBlocks[0]?.attrs?.src, "https://example.com/v2.webp");
    assert.match(JSON.stringify(updated.document.body), /"href":"#top"/u);

    // 350,000 CJK chars is 1,050,000 UTF-8 bytes (> 1 MB) but only 350,000 Unicode chars (<= 1,000,000).
    const cjk = "汉".repeat(350_000);
    const converted = await typed.invoke(caller, actions.bodyFromMarkdown, { markdown: cjk });
    assert.equal(converted.body.type, "doc");
    const largeDoc = await typed.invoke(agent, actions.create, { title: "Large CJK", markdown: cjk });
    assert.equal(largeDoc.document.body.type, "doc");
    const largeUpdated = await typed.invoke(agent, actions.update, {
      id: largeDoc.document.id,
      read_version: largeDoc.document.version,
      markdown: cjk,
    });
    assert.equal(largeUpdated.document.body.type, "doc");

    await assert.rejects(
      typed.invoke(agent, actions.create, { title: "Too long", markdown: "a".repeat(1_000_001) }),
      { code: "pages.body_too_large", text_key: "pages.error.markdown-too-large", text_args: { limit: 1_000_000 } },
    );
  });
});

test("Roadmap item 75 (保存合并): a body sent without block ids (Markdown, the assistant) meets the stored blocks in order, so a rewrite on an older read keeps the blocks another writer added or changed; a nested block holds no id", async () => {
  await fixture(async ({ bound }) => {
    type Block = { type: string; attrs?: { id?: string | null; copy_of?: string | null }; content?: Block[]; text?: string };
    const text = (block: Block): string => block.text ?? (block.content ?? []).map(text).join("");
    const blocks = (document: { body: { content?: readonly unknown[] } }) => (document.body.content as Block[]).map(block => ({ id: block.attrs?.id, copy_of: block.attrs?.copy_of ?? undefined, text: text(block) }));
    const paragraph = (value: string) => body(value).content[0];

    // Another writer adds a block after the read; the rewrite sends every block again and one more. The blocks it did not
    // change keep their ids instead of being dropped and written anew, and both added blocks stay.
    const { document: read } = await bound.invoke(actions.create, { title: "合并", markdown: "A\n\nB\n\nC" });
    const [a, b, c] = blocks(read);
    await bound.invoke(actions.update, { id: read.id, read_version: read.version, body: { type: "doc", content: [...read.body.content!, paragraph("E")] } });
    const rewritten = blocks((await bound.invoke(actions.update, { id: read.id, read_version: read.version, markdown: "A\n\nB\n\nC\n\nD" })).document);
    assert.deepEqual(rewritten.map(block => block.text), ["A", "B", "C", "E", "D"]);
    assert.deepEqual(rewritten.slice(0, 3).map(block => block.id), [a!.id, b!.id, c!.id]);
    assert.ok(rewritten[4]!.id && ![a, b, c].some(block => block!.id === rewritten[4]!.id), "a block that meets none gets a new id");

    // Another writer changes a block after the read; the rewrite sends it as it read it. It is not dropped as a block the
    // rewrite never sent: the rewrite's block stands in its place, and the other writer's follows as a marked copy.
    const { document: older } = await bound.invoke(actions.create, { title: "合并", markdown: "A\n\nB\n\nC" });
    const [, second] = blocks(older);
    const changed = { type: "doc" as const, content: (older.body.content as Block[]).map(block => block.attrs?.id === second!.id ? { ...paragraph("B elsewhere"), attrs: { id: second!.id } } : block) };
    await bound.invoke(actions.update, { id: older.id, read_version: older.version, body: changed });
    const kept = blocks((await bound.invoke(actions.update, { id: older.id, read_version: older.version, markdown: "A\n\nB\n\nC" })).document);
    assert.deepEqual(kept.map(block => [block.text, block.copy_of]), [["A", undefined], ["B", undefined], ["B elsewhere", second!.id], ["C", undefined]]);
    assert.equal(kept[1]!.id, second!.id);

    // Only top-level blocks say which block they are: a nested block's id and copy mark, however they came in, are cleared.
    const nested = { type: "doc" as const, content: [{ type: "blockquote", content: [{ ...paragraph("Quoted"), attrs: { id: "nested-id", copy_of: "nested-copy" } }] }] };
    const { document: quoted } = await bound.invoke(actions.create, { title: "引用", body: nested });
    const [quote] = quoted.body.content as Block[];
    assert.equal(typeof quote!.attrs?.id, "string");
    assert.deepEqual([quote!.content![0]!.attrs?.id ?? null, quote!.content![0]!.attrs?.copy_of ?? null], [null, null]);
  });
});

// ---- W4-2 (specs/context-program §21.10): 存为文档 is Pages' own creation entry -----------------------------------------------------
test("W4-2-06 W4-2-12: 存为文档 is declared on pages.create@1 with its own deterministic offers query, and the declarations check", () => {
  assert.equal(actions.create.capability_id, "pages.create");
  for (const action of Object.values(actions)) assert.ok(action.capability_id.startsWith("pages."), action.capability_id);
  const intake = actions.create.action.intake as PersonIntake;
  assert.deepEqual([intake.intake_id, intake.verb, intake.material_field, intake.effect, intake.prepare], ["document", "存为文档", "markdown", undefined, { capability_id: "pages.intake.offers" }]);
  assert.ok(intake.examples.length >= 1 && intake.examples.length <= 3);
  assert.equal(actions.create.action.undo?.capability_id, "pages.discard", "taken back by Pages' own undo, not by a platform rule");
  assert.equal(actions.intakeOffers.operation, "query");
  assert.deepEqual(inspectActionDeclarations([actions.create, actions.discard, actions.intakeOffers], undefined), []);
});

test("W4-2-06: the offer is the whole input of pages.create from the selection: title from the heading above or its first line, the source on the last line", async () => {
  await runWithLocale("zh", () => fixture(async ({ bound }) => {
    const offerOf = async (over: Record<string, unknown>, request = "req-1") => (await bound.invoke(actions.intakeOffers, selection(over, request))).offers;
    // Under a heading: the nearest heading names it; the text is the selection, then where it came from.
    const [under] = await offerOf({ heading_path: ["方案", "兼容性"] });
    assert.deepEqual([under!.offer_id, under!.title, under!.action], ["document", "存为文档", { capability_id: "pages.create" }]);
    const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
    const asDocument = (...blocks: unknown[]) => ({ type: "doc", content: [...blocks, paragraph("摘自「留存计划」")] });
    assert.deepEqual(under!.input, { title: "兼容性", body: asDocument(paragraph("接口先不改，只加一层适配。")), request_id: "req-1" });
    assert.deepEqual(under!.editable, ["title"]);
    const literal = "  # heading\n\n**/*.md  ";
    const [selected] = await offerOf({ targets: [{ kind: "text_range", role: "paragraph", text: literal }] }, "literal");
    assert.deepEqual(pagesBodyContent((await bound.invoke(actions.create, selected!.input as never)).document.body), asDocument(paragraph(literal)));
    // No heading: the selection's own first line, as written.
    const [plain] = await offerOf({ targets: [{ kind: "block", role: "list", text: "- 先做适配层\n- 再迁移调用方" }] });
    assert.equal((plain!.input as { title: string }).title, "- 先做适配层");
    // A selected heading is the title and stays a heading in the text.
    const [heading] = await offerOf({ granularity: "blocks", targets: [{ kind: "block", role: "heading", text: "兼容性" }, { kind: "block", role: "paragraph", text: "只加一层适配。" }] });
    assert.deepEqual(heading!.input, { title: "兼容性", body: asDocument({ ...paragraph("兼容性"), type: "heading", attrs: { level: 2 } }, paragraph("只加一层适配。")), request_id: "req-1" });
    // A long passage loses nothing: the whole first line is the title, every line is in the text, and Pages stores both as given.
    const longLine = `开头${"很".repeat(3000)}😀结尾`, longText = `${longLine}\n第二行 🟢\n\n第三段`;
    const [long] = await offerOf({ targets: [{ kind: "text_range", role: "paragraph", text: longText }] });
    assert.deepEqual(long!.input, { title: longLine, body: asDocument(paragraph(longText)), request_id: "req-1" });
    assert.doesNotMatch(long!.summary!, /太长/u);
    assert.equal((await bound.invoke(actions.create, long!.input as never)).document.title, longLine);
    // No document in a blank selection, a word, or whole objects.
    assert.deepEqual(await offerOf({ targets: [{ kind: "text_range", role: "paragraph", text: "   " }] }), []);
    assert.deepEqual(await offerOf({ granularity: "word" }), []);
    assert.deepEqual(await offerOf({ granularity: "objects" }), []);
  }));
});

test("W4-2-06: pages.create with a request id makes the document once; other content under the same request is refused; preparing needs the read permission", async () => {
  await fixture(async ({ bound, client, caller }) => {
    const [offer] = (await bound.invoke(actions.intakeOffers, selection({}, "x".repeat(160) + "first"))).offers;
    const first = await bound.invoke(actions.create, offer!.input as never);
    const again = await bound.invoke(actions.create, offer!.input as never);
    assert.equal(again.document.id, first.document.id, "the same request is the same document");
    // Only the call that made the document can take it back: the undo reads `creation_token`, which a retry does not carry.
    assert.equal(typeof first.creation_token, "string");
    assert.ok(first.creation_token!.length >= 32);
    assert.equal(again.creation_token, undefined);
    assert.equal((await bound.invoke(actions.list, {})).items.length, 1);
    assert.equal(first.document.title, "接口先不改，只加一层适配。");
    const [other] = (await bound.invoke(actions.intakeOffers, selection({}, "x".repeat(160) + "other"))).offers;
    assert.notEqual((await bound.invoke(actions.create, other!.input as never)).document.id, first.document.id);
    assert.equal((await bound.invoke(actions.list, {})).items.length, 2);
    await assert.rejects(bound.invoke(actions.create, { ...(offer!.input as object), body: body("别的内容") } as never), { code: "pages.unavailable", text_key: "pages.error.creation-changed" });
    // Without a request id, create behaves as it always did and issues a one-time creation token.
    const withoutId = await bound.invoke(actions.create, { title: "无请求号" });
    assert.equal(typeof withoutId.creation_token, "string");
    assert.ok(withoutId.creation_token!.length >= 32);
    assert.equal((await bound.invoke(actions.list, {})).items.length, 3);
    // A request whose document has been deleted since is not made again, and says so in create's own words.
    await bound.invoke(actions.delete, { id: first.document.id });
    await assert.rejects(bound.invoke(actions.create, offer!.input as never), { code: "pages.unavailable", text_key: "pages.error.creation-removed" });
    await assert.rejects(client.invoke({ ...caller, permissions: ["pages:write"] }, actions.intakeOffers, selection({})), { code: "actions.forbidden" });
  });
});

test("a retry preserves the latest document when keys are reordered or the source line changes language", async () => {
  await fixture(async ({ bound }) => {
    const created = await bound.invoke(actions.create, { title: "原题", body: body("原文"), request_id: "create" });
    const current = await bound.invoke(actions.update, { id: created.document.id, title: "我的修改" });
    const retry = await bound.invoke(actions.create, { body: { content: body("原文").content, type: "doc" }, title: "原题", request_id: "create" });
    assert.deepEqual(retry.document, current.document);
    assert.equal(retry.creation_token, undefined);
    const delivery = { title: "转交", body: "原文  一\r\n二\n\n\n三", source: "月报", url: "https://example.com/report", request_id: "handoff" };
    const first = await runWithLocale("zh", () => bound.invoke(content.receive, delivery));
    const item = { item_id: first.subject.id };
    const before = await runWithLocale("zh", () => bound.invoke(content.read, item));
    assert.ok(before.body.startsWith(delivery.body) && before.body.includes(delivery.url));
    const after = await runWithLocale("ja", () => bound.invoke(content.receive, delivery));
    assert.equal(after.subject.id, item.item_id);
    assert.equal((await bound.invoke(content.read, item)).body, before.body);
    await assert.rejects(bound.invoke(content.receive, { ...delivery, body: "不同正文" }), { code: "pages.unavailable" });
    assert.equal((await bound.invoke(actions.list, {})).items.length, 2);
  });
});

test("F-pm3-15: pages.create and pages.update reject non-integer or out-of-range heading levels for user and agent audiences", async () => {
  await fixture(async ({ bound, client, caller }) => {
    const agent: ActionCallContext = { ...caller, audience: "agent" };
    const { document } = await bound.invoke(actions.create, {
      title: "Valid headings",
      body: { type: "doc", content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "One" }] },
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Two" }] },
        { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Three" }] },
        { type: "heading", content: [{ type: "text", text: "Default" }] },
      ] },
    });
    for (const actor of [caller, agent]) {
      for (const level of ["1 bad", "r", "tml", 0, 4, 1e9, 1.5, null]) {
        const invalidBody = { type: "doc" as const, content: [{ type: "heading", attrs: { level }, content: [{ type: "text", text: "Bad" }] }] };
        await assert.rejects(client.invoke(actor, actions.create, { title: "Bad heading", body: invalidBody }), { code: "pages.invalid" });
        const nestedInvalid = { type: "doc" as const, content: [{ type: "blockquote", content: [{ type: "heading", attrs: { level }, content: [{ type: "text", text: "Nested" }] }] }] };
        await assert.rejects(client.invoke(actor, actions.update, { id: document.id, body: nestedInvalid, read_version: document.version }), { code: "pages.invalid" });
      }
    }
    assert.equal((await bound.invoke(actions.list, {})).items.length, 1);
  });
});

for (const mode of ["missing", "failure", "empty", "cancel", "edit", "delete", "success"] as const) {
  test(`Pages AI ${mode} returns real candidates or rejects without writing a placeholder; an edit meanwhile keeps both`, async () => {
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const prompts: string[] = [];
    const provider: HostCompleteText = async prompt => {
      prompts.push(prompt);
      if (mode === "failure") throw new Error("Fixture model failure");
      if (mode === "empty") return " ";
      if (mode !== "success") {
        enter();
        await released;
      }
      return "Actual candidate";
    };
    await fixture(async ({ home, bound, client, caller }) => {
      const { document } = await bound.invoke(actions.create, { body: body("Original") });
      const controller = new AbortController();
      const pending = client.invoke({ ...caller, signal: controller.signal }, actions.ai,
        { id: document.id, command: "rewrite", text: "Source selected text" });
      if (mode === "success") {
        assert.deepEqual(await pending, { text: "Actual candidate", command: "rewrite", style: undefined });
        assert.match(prompts[0]!, /Source selected text/);
        const translated = await bound.invoke(actions.ai, { id: document.id, command: "translate_new", text: "Original" });
        assert.equal("stub" in translated, false, "the result no longer carries the retired placeholder flag");
        assert.equal(translated.text, "Actual candidate");
        assert.equal((await bound.invoke(actions.list, {})).items.length, 1, "a candidate is returned, not saved as a document");
      } else {
        // A document edited or deleted while the model writes still returns the paid candidate (decision 70); nothing is written.
        const outcome = mode === "edit" || mode === "delete"
          ? pending.then(result => assert.deepEqual(result, { text: "Actual candidate", command: "rewrite", style: undefined }))
          : mode === "failure" ? assert.rejects(pending, (error: unknown) => {
            assert.ok(error instanceof ActionError);
            assert.equal(error.code, "plugin.model_failed");
            assert.equal(error.kind, "upstream");
            assert.ok(error.message.trim());
            assert.doesNotMatch(error.message, /Fixture model failure/);
            return true;
          })
          : assert.rejects(pending, mode === "missing" ? { code: "actions.model_required", recovery: "open_model_settings" }
            : mode === "empty" ? { code: "pages.invalid", text_key: "pages.error.no-text" }
            : { name: "AbortError" });
        if (!["missing", "failure", "empty"].includes(mode)) {
          await entered;
          if (mode === "cancel") controller.abort();
          else {
            const store = openPagesStore(home, "a");
            try {
              if (mode === "edit") store.update(document.id, { body: body("Concurrent edit") });
              else store.delete(document.id);
            } finally {
              store.close();
            }
          }
          release();
        }
        await outcome;
        assert.equal((await bound.invoke(actions.list, {})).items.length, mode === "delete" ? 0 : 1);
      }
      if (mode !== "delete") {
        assert.deepEqual(pagesBodyContent((await bound.invoke(actions.get, { id: document.id })).document.body), body(mode === "edit" ? "Concurrent edit" : "Original"));
      }
    }, mode === "missing" ? null : provider);
  });
}

test("S-agent-undo a deleted document comes back once with its comments and folder", async () => {
  await fixture(async ({ bound }) => {
    const { folder } = await bound.invoke(actions.createFolder, { title: "资料" });
    const { document } = await bound.invoke(actions.create, { title: "草稿", body: body("原文"), folder_id: folder.id, starred: true });
    await bound.invoke(pagesCommentActions.append, { page_id: document.id, thread_id: "thread-1", request_id: "comment-1", body: "留着" });
    const comments = await bound.invoke(pagesCommentActions.list, { page_id: document.id });
    const gone = await bound.invoke(actions.delete, { id: document.id });
    await assert.rejects(bound.invoke(actions.get, { id: document.id }), { code: "pages.not_found" });
    const undo = undoInput(actions.delete, actions.restore, gone);
    const { version, ...back } = (await bound.invoke(actions.restore, undo)).document, { version: before, ...was } = document;
    assert.deepEqual([back, version], [was, before + 1]);
    assert.deepEqual(await bound.invoke(pagesCommentActions.list, { page_id: document.id }), comments);
    await assert.rejects(bound.invoke(actions.restore, undo), { code: "pages.not_found" });
  });
});

test("S-agent-undo an import, an extraction and a handed-in document are taken back whole, or not at all once one of them changed", async () => {
  await fixture(async ({ bound }) => {
    const titles = async () => (await bound.invoke(actions.list, {})).items.map(item => item.title).sort(), conflict = { code: "pages.conflict" };
    const asked = (request_id: string) => ({ request_id, request_hash: request_id, documents: [{ title: request_id + " 一", body: body("一") }, { title: request_id + " 二", body: body("二") }] });
    const first = await bound.invoke(actions.importDocuments, asked("import-1"));
    assert.equal((await bound.invoke(actions.importDocuments, asked("import-1"))).undo, undefined, "a retry made nothing");
    await bound.invoke(actions.revertBatch, undoInput(actions.importDocuments, actions.revertBatch, first));
    assert.deepEqual(await titles(), []);
    const second = await bound.invoke(actions.importDocuments, asked("import-2"));
    await bound.invoke(actions.update, { id: second.documents[1]!.id, title: "改过" });
    await assert.rejects(bound.invoke(actions.revertBatch, undoInput(actions.importDocuments, actions.revertBatch, second)), conflict);
    assert.equal((await titles()).length, 2, "none of them went");

    const kept = await bound.invoke(content.receive, { title: "交来的", body: "一", request_id: "hand-1" }), taken = await bound.invoke(content.receive, { title: "又交来的", body: "二", request_id: "hand-2" });
    await bound.invoke(actions.update, { id: kept.subject.id, title: "接着写" });
    await assert.rejects(bound.invoke(actions.discardUntouched, undoInput(content.receive, actions.discardUntouched, kept)), conflict);
    await bound.invoke(actions.discardUntouched, undoInput(content.receive, actions.discardUntouched, taken));
    assert.ok(!(await titles()).includes("又交来的"));
  });
});

test("S-agent-undo a new folder and a folder's name are taken back only while nobody changed or used it", async () => {
  await fixture(async ({ bound }) => {
    const conflict = { code: "pages.conflict" }, made = await bound.invoke(actions.createFolder, { title: "资料" });
    const renamed = await bound.invoke(actions.updateFolder, { id: made.folder.id, title: "素材" });
    const back = await bound.invoke(actions.restoreFolder, undoInput(actions.updateFolder, actions.restoreFolder, renamed));
    assert.equal(back.folder.title, "资料");
    assert.equal((await bound.invoke(actions.updateFolder, { id: made.folder.id, title: "资料" })).previous, undefined, "nothing changed");
    const used = await bound.invoke(actions.createFolder, { title: "用着的" });
    await bound.invoke(actions.create, { title: "在里面", folder_id: used.folder.id });
    await assert.rejects(bound.invoke(actions.deleteFolder, undoInput(actions.createFolder, actions.deleteFolder, used)), conflict);
    const empty = await bound.invoke(actions.createFolder, { title: "空的" });
    await bound.invoke(actions.deleteFolder, undoInput(actions.createFolder, actions.deleteFolder, empty));
    assert.deepEqual((await bound.invoke(actions.folders, {})).items.map(item => item.title).sort(), ["用着的", "资料"].sort());
  });
});
