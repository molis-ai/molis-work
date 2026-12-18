import { renderDirectoryHeading } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionTitleFor } from "../session-title.js";
import { sessionAsk, sessionLabel, CODING_SESSION_MARKS } from "../session-marks.js";
import type { CodingSessionEntry } from "../projection.js";

/**
 * The five navigation faces the directory column switches between. Every face changes the directory column only:
 * the session list, the session's task outline, its Goal, the saved results, or the workspace files. The main area
 * keeps whatever it shows; the full-width TaskBoard is a view of the main area, switched from its own header.
 */
export const FACE_WORD = {
  sessions: "coding.face.sessions",
  taskboard: "coding.face.taskboard",
  goals: "coding.face.goals",
  artifacts: "coding.face.artifacts",
  files: "coding.face.files",
} as const;
export const CODING_DIRECTORY_FACES = [
  { face: "sessions", label: FACE_WORD.sessions, icon: "message" },
  { face: "taskboard", label: FACE_WORD.taskboard, icon: "board" },
  { face: "goals", label: FACE_WORD.goals, icon: "target" },
  { face: "artifacts", label: FACE_WORD.artifacts, icon: "package" },
  { face: "files", label: FACE_WORD.files, icon: "folder" },
] as const;

export type CodingDirectoryFace = (typeof CODING_DIRECTORY_FACES)[number]["face"];

export interface CodingUiPrimitives {
  escape(value: unknown): string;
  icon(name: string): string;
  text(value: string, values?: Record<string, string | number>): string;
  formatDate(value: string): string;
}

/**
 * One session's row, the same row the page's live list draws over it (directory.ts `drawRow`): its title, its state ring and
 * its time, so the first paint already has the ring and nothing moves when the list takes over. The state's words are read
 * out, not shown; where the state asks something of the person the chip shows its short word (CODING_SESSION_ASKS).
 */
export function renderCodingSessionRow(entry: CodingSessionEntry, p: CodingUiPrimitives): string {
  const mark = CODING_SESSION_MARKS[entry.state], id = p.escape(entry.session_id), shown = sessionTitleFor(entry);
  const state = p.escape(sessionLabel(entry.state)), short = sessionAsk(entry.state);
  return `<a class="mw-dir-row mw-dir-row--meta coding-session-row" href="#session-${p.escape(encodeURIComponent(entry.session_id))}" data-coding-session="${id}" aria-current="false">`
    + `<span class="mw-dir-row__icon">${p.icon(CODING_DIRECTORY_FACES[0].icon)}</span><span class="mw-dir-row__copy"><span class="mw-dir-row__headline">`
    + `<strong class="coding-session-title" title="${p.escape(shown)}">${p.escape(shown)}</strong><time class="mw-dir-row__count coding-session-time" datetime="${p.escape(entry.updated_at)}">${p.escape(p.formatDate(entry.updated_at))}</time></span>`
    + `<small class="coding-session-state" data-state="${p.escape(entry.state)}" data-mw-state="${mark.ring}" title="${state}"${short ? ` data-word="${p.escape(short)}"` : ` data-quiet="true"`}><span class="mw-sr-only">${state}</span></small></span></a>`;
}

/** A Goal's sessions under its heading (or the real group of sessions with no Goal). */
export function renderCodingSessionGroup(goalId: string | null, title: string, entries: readonly CodingSessionEntry[], p: CodingUiPrimitives): string {
  return `<section class="coding-session-group"${goalId === null ? "" : ` data-coding-goal="${p.escape(goalId)}"`}>
    ${renderDirectoryHeading(title)}
    ${entries.map((entry) => `<div class="mw-dir-row-wrap">${renderCodingSessionRow(entry, p)}</div>`).join("")}
  </section>`;
}
