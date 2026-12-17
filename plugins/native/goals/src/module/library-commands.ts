import type { InitializeBoardInput, SetActiveGoalInput } from "../action-schema.js";
import { goalErrors } from "./errors.js";
import { randomUUID } from "node:crypto";
import type { GoalsActorWrite as ActorWrite } from "../contract/goals.js";
import { GoalsCommandContext, requestHash } from "./command-support.js";
/** Own Board creation and the current Goal pointer alongside Goal lifecycle facts. */
export class MolisWorkCommands {
   constructor(private readonly context: GoalsCommandContext) {}
  initializeBoard(input: InitializeBoardInput): { project_id: string; replayed: boolean; observed_event_cursor: number } {
    if (!input.project_id.trim()) {
      throw goalErrors["goals.request.invalid"]("Missing project ID for goal board", { key: "common.error.invalid" });
    }
    // The receipt is already keyed by the project and the request carries nothing else, so it hashes the empty request.
    const hash = requestHash({});
    return this.context.repository.immediate(() => {
      const replay = this.context.replay<{ project_id: string; observed_event_cursor: number }>(
        input.project_id,
        input.actor_id,
        "initialize_board",
        input.idempotency_key,
        hash,
      );
      if (replay) return { ...replay, replayed: true };

      const exists = this.context.repository.boardExists();
      if (exists) throw goalErrors["goals.board.exists"]("Goal board already exists for project", { key: "goals.error.board.exists" });

      const at = this.context.now().toISOString();
      this.context.repository.createBoard(at);
      let cursor = this.context.repository.appendEvent({
        eventId: randomUUID(),
        projectId: input.project_id,
        actorId: input.actor_id,
        type: "board.created",
        objectType: "board",
        objectId: input.project_id,
        // A journal reason is someone's own words; Goals' own records leave it empty and are named by their type when read (plugins-10).
        reason: "",
        payload: {},
        at,
      });
      const outcome = { project_id: input.project_id, observed_event_cursor: cursor };
      this.context.remember(
        input.project_id,
        input.actor_id,
        "initialize_board",
        input.idempotency_key,
        hash,
        outcome,
        at,
      );
      return { ...outcome, replayed: false };
    });
  }

  setActiveGoal(
    projectId: string,
    input: SetActiveGoalInput,
    write: ActorWrite,
  ): { active_goal_id: string; replayed: boolean; observed_event_cursor: number } {
    const reasonText = input.reason?.trim() ?? "";
    const hash = requestHash({ project_id: projectId, ...input, reason: reasonText });
    return this.context.repository.immediate(() => {
      const replay = this.context.replay<{ active_goal_id: string; observed_event_cursor: number }>(
        projectId,
        write.actor_id,
        "set_active_goal",
        write.idempotency_key,
        hash,
      );
      if (replay) return { ...replay, replayed: true };
      const goal = this.context.requireGoal(projectId, input.goal_id);
      if (goal.trashed_at) {
        throw goalErrors["goals.goal.trashed"]("A trashed goal cannot be current", { key: "goals.error.goal.trashed" });
      }
      if (goal.archived_at) {
        throw goalErrors["goals.goal.archived"]("An archived goal cannot be current", { key: "goals.error.goal.archived" });
      }
      if (goal.fulfillment_state === "satisfied") {
        throw goalErrors["goals.goal.already_satisfied"]("A completed goal cannot be current", { key: "goals.error.goal.already-satisfied" });
      }
      const now = this.context.now().toISOString();
      this.context.repository.setActiveGoal(input.goal_id, now);
      const cursor = this.context.repository.appendEvent({
        eventId: randomUUID(),
        projectId,
        actorId: write.actor_id,
        type: "board.active_goal_changed",
        objectType: "goal",
        objectId: input.goal_id,
        reason: reasonText,
        payload: {},
        at: now,
      });
      const outcome = { active_goal_id: input.goal_id, observed_event_cursor: cursor };
      this.context.remember(projectId, write.actor_id, "set_active_goal", write.idempotency_key, hash, outcome, now);
      return { ...outcome, replayed: false };
    });
  }
}
