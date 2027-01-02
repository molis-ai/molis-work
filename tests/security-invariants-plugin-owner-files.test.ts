import assert from "node:assert/strict";
import fs, { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { buffer } from "node:stream/consumers";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { PLUGIN_DATA_EXPORT_PERMISSION, PLUGIN_DATA_PROVIDER_ID, pluginDataActions, type PluginDatabaseDeclaration, type PluginDataExportResult, type PluginDataSectionDeclaration, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginManifestDigest, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { openHomePluginStore } from "@molis-ai/molis-work-app-local-host/testing";
import { applySqliteBaseline, homeSqlitePath, openPartitionLibrary, pluginLibraryFile } from "@molis-ai/molis-work-storage";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { partitionOwnerFiles, partitionOwnerFilesProbe } from "./fixtures/partition-plugin-fixture-b.js";
import m_plugin_owner_files_registration_assert from "node:assert/strict";
import { existsSync as m_plugin_owner_files_registration_existsSync, mkdtempSync, readFileSync as m_plugin_owner_files_registration_readFileSync, rmSync as m_plugin_owner_files_registration_rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as m_plugin_owner_files_registration_join } from "node:path";
import m_plugin_owner_files_registration_test from "node:test";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { grantPartitionFixture, serveHomeRuntime as m_plugin_owner_files_registration_serveHomeRuntime } from "./fixtures/home-runtime.js";
import { partitionOwnerFiles as m_plugin_owner_files_registration_partitionOwnerFiles, partitionOwnerFilesProbe as m_plugin_owner_files_registration_partitionOwnerFilesProbe } from "./fixtures/partition-plugin-fixture-b.js";
import { ownerFilesProbe, ownerFilesProject } from "./fixtures/plugin-owner-files.js";

/** A partition library of an installed plugin, at `<partitionRoot>/libraries/<plugin_uuid>.db`, bound to the Home's storage space. */
function partitionLibrary(home: string, partitionRoot: string, pluginUuid: string, declaration: PluginDatabaseDeclaration): string {
  const root = realpathSync(home), pRoot = realpathSync(partitionRoot), file = pluginLibraryFile(pRoot, pluginUuid);
  openPartitionLibrary({ homeDirectory: root, partitionRoot: pRoot, pluginUuid, initialize: db => applySqliteBaseline(db, file, declaration) }).close();
  return file;
}

test("RAC-306 V-30 owner files are readable and writable by the Host's user only: created, read-only and read-write nodes carry no group or other bits, whatever the umask", async t => {
  const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const { run, root } = await partitionOwnerFiles(f, probe), mode = (path: string) => statSync(join(root, path)).mode & 0o777;
  const umask = process.umask(0);
  try {
    await run.write(writer => {
      writer.mkdir("documents/folder"); writer.writeFile("documents/folder/a.txt", Buffer.from("a"), "create");
      writer.copyFile("documents/folder/a.txt", "documents/b.txt"); writer.replaceFileAtomic("catalog.json", Buffer.from("{}"));
    });
    assert.deepEqual(["catalog.json", "documents/b.txt", "documents/folder/a.txt"].map(mode), [0o600, 0o600, 0o600]);
    assert.deepEqual(["documents", "documents/folder"].map(mode), [0o700, 0o700]);
    await run.write(writer => { writer.setAccess("documents/b.txt", "readonly"); writer.setAccess("documents/folder", "readonly"); });
    assert.deepEqual([mode("documents/b.txt"), mode("documents/folder")], [0o400, 0o500]);
    await run.write(writer => { writer.setAccess("documents/b.txt", "readwrite"); writer.setAccess("documents/folder", "readwrite"); });
    assert.deepEqual([mode("documents/b.txt"), mode("documents/folder")], [0o600, 0o700]);
  } finally { process.umask(umask); }
});

test("SHF-IO-S03 SHF-IO-S06 owner files keep Unicode bytes, exclusive creates and copies, replacement and read-only queries", async t => {
  const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const { run, root } = await partitionOwnerFiles(f, probe);
  assert.deepEqual(await run.read(client => [client.stat("documents"), client.list("documents"), client.read("catalog.json")]), [null, [], null]);
  assert.equal(existsSync(root), false);
  const bytes = Buffer.from("中文\u0000original");
  await run.write(writer => {
    writer.mkdir("documents/保留 空格"); writer.writeFile("documents/保留 空格/原件.txt", bytes, "create"); bytes.fill(0);
    assert.equal(Buffer.from(writer.read("documents/保留 空格/原件.txt")!).toString(), "中文\u0000original", "synchronous writes consume bytes before returning");
    writer.copyFile("documents/保留 空格/原件.txt", "documents/copy.txt");
    const exists = { code: "host.owner_file_exists", text_key: "workbench.plugin-owner-files.error.exists" };
    assert.throws(() => writer.copyFile("documents/copy.txt", "documents/copy.txt"), exists);
    assert.throws(() => writer.writeFile("documents/copy.txt", Buffer.from("overwrite"), "create"), exists);
    assert.throws(() => writer.writeFile("documents/missing.txt", Buffer.from("missing"), "replace"), { code: "ENOENT" });
    writer.writeFile("documents/copy.txt", Buffer.from("short"), "replace");
    writer.replaceFileAtomic("catalog.json", Buffer.from("complete catalog"));
    writer.setAccess("documents/copy.txt", "readonly"); writer.setAccess("documents/保留 空格", "readonly");
  });
  assert.equal(readFileSync(join(root, "documents/copy.txt"), "utf8"), "short");
  assert.equal(statSync(join(root, "documents/copy.txt")).mode & 0o777, 0o400);
  assert.equal(statSync(join(root, "documents/保留 空格")).mode & 0o777, 0o500);
  const before = [statSync(root), statSync(join(root, "catalog.json")), statSync(join(root, "documents"))].map(s => [s.mtimeMs, s.ctimeMs, s.mode]);
  for (let i = 0; i < 2; i++) await run.read(client => [client.stat("catalog.json"), client.list("documents"), client.read("catalog.json")]);
  assert.deepEqual([statSync(root), statSync(join(root, "catalog.json")), statSync(join(root, "documents"))].map(s => [s.mtimeMs, s.ctimeMs, s.mode]), before);
  await run.write(writer => {
    writer.setAccess("documents/保留 空格", "readwrite"); writer.setAccess("documents/copy.txt", "readwrite");
    writer.removeTree("documents/保留 空格"); writer.removeTree("catalog.json"); writer.removeTree("catalog.json");
  });
  assert.equal(existsSync(join(root, "catalog.json")), false);
  assert.equal(existsSync(join(root, "documents/保留 空格")), false);
});

test("SHF-IO-S03 invalid paths fail before creating any parent and undeclared roots remain untouched", async t => {
  const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const { run, root } = await partitionOwnerFiles(f, probe);
  const invalid = { code: "host.owner_file_invalid", text_key: "common.error.invalid" };
  for (const relative of ["", "/tmp/escape", "../escape", "documents/../escape", "documents//file", "documents/new/.", "documents/new/", "documents/new/../file", "documents/a\\b", "documents/a\u0000b", "C:/outside", "C:outside", "other/file", "catalog.json/child"]) {
    await assert.rejects(run.write(writer => writer.writeFile(relative, Buffer.from("refused"), "create")), invalid, relative);
    await assert.rejects(run.read(client => client.stat(relative)), invalid, relative);
    await assert.rejects(run.read(client => client.open(relative)), invalid, relative);
    assert.equal(existsSync(root), false, relative);
  }
  await assert.rejects(run.write(writer => writer.mkdir("catalog.json")), { code: "host.owner_file_invalid" });
  await assert.rejects(run.write(writer => writer.removeTree("documents")), { code: "host.owner_file_invalid" });
  assert.equal(existsSync(root), false);
});

test("SHF-IO-S03 symlinks, special nodes, file parents and directory-as-file are rejected with stable disk contents", { timeout: 30_000 }, async t => {
  const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } }), { home } = f;
  const { run, root } = await partitionOwnerFiles(f, probe), directory = join(root, "documents");
  const outside = join(home, "outside"); mkdirSync(outside); writeFileSync(join(outside, "original"), "another owner");
  await run.write(writer => writer.mkdir("documents"));
  symlinkSync(join(outside, "original"), join(directory, "linked"));
  symlinkSync(outside, join(directory, "linked-parent"));
  mkdirSync(join(directory, "folder")); writeFileSync(join(directory, "file-parent"), "ordinary");
  execFileSync("mkfifo", [join(directory, "pipe")]);
  for (const relative of ["documents/linked", "documents/linked-parent/child", "documents/pipe", "documents/folder", "documents/file-parent/child"]) {
    await assert.rejects(run.read(client => client.read(relative)), { code: "host.owner_file_unsafe" }, relative);
    await assert.rejects(run.read(client => client.open(relative)), { code: "host.owner_file_unsafe" }, relative);
    await assert.rejects(run.write(writer => writer.writeFile(relative, Buffer.from("refused"), "replace")), { code: "host.owner_file_unsafe" }, relative);
  }
  await assert.rejects(run.read(client => client.list("documents")), { code: "host.owner_file_unsafe" });
  await assert.rejects(run.read(client => client.stat("documents/pipe")), { code: "host.owner_file_unsafe" });
  for (const relative of ["documents/linked", "documents/pipe"]) {
    await assert.rejects(run.write(writer => writer.setAccess(relative, "readonly")), { code: "host.owner_file_unsafe" });
    await assert.rejects(run.write(writer => writer.removeTree(relative)), { code: "host.owner_file_unsafe" });
    await assert.rejects(run.write(writer => writer.replaceFileAtomic(relative, Buffer.from("refused"))), { code: "host.owner_file_unsafe" });
  }
  assert.equal(readFileSync(join(outside, "original"), "utf8"), "another owner");
  assert.equal(existsSync(join(outside, "child")), false);
  rmSync(directory, { recursive: true }); symlinkSync(outside, directory);
  await assert.rejects(run.write(writer => writer.mkdir("documents/new")), { code: "host.owner_file_unsafe" });
  await assert.rejects(run.read(client => client.list("documents")), { code: "host.owner_file_unsafe" });
  rmSync(directory); rmSync(root, { recursive: true }); symlinkSync(outside, root);
  await assert.rejects(run.read(client => client.stat("documents")), { code: "host.owner_file_unsafe" });
  await assert.rejects(run.write(writer => writer.writeFile("catalog.json", Buffer.from("refused"), "create")), { code: "host.owner_file_unsafe" });
  assert.deepEqual(readdirSync(outside), ["original"]);
});

