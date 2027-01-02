import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixedVersionRows, openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { IMPORTED_DOCUMENT_TYPE } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { artifactsActions, libraryBodyUuid } from "@molis-ai/molis-work-module-artifacts";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { pagesActions, pagesManifest, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import type { ProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { pagesBodyContent, type PagesRecord } from "@molis-ai/molis-work-plugin-pages/contract";

import { openTestHome } from "./fixtures/test-home.js";
import { openPagesStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
/** Pages as the Home Runtime runs it in one project (W5-01-PAGES-04): the publication is the plugin's, the 成果库 the project's. */
async function fixture(t: TestContext) {
  const f = await openTestHome(t), project = await f.createProject("Pages publication", [builtinPluginUuid("pages")]);
  const ref = project.reference, caller = { ...await f.host.localPersonContext(ref), actor_id: "owner" }, client = typedActionClient(f.host.actionClient(ref));
  return { home: f.home, host: f.host, web: f.web, createProject: f.createProject, origin: f.origin, controlToken: f.controlToken, ref, projectId: project.project_id, caller, client, bound: bindActionClient(client, () => caller) };
}

/** What the project's 成果库 lists of a document's fixed versions, oldest first. */
const listed = async (f: Awaited<ReturnType<typeof fixture>>, id: string) => {
  const { versions } = await f.bound.invoke(artifactsActions.browser, { reference: null, supported_types: [] });
  return versions.filter(version => version.origin.kind === "pinned" && version.origin.subject.id === id).sort((a, b) => a.version - b.version);
};
/** The 成果库's own preview of one version, which reads it from Pages. */
const previewOf = async (f: Awaited<ReturnType<typeof fixture>>, version_uuid: string) => {
  const { selected } = await f.bound.invoke(artifactsActions.read, { reference: { version_uuid }, supported_types: [] });
  return (await f.bound.invoke(pagesActions.artifactPreview, { artifact: selected! })).data;
};
const alterLibrary = (f: Awaited<ReturnType<typeof fixture>>, sql: string) => {
  const db = openPartitionLibraryDatabase(f.home, f.projectId, PAGES_PLUGIN_ID);
  try { db.exec(sql); } finally { db.close(); }
};
const blobsOf = (home: string) => readdirSync(join(home, "blobs"), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).length;

test("an unnamed document keeps its empty title when pinned, and is still listed", async t => {
  const f = await fixture(t);
  const { document } = await f.bound.invoke(pagesActions.create, { markdown: "本文" });
  const pinned = await f.bound.invoke(pagesActions.artifactPin, { subject_id: document.id });
  assert.equal((await f.bound.invoke(pagesActions.get, { id: document.id })).document.title, "");
  const [version] = await listed(f, document.id);
  assert.equal(version!.version_uuid, pinned.artifact.version_uuid);
  assert.ok(version!.title, "the 成果库 shows it under a readable name");
});

test("a pin keeps the version with Pages and leaves the document's own row as it was", async t => {
  const f = await fixture(t);
  const before = (await f.bound.invoke(pagesActions.create, { title: "Approved", body: body("Approved text") })).document;
  const pinned = await f.bound.invoke(pagesActions.artifactPin, { subject_id: before.id });
  const after = (await f.bound.invoke(pagesActions.get, { id: before.id })).document;
  assert.deepEqual(after, { ...before, fixed_ordinal: 1 }, "neither its revision nor its time changed");
  const [version] = await listed(f, before.id);
  assert.deepEqual([version!.content_kind, version!.payload, version!.content_ref], ["reference", null, pinned.artifact.version_uuid], "the 成果库 only points at it");
  assert.match(await previewOf(f, pinned.artifact.version_uuid), /# Approved[\s\S]*Approved text/u);
  await f.bound.invoke(pagesActions.update, { id: before.id, title: "Edited", body: body("Edited text") });
  assert.match(await previewOf(f, pinned.artifact.version_uuid), /Approved text/u, "an edit never reaches a fixed version");
});

test("the version's text reaches whoever reads it through the 成果库: an assistant's context, a search, an export", async t => {
  const f = await fixture(t);
  const id = (await f.bound.invoke(pagesActions.create, { title: "Findable", body: body("A sentence only this version holds") })).document.id;
  const { artifact } = await f.bound.invoke(pagesActions.artifactPin, { subject_id: id });
  await f.bound.invoke(pagesActions.update, { id, body: body("Rewritten since") });
  const context = await f.bound.invoke(artifactsActions.subject, { subject_id: artifact.version_uuid });
  assert.match(context.content, /A sentence only this version holds/u);
  assert.doesNotMatch(context.content, /"type":"paragraph"/u, "as the document reads, not the editor's structure");
  const entries = (await f.bound.invoke(artifactsActions.searchEntries, { cursor: null, limit: 50 })).entries;
  assert.match(entries.find(entry => entry.subject.id === artifact.version_uuid)!.summary, /A sentence only this version holds/u);
  const exported = JSON.parse((await f.bound.invoke(artifactsActions.export, { reference: artifact })).content);
  assert.deepEqual([exported.payload.title, pagesBodyContent(exported.payload.body)], ["Findable", body("A sentence only this version holds")]);
  const read = (with_content?: boolean) => f.bound.invoke(artifactsActions.read, { reference: artifact, ...(with_content ? { with_content } : {}) });
  assert.equal((await read()).selected!.payload, null, "a read that only asks what it is opens no content");
  assert.equal((await read(true)).selected!.payload !== null, true);
});

test("pinning unchanged content answers the same version; changed content is the next one", async t => {
  const f = await fixture(t);
  const id = (await f.bound.invoke(pagesActions.create, { title: "Draft", body: body("One") })).document.id;
  const first = await f.bound.invoke(pagesActions.artifactPin, { subject_id: id });
  const again = await f.bound.invoke(pagesActions.artifactPin, { subject_id: id });
  assert.deepEqual([again.artifact, again.ordinal, again.recovered], [first.artifact, 1, true]);
  // Starring it is no change to what the version holds.
  await f.bound.invoke(pagesActions.update, { id, starred: true });
  assert.deepEqual((await f.bound.invoke(pagesActions.artifactPin, { subject_id: id })).artifact, first.artifact);
  await f.bound.invoke(pagesActions.update, { id, body: body("Two") });
  const second = await f.bound.invoke(pagesActions.artifactPin, { subject_id: id });
  assert.deepEqual([second.ordinal, second.recovered], [2, false]);
  // Back to the first text: it differs from the newest version, so it is a version of its own.
  await f.bound.invoke(pagesActions.update, { id, body: body("One") });
  assert.equal((await f.bound.invoke(pagesActions.artifactPin, { subject_id: id })).ordinal, 3);
  assert.equal((await listed(f, id)).length, 3);
  assert.equal(blobsOf(f.home), 3, "one set of bytes each, none kept twice");
});

test("a record that cannot be written leaves the document, its versions and the library as they were, and a fresh pin takes what it says then", async t => {
  const f = await fixture(t);
  const original = (await f.bound.invoke(pagesActions.create, { title: "Original title", body: body("Original body"), goal_id: "original-goal" })).document;
  alterLibrary(f, "CREATE TRIGGER fail_fix BEFORE INSERT ON molis_fixed_versions BEGIN SELECT RAISE(ABORT, 'fixture record write interrupted'); END");
  await assert.rejects(f.bound.invoke(pagesActions.artifactPin, { subject_id: original.id }), /fixture record write interrupted/u);
  const afterFailure = (await f.bound.invoke(pagesActions.get, { id: original.id })).document;
  assert.deepEqual(afterFailure, original);
  assert.equal(afterFailure.goal_id, "original-goal");
  assert.equal(afterFailure.version, original.version);
  assert.deepEqual(await listed(f, original.id), []);
  assert.equal(blobsOf(f.home), 0, "its bytes do not stay behind");
  alterLibrary(f, "DROP TRIGGER fail_fix");
  await f.bound.invoke(pagesActions.update, { id: original.id, title: "New draft title", body: body("Later draft edits") });
  await f.host.closeProject(f.ref);
  const fresh = { ...await f.host.localPersonContext(f.ref), actor_id: f.caller.actor_id };
  const result = await bindActionClient(f.client, () => fresh).invoke(pagesActions.artifactPin, { subject_id: original.id });
  assert.deepEqual([result.ordinal, result.recovered], [1, false]);
  const kept = await f.host.withProject(f.ref, ({ artifacts }) => artifacts.query.getArtifactVersion(f.ref.project_id, result.artifact));
  assert.equal(kept?.title, "New draft title");
  assert.deepEqual(pagesBodyContent(JSON.parse(new TextDecoder().decode(openAssetBlobStore(f.home).bytesSync(result.artifact.version_uuid))).body), body("Later draft edits"));
});

test("a version the 成果库 missed is picked up from Pages the next time the library is opened", async t => {
  const f = await fixture(t);
  const id = (await f.bound.invoke(pagesActions.create, { title: "Missed", body: body("Kept") })).document.id;
  await f.host.withProject(f.ref, ({ store }) => store.db.exec("CREATE TRIGGER fail_index BEFORE INSERT ON artifact_versions BEGIN SELECT RAISE(ABORT, 'fixture index write interrupted'); END"));
  const pinned = await f.bound.invoke(pagesActions.artifactPin, { subject_id: id });
  assert.equal(pinned.ordinal, 1, "the version is Pages' own; the index is told after");
  await f.host.withProject(f.ref, ({ store }) => store.db.exec("DROP TRIGGER fail_index"));
  assert.deepEqual((await listed(f, id)).map(version => version.version_uuid), [pinned.artifact.version_uuid]);
});

test("who fixed a version is recorded, and it belongs to the person whoever did", async t => {
  const f = await fixture(t);
  const id = (await f.bound.invoke(pagesActions.create, { title: "Shared", body: body("One") })).document.id;
  await f.client.invoke({ ...f.caller, actor_id: "another-actor" }, pagesActions.artifactPin, { subject_id: id });
  await f.bound.invoke(pagesActions.update, { id, body: body("Two") });
  await f.bound.invoke(pagesActions.artifactPin, { subject_id: id });
  const authors = async () => (await listed(f, id)).map(version => [version.created_by, version.owner_actor_id]);
  const expected = [["another-actor", LOCAL_PERSON_ACTOR_ID], ["owner", LOCAL_PERSON_ACTOR_ID]];
  assert.deepEqual(await authors(), expected);
  // The index lost: rebuilt from Pages, it says the same.
  await f.host.withProject(f.ref, ({ store }) => store.db.exec("DELETE FROM artifact_versions; DELETE FROM artifacts"));
  assert.deepEqual(await authors(), expected);
});

test("a pin leaves the document's own row as it was, its Goal included", async t => {
  const f = await fixture(t);
  const before = (await f.bound.invoke(pagesActions.create, { title: "For a Goal", body: body("Text"), goal_id: "goal-1" })).document;
  await f.bound.invoke(pagesActions.artifactPin, { subject_id: before.id });
  assert.deepEqual((await f.bound.invoke(pagesActions.get, { id: before.id })).document, { ...before, fixed_ordinal: 1 });
});

test("AC-T3-01 AC-T3-02 AC-T3-03 AC-T3-04: Pages compares exact fixed versions in either direction through the action and protected route", async t => {
  const f = await fixture(t);
  const id = (await f.bound.invoke(pagesActions.create, { title: "Original title",
    markdown: "Original A\n\n# Keep this heading\n\nRemoved B\n\nKeep this paragraph" })).document.id;
  const pin = () => f.bound.invoke(pagesActions.artifactPin, { subject_id: id });
  const compare = (before: string, after: string) => f.bound.invoke(pagesActions.artifactDiff, { id, before_version: before, after_version: after });
  const first = await pin(), left = first.artifact.version_uuid;
  await f.bound.invoke(pagesActions.update, { id, markdown: "Edited A\n\n# Keep this heading\n\nKeep this paragraph\n\nNew C" });
  const second = await pin(), right = second.artifact.version_uuid;
  await f.bound.invoke(pagesActions.update, { id, title: "Revised title" });
  const pinned = await f.bound.invoke(pagesActions.versions, { id, page_size: 1 });
  assert.deepEqual(pinned.items, [{ version_uuid: right, ordinal: 2 }]);
  assert.ok(pinned.next_cursor);
  const third = await pin(), latest = third.artifact.version_uuid;
  await f.bound.invoke(pagesActions.update, { id, title: "Unpublished draft", markdown: "Unpublished edits" });
  assert.deepEqual(await f.bound.invoke(pagesActions.versions, { id, cursor: pinned.next_cursor }), { items: [{ version_uuid: left, ordinal: 1 }], next_cursor: null });
  const choices = [{ version_uuid: latest, ordinal: 3 }, { version_uuid: right, ordinal: 2 }, { version_uuid: left, ordinal: 1 }];
  assert.deepEqual(await f.bound.invoke(pagesActions.versions, { id }), { items: choices, next_cursor: null });

  const diff = await compare(left, right);
  assert.equal(diff.identical, false);
  assert.equal(diff.title_changed, false);
  assert.deepEqual(diff.summary, { equal: 2, modified: 1, added: 1, removed: 1 });
  assert.deepEqual(diff.paragraphs.map(entry => [entry.kind, entry.before_index, entry.after_index, entry.before_text, entry.after_text]), [
    ["modified", 1, 1, "Original A", "Edited A"],
    ["equal", 2, 2, "# Keep this heading", "# Keep this heading"],
    ["removed", 3, null, "Removed B", null],
    ["equal", 4, 3, "Keep this paragraph", "Keep this paragraph"],
    ["added", null, 4, null, "New C"],
  ]);
  const reverse = await compare(latest, right);
  assert.equal(reverse.identical, false);
  assert.equal(reverse.title_changed, true);
  assert.deepEqual([reverse.before_title, reverse.after_title], ["Revised title", "Original title"]);
  assert.deepEqual(reverse.summary, { equal: 4, modified: 0, added: 0, removed: 0 });

  await assert.rejects(compare(right, right), { code: "pages.invalid" });
  const foreign = (await f.bound.invoke(pagesActions.create, { title: "Other", body: body("unrelated") })).document;
  const otherPin = await f.bound.invoke(pagesActions.artifactPin, { subject_id: foreign.id });
  await assert.rejects(compare(right, otherPin.artifact.version_uuid), { code: "pages.not_found" });
  const other = await f.createProject("Outside the document's project", [builtinPluginUuid("pages")]);
  const caller = await f.host.localPersonContext(other.reference);
  await assert.rejects(f.host.actionClient(other.reference).invoke(caller, pagesActions.artifactDiff,
    { id, before_version: left, after_version: right }), { code: "pages.not_found" });

  const url = f.origin + "/projects/" + f.projectId + "/api/plugins/" + pagesManifest.plugin_uuid + "/pages/" + id + "/versions/diff";
  const response = await fetch(url + "?before=" + left + "&after=" + right);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), diff);
  const badVersion = await fetch(url + "?before=1&after=" + right);
  assert.equal(badVersion.status, 400);
  assert.equal((await badVersion.json()).code, "pages.invalid");
  const wrongProject = await fetch(url + "?before=" + left + "&after=" + right + "&project_id=" + other.project_id);
  assert.equal(wrongProject.status, 403);
  assert.equal((await wrongProject.json()).code, "actions.scope_mismatch");
  // Archiving a version in the 成果库 is the library's own fact: the document still lists and compares the versions Pages keeps.
  await f.host.withProject(f.ref, ({ artifacts }: ProjectVersionStores) => artifacts.commands.archiveVersion({
    project_id: f.projectId, actor_id: LOCAL_PERSON_ACTOR_ID, version_uuid: second.artifact.version_uuid,
  }));
  assert.deepEqual(await f.bound.invoke(pagesActions.versions, { id }), { items: choices, next_cursor: null });

  // Let the third pin arrive with an earlier clock, as on another offline device.
  const db = openPartitionLibraryDatabase(f.home, f.projectId, PAGES_PLUGIN_ID);
  try {
    db.prepare("UPDATE molis_fixed_versions SET fixed_at=? WHERE version_uuid=?").run("2000-01-01T00:00:00.000Z", latest);
    fixedVersionRows(db).renumber("pages_document", id);
    const reordered = await f.bound.invoke(pagesActions.versions, { id, cursor: pinned.next_cursor });
    assert.deepEqual(reordered.items.map(row => row.version_uuid), [left, latest]);
    assert.deepEqual(await compare(left, right), diff, "the same selection compares the same content after renumbering");
    db.prepare("UPDATE molis_fixed_versions SET withdrawn_at=fixed_at WHERE version_uuid=?").run(left);
    await assert.rejects(compare(left, right), { code: "pages.not_found" });
  } finally { db.close(); }
});

test("AC-T3-01: a large version pair uses positional comparison, skips empty placeholders and keeps original block indexes", async t => {
  const f = await fixture(t);
  const makeBody = (edit: string) => ({ type: "doc" as const, content: [
    { type: "paragraph" },
    ...Array.from({ length: 449 }, (_, index) => body(index === 2 ? edit : `Paragraph ${index + 1}`).content[0]),
  ] });
  const id = (await f.bound.invoke(pagesActions.create, { title: "Long draft", body: makeBody("Original block") })).document.id;
  const left = (await f.bound.invoke(pagesActions.artifactPin, { subject_id: id })).artifact.version_uuid;
  await f.bound.invoke(pagesActions.update, { id, body: makeBody("Revised block") });
  const right = (await f.bound.invoke(pagesActions.artifactPin, { subject_id: id })).artifact.version_uuid;
  const diff = await f.bound.invoke(pagesActions.artifactDiff, { id, before_version: left, after_version: right });
  assert.deepEqual(diff.summary, { equal: 448, modified: 1, added: 0, removed: 0 });
  assert.deepEqual(diff.paragraphs[2], { kind: "modified", before_index: 4, after_index: 4, block_kind: "paragraph", before_text: "Original block", after_text: "Revised block" });
});

test("QEA-69: a committed publication with a lost HTTP reply reads back the actual fixed version and body without duplicating", async t => {
  const f = await fixture(t);
  const pageRoute = (id: string, tail = "") => `/projects/${f.projectId}/api/plugins/${pagesManifest.plugin_uuid}/pages/${id}${tail}`;

  // Case 1: another writer updates the document before a pin; the pin fixes the latest body and a subsequent title save keeps it.
  const concurrent = (await f.bound.invoke(pagesActions.create, { title: "Original document", body: body("Original body") })).document;
  await f.web.post(pageRoute(concurrent.id), { title: "Other writer", body: body("Other writer body") });
  const pinnedNow = await f.web.post<{ ordinal: number }>(pageRoute(concurrent.id, "/pin"), {});
  assert.equal(pinnedNow.ordinal, 1, "publication is not refused because another writer saved meanwhile");
  await f.web.post(pageRoute(concurrent.id), { title: "My draft saved beside the other writer's body" });
  const afterConcurrent = (await f.web.get<{ document: PagesRecord }>(pageRoute(concurrent.id))).document;
  assert.equal(afterConcurrent.title, "My draft saved beside the other writer's body");
  assert.deepEqual(pagesBodyContent(afterConcurrent.body), body("Other writer body"), "later title save does not overwrite the other writer's body");
  assert.equal(afterConcurrent.fixed_ordinal, 1);

  // Case 2: POST /pin commits on the server, then the HTTP reply is lost before reaching the client.
  // The recovery read-back (`GET /pages/:id`) returns the actual fixed version and body without creating a duplicate pin.
  const doc = (await f.bound.invoke(pagesActions.create, { title: "Original document", body: body("Original body") })).document;
  let publicationLost = false;
  const sendPinWithLostReply = async () => {
    await f.web.post(pageRoute(doc.id, "/pin"), {});
    publicationLost = true;
    throw new Error("fixture publication reply lost");
  };
  await assert.rejects(sendPinWithLostReply(), /fixture publication reply lost/u);
  assert.equal(publicationLost, true);

  // Read back the actual committed document over HTTP instead of re-posting /pin.
  const readBack = (await f.web.get<{ document: PagesRecord }>(pageRoute(doc.id))).document;
  assert.equal(readBack.fixed_ordinal, 1);
  assert.deepEqual(pagesBodyContent(readBack.body), body("Original body"));
  const versionsAfterLostReply = await listed(f, doc.id);
  assert.equal(versionsAfterLostReply.length, 1, "committed publication created exactly one fixed version");

  // Subsequent edit lands cleanly on the read-back version without duplicating or resetting the fixed version.
  const edited = (await f.web.post<{ document: PagesRecord }>(pageRoute(doc.id), { title: "After publication" })).document;
  assert.equal(edited.title, "After publication");
  assert.equal(edited.fixed_ordinal, 1);
  assert.deepEqual(pagesBodyContent(edited.body), body("Original body"));
  const versionsAfterEdit = await listed(f, doc.id);
  assert.equal(versionsAfterEdit.length, 1, "no duplicate fixed version was created");
});

test("a version this project did not hear of is found by its UUID and by search, without the library being opened first", async t => {
  const f = await fixture(t);
  const id = (await f.bound.invoke(pagesActions.create, { title: "Arrived elsewhere", body: body("Kept words") })).document.id;
  // Nothing tells the index, as when the record comes from another device or with a document that moved here.
  await f.host.withProject(f.ref, ({ store }) => store.db.exec("CREATE TRIGGER fail_index BEFORE INSERT ON artifact_versions BEGIN SELECT RAISE(ABORT, 'fixture index write interrupted'); END"));
  const { artifact } = await f.bound.invoke(pagesActions.artifactPin, { subject_id: id });
  await f.host.withProject(f.ref, ({ store }) => store.db.exec("DROP TRIGGER fail_index"));
  const subject = await f.bound.invoke(artifactsActions.subject, { subject_id: artifact.version_uuid });
  assert.equal(subject.title, "Arrived elsewhere");
  const { entries } = await f.bound.invoke(artifactsActions.searchEntries, { cursor: null, limit: 50 });
  assert.ok(entries.some(entry => entry.subject.id === artifact.version_uuid));
});

test("where a device stands in a shared room is left out of a fixed version, so the same text is still the same version", async t => {
  const f = await fixture(t);
  const id = (await f.bound.invoke(pagesActions.create, { title: "Shared room", body: body("Same words") })).document.id;
  // Only a change of the text is saved, with where the room was then.
  // As the editor sends it: the block keeps its identity through both edits.
  const save = async (text: string, room_checkpoint: string) => {
    const [block] = (await f.bound.invoke(pagesActions.get, { id })).document.body.content as { attrs?: object }[];
    const { document } = await f.bound.invoke(pagesActions.update, { id, body: { type: "doc", content: [{ ...block, content: [{ type: "text", text }] }], room_checkpoint } });
    assert.equal(document.body.room_checkpoint, room_checkpoint);
  };
  await save("Typed together", "op-1");
  const first = await f.bound.invoke(pagesActions.artifactPin, { subject_id: id });
  await save("Typed further", "op-2");
  await save("Typed together", "op-3");
  const again = await f.bound.invoke(pagesActions.artifactPin, { subject_id: id });
  assert.deepEqual([again.artifact, again.recovered], [first.artifact, true]);
  const { selected } = await f.bound.invoke(artifactsActions.read, { reference: first.artifact, with_content: true });
  assert.equal(Object.hasOwn((selected!.payload as unknown as { body: object }).body, "room_checkpoint"), false);
  // P1-09: artifactCompare strips room_checkpoint identically so collab documents do NOT falsely report "source changed".
  const compared = await f.bound.invoke(pagesActions.artifactCompare, { artifact: selected! });
  assert.equal(compared.state, "same", "collab document with room_checkpoint matches its pinned version");

  // P1-09: pinning an untitled document stores empty title "" in the fixed content (never a localized placeholder), while preview still renders a display title.
  const untitledId = (await f.bound.invoke(pagesActions.create, { title: "", body: body("Untitled body") })).document.id;
  const untitledPin = await f.bound.invoke(pagesActions.artifactPin, { subject_id: untitledId });
  const untitledRead = await f.bound.invoke(artifactsActions.read, { reference: untitledPin.artifact, with_content: true });
  assert.equal((untitledRead.selected!.payload as unknown as { title: string }).title, "", "pinned untitled document stores empty title in fixed version payload");
  assert.match(await previewOf(f, untitledPin.artifact.version_uuid), /^# .+\n\nUntitled body/u, "preview falls back to localized display title");

  // P1-09: artifactContinue on an untitled Pages fixed version stores empty title "" and is idempotent on request_id.
  const untitledContinued = await f.bound.invoke(pagesActions.artifactContinue, { artifact: untitledRead.selected!, request_id: "req-pages-untitled-1" });
  assert.equal((await f.bound.invoke(pagesActions.get, { id: untitledContinued.open.id })).document.title, "", "continued untitled Pages version stores empty title");

  // P1-09: artifactContinue on an imported file is idempotent on request_id (case-normalized). An imported file is a body the 成果库 keeps
  // itself (batch 111-3b), and the version arrives as the 成果库's read answers it: the reference, with its body read into `payload`.
  const importedUuid = randomUUID();
  const imported = {
    ...selected!,
    version_uuid: importedUuid,
    artifact_type_id: IMPORTED_DOCUMENT_TYPE,
    schema_version: 1,
    availability: "available" as const,
    content_kind: "reference" as const,
    content_ref: libraryBodyUuid(f.projectId, importedUuid),
    payload: { content: "Imported body", format: "markdown" },
    title: "notes",
  };
  const firstCopy = await f.bound.invoke(pagesActions.artifactContinue, { artifact: imported, request_id: "REQ-IMPORT-IDEM-1" });
  const secondCopy = await f.bound.invoke(pagesActions.artifactContinue, { artifact: imported, request_id: "req-import-idem-1" });
  assert.equal(secondCopy.open.id, firstCopy.open.id, "retrying imported-file continue with same request_id returns the same document");
});

test("W5-01-PAGES-02 Host 路由里的项目与 query/body 不一致时，发布在写入前失败", async t => {
  const f = await fixture(t);
  const second = await f.createProject("项目 B", [PAGES_PLUGIN_ID]);
  const headers = (key: string): HeadersInit => ({
    origin: f.origin,
    "content-type": "application/json",
    "x-molis-work-control-token": f.controlToken,
    "x-molis-work-idempotency-key": key,
  });
  const base = `${f.origin}/projects/${f.projectId}/api/plugins/${PAGES_PLUGIN_ID}/pages`;
  const created = await fetch(`${base}?project_id=${f.projectId}`, {
    method: "POST",
    headers: headers("pages-create-a"),
    body: JSON.stringify({ project_id: f.projectId, title: "只属于 A" }),
  });
  assert.equal(created.status, 200);
  const page = (await created.json() as { document: { id: string; version: number; fixed_ordinal: number } }).document;

  const mismatched = await fetch(`${base}/${page.id}/pin?project_id=${second.project_id}`, {
    method: "POST",
    headers: headers("pages-pin-mismatch"),
    body: JSON.stringify({ project_id: second.project_id }),
  });
  const mismatchBody = await mismatched.json() as { code?: string };
  assert.equal(mismatched.status, 403);
  assert.equal(mismatchBody.code, "actions.scope_mismatch");

  const split = await fetch(`${base}/${page.id}/pin?project_id=${f.projectId}`, {
    method: "POST",
    headers: headers("pages-pin-split"),
    body: JSON.stringify({ project_id: second.project_id }),
  });
  const splitBody = await split.json() as { code?: string };
  assert.equal(split.status, 403);
  assert.equal(splitBody.code, "actions.scope_mismatch");

  const pages = openPagesStore(f.home, f.projectId);
  try {
    const stored = pages.get(page.id);
    assert.equal(stored.version, page.version);
    assert.equal(stored.fixed_ordinal, 0);
    const library = openPartitionLibraryDatabase(f.home, f.projectId, PAGES_PLUGIN_ID);
    try { assert.deepEqual(library.prepare("SELECT version_uuid FROM molis_fixed_versions WHERE object_id = ?").all(page.id), []); }
    finally { library.close(); }
  } finally {
    pages.close();
  }
  const elsewhere = openPagesStore(f.home, second.project_id);
  try { assert.equal(elsewhere.list().some(item => item.id === page.id), false, "the other project's library holds none of it"); }
  finally { elsewhere.close(); }
  for (const [ref, projectId] of [[f.ref, f.projectId], [second.reference, second.project_id]] as const) {
    const rows = await f.host.withProject(ref, ({ artifacts }) =>
      artifacts.query.listArtifacts(projectId).filter(row => row.origin.kind === "pinned" && row.origin.subject.id === page.id));
    assert.deepEqual(rows, []);
  }
});
