// The release files a runtime dependency declares: a declared entry that is not there is refused as a missing asset, one that is not a
// plain relative path as an invalid source. Decision 90 / CQ §8 R4: the code is set where the refusal is made, never read back from its words.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { runtimeDependencyReleaseEntries } from "../apps/local-host/src/installer/package-release-files.js";

async function dependency(t: test.TestContext, metadata: Record<string, unknown>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "molis-release-files-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "dist"));
  await writeFile(join(directory, "dist", "index.js"), "export {};\n");
  await writeFile(join(directory, "package.json"), JSON.stringify(metadata));
  return directory;
}

const refusedWith = (code: string, message: RegExp) => (error: unknown) =>
  error instanceof ActionError && error.code === code && message.test(error.message);

test("a declared release file that is missing, or an entry that is not a plain path, is refused with its own code", async t => {
  assert.deepEqual(await runtimeDependencyReleaseEntries(await dependency(t, { name: "fixture-dep", files: ["dist"] })), ["dist", "package.json"]);
  await assert.rejects(runtimeDependencyReleaseEntries(await dependency(t, { name: "fixture-dep", files: ["dist", "methods"] })),
    refusedWith("installer.source.asset_missing", /methods/));
  await assert.rejects(runtimeDependencyReleaseEntries(await dependency(t, { name: "fixture-dep", files: ["dist/**"] })),
    refusedWith("installer.source.invalid", /dist\/\*\*/));
});

test("words that read like a missing asset are not one: a package named so with an unsupported entry is an invalid source", async t => {
  await assert.rejects(runtimeDependencyReleaseEntries(await dependency(t, { name: "Missing release asset", files: ["../outside"] })),
    refusedWith("installer.source.invalid", /Missing release asset/));
  await assert.rejects(runtimeDependencyReleaseEntries(await dependency(t, { name: "Missing release asset in a name" })),
    refusedWith("installer.source.invalid", /Missing release asset in a name/));
});