test("SHF-IO-S03 hard links are refused by every file primitive and unsafe removeTree preflight deletes nothing", async t => {
  const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } }), { home } = f;
  const { run, root } = await partitionOwnerFiles(f, probe), directory = join(root, "documents");
  await run.write(writer => { writer.mkdir("documents/tree"); writer.writeFile("documents/source", Buffer.from("source"), "create"); writer.writeFile("documents/tree/good", Buffer.from("keep"), "create"); });
  const outside = join(home, "hard-original"); writeFileSync(outside, "outside"); linkSync(outside, join(directory, "tree", "hard"));
  const outsideMode = statSync(outside).mode;
  for (const read of [(client: ReturnType<typeof probe.client>) => client.stat("documents/tree/hard"), (client: ReturnType<typeof probe.client>) => client.read("documents/tree/hard"), (client: ReturnType<typeof probe.client>) => client.open("documents/tree/hard"), (client: ReturnType<typeof probe.client>) => client.list("documents/tree")]) {
    await assert.rejects(run.read(read), { code: "host.owner_file_unsafe" });
  }
  await assert.rejects(run.write(writer => writer.copyFile("documents/tree/hard", "documents/new")), { code: "host.owner_file_unsafe" });
  await assert.rejects(run.write(writer => writer.copyFile("documents/source", "documents/tree/hard")), { code: "host.owner_file_unsafe" });
  await assert.rejects(run.write(writer => writer.writeFile("documents/tree/hard", Buffer.from("bad"), "replace")), { code: "host.owner_file_unsafe" });
  await assert.rejects(run.write(writer => writer.replaceFileAtomic("documents/tree/hard", Buffer.from("bad"))), { code: "host.owner_file_unsafe" });
  await assert.rejects(run.write(writer => writer.setAccess("documents/tree/hard", "readonly")), { code: "host.owner_file_unsafe" });
  await assert.rejects(run.write(writer => writer.removeTree("documents/tree")), { code: "host.owner_file_unsafe" });
  assert.equal(readFileSync(join(directory, "tree/good"), "utf8"), "keep");
  assert.equal(readFileSync(outside, "utf8"), "outside");
  assert.equal(statSync(outside).mode, outsideMode);
  assert.equal(existsSync(join(directory, "new")), false);
  await run.write(writer => { writer.mkdir("documents/normal/child"); assert.equal(writer.stat("documents/normal")?.kind, "directory"); writer.setAccess("documents/normal", "readwrite"); writer.removeTree("documents/normal"); });
});

