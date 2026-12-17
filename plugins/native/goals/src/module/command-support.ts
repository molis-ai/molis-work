import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { goalErrors } from "./errors.js";
import { createHash } from "node:crypto";
import type { GoalRecord } from "../contract/goals.js";
import { GoalsRepository } from "./repository.js";

export interface GoalsCommandContextOptions {
  now?: () => Date;
  /** The Goal's confirmed deliverables, read where they are kept. Without it, a verified report meets nothing: only the person's acceptance does. */
  deliverables?: (projectId: string, goalId: string) => ReadonlyArray<ArtifactReference>;
}

export class GoalsCommandContext {
  readonly now: () => Date;
  readonly deliverables: GoalsCommandContextOptions["deliverables"];

  constructor(
    readonly repository: GoalsRepository,
    options: GoalsCommandContextOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.deliverables = options.deliverables;
  }

  requireGoalsLibrary(projectId: string): void {
    if (!this.repository.boardExists()) {
      throw goalErrors["goals.board.not_found"](`Goal board not initialized for project ${projectId}`, { key: "goals.error.board.not-found" });
    }
  }

  requireGoal(projectId: string, goalId: string): GoalRecord {
    const goal = this.repository.getGoal(goalId);
    if (!goal || goal.project_id !== projectId) {
      throw goalErrors["goals.not_found"]("Goal not found in project", { key: "goals.error.not-found" });
    }
    return goal;
  }

  requireNonTrashedGoal(projectId: string, goalId: string): GoalRecord {
    const goal = this.requireGoal(projectId, goalId);
    if (goal.trashed_at) {
      throw goalErrors["goals.goal.trashed"]("Cannot link to a trashed goal", { key: "goals.error.goal.trashed" });
    }
    return goal;
  }

  replay<T>(
    projectId: string,
    actorId: string,
    operation: string,
    key: string,
    hash: string,
  ): T | null {
    const existing = this.repository.getIdempotency(projectId, actorId, operation, key);
    if (!existing) return null;
    if (existing.request_hash !== hash) {
      throw goalErrors["goals.request.idempotency_key_reused"]("Idempotency key reused with different input", { key: "goals.error.request.idempotency-key-reused" });
    }
    return existing.outcome as T;
  }

  remember(
    projectId: string,
    actorId: string,
    operation: string,
    key: string,
    hash: string,
    outcome: unknown,
    at: string,
  ): void {
    this.repository.putIdempotency({
      projectId,
      actorId,
      operation,
      key,
      requestHash: hash,
      outcome,
      at,
    });
  }
}

export function requestHash(value: unknown): string {
  return createHash("sha256").update(canonicalJsonText(value)!).digest("hex");
}

export function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}
