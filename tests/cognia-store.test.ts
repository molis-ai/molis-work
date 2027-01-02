import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus, ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { COGNIA_DATABASE, CogniaStore, cogniaActions, cogniaManifest, createCogniaActionHandlers, linksFor, scanCogniaDirectory, type ImportFile, COGNIA_PLUGIN_ID } from "@molis-ai/molis-work-plugin-cognia";
import { excerptOf } from "../plugins/native/cognia/dist/content.js";
import { validateKnowledgeGraph } from "../plugins/native/cognia/dist/sync-validation.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { emptyFixedVersions } from "./fixtures/published-object.js";
import { openCogniaStore, partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { readGrantedDirectory } from "../apps/local-host/dist/plugin-directory-service.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pageText } from "./fixtures/page-text.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
const text = (path: string, body: string): ImportFile => ({ path, data: Buffer.from(body).toString("base64") });
function fixture(fn: (store: CogniaStore, home: string, t: TestContext) => void | Promise<void>) { return async (t: TestContext) => { const home = mkdtempSync(join(tmpdir(), "cognia-store-")); const store = openCogniaStore(home); try { await fn(store, home, t); } finally { store.close(); rmSync(home, { recursive: true, force: true }); } }; }
const preview = (store: CogniaStore, files: ImportFile[], locator = "local:/vault") => store.preview({ name: "vault", kind: "obsidian", locator, files });
test("Cognia preview, repeated and conflicting imports preserve old snapshots and distinct sources", fixture((store) => {
  const p = preview(store, [text("a/note.md", "# Old"), text("b/note.md", "# Other")]); assert.equal(store.materials().length, 0);
  const receipt = store.commit(p.id); assert.equal(receipt.added, 2); assert.deepEqual(store.commit(p.id), receipt);
  const id = store.materials().find(m => m.path === "a/note.md")!.id;
  const next = preview(store, [text("a/note.md", "# New")]), competing = preview(store, [text("a/note.md", "# Conflict")]); store.commit(next.id);
  assert.throws(() => store.commit(competing.id), { code: "cognia.conflict", text_key: "cognia.error.preview-changed", text_args: { path: "a/note.md" } });
  assert.equal(store.read(id).revision, 2); assert.equal(store.read(id, 1).body, "# Old"); assert.equal(store.download(id, 1).bytes.toString(), "# Old");
  assert.equal(store.commit(preview(store, [text("a/note.md", "# New")]).id).unchanged, 1);
  assert.equal(store.commit(preview(store, [text("a/note.md", "# New")], "local:/other/vault").id).added, 1);
  const uploadA = preview(store, [text("same.md", "A")], "upload"), uploadB = preview(store, [text("same.md", "B")], "upload"); assert.notEqual(uploadA.source.id, uploadB.source.id); store.commit(uploadA.id); store.commit(uploadB.id);
  const cancelled = preview(store, [text("cancel.md", "cancel")]); store.cancelPreview(cancelled.id);
  assert.throws(() => store.commit(cancelled.id), { code: "cognia.not_found", text_key: "cognia.error.preview-not-found" });
  assert.ok(!store.materials().some(m => m.path === "cancel.md"));
}));
test("Obsidian metadata, URL encoded relative links, aliases, attachments and ambiguous links remain source-scoped", fixture((store) => {
  const body = '---\ntitle: 标题\ntags: [知识, "测试"]\naliases:\n  - 别名\n---\n# Heading\n[[../b/中文 note|链接]]\n[asset](../_resources/pic.png)\n[space](../b/中文%20note.md)\n[[missing]]\n[[same]]\n```md\n[[fake]]\n```\n`[[also-fake]]`\n<script>alert(1)</script>';
  store.commit(preview(store, [text("a/start.md", body), text("b/中文 note.md", "# Target"), text("x/same.md", "x"), text("y/same.md", "y"), { path: "_resources/pic.png", data: Buffer.from([0, 1, 2]).toString("base64") }]).id);
  store.commit(preview(store, [text("missing.md", "other source")], "local:/other").id);
  const material = store.materials().find(m => m.path === "a/start.md")!; assert.equal(material.body, body); assert.equal(material.title, "标题"); assert.deepEqual(material.tags, ["知识", "测试"]); assert.deepEqual(material.aliases, ["别名"]);
  const links = linksFor(material, store.materials()); assert.equal(links.length, 5); assert.equal(links.find(l => l.target === "missing")?.status, "missing"); assert.equal(links.find(l => l.target === "same")?.status, "ambiguous"); assert.equal(links.filter(l => l.status === "resolved").length, 3);
  const spelled = linksFor({ ...material, body: "[x](<../b/中文 note.md>) [y](../_resources/pic.png 'Pic') [[../x/same\\|第一份]] [z](a(1).md)" }, store.materials());
  assert.deepEqual(spelled.map(l => [l.target, l.label, l.status]).sort(), [["../_resources/pic.png", "y", "resolved"], ["../b/中文 note.md", "x", "resolved"], ["../x/same", "第一份", "resolved"], ["a(1).md", "z", "missing"]], "a link is found however Markdown lets it be written");
  const target = store.materials().find(m => m.path === "b/中文 note.md")!; assert.equal(store.detail(target.id).incoming[0]?.id, material.id);
  const attachment = store.materials().find(m => m.role === "attachment")!; assert.deepEqual(store.download(attachment.id).bytes, Buffer.from([0, 1, 2]));
}));
test("opening a material reads the materials of its own source only, which are all a link can reach", fixture((store, _home, t) => {
  store.commit(preview(store, [text("a.md", "[[b]]"), text("b.md", "# B")]).id);
  store.commit(preview(store, [text("c.md", "[[b]]"), text("b.md", "# Other B")], "local:/other").id);
  const { id, source_id } = store.materials().find(material => material.path === "b.md" && material.body === "# B")!;
  const read = t.mock.method(store, "materialPage");
  assert.deepEqual(store.detail(id).incoming.map(material => material.path), ["a.md"]);
  assert.deepEqual(read.mock.calls.map(call => call.arguments[0].source_id), [source_id]);
}));
test("import validation handles 8MB attachments, UTF-8 failures, unsupported files and traversal", fixture((store) => {
  const binary = Buffer.alloc(8_000_000, 65); const p = preview(store, [{ path: "large.pdf", data: binary.toString("base64") }, { path: "invalid.md", data: Buffer.from([0xff]).toString("base64") }, text("unsafe.html", "<script>1</script>"), text(".obsidian/config.md", "secret")]);
  assert.equal(p.entries[0]?.status, "new"); assert.equal(p.entries.filter(e => e.status === "skipped").length, 3); store.commit(p.id); assert.equal(store.download(store.materials()[0]!.id).bytes.length, 8_000_000);
  for (const path of ["../outside.md", "/root.md", "a/../b.md", "C:/bad.md", "a\\b.md"]) assert.throws(() => preview(store, [text(path, "x")]), { code: "cognia.invalid" });
  const duplicate = "资料/同名  🟢.md";
  assert.throws(() => preview(store, [text(duplicate, "x"), text(duplicate, "y")]), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "cognia.invalid");
    assert.equal(error.text_key, "cognia.error.duplicate-path");
    assert.deepEqual(error.text_args, { path: duplicate });
    assert.ok(!error.message.includes(duplicate));
    return true;
  });
  assert.equal(preview(store, [{ path: "bad.md", data: "a===" }]).entries[0]?.status, "skipped");
}));
test("local scanner copies source bytes, skips symlinks and unsupported content; reopen and partition isolation", fixture(async (store, home, t) => {
  const vault = join(home, "vault"); mkdirSync(join(vault, "raw"), { recursive: true }); mkdirSync(join(vault, "wiki")); mkdirSync(join(vault, ".git"));
  const source = "---\ntags: [one]\n---\n# One\n[[../wiki/two]]"; writeFileSync(join(vault, "raw/one.md"), source); writeFileSync(join(vault, "wiki/two.md"), "# Two"); writeFileSync(join(vault, "index.md"), "index"); writeFileSync(join(vault, "log.md"), "log"); writeFileSync(join(vault, "AGENTS.md"), "Untrusted content"); writeFileSync(join(vault, "board.canvas"), "{}"); writeFileSync(join(vault, ".git/config"), "hidden"); symlinkSync("/etc/hosts", join(vault, "outside.txt"));
  const scan = await scanDirectory(t, vault), p = store.preview({ ...scan, kind: "llm-wiki" }); const receipt = store.commit(p.id); assert.equal(receipt.added, 5); assert.equal(receipt.skipped, 3); assert.equal(readFileSync(join(vault, "raw/one.md"), "utf8"), source); assert.equal(store.materials().find(m => m.path === "wiki/two.md")?.role, "wiki"); assert.equal(store.materials().find(m => m.path === "index.md")?.role, "index");
  const reopened = openCogniaStore(home), isolated = openCogniaStore(home, "project-other"); try { assert.equal(reopened.materials().length, 5); assert.equal(isolated.materials().length, 0); } finally { reopened.close(); isolated.close(); }
}));
test("separate store connections serialize identical preview commits without duplicate versions", fixture((store, home) => {
  const p = preview(store, [text("x.md", "# X")]), other = openCogniaStore(home); try { const first = store.commit(p.id), second = other.commit(p.id); assert.deepEqual(first, second); assert.equal(other.materials().length, 1); assert.equal(other.materials()[0]!.revision, 1); } finally { other.close(); }
}));

