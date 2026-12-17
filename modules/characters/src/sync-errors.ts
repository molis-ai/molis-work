import { defineErrorCodes, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { SYNC_ERROR_KINDS, syncWaitsForDependencies } from "@molis-ai/molis-work-contracts/platform/plugin";

const errors = defineErrorCodes("characters", SYNC_ERROR_KINDS);

export function syncError(kind: "invalid" | "scope", reason: `sync.${string}`): ActionError {
  const details = { reason, sync_waiting: syncWaitsForDependencies(kind) };
  return kind === "invalid"
    ? errors.sync_invalid("Invalid synced character draft", { key: "common.error.invalid" }, details)
    : errors.sync_scope("Synced character space or owner mismatch", { key: "common.error.forbidden" }, details);
}
