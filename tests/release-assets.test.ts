import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { releaseAssetPaths, copyReleaseEntries, declaredReleaseFileEntries, runtimeDependencyReleaseEntries, computeSourceContentDigest } from "@molis-ai/molis-work-service-installer/testing";

test("release file errors retain the code from their source even when a package name imitates an error", async t => {
  const dependency = async (metadata: Record<string, unknown>): Promise<string> => {
    const directory = await mkdtemp(path.join(tmpdir(), "molis-release-codes-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await mkdir(path.join(directory, "dist"));
    await writeFile(path.join(directory, "dist", "index.js"), "export {};\n");
    await writeFile(path.join(directory, "package.json"), JSON.stringify(metadata));
    return directory;
  };
  const refusedWith = (code: string, message: RegExp) => (error: unknown) =>
    error instanceof ActionError && error.code === code && message.test(error.message);

  // Merged from tests/package-release-files.test.ts: valid declared entries, missing asset, glob entry, missing files field, and misleading names.
  assert.deepEqual(await runtimeDependencyReleaseEntries(await dependency({ name: "fixture-dep", files: ["dist"] })), ["dist", "package.json"]);
  await assert.rejects(runtimeDependencyReleaseEntries(await dependency({ name: "fixture-dep", files: ["dist", "methods"] })),
    refusedWith("installer.source.asset_missing", /methods/));
  await assert.rejects(runtimeDependencyReleaseEntries(await dependency({ name: "fixture-dep", files: ["dist/**"] })),
    refusedWith("installer.source.invalid", /dist\/\*\*/));
  await assert.rejects(runtimeDependencyReleaseEntries(await dependency({ name: "Missing release asset", files: ["../outside"] })),
    refusedWith("installer.source.invalid", /Missing release asset/));
  await assert.rejects(runtimeDependencyReleaseEntries(await dependency({ name: "Missing release asset in a name" })),
    refusedWith("installer.source.invalid", /Missing release asset in a name/));
  await assert.rejects(runtimeDependencyReleaseEntries(await dependency({ name: "Unsupported release files", files: ["missing.js"] })),
    refusedWith("installer.source.asset_missing", /missing\.js/));
});

test("Home and npm keep SDK runtime and provenance, excluding source archives from copies and fingerprints", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "molis-release-assets-"));
  const source = path.join(directory, "source");
  const files = {
    "package.json": JSON.stringify({ name: "fixture", files: ["dist", "vendor"] }),
    "dist/index.js": "export const app = true;",
    "skills/example.md": "skill",
    "vendor/prologue-sdk/current.tgz": "current source archive",
    "vendor/prologue-sdk/old.tgz": "historical source archive",
    "vendor/prologue-sdk/history/old.tgz": "nested historical archive",
    "vendor/prologue-sdk/README.md": "SDK provenance",
    "vendor/prologue-sdk/source.patch": "SDK patch",
    "vendor/search-evidence-layer/adeptify-search-evidence-layer-0.4.1.tgz": "search archive",
    "vendor/search-evidence-layer/README.md": "search provenance",
    "vendor/other/sbom.cdx.json": "other vendor provenance",
    "vendor/other/current.tgz": "unrelated vendor asset",
    "sdk/package.json": JSON.stringify({ name: "@prologue/sdk", version: "1.0.0", files: ["dist"] }),
    "sdk/dist/index.js": "export const sdk = 'current';",
  };
  try {
    for (const [relative, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(source, relative)), { recursive: true });
      await writeFile(path.join(source, relative), content);
    }
    const homeEntries = await releaseAssetPaths(source);
    const npmEntries = await declaredReleaseFileEntries(source, { name: "fixture", files: ["dist", "vendor"] });
    assert.deepEqual(npmEntries.filter(entry => entry.startsWith("vendor/")), homeEntries);
    for (const [name, entries] of [["home", homeEntries], ["npm", npmEntries]] as const) {
      const output = path.join(directory, name);
      await copyReleaseEntries(source, output, entries);
      for (const relative of [
        "vendor/prologue-sdk/README.md",
        "vendor/prologue-sdk/source.patch",
        "vendor/search-evidence-layer/README.md",
        "vendor/other/sbom.cdx.json",
        "vendor/other/current.tgz",
      ]) {
        assert.equal(await readFile(path.join(output, relative), "utf8"), files[relative as keyof typeof files]);
      }
      for (const relative of [
        "vendor/prologue-sdk/current.tgz",
        "vendor/prologue-sdk/old.tgz",
        "vendor/prologue-sdk/history/old.tgz",
        "vendor/search-evidence-layer/adeptify-search-evidence-layer-0.4.1.tgz",
      ]) {
        await assert.rejects(access(path.join(output, relative)), { code: "ENOENT" });
        assert.equal(await readFile(path.join(source, relative), "utf8"), files[relative as keyof typeof files]);
      }
    }
    const dependencies = [{ name: "@prologue/sdk", version: "1.0.0", directory: path.join(source, "sdk"), nests: [] }];
    const digest = () => computeSourceContentDigest(source, dependencies, false);
    const before = await digest();
    await writeFile(path.join(source, "vendor/prologue-sdk/old.tgz"), "updated historical archive");
    await writeFile(path.join(source, "vendor/prologue-sdk/next.tgz"), "next source archive");
    assert.equal(await digest(), before, "unshipped archives must not replace an unchanged release");
    await writeFile(path.join(source, "sdk/dist/index.js"), "export const sdk = 'updated';");
    assert.notEqual(await digest(), before, "the actual bundled SDK must still trigger a release update");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
