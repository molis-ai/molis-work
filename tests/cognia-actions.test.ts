import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { publishingProject } from "./fixtures/published-object.js";
// QEA-26: Cognia public discovery, model wait/cancellation and actual drafts after migration to the shared binder.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { COGNIA_PLUGIN_ID, COGNIA_ACTIONS, COGNIA_ACTION_PERMISSIONS, cogniaActions as actions, createCogniaPlugin } from "@molis-ai/molis-work-plugin-cognia";
import { catalogPorts, catalogProject } from "./fixtures/catalog-host.js";
import { organizedCard } from "./fixtures/knowledge-organize.js";
import { openCogniaStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { directoryForHome, pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import type { HostCompleteText } from "@molis-ai/molis-work-service-models";
import { validateKnowledgeGraph } from "../plugins/native/cognia/dist/sync-validation.js";
import { currentPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { recordingTextModel, wireText } from "./fixtures/recording-text-model.js";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { partitionInstallation } from "./fixtures/home-runtime.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";
// These calls exercise the real project binder, grants, refresh topics and partition store.
function projectHost(home: string, model: HostCompleteText | null) {
  const catalog = catalogPorts(home);
  const completeText: HostCompleteText | null = model && (async (data, options) =>
    options?.structured?.name === "knowledge_card" ? organizedCard : model(data, options));
  const host = new MolisWorkLocalHost({ homeDirectory: home, ...catalog.ports, completeText });
  catalog.attach(host);
  return host;
}

async function fixture(t: { after(fn: () => Promise<void>): void }, completeText: HostCompleteText | null = null) {
  const home = mkdtempSync(join(tmpdir(), "cognia-actions-"));
  const { reference } = await catalogProject(home, { plugins: [COGNIA_PLUGIN_ID] });
  const host = projectHost(home, completeText);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: COGNIA_ACTION_PERMISSIONS };
  const service = host.actionClient(reference), bound = bindActionClient(service, () => caller);
  t.after(async () => { await host.close(); rmSync(home, { recursive: true, force: true }); });
  const read = () => bound.invoke(actions.workspace, {});
  return { home, host, reference, caller, service, bound, read };
}
const file = (path: string, text: string) => ({ path, data: Buffer.from(text).toString("base64") });

test("D6 Cognia local edits save over the latest and return previous for undo", async t => {
  const f = await fixture(t);
  assert.equal(actions.read.capability_id, "cognia.material.get"); assert.equal(actions.updateMaterial.capability_id, "cognia.material.update");
  const { material } = await f.bound.invoke(actions.createMaterial, { title: "Original", body: "Original body" });
  const first = await f.bound.invoke(actions.updateMaterial, { id: material.id, title: "First edit", body: "First edit body" });
  assert.equal(first.previous.body, "Original body");
  const second = await f.bound.invoke(actions.updateMaterial, { id: material.id, title: "Second edit", body: "Second edit body" });
  assert.deepEqual(second.previous, first.material);
  assert.equal(second.material.revision, 3);
  const current = await f.bound.invoke(actions.read, { id: material.id });
  assert.equal(current.material.body, "Second edit body"); assert.equal(current.material.revision, 3);
});

test("D6 Cognia merges what was saved since the writer read it, and keeps both sides of a line both changed", async t => {
  const f = await fixture(t), update = (input: Record<string, unknown>) => f.bound.invoke(actions.updateMaterial, input as never);
  const { domain } = await f.bound.invoke(actions.createDomain, { name: "Shared" });
  const { material } = await f.bound.invoke(actions.createMaterial, { title: "Plan", body: "one\r\ntwo\r\n" });
  const read = { title: material.title, body: material.body, domain_id: null };
  await update({ id: material.id, title: "Plan B", body: "one\r\ntwo\r\nfrom elsewhere\r\n", domain_id: domain.id });
  // The sheet holds "\n" for every line break; the title and the domain were not touched there.
  const merged = await update({ id: material.id, title: "Plan", body: "one mine\ntwo\n", domain_id: null, read });
  assert.deepEqual([merged.material.title, merged.material.body, merged.material.domain_id], ["Plan B", "one mine\ntwo\nfrom elsewhere\n", domain.id]);
  assert.equal(merged.previous.title, "Plan B");
  const both = await update({ id: material.id, title: "Mine", body: "one again\ntwo\n", domain_id: null, read });
  assert.equal(both.material.title, "Mine");
  assert.equal(both.material.body, "one again\none mine\ntwo\nfrom elsewhere\n");
  // A later rename survives undo. Restoring only that superseded title must not add an empty revision.
  const { id, body, title, domain_id } = both.material;
  const latest = await update({ id, title: "Plan C", body: body.replaceAll("\n", "\r\n"), domain_id });
  const undo = await update({ id, title: both.previous.title, body, domain_id, read: { title, body, domain_id, undo_merge: true } });
  assert.deepEqual(undo.material, latest.material);
  assert.ok("undo_id" in latest && latest.undo_id);
  assert.ok(!("undo_id" in undo), "no undo for an unchanged record");
  assert.deepEqual((await f.bound.invoke(actions.read, { id })).material, latest.material);
});

test("D6 Cognia undo preserves the writer's later rename and does not create an empty revision", async t => {
  const f = await fixture(t), body = "Same text";
  const { material: { id } } = await f.bound.invoke(actions.createMaterial, { title: "Original", body });
  const read = { title: "Original", body, domain_id: null };
  await f.bound.invoke(actions.updateMaterial, { id, title: "Elsewhere", body });
  const merged = await f.bound.invoke(actions.updateMaterial, { id, title: "Mine", body, read });
  assert.equal(merged.previous.title, "Elsewhere");
  assert.equal(merged.material.title, "Mine");
  const latest = await f.bound.invoke(actions.updateMaterial, { id, title: "New title\n甲  乙", body });
  const undo = await f.bound.invoke(actions.updateMaterial, { id, title: merged.previous.title, body,
    read: { title: merged.material.title, body, domain_id: null, undo_merge: true } });
  assert.deepEqual(undo.material, latest.material);
  assert.deepEqual((await f.bound.invoke(actions.read, { id })).material, latest.material);
  const renamed = await f.bound.invoke(actions.updateMaterial, { id, title: "Another title", body, read });
  assert.equal(renamed.material.title, "Another title");
});

test("BCDR-01 Cognia publishes the material to the view and search, and a domain change only to the view", async t => {
  const f = await fixture(t);
  await f.read();
  const pages = pluginPagesFor(f.home);
  assert.ok(pages.refreshOwner(COGNIA_PLUGIN_ID, f.reference.project_id));
  type Change = Extract<ShellEventFrame, { kind: "invalidate" }>;
  let next = Promise.withResolvers<Change>();
  t.after(pages.events.subscribe(pages.events.cursor, frame => {
    if (frame.kind === "invalidate" && frame.plugin_uuid === COGNIA_PLUGIN_ID && frame.partition_id === f.reference.project_id) next.resolve(frame);
  }));
  const { material } = await f.bound.invoke(actions.createMaterial, { title: "Scoped material", body: "Contents" });
  const added = await next.promise;
  assert.deepEqual(added.topics, ["view:cognia", "search"]);
  assert.deepEqual(added.subjects, [{ kind: "cognia_material", id: material.id }]);
  next = Promise.withResolvers<Change>();
  await f.bound.invoke(actions.createDomain, { name: "Metadata" });
  const domain = await next.promise;
  assert.deepEqual(domain.topics, ["view:cognia"]);
  assert.equal(domain.subjects, undefined);
  next = Promise.withResolvers<Change>();
  await f.bound.invoke(actions.deleteMaterial, { id: material.id });
  const removed = await next.promise;
  assert.deepEqual(removed.topics, ["view:cognia", "search"]);
  assert.equal(removed.subjects, undefined, "a deleted material can no longer pass a subject read");
});

test("BCDR-02 Cognia pages every Unicode match and keeps paging directories when materials are exhausted", async t => {
  const f = await fixture(t);
  const domain = (await f.bound.invoke(actions.createDomain, { name: "A" })).domain;
  for (const name of ["B", "C"]) await f.bound.invoke(actions.createDomain, { name });
  const input = { kind: "markdown" as const, name: "Library", domain_id: domain.id,
    files: Array.from({ length: 34 }, (_, i) => file(`entry-${i}.md`, i === 33 ? "unrelated" : `ÜBER 文件 ${i}`)) };
  const { preview } = await f.bound.invoke(actions.preview, input);
  const { receipt } = await f.bound.invoke(actions.commit, { preview_id: preview.id });
  const query = { query: "über 文件", source_id: receipt.source_id, domain_id: domain.id, page_size: 30 };
  const first = await f.bound.invoke(actions.search, query);
  assert.equal(first.items.length, 30);
  assert.ok(first.next_cursor);
  const second = await f.bound.invoke(actions.search, { ...query, cursor: first.next_cursor });
  assert.equal(second.next_cursor, null);
  assert.deepEqual([...first.items, ...second.items].map(row => row.path).sort(), input.files.slice(0, 33).map(row => row.path).sort());
  const domains: string[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof f.read>> = await f.bound.invoke(actions.workspace, { page_size: 1, query: "no matching material", cursor });
    assert.deepEqual(page.items, []);
    domains.push(...page.domains.map(d => d.name));
    cursor = page.next_cursor;
    assert.equal(page.context_complete, cursor === null);
  } while (cursor !== null);
  assert.deepEqual(domains, ["A", "B", "C"]);
  const head = "例".repeat(599) + "🟢", body = head + "\r\n结尾";
  const { material } = await f.bound.invoke(actions.createMaterial, { title: "摘录", body });
  const page = await f.bound.invoke(actions.search, { query: "摘录" });
  assert.equal(page.items[0]?.excerpt, head);
  assert.equal((await f.bound.invoke(actions.read, { id: material.id })).material.body, body);
  await assert.rejects(f.bound.invoke(actions.search, { ...query, cursor: "invalid" }), { code: "cognia.invalid", text_key: "common.error.invalid" });
});

test("PRR-02 the Cognia directory actions stay user-only with the platform directory service", () => {
  assert.deepEqual(actions.scan.action.audiences, ["user"]);
  assert.deepEqual(actions.previewDirectory.action.audiences, ["user"]);
});

test("Cognia capabilities are discovered in its partition without UI; grants and separate Homes constrain actual calls", async t => {
  const f = await fixture(t), other = await fixture(t);
  const directory = await f.bound.discover();
  for (const definition of COGNIA_ACTIONS) assert.ok(directory.some(d => d.capability_id === definition.capability_id));
  assert.equal(directory.find(d => d.capability_id === actions.synthesize.capability_id)!.availability.available, false);
  const readonly = bindActionClient(f.service, () => ({ ...f.caller, audience: "mcp", permissions: ["cognia:read"] }));
  assert.ok((await readonly.discover()).every(d => !d.capability_id.startsWith("cognia.") || d.operation === "query" && d.capability_id !== actions.scan.capability_id));
  await assert.rejects(readonly.invoke(actions.createMaterial, { title: "denied", body: "private" }), { code: "actions.forbidden" });
  await assert.rejects(readonly.invoke(actions.scan, { grant_id: "denied", path: "." }), { code: "actions.forbidden" });
  const agent = bindActionClient(f.service, () => ({ ...f.caller, audience: "agent" }));
  await assert.rejects(agent.invoke(actions.scan, { grant_id: "denied", path: "." }), { code: "actions.forbidden" }, "the audience, not just the permission, keeps a non-person out");
  const { material } = await f.bound.invoke(actions.createMaterial, { title: "Stored", body: "Original Home data" });
  assert.equal((await readonly.invoke(actions.read, { id: material.id })).material.body, "Original Home data");
  assert.equal((await other.read()).items.length, 0);
  // An identity named in the input is dropped before the handler: the material is the caller's own.
  const spoof = (await f.bound.invoke(actions.createMaterial, { title: "spoof", body: "x", actor_id: "spoofed-actor" } as never)).material;
  assert.equal((await f.bound.invoke(actions.read, { id: spoof.id })).material.body, "x");
  assert.doesNotMatch(JSON.stringify(spoof), /spoofed-actor/u);
  await assert.rejects(f.bound.invoke(actions.read, { id: material.id, revision: 0 }), { code: "actions.input_invalid" });
  await f.host.close(); const reopened = projectHost(f.home, null);
  try { assert.equal((await bindActionClient(reopened.actionClient(f.reference), () => f.caller).invoke(actions.read, { id: material.id })).material.body, "Original Home data"); }
  finally { await reopened.close(); }
});

test("Cognia import preview describes the actual source for the person and follows its domain through a rename", async t => {
  const f = await fixture(t);
  const { domain } = await f.bound.invoke(actions.createDomain, { name: "Original" });
  const { domain: other } = await f.bound.invoke(actions.createDomain, { name: "Another" });
  const input = { name: "Library", kind: "markdown" as const, domain_id: domain.id, files: [file("notes.md", "First")] };
  const first = await f.bound.invoke(actions.preview, input);
  assert.deepEqual(first.preview.destination, { existing_source: false, domain_name: domain.name });
  const { receipt } = await f.bound.invoke(actions.commit, { preview_id: first.preview.id });
  const body = "# 计划\nA  B\n";
  const repeat = { ...input, source_id: receipt.source_id, kind: "llm-wiki" as const, domain_id: other.id, files: [file("index.md", body)] };
  for (const audience of ["agent", "mcp", "workflow"] as const) {
    const client = bindActionClient(f.service, () => ({ ...f.caller, audience }));
    const result = await client.invoke(actions.preview, repeat);
    assert.equal("destination" in result.preview, false);
    assert.equal(JSON.stringify(result.preview).includes(domain.name), false);
    await f.bound.invoke(actions.cancel, { preview_id: result.preview.id });
  }
  const { preview } = await f.bound.invoke(actions.preview, repeat);
  assert.deepEqual(preview.destination, { existing_source: true, domain_name: domain.name });
  assert.deepEqual([preview.source.kind, preview.entries[0]?.role], ["markdown", "material"]);
  const renamed = "改名\nNew  name";
  await f.bound.invoke(actions.updateDomain, { id: domain.id, name: renamed });
  const saved = await f.bound.invoke(actions.commit, { preview_id: preview.id });
  const { material } = await f.bound.invoke(actions.read, { id: saved.receipt.material_ids[0]! });
  assert.deepEqual([material.domain_id, material.role, material.body], [domain.id, "material", body]);
  const pending = await f.bound.invoke(actions.preview, { ...repeat, files: [file("new.md", "Uncommitted")] });
  assert.deepEqual(pending.preview.destination, { existing_source: true, domain_name: renamed });
  await f.bound.invoke(actions.deleteDomain, { id: domain.id });
  await assert.rejects(f.bound.invoke(actions.commit, { preview_id: pending.preview.id }),
    { code: "cognia.not_found", text_key: "cognia.error.preview-not-found" });
  assert.deepEqual((await f.read()).items.map(item => item.domain_id), [null, null]);
  const fresh = await f.bound.invoke(actions.preview, repeat);
  assert.deepEqual(fresh.preview.destination, { existing_source: true, domain_name: null });
});

test("uploaded and directory imports use original preview receipts, bytes and fixed versions; filesystem authority is separate", async t => {
  const f = await fixture(t);
  const uploaded = bindActionClient(f.service, () => ({ ...f.caller, permissions: ["cognia:read", "cognia:write"] }));
  const { domain } = await f.bound.invoke(actions.createDomain, { name: "资料" });
  const input = { kind: "markdown" as const, name: "Upload", domain_id: domain.id, files: [file("source.md", "# Source\nEvidence"), file("active.svg", '<svg onload="alert(1)"></svg>')] };
  const { preview } = await uploaded.invoke(actions.preview, input);
  assert.equal((await f.read()).items.length, 0);
  const [a, b] = await Promise.all([uploaded.invoke(actions.commit, { preview_id: preview.id }), uploaded.invoke(actions.commit, { preview_id: preview.id })]);
  assert.deepEqual(a.receipt, b.receipt); assert.equal(a.receipt.added, 2);
  assert.equal([a, b].filter(one => "undo_id" in one && one.undo_id).length, 1, "the one that imported can be taken back, its retry made nothing");
  const material = (await f.read()).items.find(m => m.path === "source.md")!;
  const svg = (await f.read()).items.find(m => m.path === "active.svg")!;
  assert.equal(Buffer.from((await uploaded.invoke(actions.download, { id: svg.id })).data, "base64").toString(), '<svg onload="alert(1)"></svg>');
  const next = await uploaded.invoke(actions.preview, { ...input, source_id: a.receipt.source_id, files: [file("source.md", "Changed")] });
  await uploaded.invoke(actions.commit, { preview_id: next.preview.id });
  assert.equal((await uploaded.invoke(actions.read, { id: material.id })).material.revision, 2);
  assert.match((await uploaded.invoke(actions.read, { id: material.id, revision: 1 })).material.body, /Evidence/);
  await f.bound.invoke(actions.updateSource, { id: a.receipt.source_id, name: "Renamed" });
  assert.equal((await f.read()).sources.find(s => s.id === a.receipt.source_id)!.name, "Renamed");
  const vault = join(f.home, "vault"); mkdirSync(vault); writeFileSync(join(vault, "local.md"), "Local evidence"); symlinkSync(join(vault, "local.md"), join(vault, "alias.md"));
  const grant = await directoryForHome(f.home).select({ plugin_id: COGNIA_PLUGIN_ID, project_id: f.reference.project_id, actor_id: f.caller.actor_id }, async () => ({ status: "picked", path: vault }));
  assert.ok(grant);
  await assert.rejects(uploaded.invoke(actions.previewDirectory, { grant_id: grant.grant_id, path: ".", kind: "markdown" }), { code: "actions.forbidden" });
  const scanned = await f.bound.invoke(actions.scan, { grant_id: grant.grant_id, path: "." });
  assert.equal(scanned.files.find(row => row.path === "alias.md")!.data, undefined);
  assert.equal(Buffer.from(scanned.files.find(row => row.path === "local.md")!.data!, "base64").toString(), "Local evidence");
  const vaultLocator = `local:${vault}`;
  const local = await f.bound.invoke(actions.previewDirectory, { grant_id: grant.grant_id, path: ".", kind: "markdown", locator: vaultLocator });
  assert.equal(local.preview.source.name, "vault", "the folder name comes from the granted root, not the scan fallback");
  assert.equal(local.preview.source.locator, vaultLocator, "the source identity is the stable local locator, not this grant");
  assert.deepEqual(local.preview.destination, { existing_source: false, domain_name: null });
  const committed = await f.bound.invoke(actions.commit, { preview_id: local.preview.id });
  assert.equal(committed.receipt.added, 1);
  const secondGrant = await directoryForHome(f.home).select({ plugin_id: COGNIA_PLUGIN_ID, project_id: f.reference.project_id, actor_id: f.caller.actor_id }, async () => ({ status: "picked", path: vault }));
  assert.ok(secondGrant);
  const again = await f.bound.invoke(actions.previewDirectory, { grant_id: secondGrant.grant_id, path: ".", kind: "markdown", locator: vaultLocator });
  assert.equal(again.preview.source.id, committed.receipt.source_id, "a new grant for the same directory keeps the same source identity");
  assert.deepEqual(again.preview.destination, { existing_source: true, domain_name: null });
  assert.equal(again.preview.entries.find(entry => entry.path === "local.md")!.status, "unchanged", "and the same file is unchanged, not imported again");
  await assert.rejects(f.bound.invoke(actions.scan, { grant_id: "missing", path: "." }),
    { code: "cognia.directory_unavailable", text_key: "cognia.error.directory-unreadable" });
  await f.bound.invoke(actions.deleteSource, { id: a.receipt.source_id });
  assert.ok(!(await f.read()).items.some(m => m.id === material.id));
  assert.equal((await f.bound.invoke(actions.read, { id: material.id, revision: 2 })).material.body, "Changed");
});

test("conflicting previews roll back all files, cancellation removes preview, and domain deletion retains versioned evidence", async t => {
  const f = await fixture(t);
  const { domain } = await f.bound.invoke(actions.createDomain, { name: "旧领域" });
  await f.bound.invoke(actions.updateDomain, { id: domain.id, name: "新领域" });
  const importInput = { kind: "markdown" as const, name: "Local", locator: "local:/test", domain_id: domain.id, files: [file("a.md", "original")] };
  const first = await f.bound.invoke(actions.preview, importInput);
  const parallel = await f.bound.invoke(actions.preview, importInput);
  const otherDomain = await f.bound.invoke(actions.preview, { ...importInput, domain_id: null });
  const otherFormat = await f.bound.invoke(actions.preview, { ...importInput, kind: "llm-wiki", files: [file("index.md", "Not a Markdown material")] });
  const committed = await f.bound.invoke(actions.commit, { preview_id: first.preview.id });
  const repeated = await f.bound.invoke(actions.commit, { preview_id: parallel.preview.id });
  assert.equal(repeated.receipt.source_id, committed.receipt.source_id);
  assert.deepEqual(repeated.receipt.material_ids, committed.receipt.material_ids);
  for (const { preview } of [otherDomain, otherFormat]) {
    await assert.rejects(f.bound.invoke(actions.commit, { preview_id: preview.id }),
      { code: "cognia.conflict", text_key: "cognia.error.preview-source-changed" });
  }
  assert.deepEqual(await f.bound.invoke(actions.commit, { preview_id: first.preview.id }), committed);
  assert.deepEqual((await f.read()).items.map(item => [item.path, item.domain_id, item.revision]), [["a.md", domain.id, 1]]);
  const stale = await f.bound.invoke(actions.preview, { ...importInput, files: [file("new.md", "must roll back"), file("a.md", "stale")] });
  const next = await f.bound.invoke(actions.preview, { ...importInput, files: [file("a.md", "latest")] });
  await f.bound.invoke(actions.commit, { preview_id: next.preview.id });
  await assert.rejects(f.bound.invoke(actions.commit, { preview_id: stale.preview.id }),
    { code: "cognia.conflict", text_key: "cognia.error.preview-changed", text_args: { path: "a.md" } });
  assert.equal((await f.read()).items.length, 1);
  await f.bound.invoke(actions.cancel, { preview_id: stale.preview.id });
  await assert.rejects(f.bound.invoke(actions.commit, { preview_id: stale.preview.id }), { code: "cognia.not_found" });
  await f.bound.invoke(actions.deleteDomain, { id: domain.id });
  const id = committed.receipt.material_ids[0]!;
  assert.equal((await f.bound.invoke(actions.read, { id })).material.domain_id, null);
  assert.equal((await f.bound.invoke(actions.read, { id, revision: 1 })).material.domain_id, domain.id);
});

test("model wait permits real edits; generated draft uses selected fixed snapshots and explicit save keeps original citations", { timeout: 10_000 }, async t => {
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<string>();
  const f = await fixture(t, async prompt => { assert.match(prompt, /Original evidence/); assert.doesNotMatch(prompt, /UNSELECTED/); started.resolve(); return release.promise; });
  const { material } = await f.bound.invoke(actions.createMaterial, { title: "Source", body: "Original evidence" });
  await f.bound.invoke(actions.createMaterial, { title: "Private", body: "UNSELECTED" });
  const pending = f.bound.invoke(actions.synthesize, { material_ids: [material.id] });
  await started.promise;
  await f.bound.invoke(actions.updateMaterial, { id: material.id, title: "Changed title", body: "Latest evidence" });
  assert.equal((await f.read()).drafts.length, 0);
  release.resolve(JSON.stringify({ title: "Finding", body: "Selected evidence [S1]", cited: ["S1"] }));
  const synthesized = await pending;
  assert.ok("draft" in synthesized);
  const { draft } = synthesized;
  assert.equal(draft.references[0]!.revision, 1); assert.equal(draft.references[0]!.body, "Original evidence");
  assert.equal((await f.bound.invoke(actions.draft, { id: draft.id })).draft.id, draft.id);
  const saved = await f.bound.invoke(actions.saveDraft, { id: draft.id });
  assert.equal((await f.bound.invoke(actions.saveDraft, { id: draft.id })).material.id, saved.material.id);
  await f.bound.invoke(actions.archiveDraft, { id: draft.id });
  assert.equal((await f.read()).drafts.length, 0);
  assert.equal((await f.bound.invoke(actions.read, { id: saved.material.id })).references[0]!.revision, 1);
  await f.bound.invoke(actions.deleteMaterial, { id: material.id });
  assert.equal((await f.bound.invoke(actions.read, { id: material.id, revision: 1 })).material.body, "Original evidence");
});

test("124-6 a conclusion is written again with its own question and the present text, stays as it is until the draft is adopted, and only the person says it is unaffected", { timeout: 30_000 }, async t => {
  const asked: string[] = [];
  const f = await fixture(t, async prompt => { asked.push(prompt); return JSON.stringify({ title: asked.length === 1 ? "Seats 120" : "Seats 100", body: `Answer ${asked.length} [S1]`, cited: ["S1"] }); });
  const { material } = await f.bound.invoke(actions.createMaterial, { title: "Venue", body: "The terrace seats 120." });
  const first = await f.bound.invoke(actions.synthesize, { material_ids: [material.id], question: "How many seats?" });
  const { material: conclusion } = await f.bound.invoke(actions.saveDraft, { id: first.draft.id });
  await f.bound.invoke(actions.updateMaterial, { id: material.id, title: "Venue", body: "The terrace seats 100." });
  const agent = bindActionClient(f.service, () => ({ ...f.caller, audience: "agent", principal: { kind: "assistant" } }));
  const { items } = await agent.invoke(actions.rechecks, {});
  assert.deepEqual(items.map(item => [item.id, item.title, item.sources]), [[conclusion.id, "Seats 120", [{ material_id: material.id, title: "Venue", revision: 1, current_revision: 2 }]]]);
  const seen = [{ material_id: material.id, revision: 2 }];
  await assert.rejects(agent.invoke(actions.settleRecheck, { id: conclusion.id, seen, settled: true }), { code: "actions.forbidden" });
  await f.bound.invoke(actions.settleRecheck, { id: conclusion.id, seen, settled: true });
  assert.deepEqual((await f.bound.invoke(actions.rechecks, {})).items, []);
  await f.bound.invoke(actions.settleRecheck, { id: conclusion.id, seen, settled: false });
  assert.deepEqual((await f.bound.invoke(actions.rechecks, {})).items, items);
  assert.equal(asked.length, 1, "marking and undoing do not ask the model");
  const { draft } = await f.bound.invoke(actions.synthesize, { replaces: conclusion.id });
  assert.match(asked[1]!, /How many seats\?/u);
  assert.match(asked[1]!, /seats 100/u);
  assert.doesNotMatch(asked[1]!, /seats 120/u);
  assert.equal(draft.replaces, conclusion.id);
  assert.equal((await f.bound.invoke(actions.read, { id: conclusion.id })).material.title, "Seats 120");
  const { material: updated } = await f.bound.invoke(actions.saveDraft, { id: draft.id });
  assert.deepEqual([updated.id, updated.revision, updated.title], [conclusion.id, 2, "Seats 100"]);
  assert.deepEqual((await f.bound.invoke(actions.rechecks, {})).items, []);
  assert.equal((await f.bound.invoke(actions.read, { id: conclusion.id, revision: 1 })).material.title, "Seats 120");
  await assert.rejects(f.bound.invoke(actions.synthesize, { replaces: material.id }), { code: "cognia.invalid", text_key: "cognia.error.recheck-uncited" });
  assert.equal(asked.length, 2, "a material that cites nothing asks no model");
});

test("domain deleted during generation cannot reappear as a dangling draft classification", { timeout: 10_000 }, async t => {
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<string>();
  const f = await fixture(t, async () => { started.resolve(); return release.promise; });
  const { domain } = await f.bound.invoke(actions.createDomain, { name: "Delete while awaiting" });
  const { material } = await f.bound.invoke(actions.createMaterial, { title: "Source", body: "Evidence", domain_id: domain.id });
  const pending = f.bound.invoke(actions.synthesize, { material_ids: [material.id] }); const rejected = assert.rejects(pending, { code: "cognia.not_found" });
  await started.promise; await f.bound.invoke(actions.deleteDomain, { id: domain.id });
  release.resolve(JSON.stringify({ title: "Finding", body: "Evidence [S1]", cited: ["S1"] })); await rejected;
  assert.equal((await f.read()).drafts.length, 0); assert.equal((await f.read()).domains.length, 0);
});

test("query filters evidence by domain; failure and cancellation never persist a draft, while an answer citing nothing valid is kept (BP cognia AI draft kept)", async t => {
  let output = JSON.stringify({ title: "Good", body: "Evidence [S1]", cited: ["S1"] }), calls = 0;
  // The model first picks the question's materials from the domain's catalog (cognia.pick), then answers: "calls" counts answers.
  const f = await fixture(t, async (prompt, options) => {
    assert.ok(!prompt.includes("OTHER_DOMAIN"));
    if (options?.structured?.name === "cognia_pick") {
      const { question } = JSON.parse(prompt.split("\n", 1)[0]!);
      return JSON.stringify({ labels: question === "火星冰川" ? [] : ["M1"] });
    }
    assert.equal(options?.structured?.name, "cognia_answer");
    calls++; return output;
  });
  const { domain } = await f.bound.invoke(actions.createDomain, { name: "selected" });
  await f.bound.invoke(actions.createMaterial, { title: "知识导入", body: "保留原文和来源", domain_id: domain.id });
  await f.bound.invoke(actions.createMaterial, { title: "知识导入", body: "OTHER_DOMAIN" });
  const queried = await f.bound.invoke(actions.query, { question: "知识导入有什么原则", domain_id: domain.id });
  assert.ok("draft" in queried);
  assert.equal(queried.draft.references.length, 1);
  await assert.rejects(f.bound.invoke(actions.query, { question: "火星冰川" }), { code: "cognia.invalid" }); assert.equal(calls, 1);
  output = JSON.stringify({ title: "Wrong", body: "Something [S9]", cited: ["S9"] }); const kept = await f.bound.invoke(actions.query, { question: "知识导入", domain_id: domain.id });
  assert.ok("draft" in kept);
  assert.equal(kept.draft.body, "Something [S9]"); assert.equal(kept.draft.uncited, true);
  output = ""; await assert.rejects(f.bound.invoke(actions.query, { question: "知识导入", domain_id: domain.id }), { code: "cognia.model_invalid" });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(f.service.invoke({ ...f.caller, signal: controller.signal }, actions.query, { question: "知识导入", domain_id: domain.id }), { name: "AbortError" });
  assert.equal((await f.read()).drafts.length, 2);
  const store = openCogniaStore(f.home, f.reference.project_id); try { assert.equal(store.drafts().length, 2); } finally { store.close(); }
});


function cut(text: string): Response {
  const events = [
    { type: "message_start", message: { id: "cut", type: "message", role: "assistant", model: "fixture-model", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 10 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } });
}

async function modelLibrary(t: test.TestContext, answer: Parameters<typeof recordingTextModel>[2]) {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  const { requests } = await recordingTextModel(t, env.home, answer, env.withCatalog);
  const { reference, project_id } = await env.createProject("Cognia answers", [COGNIA_PLUGIN_ID]);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: COGNIA_ACTION_PERMISSIONS };
  const client = env.host.actionClient(reference), bound = bindActionClient(client, () => caller);
  const { material } = await bound.invoke(actions.createMaterial, { title: "Source", body: "Evidence" });
  // Read all rows, including any archived draft which the workspace would hide.
  const storedDraftIds = () => {
    const db = openPartitionLibraryDatabase(env.home, project_id, COGNIA_PLUGIN_ID);
    try { return db.prepare<[], { id: string }>("SELECT id FROM cognia_drafts").all().map(row => row.id); }
    finally { db.close(); }
  };
  return { bound, client, caller, requests, material, storedDraftIds, home: env.home, host: env.host, space: { reference, project_id } };
}

test("Cognia stops at a truncated selection and returns the entire reply without drafting", async t => {
  const raw = '  資料 🟢\n{"labels":["M1",  ';
  const { bound, requests } = await modelLibrary(t, () => cut(raw));
  await assert.rejects(bound.invoke(actions.query, { question: "Which sources?" }), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "cognia.model_invalid");
    assert.deepEqual(error.details, { json_invalid: true, truncated: true, text: raw });
    assert.equal(error.text_key, "common.error.model-output-truncated", "cut short, not an invalid selection");
    return true;
  });
  assert.deepEqual((await bound.invoke(actions.workspace, {})).drafts, []);
  assert.equal(requests.length, 1);
});

