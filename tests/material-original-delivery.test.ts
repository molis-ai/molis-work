import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { readOriginalFile, readOriginalRange, registerOriginalFile, releaseOriginalFile } from "@molis-ai/molis-work-service-materials";

const allowed = async () => {};
const missing = { code: "material.original.not_registered" };
const changed = { code: "material.original.path_changed" };

function files(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "material-original-delivery-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const key = { plugin_id: "reader", install_id: "reader", project_id: "project", record_key: "one" };
  const file = join(home, "first.txt");
  writeFileSync(file, "original");
  return { home, key, file };
}

test("an original claim keeps the project and record offered before the effect check", async t => {
  const { home, key, file } = files(t), claim = { ...key };
  await registerOriginalFile(home, claim, file, async () => { claim.project_id = "other"; });
  await assert.rejects(readOriginalFile(home, claim), missing);
  assert.equal((await readOriginalFile(home, key)).toString(), "original");
});

test("an original release removes only the record selected before the effect check", async t => {
  const { home, key, file } = files(t), other = { ...key, record_key: "two" }, release = { ...key };
  for (const item of [key, other]) await registerOriginalFile(home, item, file, allowed);
  await releaseOriginalFile(home, release, async () => { release.record_key = other.record_key; });
  await assert.rejects(readOriginalFile(home, key), missing);
  assert.equal((await readOriginalFile(home, other)).toString(), "original");
});

for (const ranged of [false, true]) test(`an explicit release stops an in-flight ${ranged ? "ranged" : "full"} read`, async t => {
  const { home, key, file } = files(t);
  await registerOriginalFile(home, key, file, allowed);
  const pending = ranged ? readOriginalRange(home, key, { offset: 1, length: 3 }) : readOriginalFile(home, key);
  await releaseOriginalFile(home, key, allowed);
  await assert.rejects(pending, missing);
  await assert.rejects(readOriginalFile(home, key), missing);
});

test("a new claim of the same path cannot continue the previous claim's ranged read", async t => {
  const { home, key, file } = files(t);
  await registerOriginalFile(home, key, file, allowed);
  const { revision } = await readOriginalRange(home, key, { offset: 0, length: 3 });
  await releaseOriginalFile(home, key, allowed);
  await registerOriginalFile(home, key, file, allowed);
  await assert.rejects(readOriginalRange(home, key, { offset: 3, length: 3, revision }), changed);
  assert.equal((await readOriginalRange(home, key, { offset: 3, length: 3 })).bytes.toString(), "gin");
});

test("a full read refuses an in-place edit between chunks", async t => {
  const { home, key, file } = files(t);
  await registerOriginalFile(home, key, file, allowed);
  const handle = await open(file, "r");
  const prototype: FileHandle = Object.getPrototypeOf(handle);
  await handle.close();
  const read = prototype.read;
  t.mock.method(prototype, "read", async function (this: FileHandle, ...args: unknown[]) {
    const result = await Reflect.apply(read, this, args);
    appendFileSync(file, " added while reading");
    return result;
  }, { times: 1 });
  await assert.rejects(readOriginalFile(home, key), changed);
  assert.equal((await readOriginalFile(home, key)).toString(), "original added while reading");
});

test("the original read limit keeps the exact number of bytes for non-MiB limits", async t => {
  const { home, key, file } = files(t);
  await registerOriginalFile(home, key, file, allowed);
  await assert.rejects(readOriginalFile(home, key, { maxBytes: 3 }), {
    code: "material.original.too_large", text_key: "workbench.material.error.original-large-bytes", text_args: { limit: 3 },
  });
  assert.equal((await readOriginalFile(home, key, { maxBytes: 8 })).toString(), "original");
});

test("renewing an existing claim starts a new read even if the path did not change", async t => {
  const { home, key, file } = files(t);
  await registerOriginalFile(home, key, file, allowed);
  const first = await readOriginalRange(home, key, { offset: 0, length: 2 });
  await registerOriginalFile(home, key, file, allowed);
  await assert.rejects(readOriginalRange(home, key, { offset: 2, length: 6, revision: first.revision }), changed);
  const next = await readOriginalRange(home, key, { offset: 0, length: 2 });
  const last = await readOriginalRange(home, key, { offset: 2, length: 6, revision: next.revision });
  assert.equal(Buffer.concat([next.bytes, last.bytes]).toString(), "original");
});
