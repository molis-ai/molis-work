import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import test from "node:test";
import { blobFromBytes, decodeMaterialUpload } from "@molis-ai/molis-work-plugin-sdk";
import { contextFileSkip, contextSkipRuleName, materialFormats, materialFileRules, isSkippedFolder, materialTypeOf } from "@molis-ai/molis-work-contracts/services/materials";
import { readsWholeByKind } from "@molis-ai/molis-work-service-materials";
import { createMaterialExtractor } from "@molis-ai/molis-work-service-materials/testing";

const suffixes = () => materialFormats.filter(format => format.extractor).flatMap(format => format.extensions);

test("RAC-28 material uploads share one decoder, preserve bytes and accept every supported extension", () => {
  const bytes = Buffer.from("已授权的材料\n");
  for (const extension of suffixes()) {
    const file_name = `文件${extension.toUpperCase()}`;
    assert.deepEqual(decodeMaterialUpload({ file_name, data_base64: bytes.toString("base64") }), { file_name, bytes });
  }
});

test("P7 a kind the material extractor reads is taken by every reader that asks, and any other kind by none", async () => {
  const extract = createMaterialExtractor({ platform: "linux" }), bytes = Buffer.from("已授权的材料\n");
  const refusal = async (file_name: string) => {
    try { await extract({ file_name, blob: blobFromBytes(bytes) }); return null; } catch (error) { return (error as { code?: string }).code ?? "thrown"; }
  };
  for (const suffix of suffixes()) {
    const file_name = `notes${suffix.toUpperCase()}`, type = materialTypeOf(file_name);
    assert.notEqual(type, null, file_name);
    assert.doesNotThrow(() => decodeMaterialUpload({ file_name, data_base64: bytes.toString("base64") }), file_name);
    assert.notEqual(await refusal(file_name), "material.unsupported", file_name);
    assert.equal(readsWholeByKind(file_name), type !== "image", file_name);
  }
  for (const file_name of ["song.mp3", "run.exe", "README", ".md", "archive.tar.gz"]) {
    assert.equal(materialTypeOf(file_name), null, file_name);
    assert.throws(() => decodeMaterialUpload({ file_name, data_base64: bytes.toString("base64") }), { code: "material.unsupported" });
    assert.equal(await refusal(file_name), "material.unsupported", file_name);
  }
});

test("P7 a folder never walked for material is skipped by onboarding, its page copy and its rule name alike", () => {
  // The onboarding page runs these functions as their source text; this is how it declares them.
  const page = new Function(`const materialFileRules = ${JSON.stringify(materialFileRules)}; const isSkippedFolder = ${isSkippedFolder.toString()}, contextFileSkip = ${contextFileSkip.toString()}, contextSkipRuleName = ${contextSkipRuleName.toString()};
    return { contextFileSkip, contextSkipRuleName };`)() as { contextFileSkip: typeof contextFileSkip; contextSkipRuleName: typeof contextSkipRuleName };
  for (const folder of ["node_modules", "NODE_MODULES", ".git", ".venv", "Pods", "src", "docs", "notes"]) {
    const skipped = isSkippedFolder(folder), path = `${folder}/plan.md`, nested = `project/${folder}/deep/plan.md`;
    for (const rule of [contextFileSkip, page.contextFileSkip]) {
      assert.equal(rule(path), skipped ? "ignored" : null, path);
      assert.equal(rule(nested), skipped ? "ignored" : null, nested);
    }
    for (const name of [contextSkipRuleName, page.contextSkipRuleName]) assert.equal(name(nested) !== "", skipped, nested);
    // A file of a skipped folder's name is still read.
    assert.equal(contextFileSkip(`project/${folder.replace(/^\./u, "")}`), null, folder);
  }
});

test("RAC-28 material upload refuses paths, unsupported formats, empty or noncanonical base64 and one byte over the limit", () => {
  for (const file_name of ["", ".", "..", "../a.txt", "a/b.txt", "C:\\a.txt", "a\0.txt", `${"a".repeat(252)}.txt`]) {
    assert.throws(() => decodeMaterialUpload({ file_name, data_base64: "eA==" }), { code: "material.invalid_filename" });
  }
  assert.throws(() => decodeMaterialUpload({ file_name: "run.exe", data_base64: "eA==" }), { code: "material.unsupported" });
  for (const data_base64 of ["", "%%%", "eA", "eA==\n", "eB=="]) {
    assert.throws(() => decodeMaterialUpload({ file_name: "a.txt", data_base64 }), { code: "material.invalid_data" });
  }
  const longName = "名".repeat(83) + ".txt";
  assert.equal(decodeMaterialUpload({ file_name: longName, data_base64: "eA==" }).file_name, longName);
  assert.throws(() => decodeMaterialUpload({ file_name: "名".repeat(84) + ".txt", data_base64: "eA==" }), { code: "material.invalid_filename" });
  const bytes = Buffer.alloc(25 * 1024 * 1024 + 1, 120);
  bytes[bytes.length - 1] = 121;
  assert.deepEqual(decodeMaterialUpload({ file_name: "large.txt", data_base64: bytes.toString("base64") }).bytes, bytes);
});