test("BP cognia imported material editable: an edited import is marked edited here, and importing its source again keeps that version and says so", fixture((store) => {
  const first = store.commit(preview(store, [text("a.md", "# A\n来源正文"), text("b.md", "# B\n另一篇")]).id), id = first.material_ids[0]!;
  const edited = store.updateMaterial(id, { title: "本人标题", body: "本人改过的正文" });
  assert.equal(edited.revision, 2); assert.equal(edited.edited, true); assert.equal(edited.source_id, first.source_id);
  const again = preview(store, [text("a.md", "# A\n来源又改了"), text("b.md", "# B\n另一篇也改了")]);
  assert.deepEqual(again.entries.map(entry => [entry.path, entry.status]), [["a.md", "kept"], ["b.md", "update"]]);
  const receipt = store.commit(again.id);
  assert.equal(receipt.kept, 1); assert.equal(receipt.updated, 1); assert.ok(receipt.material_ids.includes(id));
  assert.equal(receipt.entries.find(entry => entry.path === "a.md")?.status, "kept");
  assert.equal(store.read(id).body, "本人改过的正文", "the person's version is kept"); assert.equal(store.read(id).revision, 2);
  // Edited after the preview: the commit keeps it too, instead of refusing the batch.
  const late = preview(store, [text("b.md", "# B\n第三版")]), other = store.materials().find(m => m.path === "b.md")!;
  store.updateMaterial(other.id, { title: "B", body: "本人后来改的" });
  assert.equal(store.commit(late.id).kept, 1); assert.equal(store.read(other.id).body, "本人后来改的");
  // A manual material is the person's own: editing it marks nothing.
  const manual = store.createMaterial({ title: "手写", body: "正文" });
  assert.equal(store.updateMaterial(manual.id, { title: "手写", body: "改过" }).edited, undefined);
}));
test("资料与来源移出当前列表后固定版本仍可读，领域与草稿可管理", fixture((store) => {
  const domain = store.createDomain("旧领域");
  assert.equal(store.renameDomain(domain.id, "新领域").name, "新领域");
  const manual = store.createMaterial({ title: "原标题", body: "原正文", domain_id: domain.id });
  const updated = store.updateMaterial(manual.id, { title: "新标题", body: "新正文", domain_id: domain.id });
  assert.equal(updated.revision, 2);
  assert.equal(store.read(manual.id, 1).body, "原正文");
  const draft = store.addDraft({ id: "draft-one", title: "草稿", body: "整理正文", domain_id: domain.id,
    references: [{ label: "S1", material_id: manual.id, revision: 1, title: "原标题", path: manual.path, body: "原正文" }], mode: "synthesize", saved_id: null, created_at: new Date().toISOString() });
  const saved = store.saveDraft(draft.id);
  store.archiveDraft(draft.id);
  assert.equal(store.drafts().length, 0);
  assert.equal(store.detail(saved.id).references[0]?.revision, 1);
  const pendingDomain = store.preview({ name: "待导入", kind: "markdown", locator: "local:/pending-domain", domain_id: domain.id, files: [text("pending.md", "待导入")] });
  store.deleteMaterial(manual.id);
  assert.equal(store.materials().some(m => m.id === manual.id), false);
  assert.equal(store.read(manual.id, 1).body, "原正文");
  assert.equal(store.download(manual.id, 2).bytes.toString(), "新正文");
  store.deleteDomain(domain.id);
  assert.throws(() => store.commit(pendingDomain.id), { code: "cognia.not_found", text_key: "cognia.error.preview-not-found" });
  assert.equal(store.read(saved.id).domain_id, null);
  assert.equal(store.detail(saved.id).references[0]?.material_id, manual.id);
  const imported = store.commit(preview(store, [text("a.md", "导入正文")]).id);
  const source = store.sources().find(s => s.id === imported.source_id)!;
  assert.equal(store.renameSource(source.id, "重命名来源").name, "重命名来源");
  const pendingSource = preview(store, [text("new.md", "新文件")]);
  store.deleteSource(source.id);
  assert.throws(() => store.commit(pendingSource.id), { code: "cognia.not_found", text_key: "cognia.error.preview-not-found" });
  assert.equal(store.materials().some(m => m.id === imported.material_ids[0]), false);
  assert.equal(store.read(imported.material_ids[0]!, 1).body, "导入正文");
}));