for (const mode of ["query", "synthesize"] as const) test(`Cognia ${mode} replays a truncated answer through review and adoption without generating again`, async t => {
  const raw = '  {"title":"Draft","body":"First  line\n# <未完> 🟢\n';
  let pick = mode === "query";
  const expected = pick ? 2 : 1;
  const { bound, requests, material: source } = await modelLibrary(t, () => {
    if (!pick) return cut(raw);
    pick = false;
    return cogniaScriptedResponse({ name: "submit_answer", input: { labels: ["M1"] } });
  });
  const result = mode === "query"
    ? await bound.invoke(actions.query, { question: "What does the source say?" })
    : await bound.invoke(actions.synthesize, { material_ids: [source.id] });
  assert.equal(requests.length, expected);
  assert.equal(result.raw_text, raw);
  assert.equal(result.truncated, true);
  assert.equal(result.json_invalid, true);
  const { id } = result.draft;
  const workspace = await bound.invoke(actions.workspace, {});
  assert.deepEqual(workspace.drafts.map(d => [d.id, d.truncated, d.json_invalid]), [[id, true, true]]);
  const reopened = await bound.invoke(actions.draft, { id });
  for (const draft of [result.draft, reopened.draft]) {
    assert.equal(draft.body, raw);
    assert.equal(draft.truncated, true);
    assert.equal(draft.json_invalid, true);
    assert.deepEqual(draft.references, []);
  }
  const graph = { domains: [], sources: [], materials: [], versions: [], drafts: [{ draft: reopened.draft, archived: 0 }] };
  assert.deepEqual(validateKnowledgeGraph(graph).drafts[0]!.draft, result.draft);
  const bad = { ...reopened.draft, truncated: "true" };
  assert.throws(() => validateKnowledgeGraph({ ...graph, drafts: [{ draft: bad, archived: 0 }] }), { code: "cognia.invalid", text_key: "common.error.invalid" });
  const { material } = await bound.invoke(actions.saveDraft, { id });
  const saved = await bound.invoke(actions.read, { id: material.id });
  assert.equal(saved.material.body, raw);
  assert.equal(saved.truncated, true);
  assert.equal(saved.json_invalid, true);
  await bound.invoke(actions.updateMaterial, { id: material.id, title: material.title, body: "My completed text" });
  const edited = await bound.invoke(actions.read, { id: material.id });
  assert.equal(edited.truncated, undefined);
  assert.equal(edited.json_invalid, undefined);
  assert.equal((await bound.invoke(actions.read, { id: material.id, revision: 1 })).truncated, true);
  assert.equal(requests.length, expected);
});

