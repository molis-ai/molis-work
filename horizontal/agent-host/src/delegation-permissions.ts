import type { AgentDelegationMode, AgentDelegationSelection, AgentDelegationState, AgentDelegationSubject } from "@molis-ai/molis-work-contracts/services/agent-host";
import { currentDelegation, delegationModeRank } from "./delegation-state.js";

export interface WorkDelegationPermission {
  readonly subject: AgentDelegationSubject;
  /** The actual work epoch captured with this permission, including when the selected grant is ongoing. */
  readonly work_epoch: string;
  readonly mode: AgentDelegationMode | "original";
  /** Only automatic has a reusable source. Confirm/read-only never borrow an old scope. */
  readonly automatic: { readonly state: AgentDelegationState; readonly selection: AgentDelegationSelection } | null;
  /** Original work AND ongoing limits, including unset choices. The owner alone maintains this synchronous fence. */
  assertCurrent(): void;
}

export function ongoingDelegationSubject(subject: AgentDelegationSubject): AgentDelegationSubject {
  return { kind: "ongoing", actor_id: subject.actor_id, project_id: subject.project_id, executor: structuredClone(subject.executor) };
}

/** A revoked choice remains a choice. It must never restore an older policy or ongoing permission. Grants are permanent by default (Decision 70). */
function mode(selection: AgentDelegationSelection | undefined): AgentDelegationMode | undefined {
  if (!selection) return undefined;
  if (selection.mode !== "automatic") return selection.mode;
  return selection.revoked_at !== null || !selection.scopes.length ? "confirm" : "automatic";
}

export function workDelegationPermission(work: AgentDelegationState, ongoing: AgentDelegationState | undefined): Omit<WorkDelegationPermission, "assertCurrent" | "work_epoch" | "subject"> {
  const current = currentDelegation(work), persistent = currentDelegation(ongoing);
  const currentMode = mode(current), ongoingMode = mode(persistent);
  const strongest = [currentMode, ongoingMode].filter((value): value is AgentDelegationMode => value !== undefined)
    .sort((left, right) => delegationModeRank(right) - delegationModeRank(left))[0];
  if (!strongest) return { mode: "original", automatic: null };
  if (strongest !== "automatic") return { mode: strongest, automatic: null };
  const state = current ? work : ongoing!, selection = current ?? persistent!;
  return { mode: "automatic", automatic: { state, selection } };
}