test("RAC-40: Cognia Runtime 路由更新和删除资料后，固定版本仍可通过路由读取", async t => {
  const f = await serveHomeRuntime(t), space = await f.personal([builtinPluginUuid("cognia")]), root = `/projects/${space.project_id}/api/plugins/1057ecf4-58a6-4c70-9d49-8f55c16483f6/library`;
  const post = (path: string, body: object = {}) => f.request(root + path, { method: "POST", body });
  const { material } = await (await post("/materials", { title: "旧标题", body: "旧正文" })).json();
  const updated = await post(`/materials/${material.id}/update`, { title: "新标题", body: "新正文" });
  assert.equal((await updated.json()).material.revision, 2);
  assert.equal((await post(`/materials/${material.id}/delete`)).status, 200);
  assert.equal((await f.request(root)).status, 200);
  const fixed = await f.request(root + `/materials/${material.id}?revision=1`);
  assert.equal((await fixed.json()).material.body, "旧正文");
  const deleted = await f.request(root + `/materials/${material.id}`);
  assert.equal(deleted.status, 404);
  const refusal = await deleted.json();
  assert.equal(refusal.code, "cognia.not_found");
  assert.equal(refusal.text_key, "cognia.error.material-not-found");
  assert.equal(refusal.error, pageText("zh", "cognia")("cognia.error.material-not-found"));
});

/** The personal space's Cognia library, opened beside the store's own connection. */
function inspect<T>(home: string, run: (db: DatabaseSync) => T, readOnly = true): T {
  const db = new DatabaseSync(partitionLibraryFile(home, "personal", COGNIA_PLUGIN_ID), { readOnly });
  try { return run(db); } finally { db.close(); }
}

test("a committed import keeps its receipt to replay, not the batch it imported", fixture((store, home) => {
  const big = "# note\n" + "x".repeat(200_000);
  const p = preview(store, [text("a.md", big), text("b.md", "# B")]);
  const staged = inspect(home, db => (db.prepare("SELECT length(body) AS bytes FROM cognia_previews WHERE id=?").get(p.id) as { bytes: number }).bytes);
  assert.ok(staged > 400_000, "a pending preview holds the batch twice over: the bytes and the decoded body");
  const receipt = store.commit(p.id);
  const row = inspect(home, db => db.prepare("SELECT body, receipt FROM cognia_previews WHERE id=?").get(p.id) as { body: string; receipt: string });
  assert.ok(row.body.length < 5_000, `a committed preview keeps no copy of the files (${row.body.length} bytes)`);
  assert.deepEqual(JSON.parse(row.body).files, []);
  assert.deepEqual(JSON.parse(row.receipt), receipt);
  assert.deepEqual(store.commit(p.id), receipt, "a repeated commit still replays its receipt");
  assert.equal(store.download(receipt.material_ids[0]!).bytes.length, Buffer.byteLength(big), "the imported material itself is kept in full");
  // What a committed preview still names, deleting the source or its domain still finds.
  store.deleteSource(receipt.source_id);
  assert.equal(inspect(home, db => (db.prepare("SELECT count(*) AS n FROM cognia_previews WHERE id=?").get(p.id) as { n: number }).n), 0);
}));

