import type { WorkspaceFileQuery, WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { CONVERSATION_ATTACHMENT_LIMITS, MATERIAL_FILE_MAX_BYTES, materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { activeLocale, untilAborted } from "@molis-ai/molis-work-host-base";
import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { readMaterialBytes } from "@molis-ai/molis-work-service-materials";

interface Words { readonly text: string; readonly truncated: boolean; readonly issues: readonly string[] }
interface Reading { readonly words: Promise<Words>; readonly stop: AbortController; readers: number }
/** A document read page by page is asked for again and again: the last few keep their words, by what the file held. */
const KEPT = 4;
const kept = new Map<string, Reading>();

/** The words of the document whose bytes these are. One nobody waits for any more is read no further, and one that could not be recognized just now is tried again the next time. */
async function documentWords(name: string, data: string, fingerprint: string, signal: AbortSignal | undefined): Promise<Words> {
  signal?.throwIfAborted();
  const key = JSON.stringify([fingerprint, materialFormatOf(name)?.mime, activeLocale()]);
  let reading = kept.get(key);
  if (!reading) {
    const stop = new AbortController(), drop = () => { if (kept.get(key)?.stop === stop) kept.delete(key); };
    const words = readMaterialBytes({ file_name: name, bytes: Buffer.from(data, "base64") }, CONVERSATION_ATTACHMENT_LIMITS.inline_bytes, { signal: stop.signal }).then(({ text, coverage }) => {
      if (coverage.recognition && coverage.recognition !== "used") drop();
      return { text, truncated: coverage.status !== "sufficient", issues: coverage.issues };
    });
    words.catch(drop);
    kept.set(key, reading = { words, stop, readers: 0 });
    for (const oldest of [...kept.keys()].slice(0, -KEPT)) kept.delete(oldest);
  }
  reading.readers += 1;
  let over = false;
  try { const words = await (signal ? untilAborted(reading.words, signal) : reading.words); over = true; return words; }
  finally { reading.readers -= 1; if (!over && !reading.readers) { reading.stop.abort(signal?.reason); if (kept.get(key) === reading) kept.delete(key); } }
}

/** A file that is a document rather than text: what it says comes from the platform's document reader. */
export const isDocumentFile = (name: string): boolean => { const format = materialFormatOf(name); return !!format?.office || format?.extractor === "pdf"; };

/**
 * What a project file says, for whoever takes it in as a material (`WorkspaceFileQuery.kind: "words"`): a text file's text whatever encoding it
 * was saved in, or the words of a PDF or an Office file, read as the same file dropped into a conversation is. `read` is the caller's own
 * checked read of the file. The fingerprint is that of the file's bytes, as with every other read of it.
 */
export async function readWorkspaceWords(query: WorkspaceFileQuery, read: (query: WorkspaceFileQuery) => Promise<WorkspaceFileResult>, signal?: AbortSignal): Promise<WorkspaceFileResult> {
  const { workspace_id, path, max_bytes } = query, name = path.at(-1) ?? "";
  const bytes = () => read({ workspace_id, path, kind: "bytes", max_bytes: MATERIAL_FILE_MAX_BYTES });
  if (isDocumentFile(name)) {
    const file = await bytes();
    if (file.outcome !== "bytes") return file;
    if (!file.bytes) return { outcome: "text", text: "", fingerprint: file.fingerprint };
    const { text, truncated, issues } = await documentWords(name, file.data, file.fingerprint, signal);
    // Never taken for an empty file: it is pictures of words nobody could read.
    if (!text.trim() && issues.length) throw new ActionError("actions.subject_incompatible", "No words could be read from the document", { text_key: "workbench.materials-stage.error.no-words", text_args: { reason: issues.at(-1)! } });
    return { outcome: "text", text, fingerprint: file.fingerprint, ...(truncated ? { truncated: true as const } : {}), ...(issues.length ? { issues } : {}) };
  }
  const plain = await read({ workspace_id, path, kind: "text", ...(max_bytes === undefined ? {} : { max_bytes }) });
  if (plain.outcome !== "unsupported" && plain.outcome !== "binary" || !("fingerprint" in plain)) return plain;
  const file = await bytes();
  if (file.outcome !== "bytes") return file;
  const text = fileText(Buffer.from(file.data, "base64"));
  return text === null ? plain : { outcome: "text", text, fingerprint: file.fingerprint };
}
