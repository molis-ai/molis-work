import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { stageRuntimeResources } from "../apps/desktop/tooling/stage-runtime-resources.mjs";

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(join(tmpdir(), "runtime-resource-test-"));
  const destination = join(root, "resources");
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(destination);
  await fs.writeFile(join(destination, "marker"), "previous");
  let stage = "";
  const prepare = async (staged: string, temporary: string) => {
    stage = temporary;
    t.after(() => fs.rm(temporary, { recursive: true, force: true }));
    await fs.mkdir(staged);
    await fs.writeFile(join(staged, "marker"), "next");
  };
  const marker = (folder: string) => fs.readFile(join(folder, "marker"), "utf8");
  return { destination, prepare, marker, temporary: () => stage };
}

test("replacing Desktop resources cleans up only after the new payload is in place", async t => {
  const { destination, prepare, marker, temporary } = await fixture(t);
  await stageRuntimeResources(destination, prepare);
  assert.equal(await marker(destination), "next");
  await assert.rejects(fs.stat(temporary()), { code: "ENOENT" });
});

test("a failed Desktop resource swap restores the previous payload before cleanup", async t => {
  const { destination, prepare, marker, temporary } = await fixture(t);
  await assert.rejects(stageRuntimeResources(destination, async (staged: string, work: string) => {
    await prepare(staged, work);
    await fs.rm(staged, { recursive: true });
  }), { code: "ENOENT" });
  assert.equal(await marker(destination), "previous");
  await assert.rejects(fs.stat(temporary()), { code: "ENOENT" });
});

test("when another build takes the destination, a failed rollback retains and identifies the previous payload", async t => {
  const { destination, prepare, marker, temporary } = await fixture(t);
  const rename = fs.rename;
  let previous = "";
  t.mock.method(fs, "rename", async (from: string, to: string) => {
    await rename(from, to);
    if (from !== destination) return;
    previous = to;
    await fs.mkdir(destination);
    await fs.writeFile(join(destination, "marker"), "another build");
  });
  await assert.rejects(stageRuntimeResources(destination, prepare), (error: unknown) => {
    if (!(error instanceof AggregateError) || !previous || !error.message.includes(previous)) return false;
    const [swap, rollback] = error.errors;
    return error.errors.length === 2 && swap?.path === join(temporary(), "payload") && swap.dest === destination
      && rollback?.path === previous && rollback.dest === destination;
  });
  assert.equal(await marker(destination), "another build");
  assert.ok(previous && previous.startsWith(temporary()));
  assert.equal(await marker(previous), "previous");
});