const sourceQuery = { question: "What does the source say?" };
const pickSource = () => cogniaScriptedResponse({ name: "submit_answer", input: { labels: ["M1"] } });
const citedAnswer = (body: string) => cogniaScriptedResponse({ name: "submit_answer", input: { title: "Finding", body, cited: ["S1"] } });

async function draftAtCommit(t: test.TestContext, mode: "query" | "synthesize", answer: () => Response) {
  let pick = mode === "query";
  const { home, bound, requests, material, storedDraftIds } = await modelLibrary(t, () => {
    if (!pick) return answer();
    pick = false;
    return pickSource();
  });
  const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const control = { async beforeEffect() {
    // Only the draft transaction's write check sets checked.passed here. Neither model call
    // sets it during dispatch or delivery, and SQLite waits for this check before BEGIN.
    if (!currentPluginAction()?.checked?.passed) return;
    ready.resolve();
    await release.promise;
  } };
  const pending = mode === "query" ? bound.invoke(actions.query, sourceQuery, control)
    : bound.invoke(actions.synthesize, { material_ids: [material.id] }, control);
  await Promise.race([ready.promise, pending.then(() => assert.fail("Draft committed before the edit window"))]);
  return { home, bound, requests, material, storedDraftIds, pending, resume: release.resolve };
}

