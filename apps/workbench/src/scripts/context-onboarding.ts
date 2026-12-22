import { readFileSync } from "node:fs";

/** The independent first-run and new-project page, from the first question to the adopted plan. */
export const CONTEXT_ONBOARDING_CLIENT = readFileSync(new URL("../../dist/context-onboarding-client.js", import.meta.url), "utf8");
