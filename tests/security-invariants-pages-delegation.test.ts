import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { extractActionDelegation, inspectActionDeclarations, parsePluginManifest, ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { actionDelegationMatches } from "@molis-ai/molis-work-service-agent-host/testing";
import type { AgentActionDelegationScope } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createPagesActionHandlers, pagesActions, pagesManifest, PagesStore, PAGES_DATABASE, PAGES_ACTIONS, PAGES_ACTION_PERMISSIONS, PAGES_SUBJECT_KIND, PAGES_FOLDER_KIND, type PagesSql } from "@molis-ai/molis-work-plugin-pages";
import { pagesBodyContent } from "@molis-ai/molis-work-plugin-pages/contract";
import { goalsDeliverableActions, goalsArtifactInputActions } from "@molis-ai/molis-work-plugin-goals";
import { openTestHome } from "./fixtures/test-home.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";

const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const caller: ActionCallContext = { actor_id: "owner", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "a", permissions: PAGES_ACTION_PERMISSIONS };
function fixture() {
  const db = new DatabaseSync(":memory:"); db.exec(PAGES_DATABASE.schema);
  const reads: string[] = [];
  const sql: PagesSql = { get: (text, args = []) => { reads.push(text); return db.prepare(text).get(...args); },
    all: (text, args = []) => { reads.push(text); return db.prepare(text).all(...args); }, run: (text, args = []) => db.prepare(text).run(...args) };
  const store = new PagesStore(sql, "a", new Map(), run => {
    if (db.isTransaction) return run();
    db.exec("BEGIN IMMEDIATE");
    try { const result = run(); db.exec("COMMIT"); return result; } catch (error) { db.exec("ROLLBACK"); throw error; }
  });
  const service = new ActionService(undefined, { pluginPermits: permitsInOneSpace });
  const dispose = service.registerProvider({ provider: { provider_id: pagesManifest.plugin_uuid, title: "Pages", kind: "plugin", project_id: "a" },
    definitions: PAGES_ACTIONS, handlers: createPagesActionHandlers({ ...ownPartitionStores(run => run(store)),
      modelAvailability: () => ({ available: false, code: "actions.connection_required", reason: "fixture" }), prepareImport: async () => { throw new Error("unused"); } }) });
  return { store, reads, service, bound: bindActionClient(service, () => caller),
    close() { dispose(); store.close(); db.close(); } };
}

async function publicationFixture(t: TestContext) {
  const f = await openTestHome(t), project = await f.createProject("Delegated publication", [builtinPluginUuid("pages")]);
  const person = await f.host.localPersonContext(project.reference);
  const bound = bindActionClient(f.host.actionClient(project.reference), () => person);
  const artifacts = (id: string) => f.host.withProject(project.reference, runtime => runtime.artifacts.query.listArtifacts(project.project_id).filter(row => row.origin.kind === "pinned" && row.origin.subject.id === id));
  return { bound, artifacts };
}

