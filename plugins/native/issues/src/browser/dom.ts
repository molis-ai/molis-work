import { requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";

/** A required element of the mounted page. */
export const required = requiredQuery(selector => `Issue page is missing ${selector}`);

export { isAbort, statusOf, codeOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
