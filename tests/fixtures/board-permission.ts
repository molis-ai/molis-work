import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";

/**
 * The board rule the tests' adapters run with: a conversation reads and writes the boards of its own project. In the
 * Host the rule is answered by the unified permission service; these tests exercise boards, not that service.
 */
export const sameProjectBoards: PrologueNodeAdapterOptions["boardPermission"] = ({ caller, target }) => caller.project_id === target.project;