for (const mode of ["query", "synthesize"] as const) test(`104-1b T1 Cognia ${mode} cites the fixed source after a post-answer edit`, { timeout: 30_000 }, async t => {
  const { bound, requests, material, storedDraftIds, pending, resume } = await draftAtCommit(t, mode, () => citedAnswer("Original finding [S1]"));
  const reference = { label: "S1", material_id: material.id, revision: 1, title: "Source", path: material.path, body: "Evidence" };
  const expected = mode === "query" ? 2 : 1;
  try {
    assert.equal(requests.length, expected);
    assert.deepEqual(parseFencedMaterials(wireText(requests.at(-1)!)), [reference]);
    const edited = await bound.invoke(actions.updateMaterial, { id: material.id, title: "Revised source", body: "New evidence" });
    assert.equal(edited.material.revision, 2);
    assert.deepEqual(storedDraftIds(), []);
  } finally { resume(); }
  const { draft } = await pending;
  const current = (await bound.invoke(actions.read, { id: material.id })).material;
  assert.deepEqual([current.revision, current.title, current.body], [2, "Revised source", "New evidence"]);
  const reopened = (await bound.invoke(actions.draft, { id: draft.id })).draft;
  assert.deepEqual(draft.references, [reference]);
  // Reading the draft says the cited source has a later version; the citation itself stays at the one it used.
  assert.deepEqual(reopened, { ...draft, references: [{ ...reference, changed: true }] });
  assert.equal(reopened.body, "Original finding [S1]");
  assert.deepEqual(storedDraftIds(), [draft.id]);
  assert.equal(requests.length, expected);
});

