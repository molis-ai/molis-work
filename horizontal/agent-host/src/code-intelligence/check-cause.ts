import type { AgentWriteCheckCause } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * Why code intelligence cannot check a write, said where it is known: no server is configured for the file type (`no-server`),
 * the server's program is not here and cannot be fetched (`missing`), or the server gave no diagnostics (`silent`). The message
 * is only for the person; the write check reads the cause, never the words.
 */
export class CheckCauseError extends Error {
  constructor(readonly check_cause: AgentWriteCheckCause, message: string) {
    super(message);
    this.name = "CheckCauseError";
  }
}

/** The cause a thrown error carries; any other failure (a server that crashed, a request that broke) is `failed`. */
export function checkCauseOf(error: unknown): AgentWriteCheckCause {
  return error instanceof CheckCauseError ? error.check_cause : "failed";
}
