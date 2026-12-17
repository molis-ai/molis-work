import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialTypeOf, type MaterialSource, type MaterialUpload } from "@molis-ai/molis-work-contracts/services/materials";

const errors = defineErrorCodes("material", {
  invalid_filename: "invalid", unsupported: "invalid", invalid_data: "invalid",
});

/** Decode a canonical base64 upload of a kind the Host extractor reads (`materialTypeOf`); this never reads a path or starts extraction. */
export function decodeMaterialUpload(upload: MaterialUpload): MaterialSource {
  const name = upload?.file_name;
  if (typeof name !== "string" || !name.length || Buffer.byteLength(name) > 255 || /[\\/\x00-\x1F\x7F]/.test(name) || [".", ".."].includes(name)) {
    throw errors.invalid_filename("Invalid upload filename", { key: "workbench.material.error.filename" });
  }
  if (materialTypeOf(name) === null) throw errors.unsupported("Unsupported material file type", { key: "workbench.material.error.upload-format" });
  const encoded = upload.data_base64;
  if (typeof encoded !== "string"
    || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw errors.invalid_data("Invalid base64 upload", { key: "workbench.material.error.empty-data" });
  }
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.toString("base64") !== encoded) {
    throw errors.invalid_data("Empty or noncanonical base64 upload", { key: "workbench.material.error.empty-data" });
  }
  return { file_name: name, bytes };
}
