import { ObjectChanges } from "@molis-ai/molis-work-plugin-sdk";
import type { GoalsTouched } from "./module/repository.js";

/**
 * Which goals one write made, changed or put in the trash, for whatever waits for one of them (`services.due.watch`) and for the record of the call.
 * Every write of a goal names them (`GoalsEventInput.goals`, and its inputs and linked versions, which are in no journal); they are told once it is committed, each with
 * the work status it has then. A write that was taken back tells nothing, nor does one tried out only to see how it would go (`undone`).
 */
export class GoalChanges {
  private touched: GoalsTouched[] = [];
  /** `workStatus`: nothing for a goal that is not there, or is in the trash: what is written of it then brings it back for nobody. */
  constructor(private readonly workStatus: (goalId: string) => string | undefined) {}

  note(goals: GoalsTouched): void { this.touched.push(goals); }

  /** Runs a body whose writes are undone when it is over, as the check of a proposal tries it out: what it noted goes with them. */
  undone<T>(body: () => T): T {
    const before = this.touched.length;
    try { return body(); } finally { this.touched.length = before; }
  }

  /** Runs the body of a write window, and answers with what is to be told after its commit. */
  during<T>(body: () => T): { readonly value: T; readonly told: ObjectChanges } {
    this.touched = [];
    try {
      const value = body(), told = new ObjectChanges();
      for (const { made = [], changed = [], gone = [] } of this.touched) {
        for (const [ids, became] of [[made, "made"], [changed, "changed"]] as const) for (const id of ids) {
          const status = this.workStatus(id);
          if (status !== undefined) told[became]("goal", id, status);
        }
        for (const id of gone) told.gone("goal", id);
      }
      return { value, told };
    } finally { this.touched = []; }
  }
}
