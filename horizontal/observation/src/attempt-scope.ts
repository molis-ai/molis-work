import { AsyncLocalStorage } from "node:async_hooks";

/** One tool attempt of an Agent round: the run that asked and the number its model gave the call. */
export interface ToolAttempt { readonly run_id: string; readonly tool_call_id: string }

interface AttemptScope { readonly attempt: ToolAttempt; closed_at?: number }
const attempts = new AsyncLocalStorage<AttemptScope>();

/**
 * Run one tool attempt, so that every record made by what it does names it (63-1): the action calls it makes, the calls those make, and the
 * facts their owners report while it runs. Only the Agent Host's executor calls this, with the run and call number the runtime stamped; nothing
 * is read from a tool's arguments. The scope closes when `run` settles, which a cancelled or timed-out tool does before the action it called: a
 * call begun before that is still the attempt's whenever it ends, since what it did is exactly what has to be found again. Whatever a job, a timer
 * or a stream left behind begins afterwards goes on without this number, and is joined by its operation or parent call number instead.
 */
export async function withToolAttempt<T>(attempt: ToolAttempt, run: () => Promise<T> | T): Promise<T> {
  const scope: AttemptScope = { attempt };
  try { return await attempts.run(scope, run); }
  finally { scope.closed_at = Date.now(); }
}

/**
 * The tool attempt the running code is part of: while that attempt runs, or afterwards for a call that began (`startedAt`) before it ended. One
 * begun in the very millisecond it ended could be either side of it and is not claimed.
 */
export function currentToolAttempt(startedAt?: number): ToolAttempt | undefined {
  const scope = attempts.getStore();
  if (!scope) return undefined;
  return scope.closed_at === undefined || (startedAt !== undefined && startedAt < scope.closed_at) ? scope.attempt : undefined;
}
