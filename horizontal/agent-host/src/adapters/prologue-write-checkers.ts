import { createHash } from "node:crypto";
import { isPrologueError, type Runtime } from "@prologue/sdk";
import type { SavedAgentWriteChecker, AgentWriteCheckerList, AgentWriteCheckerStore } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";

const KIND = "molis-write-checkers";
/** One record per project and workspace. */
const recordId = (projectId: string, workspaceId: string) => createHash("sha256").update(JSON.stringify([projectId, workspaceId])).digest("hex");

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");
const KEPT_FIELDS = new Set(["applies_to", "args", "checker_id", "cwd", "display_name", "executable", "timeout_ms"]);
function keptChecker(value: unknown): value is SavedAgentWriteChecker {
  if (typeof value !== "object" || value === null) return false;
  const row: Record<string, unknown> = { ...value };
  return Object.keys(row).every(key => KEPT_FIELDS.has(key)) && ["checker_id", "display_name", "executable", "cwd"].every(key => typeof row[key] === "string")
    && strings(row.args) && strings(row.applies_to) && (row.timeout_ms === undefined ||
      (typeof row.timeout_ms === "number" && Number.isSafeInteger(row.timeout_ms) && row.timeout_ms > 0));
}

/**
 * The person's after-write checkers, kept in an App collection beside the MCP configuration (specs/prologue-adoption §6.0p.2).
 * The collection's version counts saves from 1; single-user local saves apply directly (LWW) without blocking on a stale
 * `expectedVersion` (Decision 88 / P1-06).
 */
export function createPrologueWriteCheckers(runtime: Pick<Runtime, "collections">): AgentWriteCheckerStore {
  const collection = () => {
    if (!runtime.collections.list().some(one => one.id === KIND)) runtime.collections.register({ id: KIND, sensitivity: "header-only" });
    return runtime.collections.open(KIND);
  };
  const read = async (projectId: string, workspaceId: string): Promise<AgentWriteCheckerList> => {
    const record = await collection().get(recordId(projectId, workspaceId));
    if (!record) return { workspace_id: workspaceId, version: 0, checkers: [] };
    const { project_id, workspace_id, checkers } = record.header;
    if (project_id !== projectId || workspace_id !== workspaceId || !Array.isArray(checkers) || !checkers.every(keptChecker)) {
      throw agentErrors.write_checker_unreadable("Unsupported stored write-checker record", { key: "common.error.internal" });
    }
    return { workspace_id: workspaceId, version: record.version, checkers: structuredClone(checkers) };
  };
  return {
    read,
    async save(projectId, workspaceId, _expectedVersion, checkers) {
      const id = recordId(projectId, workspaceId);
      const snapshot = structuredClone(checkers);
      for (let attempt = 0; attempt < 5; attempt++) {
        const current = await read(projectId, workspaceId);
        try {
          const header = { project_id: projectId, workspace_id: workspaceId, checkers: structuredClone(snapshot) };
          const committed = current.version === 0 ? await collection().create({ id, header })
            : await collection().update({ id, expectedVersion: current.version, header });
          return { workspace_id: workspaceId, version: committed.version, checkers: structuredClone(snapshot) };
        } catch (error) {
          if (isPrologueError(error) && error.code === "APPDATA_COLLECTION_CONFLICT" && attempt < 4) continue;
          throw error;
        }
      }
      throw new Error("Unreachable write-checker save retry state");
    },
  };
}
