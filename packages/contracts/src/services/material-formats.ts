import catalog from "./material-catalog.json" with { type: "json" };

export type MaterialDocumentFormat = "markdown" | "html" | "text" | "csv";
export type MaterialType = "text" | "data" | "html" | "pdf" | "image";
export type MaterialAttachmentClass = "document" | "unparsed_sheet" | "unparsed_office";
export interface MaterialFormat {
  readonly extensions: readonly string[];
  readonly extractor?: MaterialType;
  readonly mime?: string;
  readonly office?: string;
  readonly document?: MaterialDocumentFormat | "word" | "archive";
  readonly attachment?: MaterialAttachmentClass;
  readonly linked_media?: boolean;
  readonly editable_source?: boolean;
  readonly skip_onboarding?: boolean;
}

// R8 catalog data: suffixes, MIME types and reader capabilities describe supported file formats.
// Desktop embeds the same catalog to filter entries before reading bytes from a granted folder.
export const materialFormats = catalog.formats as readonly MaterialFormat[];
export const documentExtensions = /* @__PURE__ */ (() => materialFormats.filter(format => format.document).flatMap(format => format.extensions))();
