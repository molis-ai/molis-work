import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginEventType } from "@molis-ai/molis-work-contracts/platform/plugin-events";

import { CODING_ROLE_IDS } from "./roles.js";

/**
 * What Coding tells the rest of the project.
 *
 * Both payloads carry a path or a reference other Plugins will act on, so both
 * are validated here rather than trusted. The Host stores only what these accept.
 */

/**
 * Event ids owned by Coding, living in this Plugin's own namespace (enforced by the Host).
 * Validators stay with the publisher: only Coding knows what its payloads mean.
 */
export const CODING_RUN_UPDATED_EVENT = "4195638c-0ef3-4d89-9f95-e97baad5e8c8.run-updated";
export const CODING_FILE_CHANGED_EVENT = "4195638c-0ef3-4d89-9f95-e97baad5e8c8.file-changed";
export const CODING_WORKSPACE_INVALIDATED_EVENT = "4195638c-0ef3-4d89-9f95-e97baad5e8c8.workspace-invalidated";
export const CODING_PREFERENCE_EVENT = "4195638c-0ef3-4d89-9f95-e97baad5e8c8.preference";

export interface CodingFileChanged {
  project_id: string;
  /** Workspace-relative segments. Never a joined string, never absolute. */
  path: readonly string[];
}

const MAX_SEGMENTS = 64;
const MAX_SEGMENT_LENGTH = 255;

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`Invalid ${field}: expected nonempty text`);
  return value;
}

/** Any control character in a path segment is refused, not just the null byte. */
function hasControlCharacter(segment: string): boolean {
  for (let index = 0; index < segment.length; index += 1) {
    if (segment.charCodeAt(index) < 32) return true;
  }
  return false;
}

export function parseCodingFileChanged(payload: unknown): CodingFileChanged {
  if (!isRecord(payload)) throw new Error("Expected file-changed object");
  const project_id = requireText(payload.project_id, "project_id");
  if (!Array.isArray(payload.path) || payload.path.length === 0) throw new Error("Expected nonempty path array");
  if (payload.path.length > MAX_SEGMENTS) throw new Error("Exceeded path depth limit");
  const path = payload.path.map((segment, index) => {
    if (typeof segment !== "string") throw new Error(`Expected string at path[${index}]`);
    // `..` and separators are refused rather than normalised: a payload trying
    // to climb out of the workspace is a bad payload, and quietly rewriting it
    // would hide that from whoever sent it.
    if (
      segment === ""
      || segment === "."
      || segment === ".."
      || segment.includes("/")
      || segment.includes("\\")
      || hasControlCharacter(segment)
      || segment.length > MAX_SEGMENT_LENGTH
    ) {
      throw new Error(`Invalid path segment at index ${index}`);
    }
    return segment;
  });
  return { project_id, path };
}

const codingFileChangedType: PluginEventType<CodingFileChanged> = {
  event_type_id: CODING_FILE_CHANGED_EVENT,
  type_version: 1,
  validate: parseCodingFileChanged,
};

export interface CodingWorkspaceInvalidated {
  project_id: string;
  run_id: string;
  /**
   * The review whose change set no longer matches the workspace.
   *
   * `content_version` is what the review was prepared against, so a consumer
   * compares it instead of assuming the review is still current.
   */
  review: { review_id: string; content_version: number };
}

export function parseCodingWorkspaceInvalidated(payload: unknown): CodingWorkspaceInvalidated {
  if (!isRecord(payload)) throw new Error("Expected workspace-invalidated object");
  const project_id = requireText(payload.project_id, "project_id");
  const run_id = requireText(payload.run_id, "run_id");
  if (!isRecord(payload.review)) throw new Error("Expected review object");
  const review_id = requireText(payload.review.review_id, "review.review_id");
  const content_version = payload.review.content_version;
  if (typeof content_version !== "number" || !Number.isInteger(content_version)) {
    throw new Error("Expected integer review.content_version");
  }
  return { project_id, run_id, review: { review_id, content_version } };
}

const codingWorkspaceInvalidatedType: PluginEventType<CodingWorkspaceInvalidated> = {
  event_type_id: CODING_WORKSPACE_INVALIDATED_EVENT,
  type_version: 1,
  validate: parseCodingWorkspaceInvalidated,
};

/**
 * Which role the user wants next, and whether they trust this project.
 *
 * `project_trusted` is deliberately separate from the role: a trusted project
 * does not widen what a role may do — the Host still freezes execution and
 * still requires approval. It records the user's stance so a surface can stop
 * asking the same question, never so a Run can skip a gate.
 */
export interface CodingPreference {
  role_id: string;
  project_trusted: boolean;
}

export function parseCodingPreference(payload: unknown): CodingPreference {
  if (!isRecord(payload)) throw new Error("Expected preference object");
  const role_id = requireText(payload.role_id, "role_id");
  if (!CODING_ROLE_IDS.includes(role_id as (typeof CODING_ROLE_IDS)[number])) {
    throw new Error("Undeclared Coding role_id");
  }
  if (typeof payload.project_trusted !== "boolean") {
    throw new Error("Expected boolean project_trusted");
  }
  return { role_id, project_trusted: payload.project_trusted };
}

const codingPreferenceType: PluginEventType<CodingPreference> = {
  event_type_id: CODING_PREFERENCE_EVENT,
  type_version: 1,
  validate: parseCodingPreference,
};

/** A stopped or uncertain Run may have changed its workspace; this hint never claims success. */
const codingRunUpdatedType: PluginEventType = {
  event_type_id: CODING_RUN_UPDATED_EVENT,
  type_version: 1,
  validate(payload: unknown) {
    if (!isRecord(payload)) throw new Error("Expected run-updated object");
    if (typeof payload.phase !== "string" || !isTerminalOrReconcilingAgentPhase(payload.phase)) throw new Error("Expected terminal or reconciling run phase");
    return { workspace_id: requireText(payload.workspace_id, "workspace_id"),
      session_id: requireText(payload.session_id, "session_id"), run_id: requireText(payload.run_id, "run_id"), phase: payload.phase };
  },
};

export const codingEventTypes = [
  codingRunUpdatedType,
  codingFileChangedType,
  codingWorkspaceInvalidatedType,
  codingPreferenceType,
] as const;