for (const [stage, change] of [["selection", "stop"], ["answer", "cancel"], ["answer", "revoke"]] as const) {
  test(`104-1b T2 Cognia query: ${change} during ${stage} leaves only a fresh query's draft after recovery`, { timeout: 30_000 }, async t => {
    const waiting = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    t.signal.addEventListener("abort", () => release.resolve(), { once: true });
    const paused = stage === "selection" ? 1 : 2;
    let calls = 0;
    const { host, space, bound, client, caller, requests, material, storedDraftIds } = await modelLibrary(t, async () => {
      const call = ++calls;
      if (call === paused) { waiting.resolve(); await release.promise; }
      if (call === 1 || call === paused + 1) return pickSource();
      return citedAnswer(call === paused ? "Late answer [S1]" : "Fresh answer [S1]");
    });
    const { platform, install } = await partitionInstallation(host, space, COGNIA_PLUGIN_ID);
    const grant = (enabled: boolean) => setServiceSwitch(host.permissions!.service, COGNIA_PLUGIN_ID, space.project_id, "model:invoke", enabled);
    const controller = new AbortController();
    const pending = client.invoke({ ...caller, signal: controller.signal }, actions.query, sourceQuery);
    const refused = assert.rejects(pending, change === "cancel" ? { name: "AbortError" }
      : { code: change === "revoke" ? "plugin.grant_denied" : "extension_host.plugin_stopped" });
    try {
      await Promise.race([waiting.promise, refused.then(() => assert.fail("Query refused before the requested stage"))]);
      assert.equal(requests.length, paused);
      const labels = requests.map(request => parseFencedMaterials<{ label: string }[]>(wireText(request)).map(item => item.label));
      assert.deepEqual(labels, stage === "selection" ? [["M1"]] : [["M1"], ["S1"]]);
      if (change === "stop") await platform.runtime.stop(install.install_id);
      else if (change === "revoke") await grant(false);
      else controller.abort();
      await refused;
      assert.deepEqual(storedDraftIds(), []);
      // Restore access while the old request is still held at the model.
      if (change === "stop") assert.equal((await platform.supervisor.restart(COGNIA_PLUGIN_ID)).status, "running");
      if (change === "revoke") await grant(true);
    } finally { release.resolve(); }
    assert.deepEqual((await bound.invoke(actions.read, { id: material.id })).material, material);
    assert.deepEqual(storedDraftIds(), []);
    assert.equal(requests.length, paused);
    const { draft } = await bound.invoke(actions.query, sourceQuery);
    assert.equal(draft.body, "Fresh answer [S1]");
    assert.deepEqual((await bound.invoke(actions.draft, { id: draft.id })).draft, draft);
    assert.deepEqual(storedDraftIds(), [draft.id]);
    assert.equal(requests.length, paused + 2);
  });
}