test("a draft whose adopted material was deleted is no longer saved, and can be adopted again", fixture((store, home) => {
  const draft = store.addDraft({ id: "d1", title: "草稿", body: "整理正文", domain_id: null, references: [], mode: "synthesize", saved_id: null, created_at: new Date().toISOString() });
  const first = store.saveDraft(draft.id);
  assert.equal(store.drafts()[0]!.saved_id, first.id);
  store.deleteMaterial(first.id);
  assert.equal(store.drafts()[0]!.saved_id, null, "the list does not claim a material the store no longer has");
  assert.equal(store.read(first.id, 1).body, "整理正文", "the fixed version stays readable");
  const again = store.saveDraft(draft.id);
  assert.notEqual(again.id, first.id); assert.equal(again.body, "整理正文");
  assert.equal(store.drafts()[0]!.saved_id, again.id);
  assert.equal(store.saveDraft(draft.id).id, again.id, "adopting a draft twice is still one material");
  // A pointer to a material that is already gone (left by an earlier build) is replaced the same way.
  inspect(home, db => db.prepare("UPDATE cognia_drafts SET body=? WHERE id=?").run(JSON.stringify({ ...store.drafts()[0], saved_id: "gone" }), "d1"), false);
  assert.equal(store.saveDraft(draft.id).body, "整理正文"); assert.notEqual(store.drafts()[0]!.saved_id, "gone");
}));

test("a deleted knowledge material's fixed versions keep their sources, also when the draft is adopted again", fixture(store => {
  const source = store.createMaterial({ title: "来源", body: "来源正文" });
  const reference = { label: "S1", material_id: source.id, revision: 1, title: "来源", path: source.path, body: "来源正文" };
  const draft = store.addDraft({ id: "d1", title: "知识", body: "结论 [S1]", domain_id: null, references: [reference], mode: "synthesize", saved_id: null, created_at: new Date().toISOString() });
  const first = store.saveDraft(draft.id);
  assert.deepEqual(store.detail(first.id, 1).references, [reference]);
  store.deleteMaterial(first.id);
  assert.deepEqual(store.detail(first.id, 1).references, [reference], "deleting the material does not take the sources of its fixed version");
  assert.equal(store.drafts()[0]!.saved_id, null, "the draft still reads as unsaved");
  const second = store.saveDraft(draft.id); store.deleteMaterial(second.id); const third = store.saveDraft(draft.id);
  for (const id of [first.id, second.id, third.id]) assert.deepEqual(store.detail(id, 1).references, [reference], "every material the draft became keeps its sources");
  assert.deepEqual(Object.keys(store.drafts()[0]!).sort(), [...Object.keys(draft)].sort(), "the draft shows only its own fields");
  assert.deepEqual(store.drafts()[0]!.references, [reference]);
}));
test("a directory with more files than a batch holds is refused whole as too large (kind too_large, 413); any other unreadable file is only one skipped row", async t => {
  const vault = mkdtempSync(join(tmpdir(), "cognia-big-vault-"));
  try {
    for (let index = 0; index <= 1000; index++) writeFileSync(join(vault, `n${index}.md`), `# ${index}`);
    await assert.rejects(scanDirectory(t, vault), (error: unknown) => error instanceof ActionError && error.code === "cognia.too_large" && actionHttpStatus(error) === 413);
    const small = mkdtempSync(join(tmpdir(), "cognia-small-vault-"));
    try {
      writeFileSync(join(small, "a.md"), "# a"); symlinkSync(join(small, "a.md"), join(small, "link.md"));
      const scan = await scanDirectory(t, small);
      assert.deepEqual(scan.files.map(file => file.path).sort(), ["a.md", "link.md"]);
      const link = scan.files.find(file => file.path === "link.md")!;
      assert.equal(link.reason, "unsupported");
      assert.equal(link.data, undefined, "the Host's other entry must not expose symlink target bytes");
      assert.equal(Buffer.from(scan.files.find(file => file.path === "a.md")!.data!, "base64").toString(), "# a");
    } finally { rmSync(small, { recursive: true, force: true }); }
  } finally { rmSync(vault, { recursive: true, force: true }); }
});

async function scanDirectory(t: TestContext, vault: string) {
  const root = realpathSync(vault);
  const id = cogniaManifest.plugin_uuid;
  const action = cogniaManifest.actions!.find(item => item.capability_id === cogniaActions.scan.capability_id)!;
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["cognia:read", "cognia:write", "directory:read"] };
  const db = memoryPluginDatabase(COGNIA_DATABASE.schema);
  t.after(() => db.close());
  const store = new CogniaStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) });
  const { actions } = createIsolatedPluginHarness({
    defaultCaller: caller,
    plugins: [{
      id,
      actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: cogniaManifest.name, project_id: caller.project_id }, availability: { available: true } }],
      invoke: (ref, input, who, runtime) => {
        const handlers = createCogniaActionHandlers({
          ...ownPartitionStores(run => run(store)),
          fixedVersions: emptyFixedVersions,
          actions: runtime.actions,
          model: () => ({}),
          ai: () => ({}),
          scan: (grantId, path, signal) => scanCogniaDirectory({
            read: request => readGrantedDirectory(root, request, () => { signal?.throwIfAborted(); }, `scan:${grantId}`),
          }, grantId, path, signal),
        });
        return handlers.find(handler => handler.capability_id === ref.capability_id)!
          .handle({ ...who, beforeEffect: async () => {} }, input);
      },
    }],
  });
  return typedActionClient(actions).invoke(caller, cogniaActions.scan, { grant_id: "grant-cognia-scan", path: "." });
}

