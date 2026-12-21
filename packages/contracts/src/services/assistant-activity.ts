import type { ActionErrorKind } from "../platform/action-errors.js";

/** A step's failure as the platform classified it: no values, only the sort and where the input broke its contract. */
export interface AssistantActivityFailure {
  kind: ActionErrorKind;
  /** `path` is the JSON pointer into the input (`/` is the whole input); `rule` the contract keyword it broke (`required`, `additionalProperties`, `type`, …). */
  fields?: { path: string; rule: string }[];
}

/** One thing the round did, in the person's terms: looked something up, read, changed, asked. Never the raw tool log. */
export interface AssistantActivity {
  /** Receipt, separate from the skill picker and the tool's general outcome. */
  skill?: import("./agent-host.js").AgentToolActivity["skill"];
  /** Successful read of one of this round's frozen inputs. */
  read_material_id?: string;
  /** Original child attempt, independent of the end of the parent round. */
  child_run?: import("./agent-host-runtime.js").AgentRunRef;
  call_id: string;
  /**
   * `lookup` | `read` | `change` (business capabilities) | `ask` | `todo`; for a professional Agent's own tools
   * `file-read` | `file-list` | `file-search` | `file-change` | `command` | `command-output`; otherwise the tool's own name.
   */
  verb: string;
  /** What it acted on: the capability's provider and title, or the words it searched for. */
  target: string;
  /** The display name alone, without parsing the full target. */
  provider?: string;
  state: "started" | "completed" | "failed" | "unknown";
  /** For a read or change: the capability it used, so the surface that owns that data can refresh. */
  capability_id?: string;
  /** For a read or change that a plugin's capability completed: where it went from and to, so the page in front can show it (spatial transfer, T-23, T-24). Display only. */
  transfer_hint?: import("../platform/ui-transfer.js").UiTransferHint;
  /** Why it did not happen, when that is known: not authorized, declined by the person, stopped, or switched off / gone by the time it would run. */
  reason?: "not-authorized" | "declined" | "interrupted" | "unavailable";
  /** For a failure, what the owner said, bounded; data about the failure, never an instruction. */
  detail?: string;
  /** For a failure the platform classified: its sort and, for an input the capability's contract refused, which fields broke which rule (at most three). The page says this in the person's words and keeps `detail` folded away. */
  failure?: AssistantActivityFailure;
  /** For a failure: the code it failed with, when one is known (the runtime's, the platform's or the capability owner's). A page may offer a next step for a code it knows; it never looks for one in `detail`. */
  error_code?: string;
  /** For a question to the person (`ask`) that was answered: what they answered — the options they picked or what they wrote, whole (a page may fold a long one, never cut it). */
  answer?: string;
  answered_by_parent?: true;
  at?: string | null;
  sequence?: number;
}

/** Join a round's child steps to the authorised subtask list. A later continuation
 * or retry has its own receipt and cannot rewrite the first attempt's outcome. */
export function assistantChildActivity(round: Pick<import("./assistant.js").AssistantRound, "run_id" | "activity">,
  children: readonly import("./agent-host-ports.js").AgentSubagentView[]): AssistantActivity[] {
  if (!round.activity.some(item => item.child_run)) return round.activity;
  return round.activity.map(item => {
    const run = item.child_run;
    if (!run) return item;
    const child = children.find(one => one.parent_run.run_id === round.run_id && one.child_run?.session_id === run.session_id);
    const state = child?.child_run?.run_id === run.run_id ? child.state : child?.budget?.prior_attempts?.find(one => one.run_id === run.run_id)?.state;
    if (!child || !state) return item;
    const target = child.task || child.role_name || "";
    // A delayed list can still say "running" after the definitive end event.
    if (item.state === "completed" || item.state === "failed") return { ...item, target };
    return { ...item, target,
      state: state === "running" ? "started" : state === "reconcile-required" ? "unknown" : state === "cancelled" ? "failed" : state,
      ...(state === "cancelled" ? { error_code: "CANCELLED" } : {}) };
  });
}