test("APR-07/08: Pages declares real effects; a content grant cannot acquire move, association, publication or deletion", () => {
  assert.deepEqual(inspectActionDeclarations(PAGES_ACTIONS, undefined), []);
  parsePluginManifest(pagesManifest);
  const effects = (input: unknown) => extractActionDelegation(pagesActions.update.action, input);
  assert.deepEqual(effects({ id: "doc", markdown: "First", starred: false }), { state: "resolved", operations: [{ key: "edit", targets: { document: "doc" } }] });
  assert.deepEqual(effects({ id: "doc", markdown: "Second", folder_id: "", goal_id: "" }), { state: "resolved", operations: [
    { key: "edit", targets: { document: "doc" } }, { key: "move", targets: { document: "doc", folder: "" } }, { key: "associate", targets: { document: "doc", goal: "" } },
  ] });
  const reference = { provider_id: pagesManifest.plugin_uuid, capability_id: "pages.update" };
  const owner = { provider_id: pagesManifest.plugin_uuid, installation_generation: "install-1", kind: PAGES_SUBJECT_KIND };
  const scope: AgentActionDelegationScope = { kind: "action-objects", action: reference,
    operations: [{ key: "edit", targets: { document: { owner, ids: ["doc"] } } }] };
  const matches = (input: unknown) => {
    const extracted = effects(input); assert.equal(extracted.state, "resolved");
    if (extracted.state !== "resolved") throw new Error("unresolved fixture");
    return actionDelegationMatches(scope, { kind: "action-objects", action: reference, operations: extracted.operations, target_owners: { document: owner, folder: null, goal: null } });
  };
  assert.equal(matches({ id: "doc", markdown: "Another body" }), true);
  assert.equal(matches({ id: "doc", markdown: "Changed", folder_id: "" }), false);
  assert.equal(matches({ id: "doc", title: "Changed", goal_id: "" }), false);
  assert.deepEqual(extractActionDelegation(pagesActions.create.action, { title: "New" }), { state: "resolved", operations: [{ key: "create", targets: { folder: "", goal: "" } }] });
  assert.deepEqual(extractActionDelegation(pagesActions.promote.action, { id: "doc" }), { state: "confirmation-required", reason: "target-missing" });
  assert.deepEqual(extractActionDelegation(pagesActions.promote.action, { id: "doc", goal_id: "" }), { state: "resolved", operations: [
    { key: "publish", targets: { document: "doc", goal: "" } }, { key: "associate", targets: { document: "doc", goal: "" } },
  ] });
  for (const definition of [pagesActions.create, pagesActions.update, pagesActions.promote]) {
    for (const goal_id of ["foreign-goal", "  ", null]) assert.deepEqual(extractActionDelegation(definition.action, { ...(definition === pagesActions.create ? { title: "New" } : { id: "doc" }), goal_id }),
      { state: "confirmation-required", reason: "target-unsupported" });
  }
  for (const key of ["delete", "discard"] as const) assert.deepEqual(extractActionDelegation(pagesActions[key].action, { id: "doc", ...(key === "discard" ? { creation_token: "token-1" } : {}) }),
    { state: "resolved", operations: [{ key, targets: { document: "doc" } }] });
});

test("APR-08: delegation names use strict text references and never supply an omitted target", () => {
  const definition = pagesActions.promote, declaration = definition.action.delegation!;
  assert.notEqual(declaration, "confirmation-only");
  if (declaration === "confirmation-only") throw new Error("finite declaration required");
  for (const word of [{ literal: "Any Goal" }, { key: "pages.delegation.no-goal", owner: "forged" }, "Root", null]) {
    for (const field of ["title_text", "empty_title"]) {
      const invalid = { ...definition, action: { ...definition.action, delegation: { ...declaration,
        targets: declaration.targets.map(target => ({ ...target, [field]: word })) } } };
      assert.ok(inspectActionDeclarations([invalid], undefined).length > 0);
    }
    const invalid = { ...definition, action: { ...definition.action, delegation: { ...declaration,
      operations: declaration.operations.map(operation => ({ ...operation, title_text: word })) } } };
    assert.ok(inspectActionDeclarations([invalid], undefined).length > 0);
  }
  const withEmptyName = { ...definition.action, delegation: { ...declaration,
    targets: declaration.targets.map(target => ({ ...target, empty_title: { key: "pages.delegation.no-goal", fallback: "不关联 Goal" } })) } };
  assert.deepEqual(extractActionDelegation(withEmptyName, { id: "doc" }), { state: "confirmation-required", reason: "target-missing" });
});