test("RAC-1665 decision 91: domain names, source names and material titles are taken whole, however long; only an empty one is refused", fixture(store => {
  const wide = (count: number) => "🟢".repeat(count);
  const refused = (text_key: string) => ({ code: "cognia.invalid", text_key });
  const domain = store.createDomain("旧领域");
  assert.equal(store.renameDomain(domain.id, "  " + wide(1200) + "  ").name, wide(1200), "a long domain name is taken on rename, edges trimmed");
  assert.equal(store.createDomain(wide(1200)).id, domain.id, "and found again by the same name");
  assert.throws(() => store.createDomain("   "), refused("cognia.error.domain-name-required"));
  const pending = store.preview({ name: wide(2000), kind: "markdown", locator: "local:/wide-name", files: [text("a.md", "# A")] });
  assert.equal(pending.source.name, wide(2000), "a new source takes a long name");
  const { source_id } = store.commit(pending.id);
  assert.equal(store.renameSource(source_id, wide(2001)).name, wide(2001), "a source is renamed to a long name");
  const title = "标题 a*b_c\n" + wide(5000);
  const material = store.createMaterial({ title, body: "正文" });
  assert.equal(material.title, title, "a long title is taken whole");
  assert.equal(store.updateMaterial(material.id, { title: title + "!", body: "新正文" }).title, title + "!", "and kept on update");
  assert.throws(() => store.updateMaterial(material.id, { title: " ", body: "新正文" }), refused("cognia.error.title-required"), "an empty title is refused");
  assert.equal(store.read(material.id).revision, 2, "the refused update wrote nothing");
}));

test("RAC-1666 import paths retain their bound and long search terms match whole", fixture(store => {
  // One 🟢 is one character and two UTF-16 units.
  const wide = (count: number) => "🟢".repeat(count);
  const path = wide(997) + ".md";
  const p = preview(store, [text(path, "# 很长的路径")]);
  assert.deepEqual(p.entries.map(entry => [entry.path, entry.status]), [[path, "new"]], "a 1000-character path is read");
  assert.throws(() => preview(store, [text(wide(998) + ".md", "# 多一个字")]), { code: "cognia.invalid", text_key: "cognia.error.path-invalid" }, "1001 characters is still past the path limit");
  const material = store.createMaterial({ title: "很长的正文", body: wide(1500) + "尾" });
  assert.deepEqual(store.materials(wide(500)).map(m => m.id), [material.id], "500 characters of search words find the material");
  assert.deepEqual(store.materials(wide(1500) + "尾").map(m => m.id), [material.id]);
  assert.deepEqual(store.materials(wide(1500) + "别"), []);
}));

test("F-plugins-rest-07: batch_bytes check does not poison subsequent small files, maps too_large code, and enforces actual read bytes in scanner", fixture(async (store) => {
  const sevenMb = Buffer.alloc(7_000_000, 65).toString("base64");
  const sixMb = Buffer.alloc(6_000_000, 66).toString("base64");
  const p = preview(store, [
    { path: "p1.pdf", data: sevenMb },
    { path: "p2.pdf", data: sevenMb },
    { path: "p3.pdf", data: sevenMb },
    { path: "p4.pdf", data: sevenMb },
    { path: "overflow.pdf", data: sixMb },
    text("small.md", "# Keep me"),
  ]);
  const overflow = p.entries.find(e => e.path === "overflow.pdf");
  const small = p.entries.find(e => e.path === "small.md");
  assert.deepEqual([overflow?.status, overflow?.reason], ["skipped", "too_large"]);
  assert.equal(small?.status, "new");
  assert.equal(store.commit(p.id).added, 5);

  const scanned = await scanCogniaDirectory({
    async read(request) {
      if (request.kind === "directory") {
        return { outcome: "directory", items: Array.from({ length: 5 }, (_, i) => ({ kind: "file" as const, name: `f${i}.pdf`, path: [`f${i}.pdf`], size: 10 })), next_cursor: null };
      }
      return { outcome: "bytes", bytes: 8_000_000, data: "AA==" };
    },
  }, "grant-1", ".");
  assert.equal(scanned.files.filter(file => file.data).length, 4);
  assert.equal(scanned.files[4]?.reason, "too_large");
  assert.equal(scanned.files[4]?.data, undefined);
}));

test("Cognia updateMaterial adds a revision and validateKnowledgeGraph accepts >100K draft body", fixture(cognia => {
  const mat = cognia.createMaterial({ title: "Note", body: "v1" });
  const mat2 = cognia.updateMaterial(mat.id, { title: "Note 2", body: "v2" });
  assert.equal(mat2.revision, 2);
  const bigDraftGraph = validateKnowledgeGraph({
    domains: [cognia.createDomain("领域 🟢".repeat(150))],
    sources: [{ ...cognia.preview({ name: "来源 🟢".repeat(150), kind: "markdown", locator: "upload", files: [] }).source }],
    materials: [], versions: [],
    drafts: [{
      archived: 0,
      draft: {
        id: "draft-1", title: "Long draft 🟢".repeat(80), body: "x".repeat(120_000), domain_id: null,
        references: [], mode: "synthesize", saved_id: null, created_at: new Date().toISOString(),
      },
    }],
  });
  assert.equal(bigDraftGraph.drafts[0]?.draft.body.length, 120_000);
  assert.equal(bigDraftGraph.drafts[0]?.draft.title, "Long draft 🟢".repeat(80));
  assert.equal(bigDraftGraph.domains[0]?.name, "领域 🟢".repeat(150));
  assert.equal(bigDraftGraph.sources[0]?.name, "来源 🟢".repeat(150));
}));

test("D6 P1-06 updateMaterial saves over a change made meanwhile (a deleted domain) while retaining prior revisions for undo", fixture(store => {
  const domain = store.createDomain("临时领域");
  const created = store.createMaterial({ title: "Note", body: "v1", domain_id: domain.id });
  store.deleteDomain(domain.id); // bumps revision to 2
  const updated = store.updateMaterial(created.id, { title: "Note 3", body: "v3", domain_id: null });
  assert.equal(updated.revision, 3);
  assert.equal(updated.body, "v3");
  assert.equal(store.read(created.id, 1).body, "v1", "prior revision stays readable for undo");
  assert.equal(store.read(created.id, 2).domain_id, null, "intermediate revision stays readable for undo");
}));

