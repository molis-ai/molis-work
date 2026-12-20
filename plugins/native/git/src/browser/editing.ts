import { conflictBlocks } from "../conflict-blocks.js";

/** What the person chose for one place: a side, both, or their own lines. */
export type Choice = "ours" | "theirs" | "both" | { readonly own: string };
/**
 * A conflicted file being settled. `base` is the file on disk this began from. The choices are made on `from` (the file as read, or the whole
 * text the person last edited), one for each of its conflicts; `text` is what they add up to, and what is sent.
 */
export interface ConflictDraft { readonly base: string; readonly text: string; readonly from?: string; readonly picks?: readonly (Choice | null)[] }
/** The text of a form that one operation sends, and that goes once the operation is done. */
interface SentFields { message: string; prTitle: string; prBody: string }
export interface PreparedEdit {
  readonly operation_id: string;
  readonly action: string;
  readonly fields: Readonly<Partial<SentFields>>;
  readonly conflict?: { readonly path: string; readonly key: string; readonly snapshot: { readonly base: string; readonly text: string } };
}
export interface WorkspaceForm extends SentFields {
  prBase: string;
  prDraft: boolean;
  prepared: PreparedEdit[];
}
export const emptyForm = (): WorkspaceForm => ({ message: "", prTitle: "", prBody: "", prBase: "", prDraft: false, prepared: [] });
/** A conflict's draft, or the file as read from disk while the person has not changed it. */
export const conflictValue = (draft: { readonly entry: { readonly value: ConflictDraft | null }; readonly disk: string }): ConflictDraft =>
  draft.entry.value ?? { base: draft.disk, text: draft.disk };

/** A run of lines as they are, or one place to settle. */
export type Part = { readonly lines: readonly string[] } | { readonly ours: readonly string[]; readonly theirs: readonly string[]; readonly marked: readonly string[] };
export const isPlace = (part: Part): part is Extract<Part, { ours: readonly string[] }> => "ours" in part;
/** The text cut at its conflicts, in order. */
export function partsOf(text: string): Part[] {
  const lines = text.split("\n"), parts: Part[] = [];
  let at = 0;
  for (const block of conflictBlocks(text)) {
    if (block.start > at) parts.push({ lines: lines.slice(at, block.start) });
    parts.push({ ours: block.ours, theirs: block.theirs, marked: lines.slice(block.start, block.end + 1) });
    at = block.end + 1;
  }
  if (at < lines.length) parts.push({ lines: lines.slice(at) });
  return parts;
}
/** The lines a choice leaves in the file. */
export const chosenLines = (place: Extract<Part, { ours: readonly string[] }>, pick: Choice): readonly string[] =>
  pick === "ours" ? place.ours : pick === "theirs" ? place.theirs : pick === "both" ? [...place.ours, ...place.theirs] : pick.own === "" ? [] : pick.own.split("\n");
/** A text box hands back every line with a plain ending. Text typed into a file whose lines all end in CRLF keeps the file's ending. */
export const endingsLike = (typed: string, file: string): string => /\r\n/.test(file) && !/(?:^|[^\r])\n/.test(file) ? typed.replace(/\r?\n/g, "\r\n") : typed;
/** The file the choices add up to; a place without one keeps its markers. */
export function compose(from: string, picks: readonly (Choice | null)[]): string {
  let index = 0;
  return partsOf(from).flatMap(part => {
    if (!isPlace(part)) return part.lines;
    const pick = picks[index++];
    return pick ? chosenLines(part, pick) : part.marked;
  }).join("\n");
}

export const formKey = (workspace: string): string => `git.edit.v1:${workspace}`;
export async function conflictKey(workspace: string, path: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([workspace, path])));
  return "git.conflict.v1:" + [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
