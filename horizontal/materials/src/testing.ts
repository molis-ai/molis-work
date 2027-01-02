/** Tests check single readers, address rules and bounds the Host never calls by themselves through this entry. */
export { createMaterialExtractor, extractMaterialText, readMaterialDocuments, readMaterialFile, type HomeMaterialOptions } from "./material-extraction.js";
export { decodePageText } from "./material-text-core.js";
export { ORIGINAL_RANGE_MAX_BYTES, type MaterialOriginPorts } from "./material-origins.js";
export { type MaterialSourceOptions } from "./material-source-providers.js";
export {
  assertMaterialHostAllowed, fetchMaterialPublicBytes, isMaterialPublicAddress, materialRedirectTarget, readMaterialPublicBody,
  resolveMaterialPublicAddresses, validateMaterialPublicURL, type MaterialPublicResponse,
} from "./material-source-reader.js";
export { separatedRows } from "./material-tables.js";
export { extractBinaryOffice, readBinaryWorkbook } from "./office-binary/index.js";
export { extractOoxmlText, readOoxmlSheets } from "./ooxml-extract.js";
export { OFFICE_ARCHIVE_LIMITS, OoxmlExtractionError } from "./ooxml-archive.js";
