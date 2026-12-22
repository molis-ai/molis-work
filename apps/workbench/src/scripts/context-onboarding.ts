import { readFileSync } from "node:fs";

/** The independent first-run and new-project page, including its model step. */
export const CONTEXT_ONBOARDING_CLIENT = readFileSync(new URL("../../dist/context-onboarding-client.js", import.meta.url), "utf8");

/**
 * Shared recovery and file-kind primitives from `@molis-ai/molis-work-plugin-sdk/ui` (backed by `@molis-ai/molis-work-design-system`),
 * bundled by esbuild into `dist/onboarding-recovery-primitives.js` and exposed on `globalThis.molisRecoveryParts`
 * so `/onboarding` executes the exact same markup renderers as `/__ui/catalog`.
 */
export const ONBOARDING_RECOVERY_PRIMITIVES_SCRIPT = readFileSync(
  new URL("../../dist/onboarding-recovery-primitives.js", import.meta.url),
  "utf8",
);
