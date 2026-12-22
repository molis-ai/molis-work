/** Tests check single readers, address rules and bounds the Host never calls by themselves through this entry. */
export { createMaterialExtractor, extractMaterialText, extractUploadedMaterial, readMaterialDocuments, type UploadedMaterial } from "./material-extraction.js";
export { MATERIAL_ORIGINS_DEADLINE_MS, ORIGINAL_FILE_MAX_BYTES, ORIGINAL_RANGE_MAX_BYTES, type MaterialOriginPorts, type ProjectFolders } from "./material-origins.js";
export { type MaterialSourceOptions } from "./material-source-providers.js";
export {
  assertMaterialHostAllowed, fetchMaterialPublicBytes, isMaterialPublicAddress, materialRedirectTarget, readMaterialPublicBody,
  resolveMaterialPublicAddresses, validateMaterialPublicURL, type MaterialPublicResponse,
} from "./material-source-reader.js";
export { extractOoxmlText, type ExtractOoxmlOptions } from "./ooxml-extract.js";
export { OFFICE_ARCHIVE_LIMITS, OoxmlExtractionError, type OfficeArchiveLimits, type OoxmlErrorReason } from "./ooxml-archive.js";
