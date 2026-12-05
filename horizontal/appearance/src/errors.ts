import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

export const appearanceErrors = defineErrorCodes("appearance", {
  baseline_unavailable: "internal",
  selection_unavailable: "unavailable",
  write_failed: "internal",
});
