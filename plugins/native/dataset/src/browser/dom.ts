import { requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
/** A required element of the mounted page. */
export const required = requiredQuery(selector => `Dataset page is missing ${selector}`);

export { textCell } from "@molis-ai/molis-work-plugin-sdk/browser";
