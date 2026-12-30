export {
  attachConversationFile, attachmentFilesByOwner, attachmentInfo, attachmentsOf, conversationAttachmentFile, CONVERSATION_ATTACHMENTS_HOME_STORE, CONVERSATION_ATTACHMENTS_HOME_TABLES,
  forgetInstallationAttachments, forgetOwnedAttachments, holdsConversationAttachment, imageTypeOf, keepConversationFile, keepReceivedFile, keepServiceMaterial, receivingAttachment, type ReceivedAttachment,
  readConversationAttachment, type AttachmentOwner, type AttachmentRead, type AttachmentReadResult, type KeptAttachment,
} from "./material-attachments.js";
export {
  extractHomeMaterial, extractMaterial, materialImageTextAvailable, materialOcrLanguages, readMaterialBytes, readMaterialHtml, readMaterialUploads,
  readsWholeByKind, readWholeMaterial, runMaterialWorker,
} from "./material-extraction.js";
export {
  createMaterialRecentUses, MATERIAL_RECENT_USES_SCHEMA_SQL, ORIGINAL_FILES_HOME_TABLES, readMaterialOrigins, readOriginalFile, readOriginalRange,
  registerOriginalFile, releaseOriginalFile, type MaterialRecentCaller, type MaterialRecentUses, type WorkspaceFileCheck,
} from "./material-origins.js";
export { readMaterialLocalPage, readMaterialSource, type MaterialSiteReader } from "./material-source-providers.js";
export { readAttachmentTables, type MaterialTableRow, type MaterialTableSheet } from "./material-tables.js";
export { isMaterialFailure } from "./material-text-core.js";