test("APR-07/08: indirect publication and historical restoration require confirmation without disabling manual actions", async t => {
  const f = await publicationFixture(t);
  for (const definition of [pagesActions.artifactPin, pagesActions.revert, goalsDeliverableActions.pin, goalsArtifactInputActions.pin]) {
    assert.deepEqual(inspectActionDeclarations([definition], undefined), []);
    assert.deepEqual(extractActionDelegation(definition.action, {}), { state: "confirmation-required", reason: "confirmation-only" });
    for (const delegation of ["automatic", "", null, { mode: "confirmation-only" }]) {
      assert.ok(inspectActionDeclarations([{ ...definition, action: { ...definition.action, delegation } }], undefined).length > 0);
    }
  }
  assert.deepEqual(extractActionDelegation(pagesActions.get.action, { id: "doc" }), { state: "confirmation-required", reason: "undeclared" });
  const unit = fixture(); t.after(() => unit.close());
  const original = unit.store.create({ title: "Original", goal_id: "original-goal" });
  const after = unit.store.update(original.id, { title: "Later", goal_id: "" });
  const change_id = unit.store.keepChange(original, after);
  const restored = (await unit.bound.invoke(pagesActions.revert, { change_id })).document;
  assert.equal(restored.title, "Original"); assert.equal(restored.goal_id, "original-goal");
  const { document } = await f.bound.invoke(pagesActions.create, { title: "Original", goal_id: "original-goal" });
  const pinned = await f.bound.invoke(pagesActions.artifactPin, { subject_id: document.id });
  const versions = await f.artifacts(document.id);
  assert.equal(versions.length, 1);
  assert.deepEqual([versions[0]!.version_uuid, versions[0]!.version], [pinned.artifact.version_uuid, 1]);
  const stored = (await f.bound.invoke(pagesActions.get, { id: document.id })).document;
  assert.equal(stored.goal_id, "original-goal");
  assert.equal(stored.fixed_ordinal, 1);
});

test("APR-08: Pages presentation reads names once, excludes bodies and other projects, and retains current permissions", async t => {
  const f = fixture(); t.after(() => f.close());
  const documents = Array.from({ length: 25 }, (_, i) => f.store.create({ title: `Draft ${i}`, body: body("Secret body") }));
  const folders = Array.from({ length: 25 }, (_, i) => f.store.createFolder({ title: `Folder ${i}` }));
  // Another partition's page is in that partition's own library, never in this one.
  const other = fixture(); t.after(() => other.close());
  const foreign = other.store.create({ title: "Secret foreign title" });
  const subjects = [...documents.map(row => ({ kind: PAGES_SUBJECT_KIND, id: row.id })), ...folders.map(row => ({ kind: PAGES_FOLDER_KIND, id: row.id }))];
  f.reads.length = 0;
  const result = await f.bound.invoke(pagesActions.presentation, { subjects, fields: ["title", "body"] });
  assert.equal(result.items.length, 50); assert.equal(f.reads.length, 1);
  assert.doesNotMatch(f.reads[0]!, /SELECT \*|body_json/); assert.doesNotMatch(JSON.stringify(result), /Secret/);
  assert.deepEqual(result.items.map(item => item.values), [...documents, ...folders].map(row => ({ title: row.title })));
  f.reads.length = 0;
  await assert.rejects(f.bound.invoke(pagesActions.presentation, { subjects: [...subjects, subjects[0]!], fields: ["title"] }), { code: "actions.input_invalid" });
  await assert.rejects(f.service.invoke({ ...caller, permissions: [] }, pagesActions.presentation, { subjects: [subjects[0]!], fields: ["title"] }), { code: "actions.forbidden" });
  // Registered for project a only: a caller in b gets the same refusal as for an id registered nowhere (#2563).
  await assert.rejects(f.service.invoke({ ...caller, project_id: "b" }, pagesActions.presentation, { subjects: [subjects[0]!], fields: ["title"] }), { code: "actions.missing" });
  assert.equal(f.reads.length, 0, "rejected calls do not read the library");
  f.store.update(documents[0]!.id, { title: "New title" }); f.store.delete(documents[1]!.id);
  const current = await f.bound.invoke(pagesActions.presentation, { subjects: [subjects[0]!, subjects[1]!, { kind: PAGES_SUBJECT_KIND, id: foreign.id }, { kind: "alien", id: foreign.id }], fields: ["title"] });
  assert.deepEqual(current.items.map(item => item.state), ["ok", "deleted", "deleted", "forbidden"]);
  assert.deepEqual(current.items[0]!.values, { title: "New title" });
  assert.equal(current.items[0]!.revision, "2"); assert.doesNotMatch(JSON.stringify(current), /Secret/);
});

