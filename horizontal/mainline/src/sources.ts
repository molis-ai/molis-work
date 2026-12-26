import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";

/** How this service asks each of its sources, and says that one could not answer. */
export const codeOf = (error: unknown) => error instanceof ActionError ? error.code : "actions.execution_failed";

/** Waits until the provider answers or the caller's signal cancels the read (Decision 88 / D8: no platform wall-clock cutoff). */
export async function untilCancelled<T>(signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const lifetime = createExecutionLifetime({ signal });
  try { lifetime.assertActive(); return await lifetime.wait(work(lifetime.signal)); }
  finally { lifetime.dispose(); }
}
