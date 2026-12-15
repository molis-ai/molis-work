import { createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { ActionDefinition, ActionSchema, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ONBOARDING_DRAFT_GET_INPUT_SCHEMA, ONBOARDING_DRAFT_GET_RESULT_SCHEMA, ONBOARDING_DRAFT_INPUT_SCHEMA, ONBOARDING_DRAFT_KEEP_INPUT_SCHEMA,
  ONBOARDING_DRAFT_KEEP_RESULT_SCHEMA, ONBOARDING_DRAFT_RESULT_SCHEMA, type OnboardingDraftBatch, type OnboardingDraftCandidate,
} from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { TextArg, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { TodoBatch, TodoCandidate } from "./contract.js";
import { todoReplyLabel } from "./reply-label.js";
import { TODO_BATCH_SUBJECT_KIND } from "./batch-kind.js";
import { actionFor } from "./candidate-action.js";
import type { TodoCandidateDecision } from "./organize.js";

// Onboarding's drafts (specs/plugin-equal-standing/contract-design.md §2.5): the platform hands Todo the materials by the `drafts`
// intake and names no plugin. Three actions of their own, beside `todo.organize.*` (which Todo's page, the Assistant, agents and MCP keep
// using unchanged): they share the organizer and its request key (`todoRequestKey`, no action id in it), so one `request_id` is one batch
// whichever action it came by. What onboarding sees is the platform's shape, converted here from the batch Todo keeps.

const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: readonly string[], extra: Partial<ActionDefinition["action"]> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`todo.onboarding.${name}`, operation, { title, description, scope: "project", audiences: ["user"], permissions: [...permissions],
    subject_kinds: [TODO_BATCH_SUBJECT_KIND], input_schema: input, output_schema: output, ...extra });

const get = { capability_id: "todo.onboarding.get" } as const;
const keep = { capability_id: "todo.onboarding.keep" } as const;

export const todoOnboardingActions = {
  draft: define<{ batch: OnboardingDraftBatch }>()("draft", "从上手材料起草待办",
    "Drafts reviewable starter to-dos from your onboarding materials without creating them yet. Retrying returns the same draft.", "local_write", ONBOARDING_DRAFT_INPUT_SCHEMA, ONBOARDING_DRAFT_RESULT_SCHEMA,
    ["todo:read", "todo:write", "model:invoke"], { invalidates: [], execution: { cost: "metered" }, scheduling: "concurrent",
      intake: { intake_id: "onboarding.drafts", item_kind: TODO_BATCH_SUBJECT_KIND, accepts: [{ kind: "drafts", get, keep }] } }),
  get: define<{ batches: OnboardingDraftBatch[] }>()("get", "读取上手起草的待办", "Reads starter to-do drafts and their current review status.", "query",
    ONBOARDING_DRAFT_GET_INPUT_SCHEMA, ONBOARDING_DRAFT_GET_RESULT_SCHEMA, ["todo:read"]),
  keep: define<{ batch: OnboardingDraftBatch }>()("keep", "采用上手起草的待办", "Adopt the selected starter drafts according to their relationship to existing to-dos, including matching, updating, completing or reopening items. Skip drafts already handled.", "local_write",
    ONBOARDING_DRAFT_KEEP_INPUT_SCHEMA, ONBOARDING_DRAFT_KEEP_RESULT_SCHEMA, ["todo:read", "todo:write"], { invalidates: [] }),
};

const KIND_KEYS = {
  request: "todo.onboarding.kind-request",
  commitment: "todo.onboarding.kind-commitment",
  waiting: "todo.onboarding.kind-waiting",
  suggestion: "todo.onboarding.kind-suggestion",
} as const;

/** The ring a kind of draft shows in, as the onboarding page drew it. */
const STATE: Record<TodoCandidate["kind"], OnboardingDraftCandidate["label"]["state"]> = { request: "answer", commitment: "running", waiting: "waiting", suggestion: "idle" };
const text = (name: string, value: string): TextArg => ({ name, kind: "text", text: value });
const ARG_TEXT = 2000;

/** The short lines under a draft: when it is due (the date formatted when shown), who it waits on or that its owner is unclear, a related todo, and a passage not found in the material. */
function meta(candidate: TodoCandidate): TextRef[] {
  const date: TextArg | null = candidate.due_date ? { name: "date", kind: "date", at: candidate.due_date, style: "month-day" } : null;
  return [
    ...(date ? [candidate.due_phrase ? { key: "todo.onboarding.due-written", args: [date, text("phrase", cutHead(candidate.due_phrase, ARG_TEXT))] } : { key: "todo.onboarding.due", args: [date] }] : []),
    ...(candidate.kind === "waiting" && candidate.waiting ? [{ key: "todo.onboarding.waiting-who", args: [text("who", cutHead(candidate.waiting.who, ARG_TEXT))] }]
      : candidate.owner.stated ? [] : [{ key: "todo.onboarding.owner-unclear" }]),
    ...(candidate.existing ? [{ key: "todo.onboarding.related-existing" }] : []),
    ...(candidate.unverified ? [{ key: "todo.onboarding.unverified" }] : []),
  ];
}

/**
 * Notes were written in words when the batch was drafted, so they stay those words. A reply Todo could not read is labelled and kept whole;
 * a cut-short one is flagged on the batch, and the onboarding page says so in the platform's one sentence (104-1b).
 */
export function onboardingDraftBatch(batch: TodoBatch): OnboardingDraftBatch {
  const notes: TextRef[] = batch.notes.map(note => ({ literal: cutHead(note, ARG_TEXT) }));
  for (const reply of batch.raw_replies ?? []) {
    const { key, titles } = todoReplyLabel(batch, reply);
    notes.push({ key, args: [{ name: "materials", kind: "list", items: titles }] }, { literal: reply.text });
  }
  return { batch_id: batch.batch_id, revision: batch.revision, notes, reference_only: batch.reference_only.length, ...(batch.truncated ? { truncated: true as const } : {}),
    candidates: batch.candidates.map(candidate => ({ candidate_id: candidate.candidate_id, title: cutHead(candidate.title, 500), selected: candidate.selected,
      label: { text: { key: KIND_KEYS[candidate.kind] }, state: STATE[candidate.kind] }, meta: meta(candidate),
      ...(candidate.evidence[0] ? { evidence: cutHead(candidate.evidence[0].excerpt, 500) } : {}),
      decision: candidate.decision ? { item_id: candidate.decision.item_id } : null })) };
}

/**
 * What keeping the chosen drafts does to each, by how it meets an existing todo (this table was the Host's, `service.ts:775`, before the
 * move): a new one is added, the same one merged, a changed one updated, one that seems done completed, a closed one reopened. A draft
 * already decided is skipped, so a retry after a partial keep goes on where it stopped.
 */
export function keepDecisions(batch: TodoBatch, chosen: readonly string[]): TodoCandidateDecision[] {
  const wanted = new Set(chosen);
  return batch.candidates.filter(candidate => wanted.has(candidate.candidate_id) && !candidate.decision)
    .map(candidate => ({ candidate_id: candidate.candidate_id, action: actionFor(candidate) }));
}
