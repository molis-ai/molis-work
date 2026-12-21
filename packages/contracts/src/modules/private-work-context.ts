import type { ProjectSelection as MolisWorkProjectSelection } from "./projects.js";

// ── runtime-project-context.ts ──

export type MolisWorkProjectBindingScope = "session" | "workspace_default";

/**
 * Why a project is offered, as a code the Runtime reads (no sentence to translate): the working directory is a folder linked to it
 * (`linked_exact`), lies inside one (`linked_ancestor`), or another Session of this Runtime was last confirmed to it (`confirmed_history`).
 */
export type MolisWorkProjectSuggestionReason = "linked_exact" | "linked_ancestor" | "confirmed_history";

export interface MolisWorkProjectSuggestion extends MolisWorkProjectSelection {
  reason_code: MolisWorkProjectSuggestionReason;
}

export interface MolisWorkProjectConnection {
  project_id: string;
  database_path: string;
}

/**
 * `choose`: the working directory sits in folders linked to two or more projects (`suggested_projects`, nearest folder first). Nothing
 * is connected; the person picks one (user decision 2026-12-10). One linked project alone resolves `bound`.
 */
export interface MolisWorkRuntimeContextResolution {
  status: "bound" | "suggested" | "choose" | "unbound";
  reason: "missing_stable_context" | "unknown_context" | null;
  next_action:
    | "continue"
    | "use_explicit_existing_selection_or_ask_user_to_confirm_suggestion"
    | "ask_user_to_choose_one_linked_project"
    | "use_explicit_existing_selection_or_ask_user_to_select_or_create";
  context: NormalizedRuntimeWorkContext;
  project: MolisWorkProjectSelection | null;
  connection: MolisWorkProjectConnection | null;
  suggested_projects: MolisWorkProjectSuggestion[];
  available_projects: MolisWorkProjectSelection[];
}

export interface BindRuntimeWorkContextInput {
  context: RuntimeWorkContext;
  project_id: string;
  actor_id: string;
  /** Omit to record a workspace candidate; `session` only affects the current native Session. */
  binding_scope?: MolisWorkProjectBindingScope;
}

export interface UnbindRuntimeWorkContextInput {
  context: RuntimeWorkContext;
  actor_id: string;
  /** Session override by default; workspace_default removes one long-lived membership that a tool brought in, never one the person made. */
  binding_scope?: MolisWorkProjectBindingScope;
  project_id?: string;
}

export const WORK_CONTEXT_PERSON_RELATION_KEPT_CODE = "work.context.person_relation_kept" as const;

export interface MolisWorkRuntimeContextUnbindResult {
  resolution: MolisWorkRuntimeContextResolution;
  unbound_project: MolisWorkProjectSelection | null;
  changed: boolean;
  /** Only when nothing was unlinked because the person made this directory relation: a tool cannot undo it, the person does so in the project's settings. */
  kept?: { code: typeof WORK_CONTEXT_PERSON_RELATION_KEPT_CODE; message: string };
}

export interface RejectRuntimeContextSuggestionInput {
  context: RuntimeWorkContext;
  project_id: string;
  actor_id: string;
}

export interface MolisWorkRuntimeContextSuggestionRejectionResult {
  resolution: MolisWorkRuntimeContextResolution;
  rejected_project: MolisWorkProjectSelection;
  changed: boolean;
}

export interface CreateAndBindRuntimeContextInput {
  context: RuntimeWorkContext;
  display_name: string;
  actor_id: string;
  binding_scope?: MolisWorkProjectBindingScope;
  idempotency_key: string;
}

// ── private-work-context.ts ──

export interface RuntimeWorkContext {
  runtime_id: string;
  stable_work_context_id: string | null;
  host_declares_stable: boolean;
  /** Canonical host workspace, independent from the optional Session ID. */
  workspace?: RuntimeWorkspaceContext | null;
}

export interface NormalizedRuntimeWorkContext {
  runtime_id: string;
  stable_work_context_id: string | null;
  workspace?: NormalizedRuntimeWorkspaceContext;
}

export interface RuntimeWorkspaceContext {
  canonical_path: string;
  realpath_verified: boolean;
}

/** A runtime's folder as checked: its path resolved where it can be. It names no folder row; `ProjectsQueryApi.workspaceIdAt` finds one by the path. */
export interface NormalizedRuntimeWorkspaceContext extends RuntimeWorkspaceContext {
  display_name: string;
}

export interface RuntimeSessionHostSignals {
  runtime_id: string;
  molis_work_session_id: string | null;
  native_runtime_session_id: string | null;
  surface_id: string | null;
  runtime_context: RuntimeWorkContext;
}

export interface RuntimeContextBindingRecord {
  binding_id: string;
  runtime_id: string;
  stable_work_context_id: string;
  project_id: string;
  bound_by: string;
  created_at: string;
  updated_at: string;
}

export interface RuntimeContextBindingEventRecord {
  event_id: string;
  binding_id: string;
  runtime_id: string;
  stable_work_context_id: string;
  type: "context.bound" | "context.rebound" | "context.unbound";
  previous_project_id: string | null;
  project_id: string;
  actor_id: string;
  created_at: string;
}

/** Bounded owner query; the Home administrator may narrow it to a project from its trusted catalog. */
export interface RuntimeContextBindingPage { limit: number; offset: number; project_id?: string }