test("APR-07/08: a pin preserves the current Goal unless explicitly cleared and keeps local IDs out of fixed content", async t => {
  const f = await publicationFixture(t);
  const { document: original } = await f.bound.invoke(pagesActions.create, { title: "Approved", goal_id: "original-goal", body: body("Approved text") });
  const { document: edited } = await f.bound.invoke(pagesActions.update, { id: original.id, goal_id: "other-goal" });
  // A pin without a Goal takes the association the document has now, not the one it was created with.
  const first = await f.bound.invoke(pagesActions.promote, { id: original.id });
  assert.equal(first.ordinal, 1); assert.equal(first.document.goal_id, "other-goal");
  assert.deepEqual(first.document, { ...edited, fixed_ordinal: 1 });
  const fixed = async () => (await f.bound.invoke(artifactsActions.read, { reference: first.artifact, with_content: true })).selected;
  assert.deepEqual((await fixed())?.payload, { title: edited.title, body: edited.body });
  const { document: saved, artifact, ordinal, recovered } = await f.bound.invoke(pagesActions.promote, { id: original.id, goal_id: "" });
  assert.deepEqual([artifact, ordinal, recovered], [first.artifact, 1, true]);
  assert.equal(saved.goal_id, ""); assert.equal("publication_pending" in saved, false);
  assert.deepEqual((await f.bound.invoke(pagesActions.get, { id: original.id })).document, saved);
  assert.deepEqual((await f.artifacts(original.id)).map(version => version.version_uuid), [artifact.version_uuid]);
  assert.deepEqual((await fixed())?.payload, { title: edited.title, body: edited.body });
});

test("APR-07/08: actual Pages writes still reject wrong targets without side effects, never overwrite a later body from an older read, and ignore undeclared fields", async t => {
  const f = fixture(); t.after(() => f.close());
  const document = (await f.bound.invoke(pagesActions.create, { title: "Original", markdown: "Original" })).document;
  const other = fixture(); t.after(() => other.close());
  const foreignFolder = other.store.createFolder({ title: "Private" });
  for (const input of [
    { id: document.id, folder_id: foreignFolder.id }, { id: document.id, folder_id: "removed" },
  ]) await assert.rejects(f.bound.invoke(pagesActions.update, input), { code: "pages.not_found" });
  assert.deepEqual(f.store.get(document.id), document);
  // An undeclared field is dropped before the handler (batch 113 W1-b): the update is the declared one.
  const edited = (await f.service.invoke(caller, pagesActions.update, { id: document.id, markdown: "Later body", read_version: document.version, extra: "not declared" }) as { document: typeof document }).document;
  const persisted = f.store.get(document.id);
  const later = { type: "paragraph", attrs: { note: "" }, content: [{ type: "text", text: "Later body" }] };
  assert.deepEqual(pagesBodyContent(persisted.body), { type: "doc", content: [later] });
  assert.equal(persisted.version, edited.version);
  assert.equal(JSON.stringify(persisted).includes("not declared"), false, "the dropped field is stored nowhere in the page");
  // Roadmap item 75 (保存合并): was "a save on an older read is refused (pages.conflict)". Now it lands without overwriting:
  // both saves changed the one block that read had, so both are kept: this save's where the block stood, the later body right
  // after it as a marked copy of it.
  const merged = (await f.bound.invoke(pagesActions.update, { id: document.id, markdown: "Must not overwrite", read_version: document.version })).document;
  const stored = f.store.get(document.id).body;
  assert.deepEqual(pagesBodyContent(stored), { type: "doc", content: [{ ...later, content: [{ type: "text", text: "Must not overwrite" }] }, later] });
  const blocks = stored.content as { attrs: { id: string; copy_of?: string } }[];
  assert.equal(blocks[1]?.attrs.copy_of, blocks[0]?.attrs.id, "the later body is kept and marked as the other version");
  assert.equal(merged.version, edited.version + 1);
});

