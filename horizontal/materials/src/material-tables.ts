import type { ConversationAttachment } from "@molis-ai/molis-work-contracts/services/materials";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { readFile } from "node:fs/promises";
import { attachmentErrors, type AttachmentOwner, conversationAttachmentFile } from "./material-attachments.js";
import { decodeMaterialText, runMaterialWorker } from "./material-extraction.js";
import type { WorkbookCell, WorkbookSheet } from "./ooxml-extract.js";

/**
 * A table the person handed over, cell by cell (batch 114-2): what moves it into a plugin copies cells, and nobody reads them out of a page of
 * text again, where a line break or a comma inside one would make two. A date is ISO text whatever the file stores for it.
 */
export interface MaterialTableRow { readonly row: number; readonly cells: readonly (WorkbookCell | null)[] }
export interface MaterialTableSheet { readonly name: string; readonly rows: readonly MaterialTableRow[] }

const WORKBOOKS: ReadonlySet<string> = new Set(["xlsx", "xls"]);

/** The rows of comma- or tab-separated text. A quoted value keeps its commas, line breaks and doubled quotes; `row` counts records, not lines. */
export function separatedRows(text: string, separator: "," | "\t"): MaterialTableRow[] {
  const rows: MaterialTableRow[] = [];
  let cells: (WorkbookCell | null)[] = [], value = "", quoted = false, row = 1;
  const endCell = () => { const said = value.trim(); cells.push(said ? { kind: "text", text: said } : null); value = ""; };
  const endRow = () => { endCell(); if (cells.some(Boolean)) rows.push({ row, cells }); cells = []; row += 1; };
  const source = text.replace(/^\ufeff/u, "").replace(/\r\n?/gu, "\n");
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]!;
    if (quoted) {
      if (char !== '"') value += char;
      else if (source[at + 1] === '"') { value += char; at += 1; }
      else quoted = false;
    } else if (char === '"' && !value.trim()) { quoted = true; value = ""; }
    else if (char === separator) endCell();
    else if (char === "\n") endRow();
    else value += char;
  }
  if (value || cells.length) endRow();
  return rows;
}

/** The sheets of one of the owner's attachments. A file that is no table has none: `null`. */
export async function readAttachmentTables(home: string, owner: AttachmentOwner, ref: MaterialRef, options: { signal?: AbortSignal } = {}): Promise<{ attachment: ConversationAttachment; sheets: MaterialTableSheet[] | null }> {
  const { attachment, path } = await conversationAttachmentFile(home, owner, ref, options.signal);
  const suffix = /\.([a-z0-9]+)$/iu.exec(attachment.title)?.[1]?.toLowerCase() ?? "";
  if (WORKBOOKS.has(suffix)) {
    const sheets = await runMaterialWorker<(Omit<WorkbookSheet, "rows"> & { rows: MaterialTableRow[] })[]>("material-office-worker.js", { path, type: suffix, tables: true }, options, "Table");
    return { attachment, sheets: sheets.filter(({ rows }) => rows.length) };
  }
  if (suffix !== "csv" && suffix !== "tsv") return { attachment, sheets: null };
  const bytes = await readFile(path, { signal: options.signal }).catch((error: unknown) => {
    options.signal?.throwIfAborted();
    throw attachmentErrors.unreadable("Cannot read attachment blob", { key: "workbench.material.error.attachment-unreadable", args: { title: attachment.title } }, { cause: String(error) });
  });
  const rows = separatedRows(decodeMaterialText(bytes), suffix === "tsv" ? "\t" : ",");
  return { attachment, sheets: rows.length ? [{ name: attachment.title.replace(/\.[^.]+$/u, ""), rows }] : [] };
}