test("SHF-IO-S03 SHF-IO-S05 an opened file is one content read in parts by the call that opened it: a change, a link in its place, a withdrawn authority, a cancellation or the end of that call stops it", async t => {
  const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const { run, root, space } = await partitionOwnerFiles(f, probe), file = join(root, "documents/large"), path = "documents/large";
  const bytes = Buffer.alloc(700_000, "0123456789"), changed = { code: "host.owner_file_changed" };
  const restore = () => { rmSync(file, { force: true }); writeFileSync(file, bytes, { mode: 0o600 }); };
  await run.write(writer => writer.writeFile(path, bytes, "create"));
  assert.deepEqual(await run.read(async client => {
    const opened = client.open(path)!, parts: Uint8Array[] = [];
    for await (const part of opened.stream()) parts.push(part);
    assert.deepEqual(await buffer(opened.stream()), bytes, "each stream starts from the beginning");
    return [opened.info.size, parts.length > 1, Buffer.concat(parts).equals(bytes), client.open("documents/none")];
  }), [bytes.length, true, true, null]);
  /** Reads the first part, lets `meanwhile` act, then reads the rest. */
  const interrupted = (meanwhile: () => unknown) => run.read(async client => {
    const parts = client.open(path)!.stream()[Symbol.asyncIterator]();
    assert.equal((await parts.next()).done, false);
    await meanwhile();
    for (;;) if ((await parts.next()).done) return "read whole";
  });
  await assert.rejects(interrupted(() => writeFileSync(file, Buffer.alloc(bytes.length, 7))), changed, "rewritten in place");
  restore();
  await assert.rejects(interrupted(() => fs.appendFileSync(file, "more")), changed, "grown while read");
  restore();
  // Between opening and streaming: gone, replaced by another file, or by a link to one outside.
  const outside = join(f.home, "outside-content"); writeFileSync(outside, bytes);
  for (const [swap, refusal] of [[() => rmSync(file), changed], [restore, changed], [() => { rmSync(file); symlinkSync(outside, file); }, { code: "host.owner_file_unsafe" }]] as const) {
    await assert.rejects(run.read(async client => { const opened = client.open(path)!; swap(); return (await buffer(opened.stream())).length; }), refusal);
    restore();
  }
  // Replaced as a whole while it is read: the reader keeps the content it opened, never a mixture.
  assert.equal(await run.read(async client => {
    const parts: Uint8Array[] = [];
    for await (const part of client.open(path)!.stream()) {
      if (!parts.length) { writeFileSync(`${file}.next`, "replacement", { mode: 0o600 }); fs.renameSync(`${file}.next`, file); }
      parts.push(part);
    }
    return Buffer.concat(parts).equals(bytes);
  }), true);
  restore();
  // The handle ends with the call that opened it, and an authority taken back or a cancellation stops it at its next part.
  let kept!: BlobSource;
  await run.read(client => { kept = client.open(path)!; return null; });
  await assert.rejects(run.read(async () => (await buffer(kept.stream())).length), { code: "actions.forbidden" });
  let allowed = true;
  const controller = new AbortController(), actions = f.host.actionClient(space.reference);
  const caller = { ...probe.caller(space.project_id), signal: controller.signal,
    assert_authority_current: () => { if (!allowed) throw new ActionError("actions.forbidden", "caller revoked", { text_key: "" }); } };
  const interruptedCall = async (end: () => void) => {
    let failure: unknown;
    probe.behavior.read = async client => {
      const parts = client.open(path)!.stream()[Symbol.asyncIterator]();
      assert.equal((await parts.next()).done, false);
      end();
      try { await parts.next(); } catch (error) { failure = error; }
      return null;
    };
    await actions.invoke(caller, probe.readAction, {}).catch(() => {});
    return failure as { code?: string; name?: string };
  };
  assert.equal((await interruptedCall(() => { allowed = false; })).code, "actions.forbidden");
  allowed = true;
  assert.equal((await interruptedCall(() => controller.abort())).name, "AbortError");
});