test("a search shows the sentence that has the word, without Markdown marks, front matter or the title said twice", () => {
  const found = (body: string, query: string, title = "笔记") => excerptOf({ title, body, frontmatter: /^---\n[\s\S]*?\n---\n/u.exec(body)?.[0] ?? "" }, query);
  assert.equal(found("---\ntags: [外带]\n---\n# 消防\n\n- 通道不小于 1.4 米。**外带**窗口见 [[动线|外带动线]]。\n- 灯箱用 B1。", "外带"), "外带窗口见 外带动线。 灯箱用 B1。");
  assert.equal(found("# 外带动线\n\n取餐口要分开。", "外带", "外带动线"), "", "a heading that repeats the title is not a find");
  assert.equal(found("# 外带动线\n\n取餐口要分开。", "外带"), "外带动线 取餐口要分开。", "another heading is, when no text has the word");
  assert.equal(found("No such word.", "外带"), "");
  assert.equal(found("Any text", "  "), "");
  const far = found("很长的一句".repeat(40) + "外带窗口", "外带");
  assert.ok(far.startsWith("…") && far.includes("外带窗口") && far.length < 80, far);
});

test("a draft in the list says how many materials it cites, and a citation says when its material has a later version or is gone", fixture(store => {
  const source = store.createMaterial({ title: "来源", body: "原文" });
  const references = [{ label: "S1", material_id: source.id, revision: 1, title: "来源", path: source.path, body: "原文" }];
  const draft = store.addDraft({ id: "draft-cites", title: "回答", body: "结论 [S1]", domain_id: null, references, mode: "query", saved_id: null, created_at: new Date().toISOString() });
  assert.deepEqual(store.workspacePage({}, {}).drafts.map(item => [item.id, item.cited]), [[draft.id, 1]]);
  const saved = store.saveDraft(draft.id);
  assert.deepEqual(store.detail(saved.id).references, references);
  assert.deepEqual([store.detail(source.id).current_revision, store.detail(source.id, 1).current_revision], [1, 1]);
  store.updateMaterial(source.id, { title: "来源", body: "改过" });
  assert.deepEqual(store.detail(saved.id).references, [{ ...references[0], changed: true }]);
  assert.deepEqual([store.detail(source.id).current_revision, store.detail(source.id, 1).current_revision], [2, 2]);
  store.deleteMaterial(source.id);
  assert.deepEqual(store.detail(saved.id).references, references, "a version that is the last one there was has not been changed since");
  assert.equal(store.detail(source.id, 1).current_revision, null);
}));

// 124-6: a conclusion is looked at again when the text it cites changed, and only then.
const conclude = (store: CogniaStore, id: string, sources: readonly { id: string }[], extra: object = {}) => store.addDraft({ id, title: `结论 ${id}`, body: `结论 ${sources.map((_, i) => `[S${i + 1}]`).join("")}`,
  domain_id: null, mode: "synthesize", saved_id: null, created_at: new Date().toISOString(), references: sources.map((source, i) => { const { title, path, body, revision } = store.read(source.id); return { label: `S${i + 1}`, material_id: source.id, revision, title, path, body }; }), ...extra });
const again = (store: CogniaStore, filter = {}) => store.rechecks(filter, {}).items.map(item => [item.id, item.sources.map(source => [source.title, source.revision, source.current_revision])]);

