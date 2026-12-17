import { AsyncLocalStorage } from "node:async_hooks";

/** One tool attempt of an Agent round: the run that asked and the number its model gave the call. */
export interface ToolAttempt { readonly run_id: string; readonly tool_call_id: string }

interface AttemptScope { readonly attempt: ToolAttempt; open: boolean }
const attempts = new AsyncLocalStorage<AttemptScope>();

/**
 * Run one tool attempt, so that every record made by what it does names it (63-1): the action calls it makes, the calls those make, and the
 * facts their owners report while it runs. Only the Agent Host's executor calls this, with the run and call number the runtime stamped; nothing
 * is read from a tool's arguments. The scope closes when `run` settles: a job, a timer or a stream it left behind goes on without this number and
 * is joined by its own operation number or its owner's receipt instead.
 */
export async function withToolAttempt<T>(attempt: ToolAttempt, run: () => Promise<T> | T): Promise<T> {
  const scope: AttemptScope = { attempt, open: true };
  try { return await attempts.run(scope, run); }
  finally { scope.open = false; }
}

/** The tool attempt the running code is part of, while that attempt is still running. */
export function currentToolAttempt(): ToolAttempt | undefined {
  const scope = attempts.getStore();
  return scope?.open ? scope.attempt : undefined;
}