test("SHF-IO-S06 atomic rename failure keeps old bytes and removes only its temporary file; files over 32 MiB work", async t => {
  const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const { run, root } = await partitionOwnerFiles(f, probe);
  await run.write(writer => writer.writeFile("catalog.json", Buffer.from("old catalog"), "create"));
  // Inject a real permission failure after the temporary file has been written and closed.
  const rename = fs.renameSync, targetFile = realpathSync(join(root, "catalog.json"));
  let attempted = false;
  const failing = t.mock.method(fs, "renameSync", (source: fs.PathLike, target: fs.PathLike) => {
    if (target !== targetFile) return rename(source, target);
    attempted = true; assert.equal(readFileSync(source, "utf8"), "new catalog"); chmodSync(root, 0o500);
    try { return rename(source, target); } finally { chmodSync(root, 0o700); }
  });
  syncBuiltinESMExports();
  try { await assert.rejects(run.write(writer => writer.replaceFileAtomic("catalog.json", Buffer.from("new catalog"))), { code: "EACCES" }); }
  finally { failing.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(attempted, true);
  assert.equal(readFileSync(join(root, "catalog.json"), "utf8"), "old catalog");
  assert.deepEqual(readdirSync(root), ["catalog.json"]);
  await run.write(writer => writer.replaceFileAtomic("catalog.json", Buffer.from("new catalog")));
  assert.equal(readFileSync(join(root, "catalog.json"), "utf8"), "new catalog");
  const large = Buffer.alloc(33 * 1024 * 1024, 71);
  await run.write(writer => writer.writeFile("documents/large", large, "create"));
  assert.equal(await run.read(client => {
    const returned = client.read("documents/large");
    assert.ok(returned instanceof Uint8Array); assert.deepEqual(returned, large);
    return returned.byteLength;
  }), large.byteLength, "the service reads all bytes; the action's diagnostic result stays small");
});


// --- Consolidated from tests/security-invariants-plugin-owner-files-registration.test.ts ---
{
const libraryOf = (probe: ReturnType<typeof ownerFilesProbe>, extra: Record<string, unknown> = {}) => ({ version: 1,
  schema: "CREATE TABLE own (id TEXT);", read_permission: probe.read, write_permission: probe.write, ...extra });

// "SHF-IO-S01 all trusted declaration failures precede managed Home stores" handed the Host bad declarations as Home fixtures
// (`pluginFixtures.home`). Batch 109-3 removed the Home runtime for every plugin but the Home's own surfaces, and with it that fixture list:
// the start-list checks (`assertOwnerFilesEntries`, `assertDatabaseEntries`) still run before the Home store opens, over the shipped entries
// only, which no test can hand a bad declaration.

// A per-partition plugin (batch 109-3: the only kind with files of its own besides a Home platform surface) keeps its library in the
// partition's `libraries/<plugin_uuid>.db` and its files under `plugin-files/<plugin_uuid>/`: one UUID, two places.
m_plugin_owner_files_registration_test("RAC-323 a root may hold the plugin's own library: a plugin whose Manifest declares both, in the same store, starts, and its files and library are apart", async t => {
  const probe = ownerFilesProbe("ownerprobe", "project");
  probe.definition.manifest = { ...probe.definition.manifest, databases: { partition: libraryOf(probe) } };
  const f = await m_plugin_owner_files_registration_serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const { run, root, space } = await m_plugin_owner_files_registration_partitionOwnerFiles(f, probe);
  await run.write(writer => writer.writeFile("catalog.json", Buffer.from("beside the library"), "create"));
  m_plugin_owner_files_registration_assert.equal(m_plugin_owner_files_registration_readFileSync(m_plugin_owner_files_registration_join(root, "catalog.json"), "utf8"), "beside the library");
  m_plugin_owner_files_registration_assert.ok(m_plugin_owner_files_registration_existsSync(m_plugin_owner_files_registration_join(partitionRoot(f.home, space.project_id), "libraries", `${probe.id}.db`)), "the library is the partition's, named for the same UUID");
  m_plugin_owner_files_registration_assert.equal(m_plugin_owner_files_registration_existsSync(m_plugin_owner_files_registration_join(root, `${probe.id}.db`)), false, "not among its files");
  m_plugin_owner_files_registration_assert.ok(probe.contexts.at(-1)!.services?.database, "and it has its library too");
  await m_plugin_owner_files_registration_assert.rejects(run.write(writer => writer.writeFile(`${probe.id}.db`, Buffer.from("bad"), "replace")), { code: "host.owner_file_invalid" }, "the library's file is not one of its declared entries");
});

// The three "SHF-IO-S01 … cross-scope entries" cases put one plugin id in the Home and in a project at once. With no Home runtime for a
// fixture since batch 109-3, there is no second scope for an entry to be in, and the check that refused it went with that runtime.

m_plugin_owner_files_registration_test("SHF-IO-S01 deep-frozen declaration cannot be retargeted after trusted startup", async t => {
  const probe = m_plugin_owner_files_registration_partitionOwnerFilesProbe();
  const f = await m_plugin_owner_files_registration_serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const space = await f.project("Frozen declaration");
  await grantPartitionFixture(f.host, space, probe.id);
  Object.assign(probe.owner_files.entries[0]!, { name: "outside.json" });
  Object.assign(probe.owner_files, { entries: [{ name: "changed", kind: "directory" }], write_permission: probe.read });
  const { run, root } = await m_plugin_owner_files_registration_partitionOwnerFiles({ ...f, project: async () => space }, probe);
  await run.write(writer => writer.replaceFileAtomic("catalog.json", Buffer.from("original")));
  m_plugin_owner_files_registration_assert.equal(await run.read(client => Buffer.from(client.read("catalog.json")!).toString()), "original");
  await m_plugin_owner_files_registration_assert.rejects(run.write(writer => writer.writeFile("outside.json", Buffer.from("bad"), "create")), { code: "host.owner_file_invalid" });
  m_plugin_owner_files_registration_assert.equal(m_plugin_owner_files_registration_existsSync(m_plugin_owner_files_registration_join(root, "outside.json")), false);
  m_plugin_owner_files_registration_assert.equal(m_plugin_owner_files_registration_readFileSync(m_plugin_owner_files_registration_join(root, "catalog.json"), "utf8"), "original");
});

m_plugin_owner_files_registration_test("SHF-IO-S07 actual project platform refuses ownerFiles declarations and ordinary project/Home definitions receive no service", async t => {
  const home = mkdtempSync(m_plugin_owner_files_registration_join(tmpdir(), "owner-files-project-")), probe = ownerFilesProbe("project-owner", "project");
  const project = ownerFilesProject(home);
  t.after(async () => { await project.close(); m_plugin_owner_files_registration_rmSync(home, { recursive: true, force: true }); });
  await m_plugin_owner_files_registration_assert.rejects(project.platform.start([probe.entry()]),
    { code: "plugin.declaration_invalid", kind: "invalid", text_key: "common.error.invalid" });
  m_plugin_owner_files_registration_assert.equal(probe.contexts.length, 0); m_plugin_owner_files_registration_assert.equal(m_plugin_owner_files_registration_existsSync(m_plugin_owner_files_registration_join(home, "plugin-files")), false);
  const bare = ownerFilesProbe("project-owner", "project");
  m_plugin_owner_files_registration_assert.deepEqual((await project.platform.start([{ definition: bare.withoutFiles() }])).running, [bare.id]);
  m_plugin_owner_files_registration_assert.equal(bare.contexts.at(-1)!.services?.ownerFiles, undefined);
  // No Home runtime runs an ordinary plugin since batch 109-3: the Host's fixture without files runs in a partition, with no files service.
  const plain = ownerFilesProbe("plainowner", "project"), served = await m_plugin_owner_files_registration_serveHomeRuntime(t, { pluginFixtures: { project: [plain.withoutFiles()] } });
  await grantPartitionFixture(served.host, await served.project("Plain owner"), plain.id); m_plugin_owner_files_registration_assert.equal(plain.contexts.at(-1)!.services?.ownerFiles, undefined);
});
}
