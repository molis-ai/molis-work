import type { ArtifactReference, ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ActionCallContext, ActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
export interface ProjectScope { id: string; title: string; item_ids: string[]; artifacts: ArtifactReference[] }
export interface ProgressCommand { command_id: string; project_id: string; item_id: string; cursor: number; summary: string; next_step: string; next_actor: string }
export interface BoundActions { client: ActionClient; caller: ActionCallContext }
export type ActionFactory = (input: { projectId: string; memberId: string; validate: () => void; signal: AbortSignal }) => BoundActions;
export interface WorkItemProjection { item_id: string; title: string; outcome: string; status: string; cursor: number; can_record: boolean; summary: string; next_step: string; next_actor: string; updated_at: string | null }
export type { ArtifactVersionRecord };
