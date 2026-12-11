import type { AgentCommandOutput, AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";

/** A verified receipt, never the command's printed output, tells how its process ended. */
export function commandEndOf(receipt: Pick<AgentCommandOutput, "exit_code" | "timed_out" | "cancelled" | "stop_reason">): NonNullable<AgentToolActivity["command_end"]> {
  if (receipt.stop_reason) return receipt.stop_reason;
  if (receipt.cancelled) return "cancelled";
  if (receipt.timed_out) return "timed-out";
  return receipt.exit_code === null ? "signal" : receipt.exit_code;
}