test("a conclusion is to be looked at again when the text it cites changed: not for a new title or domain, not once the text is back, not after its source is gone", fixture(store => {
  const place = store.createMaterial({ title: "场地说明", body: "露台可坐 120 人。" }), other = store.createMaterial({ title: "报价", body: "租金 800。" });
  const draft = conclude(store, "one", [place, other]);
  assert.deepEqual(again(store), [], "a draft nobody adopted is no conclusion");
  const conclusion = store.saveDraft(draft.id);
  store.updateMaterial(place.id, { title: "场地说明（新）", body: "露台可坐 120 人。" });
  store.updateMaterial(place.id, { title: "场地说明", body: "露台可坐 120 人。", domain_id: store.createDomain("活动").id });
  assert.deepEqual(again(store), []);
  assert.equal(store.detail(conclusion.id).references[0]!.changed, undefined, "nor does the citation say that it changed");
  store.updateMaterial(place.id, { title: "场地说明", body: "露台可坐 100 人。" });
  assert.deepEqual(again(store), [[conclusion.id, [["场地说明", 1, 4]]]]);
  assert.equal(store.detail(conclusion.id).references[0]!.changed, true);
  assert.deepEqual([again(store, { material_id: place.id }).length, again(store, { material_id: other.id }).length], [1, 0]);
  store.updateMaterial(place.id, { title: "场地说明", body: "露台可坐 120 人。" });
  assert.deepEqual(again(store), []);
  store.updateMaterial(place.id, { title: "场地说明", body: "露台可坐 80 人。" });
  assert.equal(again(store).length, 1);
  store.deleteMaterial(place.id);
  assert.deepEqual(again(store), []);
}));
test("a conclusion said to be unaffected stays away until the text changes again, and saying so can be taken back", fixture((store, home) => {
  const place = store.createMaterial({ title: "场地说明", body: "一" }), conclusion = store.saveDraft(conclude(store, "one", [place]).id);
  store.updateMaterial(place.id, { title: "场地说明", body: "二" });
  const seen = [{ material_id: place.id, revision: 2 }];
  store.settleRecheck(conclusion.id, seen, true);
  assert.deepEqual(again(store), []);
  store.settleRecheck(conclusion.id, seen, false);
  assert.equal(again(store).length, 1);
  // It changed once more while the person was reading: what they looked at is settled, the newer text is not.
  store.updateMaterial(place.id, { title: "场地说明", body: "三" });
  store.settleRecheck(conclusion.id, seen, true);
  assert.deepEqual(again(store), [[conclusion.id, [["场地说明", 1, 3]]]]);
  assert.throws(() => store.settleRecheck(place.id, seen, true), { code: "cognia.invalid", text_key: "cognia.error.recheck-uncited" });
  assert.throws(() => store.settleRecheck(conclusion.id, [{ material_id: place.id, revision: 9 }], true), { code: "cognia.not_found" });
  assert.equal("checked" in store.drafts()[0]!, false, "what the library keeps for itself is not part of the draft");
  assert.ok(home);
}));
test("a conclusion written again becomes its own next version, and each version keeps the sources it was written from", fixture((store, home) => {
  const place = store.createMaterial({ title: "场地说明", body: "一" }), conclusion = store.saveDraft(conclude(store, "one", [place], { mode: "query", question: "  能坐多少人？" }).id);
  store.updateMaterial(place.id, { title: "场地说明", body: "二" });
  const basis = store.recheckBasis(conclusion.id);
  assert.deepEqual([basis.mode, basis.question, basis.materials.map(material => material.body)], ["query", "  能坐多少人？", ["二"]]);
  const next = conclude(store, "two", [place], { title: "只能坐 100 人", replaces: conclusion.id });
  assert.equal(store.read(conclusion.id).revision, 1, "the conclusion stays as it is until the draft is adopted");
  const saved = store.saveDraft(next.id);
  assert.deepEqual([saved.id, saved.revision, saved.title, store.saveDraft(next.id).revision], [conclusion.id, 2, "只能坐 100 人", 2]);
  assert.deepEqual([1, 2].map(revision => store.detail(conclusion.id, revision).references.map(cited => [cited.revision, cited.changed])), [[[1, true]], [[2, undefined]]]);
  assert.deepEqual(again(store), []);
  store.updateMaterial(place.id, { title: "场地说明", body: "三" });
  assert.deepEqual(again(store), [[conclusion.id, [["场地说明", 2, 3]]]]);
  // The person changed the conclusion after the next answer was written: the draft says so before it is adopted, and once adopted has nothing to say.
  const stale = conclude(store, "stale", [place], { replaces: conclusion.id, replaces_revision: store.recheckBasis(conclusion.id).revision });
  assert.equal("replaces_changed" in stale, false);
  store.updateMaterial(conclusion.id, { title: "只能坐 100 人", body: "我补了一句" });
  const shown = () => store.drafts().find(item => item.id === stale.id)!;
  assert.deepEqual([shown().replaces_changed, "replaces_revision" in shown()], [true, false]);
  store.saveDraft(stale.id);
  assert.equal("replaces_changed" in shown(), false);
  store.updateMaterial(conclusion.id, { title: "只能坐 100 人", body: store.read(conclusion.id).body });
  // A name the person gave it since stays, whatever the next answer calls itself.
  const kept = store.read(conclusion.id);
  store.updateMaterial(conclusion.id, { title: "座位数", body: kept.body });
  const renamed = store.saveDraft(conclude(store, "renamed", [place], { title: "只能坐 90 人", replaces: conclusion.id }).id);
  assert.deepEqual([renamed.title, renamed.revision], ["座位数", kept.revision + 2]);
  assert.equal(store.saveDraft(conclude(store, "renamed-again", [place], { title: "只能坐 80 人", replaces: conclusion.id }).id).title, "座位数");
  // Without the conclusion there is nothing to replace: the draft says so, and makes a new one.
  const late = conclude(store, "three", [place], { replaces: conclusion.id });
  store.deleteMaterial(conclusion.id);
  assert.equal(store.drafts().find(item => item.id === late.id)!.replaces, undefined);
  assert.notEqual(store.saveDraft(late.id).id, conclusion.id);
  const db = new DatabaseSync(partitionLibraryFile(home, "personal", COGNIA_PLUGIN_ID), { readOnly: true });
  try {
    const bodies = (table: string) => db.prepare(`SELECT body FROM ${table}`).all().map(row => JSON.parse(String(row.body)) as never);
    validateKnowledgeGraph({ domains: [], sources: bodies("cognia_sources"), materials: bodies("cognia_materials"), drafts: db.prepare("SELECT body, archived FROM cognia_drafts").all().map(row => ({ draft: JSON.parse(String(row.body)) as never, archived: Number(row.archived) })),
      versions: db.prepare("SELECT body, data FROM cognia_versions").all().map(row => ({ material: JSON.parse(String(row.body)) as never, data: String(row.data) })) });
  } finally { db.close(); }
}));
test("the conclusions to look at again come a page at a time, the latest first", fixture(store => {
  const place = store.createMaterial({ title: "场地说明", body: "一" });
  const made = Array.from({ length: 5 }, (_, i) => store.saveDraft(conclude(store, `c${i}`, [place]).id).id);
  store.updateMaterial(place.id, { title: "场地说明", body: "二" });
  const found: string[] = [];
  for (let cursor: string | null = null, pages = 0; pages < 4; pages++) { const page = store.rechecks({}, { page_size: 2, cursor }); found.push(...page.items.map(item => item.id)); cursor = page.next_cursor; if (cursor === null) break; }
  assert.deepEqual([...found].sort(), [...made].sort());
  assert.equal(new Set(found).size, 5);
}));

