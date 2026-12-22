import type { MaterialUpload } from "@molis-ai/molis-work-contracts/services/materials";
import { blobFromBytes, decodeMaterialUpload } from "@molis-ai/molis-work-plugin-sdk";
import { extractHomeMaterial } from "@molis-ai/molis-work-service-materials";
import type { HomeMaterialOptions } from "@molis-ai/molis-work-service-materials/testing";

/** An uploaded file read the way a plugin reads one with `services.materials`: decoded by the SDK, then extracted through its handle. */
export async function extractUpload(upload: MaterialUpload, options: HomeMaterialOptions = {}) {
  const { file_name, bytes } = decodeMaterialUpload(upload);
  return extractHomeMaterial({ file_name, blob: blobFromBytes(bytes) }, { ...options, pdfMode: "ocr" });
}
