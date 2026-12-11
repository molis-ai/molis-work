/** R8 / L5-01/02: untrusted Office ZIP expansion and XML resource limits. */
export const OFFICE_ARCHIVE_LIMITS = {
  maxEntries: 5_000,
  maxExpandedBytes: 64 * 1024 * 1024,
  maxCompressionRatio: 200,
  maxXmlDepth: 128,
};
export type OfficeArchiveLimits = typeof OFFICE_ARCHIVE_LIMITS;

/** R8 / L5-02: the document import holds the entire batch and its converted text in memory. */
export const DOCUMENT_IMPORT_BYTES = 20 * 1024 * 1024;
