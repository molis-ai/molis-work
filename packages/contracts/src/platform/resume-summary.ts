import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "./refresh.js";
import { inputSchemaFor } from "./action-input.js";
import { ACTION_SUBJECT_SCHEMA, type ActionSubject } from "./action-subjects.js";
import type { ActionDefinition } from "./actions.js";

/**
 * Where a plugin's own work stands, for an outside Agent picking a session back up (batch 44 C7, contract-design §3). Any plugin may
 * answer it; the project connection tool gathers every one in the project and shows them by plugin. It is not an overview of the
 * project and derives no lifecycle facts: each plugin says, from its own records, what it would look at first and what comes next.
 */
export const RESUME_SUMMARY_INPUT_TYPE = "molis.resume-summary.query.v1";
export const RESUME_SUMMARY_OUTPUT_TYPE = "molis.resume-summary.view.v1";

/** One of the plugin's objects, as the summary names it. `open` has the shape of a subject context's `open`. */
export interface ResumeItem {
  subject: ActionSubject;
  title: string;
  /** What to do next with it, in the owner's words; empty when it says nothing. */
  next_hint: string;
  /** Where it stands, in the owner's words (「进行中」). */
  status_label: string;
  open: { surface: string; id: string };
  /** Optional one-line detail on where the focused item stands (progress summary or purpose). */
  detail?: string;
}
/** Optional item-level progress record reported by a plugin for project brief / progress overview rendering. */
export interface ResumeProgressItem {
  id: string;
  title: string;
  status: "open" | "completed" | "cancelled";
  next_hint: string;
  pending_decision_count: number;
  updated_at: string;
}
/** The request pages progress. Each owner picks its focus and suggestions from the complete directory. */
export type ResumeSummaryInput = PageRequest;
export interface ResumeSummary {
  /** The section's heading: what the plugin calls its work. */
  title: string;
  /** What to look at first, the owner's own pick; null when there is nothing. */
  focus: ResumeItem | null;
  /** The owner’s suggestions, in reading order. */
  next: ResumeItem[];
  /** Optional progress track items for the project brief (distinct from a plugin that does not publish progress counts). */
  progress?: Page<ResumeProgressItem> & { total: number; done: number };
}

const text = { type: "string" } as const;
const id = { type: "string", minLength: 1 } as const;
const RESUME_ITEM_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, title: text, next_hint: text, status_label: { type: "string" },
  open: { type: "object", properties: { surface: id, id }, required: ["surface", "id"] }, detail: text },
  required: ["subject", "title", "next_hint", "status_label", "open"] } as const;
const RESUME_PROGRESS_ITEM_SCHEMA = { type: "object", properties: { id, title: text, status: { enum: ["open", "completed", "cancelled"] },
  next_hint: text, pending_decision_count: { type: "integer", minimum: 0 }, updated_at: { type: "string" } },
  required: ["id", "title", "status", "next_hint", "pending_decision_count", "updated_at"] } as const;
export const RESUME_SUMMARY_SCHEMAS = {
  input: inputSchemaFor<ResumeSummaryInput>()({ type: "object", properties: PAGE_REQUEST_PROPERTIES } as const),
  output: { type: "object", properties: { title: id, focus: { anyOf: [{ type: "null" }, RESUME_ITEM_SCHEMA] }, next: { type: "array", items: RESUME_ITEM_SCHEMA },
    progress: { type: "object", properties: { total: { type: "integer", minimum: 0 }, done: { type: "integer", minimum: 0 }, items: { type: "array", items: RESUME_PROGRESS_ITEM_SCHEMA }, next_cursor: NEXT_CURSOR_SCHEMA },
      required: ["total", "done", "items", "next_cursor"] } },
    required: ["title", "focus", "next"] },
} as const;

/** A plugin's resume summary over the object kinds it names: a query in the project, for the person, their Agents and MCP. */
export function defineResumeSummaryAction(capabilityId: string, kinds: string[], title: string, permissions: string[]): ActionDefinition<ResumeSummaryInput, ResumeSummary> {
  return { capability_id: capabilityId, operation: "query", action: { title,
    description: "Read the recorded stopping point and the first item to revisit when another agent continues the session. Do not infer a new state or change data.",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp"], permissions, subject_kinds: kinds,
    input_type: RESUME_SUMMARY_INPUT_TYPE, output_type: RESUME_SUMMARY_OUTPUT_TYPE, input_schema: RESUME_SUMMARY_SCHEMAS.input, output_schema: RESUME_SUMMARY_SCHEMAS.output } };
}

/** Whether an action is a resume summary, by its types. */
export const isResumeSummaryAction = (action: { input_type?: string; output_type?: string }): boolean =>
  action.input_type === RESUME_SUMMARY_INPUT_TYPE && action.output_type === RESUME_SUMMARY_OUTPUT_TYPE;
