import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginEventType } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { GitOperationResult, GitResultOutcome } from "./action-definitions.js";

export type { GitOperationResult, GitResultOutcome };

/** Event ids owned by Git, living in this Plugin's own namespace (enforced by the Host). */
export const GIT_OPERATION_UPDATED_EVENT = "920e5488-c8d1-41dc-a336-5bcfd3581a69.operation-updated";
export const GIT_FILE_CHANGED_EVENT = "920e5488-c8d1-41dc-a336-5bcfd3581a69.file-changed";

export interface GitOperationUpdate {
  workspace_id: string;
  operation_id: string;
  outcome: "succeeded" | "failed" | "unknown";
}

/**
 * What Git tells the rest of the project.
 *
 * One event, published after an operation that moved files on disk. Files and
 * Coding both need it: neither can tell a checkout from a file they wrote
 * themselves, and both would otherwise keep showing what used to be there.
 */
export interface GitFileChanged {
  workspace_id: string;
  /** The operation that changed them, so a consumer can ignore its own echo. */
  operation_id: string;
  /**
   * Which paths changed. Empty means "more than we are willing to list" — a
   * whole-tree operation like a branch switch — and a consumer should re-read
   * everything rather than assume nothing moved.
   */
  paths: readonly (readonly string[])[];
}

const MAX_PATHS = 256;

export function parseGitFileChanged(payload: unknown): GitFileChanged {
  if (!isRecord(payload)) throw new Error("file-changed must be an object");
  const workspace_id = requireEventText(payload.workspace_id, "workspace_id");
  const operation_id = requireEventText(payload.operation_id, "operation_id");
  if (!Array.isArray(payload.paths)) throw new Error("paths must be an array");
  if (payload.paths.length > MAX_PATHS) throw new Error("paths exceeds its limit");
  return {
    workspace_id,
    operation_id,
    paths: payload.paths.map((path) => parseFilePath(path)),
  };
}

export const gitEventTypes: readonly PluginEventType[] = [
  {
    event_type_id: GIT_OPERATION_UPDATED_EVENT,
    type_version: 1,
    validate(payload: unknown): GitOperationUpdate {
      if (!isRecord(payload) || typeof payload.outcome !== "string" || !["succeeded", "failed", "unknown"].includes(payload.outcome)) throw new Error("operation-updated is invalid");
      return {
        workspace_id: requireEventText(payload.workspace_id, "workspace_id"),
        operation_id: requireEventText(payload.operation_id, "operation_id"),
        outcome: payload.outcome as GitOperationUpdate["outcome"],
      };
    },
  },
  {
    event_type_id: GIT_FILE_CHANGED_EVENT,
    type_version: 1,
    validate: (payload: unknown) => parseGitFileChanged(payload),
  },
];

function requireEventText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} is invalid`);
  if (value.length > 256) throw new Error(`${field} exceeds its limit`);
  return value;
}

/**
 * The receipt of one Git operation, Git's own process item (moved here from the contracts with the workspace Git service, batch 109-2).
 *
 * Published as a process item rather than kept in the view, because the thing that asked for the operation is usually not the thing
 * looking at Git when it finishes.
 */
export const GIT_RESULT_TYPE = "git.result.v1";
export const GIT_RESULT_SCHEMA_VERSION = 1;
