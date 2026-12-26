import type { WorkspaceFileQuery, WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { CONVERSATION_ATTACHMENT_LIMITS, MATERIAL_FILE_MAX_BYTES, materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { activeLocale } from "@molis-ai/molis-work-host-base";
import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { readMaterialBytes } from "@molis-ai/molis-work-service-materials";

type Words = { text: string; truncated: boolean };
/** A document read page by page is asked for again and again: the last few keep their words, by what the file held. */
const KEPT = 4;
const kept = new Map<string, Promise<Words>>();

/** The words of the document whose bytes these are. A reading that fails is not kept: a recognizer that was busy may do better the next time. */
function documentWords(name: string, data: string, fingerprint: string): Promise<Words> {
  const key = JSON.stringify([fingerprint, materialFormatOf(name)?.mime, activeLocale()]), before = kept.get(key);
  if (before) return before;
  const reading = readMaterialBytes({ file_name: name, bytes: Buffer.from(data, "base64") }, CONVERSATION_ATTACHMENT_LIMITS.inline_bytes)
    .then(({ text, coverage }) => ({ text, truncated: coverage.truncated === true }));
  kept.set(key, reading);
  reading.catch(() => { kept.delete(key); });
  for (const oldest of [...kept.keys()].slice(0, -KEPT)) kept.delete(oldest);
  return reading;
}

/** A file that is a document rather than text: what it says comes from the platform's document reader. */
export const isDocumentFile = (name: string): boolean => { const format = materialFormatOf(name); return !!format?.office || format?.extractor === "pdf"; };

/**
 * What a project file says, for whoever takes it in as a material (`WorkspaceFileQuery.kind: "words"`): a text file's text whatever encoding it
 * was saved in, or the words of a PDF or an Office file, read as the same file dropped into a conversation is. `read` is the caller's own
 * checked read of the file. The fingerprint is that of the file's bytes, as with every other read of it.
 */
export async function readWorkspaceWords(query: WorkspaceFileQuery, read: (query: WorkspaceFileQuery) => Promise<WorkspaceFileResult>): Promise<WorkspaceFileResult> {
  const { workspace_id, path, max_bytes } = query, name = path.at(-1) ?? "";
  const bytes = () => read({ workspace_id, path, kind: "bytes", max_bytes: MATERIAL_FILE_MAX_BYTES });
  if (isDocumentFile(name)) {
    const file = await bytes();
    if (file.outcome !== "bytes") return file;
    if (!file.bytes) return { outcome: "text", text: "", fingerprint: file.fingerprint };
    const { text, truncated } = await documentWords(name, file.data, file.fingerprint);
    return { outcome: "text", text, fingerprint: file.fingerprint, ...(truncated ? { truncated: true as const } : {}) };
  }
  const plain = await read({ workspace_id, path, kind: "text", ...(max_bytes === undefined ? {} : { max_bytes }) });
  if (plain.outcome !== "unsupported" && plain.outcome !== "binary" || !("fingerprint" in plain)) return plain;
  const file = await bytes();
  if (file.outcome !== "bytes") return file;
  const text = fileText(Buffer.from(file.data, "base64"));
  return text === null ? plain : { outcome: "text", text, fingerprint: file.fingerprint };
}
