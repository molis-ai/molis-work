import assert from "node:assert/strict";
import test from "node:test";
import { decodeMaterialUpload, MATERIAL_EXTENSIONS } from "@molis-ai/molis-work-plugin-sdk";

test("RAC-28 material uploads share one decoder, preserve bytes and accept every supported extension", () => {
  const bytes = Buffer.from("已授权的材料\n");
  for (const extension of Object.values(MATERIAL_EXTENSIONS).flat()) {
    const file_name = `文件${extension.toUpperCase()}`;
    assert.deepEqual(decodeMaterialUpload({ file_name, data_base64: bytes.toString("base64") }), { file_name, bytes });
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