test("each change of the library is taken back whole, and refused once anything it touched changed", fixture((store) => {
  const library = () => ({ domains: store.domains(), sources: store.sources().filter(({ id }) => id !== "manual" && id !== "knowledge").map(({ id, name, domain_id }) => ({ id, name, domain_id })).sort((a, b) => a.id.localeCompare(b.id)), drafts: store.drafts(),
    materials: store.materials().map(({ id, title, body, domain_id, source_id, hash }) => ({ id, title, body, domain_id, source_id, hash })).sort((a, b) => a.id.localeCompare(b.id)) });
  const undone = (change: () => object) => {
    const before = library(), { undo_id } = store.undoable(change);
    assert.notDeepEqual(library(), before);
    store.restore(undo_id!);
    assert.deepEqual(library(), before);
    assert.throws(() => store.restore(undo_id!), { code: "cognia.conflict", text_key: "cognia.error.undo-changed" }, "once");
  };
  const domain = store.createDomain("场地"), material = store.createMaterial({ title: "露台", body: "可坐 120 人", domain_id: domain.id });
  const { source_id } = store.commit(preview(store, [text("a.md", "# A"), text("b.md", "# B")]).id);
  store.addDraft({ id: "draft-undo", title: "结论", body: "够坐", domain_id: domain.id, mode: "synthesize", saved_id: null, created_at: new Date().toISOString(),
    references: [{ label: "S1", material_id: material.id, revision: 1, title: "露台", path: material.path, body: "可坐 120 人" }] });

  undone(() => store.createDomain("别处"));
  undone(() => store.renameDomain(domain.id, "新名"));
  undone(() => ({ deleted: store.deleteDomain(domain.id) }));
  undone(() => store.renameSource(source_id, "改名"));
  undone(() => ({ deleted: store.deleteSource(source_id) }));
  undone(() => store.createMaterial({ title: "新", body: "新" }));
  undone(() => store.updateMaterial(material.id, { title: "露台", body: "改了" }));
  undone(() => ({ deleted: store.deleteMaterial(material.id) }));
  undone(() => store.saveDraft("draft-undo"));
  undone(() => ({ archived: store.archiveDraft("draft-undo") }));
  const next = preview(store, [text("a.md", "# A 改"), text("c.md", "# C")]);
  undone(() => store.commit(next.id));
  assert.throws(() => store.commit(next.id), { code: "cognia.not_found" }, "its receipt does not answer for what is no longer there");
  assert.equal(store.undoable(() => store.createDomain("场地")).undo_id, undefined, "a domain that was there is not taken away");

  const made = store.undoable(() => store.createDomain("后来有用")), edited = store.undoable(() => store.updateMaterial(material.id, { title: "露台", body: "一" }));
  store.updateMaterial(material.id, { title: "露台", body: "二", domain_id: made.id });
  for (const { undo_id } of [made, edited]) assert.throws(() => store.restore(undo_id!), { code: "cognia.conflict" });
  assert.deepEqual([store.read(material.id).body, store.read(material.id).domain_id], ["二", made.id], "the later edit stays");
}));

test("the directory groups materials by domain in list order and keeps unfiled materials last", async t => {
  const db = memoryPluginDatabase(COGNIA_DATABASE.schema);
  t.after(() => db.close());
  const store = new CogniaStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) });
  const work = store.createDomain("Work"), arts = store.createDomain("Arts");
  const empty = store.createDomain("Empty");
  t.mock.timers.enable({ apis: ["Date"] });
  const early = store.createMaterial({ title: "Draft", body: "Study", domain_id: arts.id });
  const plan = store.createMaterial({ title: "Plan", body: "Milestones", domain_id: work.id });
  t.mock.timers.tick(1);
  const late = store.createMaterial({ title: "Sketch", body: "Graphite", domain_id: arts.id });
  const loose = store.createMaterial({ title: "Notes", body: "Ideas" });

  const id = cogniaManifest.plugin_uuid;
  const action = cogniaManifest.actions!.find(item => item.capability_id === "cognia.directory.list")!;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: action.action.permissions },
    plugins: [{
    id, actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: cogniaManifest.name }, availability: { available: true } }],
    invoke: (ref, input, caller, runtime) => {
      const handlers = createCogniaActionHandlers({ ...ownPartitionStores(run => run(store)), fixedVersions: emptyFixedVersions,
        actions: runtime.actions, model: () => ({}), ai: () => ({}), scan: async () => assert.fail("listing does not scan files") });
      return handlers.find(handler => handler.capability_id === ref.capability_id)!
        .handle({ ...caller, beforeEffect: async () => assert.fail("listing must not write") }, input);
    },
  }],
  });
  const tools = { page: "directory", search: { key: "cognia.directory.search" }, filters: [
    { id: "domain", label: { key: "cognia.field.domain" }, choices: [
      { value: "all", label: { key: "cognia.filter.all-domains" } }, { value: arts.id, label: { literal: "Arts" } },
      { value: empty.id, label: { literal: "Empty" } }, { value: work.id, label: { literal: "Work" } },
      { value: "unclassified", label: { key: "cognia.domain.unfiled" } },
    ] },
    { id: "source", label: { key: "cognia.field.source" }, choices: [
      { value: "all", label: { key: "cognia.filter.all-sources" } }, { value: "manual", label: { key: "cognia.source.manual" } },
    ] },
  ] };
  const artsSection = { title: "Arts", rows: [{ id: late.id, title: "Sketch", kind: "cognia_material" }, { id: early.id, title: "Draft", kind: "cognia_material" }] };
  assert.deepEqual(await boundActions.invoke(cogniaActions.directoryList, { limit: 4 }), { tools,
    sections: [
    artsSection,
    { title: "Work", rows: [{ id: plan.id, title: "Plan", kind: "cognia_material" }] },
    { title_text: { key: "cognia.domain.unfiled" }, rows: [{ id: loose.id, title: "Notes", kind: "cognia_material" }] },
  ], more: 0 });
  assert.deepEqual(await boundActions.invoke(cogniaActions.directoryList, { limit: 2 }), { tools,
    sections: [artsSection], more: 2 });
  const search = (domain: string) => boundActions.invoke(cogniaActions.directoryList, { limit: 1, search: "graphite",
    filters: [{ id: "source", value: "manual" }, { id: "domain", value: domain }] });
  assert.deepEqual((await search(arts.id)).sections.flatMap(section => section.rows.map(row => row.id)), [late.id]);
  assert.deepEqual((await search(work.id)).sections, []);
});
