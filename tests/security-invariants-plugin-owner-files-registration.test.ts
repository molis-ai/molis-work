import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { grantPartitionFixture, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { partitionOwnerFiles, partitionOwnerFilesProbe } from "./fixtures/partition-plugin-fixture-b.js";
import { ownerFilesProbe, ownerFilesProject } from "./fixtures/plugin-owner-files.js";

const libraryOf = (probe: ReturnType<typeof ownerFilesProbe>, extra: Record<string, unknown> = {}) => ({ store_name: probe.owner_files.store_name, version: 1,
  schema: "CREATE TABLE own (id TEXT);", read_permission: probe.read, write_permission: probe.write, ...extra });

// "SHF-IO-S01 all trusted declaration failures precede managed Home stores" handed the Host bad declarations as Home fixtures
// (`pluginFixtures.home`). Batch 109-3 removed the Home runtime for every plugin but the Home's own surfaces, and with it that fixture list:
// the start-list checks (`assertOwnerFilesEntries`, `assertDatabaseEntries`) still run before the Home store opens, over the shipped entries
// only, which no test can hand a bad declaration.

// A per-partition plugin (batch 109-3: the only kind with files of its own besides a Home platform surface) keeps its library in the
// partition's `libraries/` and its files under `plugin-files/<install>/`: the same store name, two places.
test("RAC-323 a root may hold the plugin's own library: a plugin whose Manifest declares both, in the same store, starts, and its files and library are apart", async t => {
  const probe = ownerFilesProbe("ownerprobe", "project");
  probe.definition.manifest = { ...probe.definition.manifest, databases: { partition: libraryOf(probe) } };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const { run, root, space } = await partitionOwnerFiles(f, probe);
  await run.write(writer => writer.writeFile("catalog.json", Buffer.from("beside the library"), "create"));
  assert.equal(readFileSync(join(root, "catalog.json"), "utf8"), "beside the library");
  assert.ok(existsSync(join(partitionRoot(f.home, space.project_id), "libraries", `${probe.owner_files.store_name}.db`)), "the library is the partition's, under the same store name");
  assert.equal(existsSync(join(root, `${probe.owner_files.store_name}.db`)), false, "not among its files");
  assert.ok(probe.contexts.at(-1)!.services?.database, "and it has its library too");
  await assert.rejects(run.write(writer => writer.writeFile(`${probe.owner_files.store_name}.db`, Buffer.from("bad"), "replace")), { code: "host.owner_file_invalid" }, "the library's file is not one of its declared entries");
});

// The three "SHF-IO-S01 … cross-scope entries" cases put one plugin id in the Home and in a project at once. With no Home runtime for a
// fixture since batch 109-3, there is no second scope for an entry to be in, and the check that refused it went with that runtime.

test("SHF-IO-S01 deep-frozen declaration cannot be retargeted after trusted startup", async t => {
  const probe = partitionOwnerFilesProbe();
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const space = await f.project("Frozen declaration");
  await grantPartitionFixture(f.host, space, probe.id);
  Object.assign(probe.owner_files.entries[0]!, { name: "outside.json" });
  Object.assign(probe.owner_files, { store_name: "outside", entries: [{ name: "changed", kind: "directory" }], write_permission: probe.read });
  const { run, root } = await partitionOwnerFiles({ ...f, project: async () => space }, probe);
  await run.write(writer => writer.replaceFileAtomic("catalog.json", Buffer.from("original")));
  assert.equal(await run.read(client => Buffer.from(client.read("catalog.json")!).toString()), "original");
  await assert.rejects(run.write(writer => writer.writeFile("outside.json", Buffer.from("bad"), "create")));
  assert.equal(existsSync(join(root, "..", "outside")), false);
  assert.equal(readFileSync(join(root, "..", "ownerprobe", "catalog.json"), "utf8"), "original");
});

test("SHF-IO-S07 actual project platform refuses ownerFiles declarations and ordinary project/Home definitions receive no service", async t => {
  const home = mkdtempSync(join(tmpdir(), "owner-files-project-")), probe = ownerFilesProbe("project-owner", "project");
  const project = ownerFilesProject(home, probe);
  t.after(async () => { await project.close(); rmSync(home, { recursive: true, force: true }); });
  await assert.rejects(project.platform.start([probe.entry()]), /项目插件/u);
  assert.equal(probe.contexts.length, 0); assert.equal(existsSync(join(home, probe.owner_files.store_name)), false);
  const bare = ownerFilesProbe("project-owner", "project");
  assert.deepEqual((await project.platform.start([{ definition: bare.withoutFiles() }])).running, [bare.id]);
  assert.equal(bare.contexts.at(-1)!.services?.ownerFiles, undefined);
  // No Home runtime runs an ordinary plugin since batch 109-3: the Host's fixture without files runs in a partition, with no files service.
  const plain = ownerFilesProbe("plainowner", "project"), served = await serveHomeRuntime(t, { pluginFixtures: { project: [plain.withoutFiles()] } });
  await grantPartitionFixture(served.host, await served.project("Plain owner"), plain.id); assert.equal(plain.contexts.at(-1)!.services?.ownerFiles, undefined);
});