for (const [mode, reply] of [["query", "complete"], ["synthesize", "complete"], ["synthesize", "truncated"]] as const) {
  test(`104-1b T3 Cognia ${mode} refuses a ${reply} draft when the model binding changes at commit`, { timeout: 30_000 }, async t => {
    const { home, bound, requests, storedDraftIds, pending, resume } = await draftAtCommit(t, mode,
      () => reply === "truncated" ? cut("Partial answer") : citedAnswer("Old answer [S1]"));
    const expected = mode === "query" ? 2 : 1;
    try {
      assert.equal(requests.length, expected);
      withConnectorConnections(home, store => {
        const connection = store.list("model-api")[0]!;
        store.setEnabled(connection.connection_id, false);
        store.setEnabled(connection.connection_id, true);
      });
    } finally { resume(); }
    await assert.rejects(pending, { code: "actions.configuration_changed" });
    const workspace = await bound.invoke(actions.workspace, {});
    assert.equal(workspace.ai_available, true);
    assert.deepEqual(workspace.drafts, []);
    assert.deepEqual(storedDraftIds(), []);
    assert.equal(requests.length, expected);
  });
}

test("schema failures keep the complete paid reply in the review draft, including prose around otherwise valid JSON", async t => {
  const value = { title: "Model title", body: "From the source [S1]", cited: ["S1"] };
  const replies = [
    JSON.stringify({ ...value, cited: "S1" }),
    JSON.stringify({ ...value, body: "  \n " }),
    `  Here is the answer:\n${JSON.stringify(value)}\nEnd of answer.\n`,
  ];
  let next = 0;
  const f = await fixture(t, async () => replies[next++]!);
  const { material } = await f.bound.invoke(actions.createMaterial, { title: "Source", body: "Evidence" });
  for (const raw of replies) {
    const outcome = await f.bound.invoke(actions.synthesize, { material_ids: [material.id] });
    assert.ok("draft" in outcome);
    assert.equal(outcome.raw_text, raw);
    assert.equal(outcome.json_invalid, true);
    assert.equal(outcome.truncated, undefined);
    const { draft } = outcome;
    assert.equal(draft.title, material.title);
    assert.equal(draft.body, raw);
    assert.equal(draft.uncited, true);
    assert.deepEqual(draft.references, []);
    const reopened = (await f.bound.invoke(actions.draft, { id: draft.id })).draft;
    assert.equal(reopened.body, raw);
    assert.equal(reopened.json_invalid, true);
    assert.equal(reopened.truncated, undefined);
  }
  assert.equal(next, replies.length);
});

