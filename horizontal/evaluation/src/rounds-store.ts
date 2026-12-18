import type { SQLInputValue } from "node:sqlite";
import type {
  EvaluationRoundState, EvaluationRoundStop, EvaluationRoundView, EvaluationRunUsage,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { finishCursorPage, pageSize, type Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { evaluationErrors } from "./errors.js";
import type { EvaluationStore } from "./store.js";

/** One question of a round: which one, at which version, and the runs it has had in it. What a run cost is kept beside it, so a list needs no run. */
export interface RoundQuestion {
  readonly sample_id: string;
  readonly sample_version: number;
  readonly runs: readonly { readonly run_id: string; readonly usage: EvaluationRunUsage }[];
}

/** A round as it is stored. Its counts are not: a review changes them, so they are read from the runs each time. */
export interface StoredRound extends Omit<EvaluationRoundView, "tally" | "usage" | "state" | "stopped_by"> {
  readonly state: EvaluationRoundState;
  readonly stopped_by?: EvaluationRoundStop;
  readonly questions: readonly RoundQuestion[];
}

const PAGE_SIZE = 20;

export class EvaluationRoundStore {
  constructor(private readonly store: EvaluationStore) {}

  put(round: StoredRound): void {
    this.store.use(db => {
      db.prepare("INSERT INTO evaluation_rounds (round_id, started_at, round_json) VALUES (?, ?, ?) ON CONFLICT (round_id) DO UPDATE SET round_json = excluded.round_json")
        .run(round.round_id, round.started_at, JSON.stringify(round));
    });
  }

  get(roundId: string): StoredRound {
    const row = this.store.use(db => db.prepare("SELECT round_json FROM evaluation_rounds WHERE round_id = ?").all(roundId) as unknown as { readonly round_json: string }[])[0];
    if (!row) throw evaluationErrors.not_found("Evaluation round not found", { key: "workbench.evaluation.error.round-missing" });
    try { return JSON.parse(row.round_json) as StoredRound; }
    catch { throw evaluationErrors.record_unreadable("Stored evaluation row cannot be read", { key: "workbench.evaluation.error.unreadable" }); }
  }

  list(reader: string, input: { readonly cursor?: string | null; readonly page_size?: number }): Page<StoredRound> & { readonly unreadable: number } {
    const size = pageSize(input.page_size, PAGE_SIZE), position = pageCursor(["text", "integer"], reader, ["evaluation.rounds"]), after = position.decode(input.cursor);
    const params: SQLInputValue[] = after ? [after[0], after[0], after[1]] : [];
    const rows = this.store.use(db => db.prepare(`SELECT round_json, started_at, rowid AS row_position FROM evaluation_rounds
      ${after ? "WHERE (started_at < ? OR (started_at = ? AND rowid < ?))" : ""} ORDER BY started_at DESC, rowid DESC LIMIT ?`)
      .all(...params, BigInt(size) + 1n) as unknown as { readonly round_json: string; readonly started_at: string; readonly row_position: number }[]);
    const page = finishCursorPage(rows, size, last => position.encode(last.started_at, Number(last.row_position)));
    const items = page.items.flatMap(row => { try { return [JSON.parse(row.round_json) as StoredRound]; } catch { return []; } });
    return { items, unreadable: page.items.length - items.length, next_cursor: page.next_cursor };
  }
}