test("C-08 S-pages-discard-token: pages.discard requires the one-time creation token and never deletes unowned or edited documents", async t => {
  const f = fixture(); t.after(() => f.close());
  const first = await f.bound.invoke(pagesActions.create, { title: "Victim", body: body("Keep me") });
  const second = await f.bound.invoke(pagesActions.create, { title: "Other", body: body("Other") });
  assert.equal(typeof first.creation_token, "string");
  assert.ok(first.creation_token!.length >= 32);
  assert.notEqual(first.creation_token, second.creation_token);
  assert.equal(JSON.stringify(await f.bound.invoke(pagesActions.get, { id: first.document.id })).includes(first.creation_token!), false);
  assert.equal(JSON.stringify(await f.bound.invoke(pagesActions.list, {})).includes(first.creation_token!), false);

  // Non-creator agent, workflow, MCP, and same-space plugin callers with only (id, version) or forged/cross-document tokens are refused with 0 rows deleted.
  const agent: ActionCallContext = { ...caller, actor_id: "agent-1", audience: "agent", principal: simulatedPrincipal("agent", "agent-1") };
  const mcp: ActionCallContext = { ...caller, actor_id: "mcp-1", audience: "mcp", principal: simulatedPrincipal("mcp", "mcp-1") };
  const workflow: ActionCallContext = { ...caller, actor_id: "wf-1", audience: "workflow", principal: simulatedPrincipal("workflow", "wf-1") };
  const plugin: ActionCallContext = { ...caller, actor_id: "plugin:other", audience: "plugin", principal: simulatedPrincipal("plugin", "plugin:other") };
  assert.ok(f.service.discover(plugin).some(view => view.capability_id === "pages.discard"), "same-space plugin can reach local_write pages.discard and must be stopped by creation_token");
  for (const actor of [agent, mcp, workflow, plugin]) {
    await assert.rejects(f.service.invoke(actor, pagesActions.discard, { id: first.document.id, expected_version: first.document.version } as never), { code: "actions.input_invalid" });
    await assert.rejects(f.service.invoke(actor, pagesActions.discard, { id: first.document.id, creation_token: "guessed-token", expected_version: first.document.version } as never), { code: "pages.not_found" });
    await assert.rejects(f.service.invoke(actor, pagesActions.discard, { id: first.document.id, creation_token: second.creation_token! }), { code: "pages.not_found" });
  }
  assert.equal(f.store.list().length, 2, "refused discards delete 0 rows");

  // Editing invalidates discard even with the genuine token.
  await f.bound.invoke(pagesActions.update, { id: first.document.id, body: body("Edited by human"), read_version: first.document.version });
  await assert.rejects(f.bound.invoke(pagesActions.discard, { id: first.document.id, creation_token: first.creation_token! }), { code: "pages.conflict" });
  assert.equal(f.store.get(first.document.id).version, 2, "edited document stays intact");

  // Genuine token deletes the unchanged document once, then reusing it is refused.
  await f.bound.invoke(pagesActions.discard, { id: second.document.id, creation_token: second.creation_token! });
  assert.equal(f.store.list().length, 1);
  await assert.rejects(f.bound.invoke(pagesActions.discard, { id: second.document.id, creation_token: second.creation_token! }), { code: "pages.not_found" });
});