test("prose around a catalog selection preserves the full paid reply structurally and stops before answering", async t => {
  const raw = 'Here are the sources:\n{"labels":["M1"]}\nAll done.';
  const query = { question: "What does the source say?" };
  let onReply: (() => void) | undefined, calls = 0;
  const f = await fixture(t, async (_prompt, options) => {
    assert.equal(options?.structured?.name, "cognia_pick");
    calls++;
    onReply?.();
    return raw;
  });
  await f.bound.invoke(actions.createMaterial, { title: "Source", body: "Evidence" });
  const permissions = COGNIA_ACTION_PERMISSIONS.filter(permission => permission !== "model:invoke");
  await assert.rejects(f.service.invoke({ ...f.caller, permissions }, actions.query, query), { code: "actions.forbidden" });
  assert.equal(calls, 0);

  let allowed = true;
  onReply = () => { allowed = false; };
  const assertCurrent = () => { if (!allowed) throw new Error("caller revoked"); };
  await assert.rejects(f.service.invoke({ ...f.caller, assert_authority_current: assertCurrent }, actions.query, query), { message: "caller revoked" });
  const controller = new AbortController();
  onReply = () => controller.abort();
  await assert.rejects(f.service.invoke({ ...f.caller, signal: controller.signal }, actions.query, query), { name: "AbortError" });

  onReply = undefined;
  await assert.rejects(f.bound.invoke(actions.query, query), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "cognia.model_invalid");
    assert.equal(error.kind, "upstream");
    assert.equal(error.text_key, "cognia.ai.invalid-selection");
    assert.deepEqual(error.details, { json_invalid: true, text: raw });
    assert.ok(!error.message.includes(raw));
    return true;
  });
  assert.equal(calls, 3);
  assert.deepEqual((await f.read()).drafts, []);
});

