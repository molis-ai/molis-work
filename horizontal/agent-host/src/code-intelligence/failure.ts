import type { AgentWriteCheckCause } from "@molis-ai/molis-work-contracts/services/agent-host";

/** A local code-intelligence failure's cause is recorded where it is known; the message is only for reading. */
export class CodeIntelligenceFailure extends Error {
  constructor(readonly checkCause: AgentWriteCheckCause, message: string) { super(message); }
}

export const writeCheckCause = (error: unknown): AgentWriteCheckCause => error instanceof CodeIntelligenceFailure ? error.checkCause : "failed";
