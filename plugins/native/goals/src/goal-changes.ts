import { ObjectChanges } from "@molis-ai/molis-work-plugin-sdk";
import type { GoalsTouched } from "./module/repository.js";

/**
 * Which goals one write made, changed or put in the trash, for whatever waits for one of them (`services.due.watch`) and for the record of the call.
 * Every write of a goal names them (`GoalsEventInput.goals`, and its inputs, which are in no journal); they are told once it is committed, each with
 * the work status it has then. A write that was taken back tells nothing.
 */
export class GoalChanges {
  private touched: GoalsTouched[] = [];
  constructor(private readonly workStatus: (goalId: string) => string) {}

  note(goals: GoalsTouched): void { this.touched.push(goals); }

  /** Runs the body of a write window, and answers with what is to be told after its commit. */
  during<T>(body: () => T): { readonly value: T; readonly told: ObjectChanges } {
    this.touched = [];
    try {
      const value = body(), told = new ObjectChanges();
      for (const { made = [], changed = [], gone = [] } of this.touched) {
        for (const id of made) told.made("goal", id, this.workStatus(id));
        for (const id of changed) told.changed("goal", id, this.workStatus(id));
        for (const id of gone) told.gone("goal", id);
      }
      return { value, told };
    } finally { this.touched = []; }
  }
}
