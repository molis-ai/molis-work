import type { SyncBlobReference, SyncContentCodec } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { createSyncJsonContent, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { pptErrors } from "./store.js";

const TABLE = "presentation_pictures";
const invalid = () => pptErrors.invalid("Invalid picture row", { key: "ppt.error.sync-record-invalid" });

/** A deck's record with every picture row passed through `change`; anything else as it came. */
function pictureRows(input: unknown): { readonly rows: readonly Record<string, unknown>[]; put(rows: readonly unknown[]): unknown } | null {
  if (!isRecord(input) || !isRecord(input.children) || !Array.isArray(input.children[TABLE])) return null;
  const { children } = input;
  const rows = children[TABLE] as unknown[];
  if (!rows.every(isRecord)) throw invalid();
  return { rows, put: rows => ({ ...input, children: { ...children, [TABLE]: rows } }) };
}

/** Pictures travel as their own content, named by digest: a change to a slide's words does not send them again. */
export function createPptSyncContent(context: { readonly spaceId: string; authorize(): void }): SyncContentCodec {
  return createSyncJsonContent({ ...context,
    project(_key, input, put) {
      const pictures = pictureRows(input);
      if (!pictures) return input;
      return pictures.put(pictures.rows.map(row => {
        if (typeof row.data !== "string") throw invalid();
        const bytes = Buffer.from(row.data, "base64");
        if (bytes.toString("base64") !== row.data) throw invalid();
        return { ...row, data: put(bytes) };
      }));
    },
    async restore(_key, input, read) {
      const pictures = pictureRows(input);
      if (!pictures) return input;
      return pictures.put(await Promise.all(pictures.rows.map(async row => ({ ...row, data: Buffer.from(await read(row.data as SyncBlobReference)).toString("base64") }))));
    },
  });
}
