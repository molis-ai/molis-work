import type { AgentWriteCheckCause } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * Why code intelligence cannot check a write, said where it is known: no server is configured for the file type (`no-server`),
 * the server's program is not here and cannot be fetched (`missing`), or the server gave no diagnostics (`silent`). The review card
 * translates the cause. Only an explicit tool report belongs in the source detail on the card.
 */
export class CheckCauseError extends Error {
  readonly report: string;
  constructor(readonly check_cause: AgentWriteCheckCause, message: string, options?: ErrorOptions & { report?: string }) {
    super(message, options);
    this.report = options?.report ?? "";
    this.name = "CheckCauseError";
  }
}

/** The cause a thrown error carries; any other failure (a server that crashed, a request that broke) is `failed`. */
export function checkCauseOf(error: unknown): AgentWriteCheckCause {
  return error instanceof CheckCauseError ? error.check_cause : "failed";
}