test("a synthesis takes every material the person selected", async t => {
  const f = await fixture(t, async prompt => {
    for (let at = 1; at <= 6; at++) assert.ok(prompt.includes(`Evidence ${at}`));
    return JSON.stringify({ title: "Six sources", body: "Together [S6]", cited: ["S6"] });
  });
  const material_ids: string[] = [];
  for (let at = 1; at <= 6; at++) material_ids.push((await f.bound.invoke(actions.createMaterial, { title: `Source ${at}`, body: `Evidence ${at}` })).material.id);
  const outcome = await f.bound.invoke(actions.synthesize, { material_ids });
  assert.ok("draft" in outcome);
  assert.deepEqual(outcome.draft.references.map(reference => reference.material_id), [material_ids[5]]);
});

test("explicit material versions select what the user saw, including deleted current records, and reject ambiguous selections", async t => {
  const f = await fixture(t, async prompt => { assert.match(prompt, /Historical evidence/); assert.doesNotMatch(prompt, /Latest evidence/); return JSON.stringify({ title: "Historical answer", body: "Source at the selected revision [S1]", cited: ["S1"] }); });
  const { material } = await f.bound.invoke(actions.createMaterial, { title: "Source", body: "Historical evidence" });
  await f.bound.invoke(actions.updateMaterial, { id: material.id, title: "Source", body: "Latest evidence" });
  const material_refs = [{ id: material.id, revision: 1 }];
  await f.bound.invoke(actions.deleteMaterial, { id: material.id });
  const historyOutcome = await f.bound.invoke(actions.synthesize, { material_refs });
  assert.ok("draft" in historyOutcome);
  const { draft } = historyOutcome;
  assert.equal(draft.references[0]!.revision, 1); assert.equal(draft.references[0]!.body, "Historical evidence");
  for (const input of [{}, { material_refs, material_ids: [material.id] }, { material_refs: [...material_refs, ...material_refs] }, { material_refs: [{ id: material.id, revision: 0 }] }]) {
    await assert.rejects(f.bound.invoke(actions.synthesize, input), { code: "actions.input_invalid" });
  }
});

test("published Cognia domains, upload sources, text and attachment bytes remain independent", async t => {
  const { personal, project, publish, me } = await publishingProject(t, createCogniaPlugin().manifest);
  const { material } = await personal.invoke(actions.createMaterial, { title: "Private", body: "mine" });
  await assert.rejects(publish("cognia_source", material.source_id), { code: "cognia.not_found" });
  const folder = { kind: "markdown" as const, locator: "local:/private/library", name: "Books", files: [file("book.md", "Notes")] };
  const local = await personal.invoke(actions.preview, folder);
  const other = await project.invoke(actions.preview, folder);
  assert.notEqual(local.preview.source.id, other.preview.source.id, "a local path is not a source identifier");
  const imported = await personal.invoke(actions.commit, { preview_id: local.preview.id });
  const published = await publish("cognia_source", imported.receipt.source_id);
  assert.equal(published.file.data, folder.name + "\nMarkdown");
  assert.ok(!published.file.data.includes(folder.locator));
  const { domain } = await personal.invoke(actions.createDomain, { name: "Team" });
  const publishedDomain = await publish("cognia_domain", domain.id);
  const domainId = await publishedDomain.save();
  const secondId = await publishedDomain.save();
  assert.notEqual(secondId, domainId);
  await project.invoke(actions.updateDomain, { id: domainId, name: "New team" });
  const pdf = file("personal/bill.pdf", "%PDF-1.4\ncontent");
  const { preview } = await personal.invoke(actions.preview, { kind: "markdown", name: "Library", domain_id: domain.id,
    files: [file("personal/text.md", "Long form"), pdf] });
  const { receipt } = await personal.invoke(actions.commit, { preview_id: preview.id });
  const source = await publish("cognia_source", receipt.source_id);
  const sourceId = await source.save();
  const workspace = await project.invoke(actions.workspace, {});
  assert.equal(workspace.domains.find(d => d.id === domainId)?.name, "New team");
  assert.equal(workspace.domains.find(d => d.id === secondId)?.name, "Team (2)");
  const copy = workspace.sources.find(s => s.id === sourceId)!;
  assert.deepEqual([copy.locator, copy.domain_id, copy.name], ["upload", null, "Library"]);
  assert.deepEqual(workspace.items, []);
  const entries = await personal.invoke(actions.workspace, {});
  const text = entries.items.find(item => item.path.endsWith(".md"))!;
  const doc = await publish("cognia_material", text.id);
  assert.equal(doc.file.data, "Long form");
  const id = await doc.save();
  const saved = (await project.invoke(actions.read, { id })).material;
  assert.deepEqual([saved.source_id, saved.domain_id, saved.body], ["manual", null, "Long form"]);
  await project.invoke(actions.updateMaterial, { id, title: "Plan", body: "Modified" });
  assert.equal((await personal.invoke(actions.read, { id: text.id })).material.body, "Long form");
  const original = entries.items.find(item => item.role === "attachment")!;
  const attachment = await publish("cognia_material", original.id);
  assert.equal(attachment.file.data, pdf.data);
  const request = { ...attachment.here, version_uuid: attachment.version_uuid, request_id: "project-pdf" };
  const { object: { id: pdfId } } = await me.invoke(publishingActions.saveCopy, request);
  const before = (await project.invoke(actions.read, { id: pdfId })).material;
  assert.equal((await project.invoke(actions.download, { id: pdfId })).data, pdf.data);
  const edit = { id: pdfId, title: "Invoice", domain_id: domainId, body: before.body };
  await assert.rejects(project.invoke(actions.updateMaterial, { ...edit, body: "overwrite" }),
    { code: "cognia.invalid", text_key: "cognia.error.attachment-fields-only" });
  await assert.rejects(personal.invoke(actions.updateMaterial, { ...edit, id: original.id, domain_id: domain.id }),
    { code: "cognia.invalid", text_key: "cognia.error.attachment-edit-source" });
  const updated = await project.invoke(actions.updateMaterial, edit);
  assert.deepEqual(updated.previous, before);
  assert.equal((await me.invoke(publishingActions.saveCopy, request)).object.id, pdfId);
  const after = (await project.invoke(actions.read, { id: pdfId })).material;
  assert.deepEqual([after.title, after.domain_id, after.mime, after.revision], ["Invoice", domainId, before.mime, before.revision + 1]);
  assert.deepEqual((await project.invoke(actions.read, { id: pdfId, revision: before.revision })).material, before);
  assert.equal((await project.invoke(actions.download, { id: pdfId })).data, pdf.data);
  assert.equal((await personal.invoke(actions.read, { id: original.id })).material.title, original.title);
  assert.equal((await me.invoke(publishingActions.open, attachment.here)).file.data, pdf.data);
});
