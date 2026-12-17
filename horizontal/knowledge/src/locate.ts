import { ActionError, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { KnowledgeLocateResponse, KnowledgeLocatedSection, KnowledgeOutline } from "@molis-ai/molis-work-contracts/services/knowledge";
import { knowledgeErrors, reasonOf } from "./errors.js";
import { knowledgeRef } from "./refs.js";

/** What the model is shown: the question and each piece's section tree by number, headings and notes only. */
export interface KnowledgeLocateDraftInput {
  question: string;
  pieces: Array<{ piece: number; title: string; sections: Array<{ anchor: string; title: string; level: number; summary: string | null }> }>;
}
export interface KnowledgeLocateDraft { sections: Array<{ piece: number; anchor: string; reason: string }> }
/** The project's text model choosing sections with the registered instruction. */
export type KnowledgeLocator = (input: KnowledgeLocateDraftInput) => Promise<KnowledgeLocateDraft>;

/** Length of the 8-byte hex boundary used when fencing `knowledge.locate` materials; measured identically in `shownPieces`. */
const LOCATE_BOUNDARY_HEX_CHARS = 16;
const sameSubject = (a: ActionSubject, b: ActionSubject) => a.kind === b.kind && a.id === b.id;
const chars = (text: string) => [...text].length;


/** The data the Host's text model reads after the locate instruction: fenced untrusted JSON when a boundary is given, or one raw JSON line. What is measured is what is sent. */
export function knowledgeLocateData(input: KnowledgeLocateDraftInput, boundary?: string): string {
  return boundary === undefined ? JSON.stringify(input) : fencedMaterials(input, boundary);
}

/** Include whole headings and sections, sharing the model input among the caller's readable trees. */
function shownPieces(question: string, trees: readonly KnowledgeOutline[], maxChars?: number): { pieces: KnowledgeLocateDraftInput["pieces"]; omitted: number } {
  const pieces: KnowledgeLocateDraftInput["pieces"] = [];
  if (maxChars === undefined) {
    return { pieces: trees.map((tree, index) => ({ piece: index + 1, title: tree.title,
      sections: tree.sections.map(({ anchor, title, level, summary }) => ({ anchor, title, level, summary })) })), omitted: 0 };
  }
  let size = chars(knowledgeLocateData({ question, pieces }, "0".repeat(LOCATE_BOUNDARY_HEX_CHARS)));
  for (const [index, tree] of trees.entries()) {
    const piece = { piece: index + 1, title: tree.title, sections: [] };
    const added = chars(JSON.stringify(piece)) + (pieces.length ? 1 : 0);
    if (size + added <= maxChars) {
      pieces.push(piece);
      size += added;
    }
  }
  let omitted = trees.reduce((count, tree) => count + tree.sections.length, 0);
  const open = new Set(pieces);
  for (let turn = 0; open.size; turn++) {
    for (const piece of open) {
      const section = trees[piece.piece - 1]!.sections[turn];
      if (!section) { open.delete(piece); continue; }
      const { anchor, title, level, summary } = section;
      const entry = { anchor, title, level, summary };
      const added = chars(JSON.stringify(entry)) + (turn ? 1 : 0);
      if (size + added > maxChars) { open.delete(piece); continue; }
      piece.sections.push(entry);
      omitted--;
      size += added;
    }
  }
  return { pieces, omitted };
}

/**
 * `knowledge.locate` (specs/project-knowledge §6.4, PMAT-38): the model reads the requested section trees, PageIndex-style, and names
 * the sections likely to hold the answer. Only sections that are there come back, with the line `read` starts from; nothing of the
 * text is sent or returned. The trees go as whole sections within the caller's optional material budget; `omitted` says how many it did not see. `outline` reads each tree with the caller's authority; `beforeEffect` is checked before answering, so
 * a call cancelled or revoked while the model thought answers nothing.
 */
export async function locateSections(input: { question: string; subjects: readonly ActionSubject[]; max_data_chars?: number }, outline: (subject: ActionSubject) => Promise<KnowledgeOutline>, locator: KnowledgeLocator | null,
  beforeEffect?: () => Promise<void>): Promise<KnowledgeLocateResponse> {
  if (!locator) throw new ActionError("actions.model_required", "Section selection requires a text model", { text_key: "common.error.model-required" });
  const subjects = input.subjects.filter((subject, index, all) => all.findIndex(other => sameSubject(other, subject)) === index);
  if (!subjects.length) throw knowledgeErrors.invalid("Section lookup requires a source", { key: "workbench.knowledge.error.select-material" });
  const trees: KnowledgeOutline[] = [], unread: KnowledgeLocateResponse["unread"] = [];
  for (const subject of subjects) {
    try { trees.push(await outline(subject)); }
    catch (error) {
      if ((error instanceof Error && error.name === "AbortError") || (error instanceof ActionError && (error.code === "actions.cancelled" || error.code === "actions.host_closed"))) {
        throw error;
      }
      unread.push({ subject, reason: reasonOf(error) });
    }
  }
  const unsummarized = trees.filter(tree => !tree.sections.some(section => section.summary)).map(tree => tree.subject);
  if (!trees.length) {
    try { await beforeEffect?.(); }
    catch (error) {
      if (!(error instanceof ActionError && (error.code === "knowledge.unreadable" || error.code === "knowledge.excluded"))) throw error;
    }
    return { sections: [], unread, unsummarized, omitted: 0 };
  }
  const shown = shownPieces(input.question, trees, input.max_data_chars);
  const draft = shown.pieces.length ? await locator({ question: input.question, pieces: shown.pieces }) : { sections: [] };
  const sections: KnowledgeLocatedSection[] = [];
  for (const chosen of Array.isArray(draft?.sections) ? draft.sections : []) {
    const piece = shown.pieces.find(item => item.piece === chosen?.piece);
    const index = piece?.sections.findIndex(item => item.anchor === chosen.anchor) ?? -1;
    if (!piece || index < 0) continue;
    // shownPieces sends a prefix of each tree. Resolve the selected heading against that same prefix.
    const tree = trees[piece.piece - 1]!, section = tree.sections[index]!;
    if (sections.some(item => sameSubject(item.subject, tree.subject) && item.anchor === section.anchor)) continue;
    sections.push({ subject: tree.subject, ref: knowledgeRef(tree.subject, "allow"), revision: tree.revision, anchor: section.anchor, title: section.title, line: section.line, reason: String(chosen.reason ?? "") });
  }
  await beforeEffect?.();
  return { sections, unread, unsummarized, omitted: shown.omitted };
}
