import { requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";

/** A required element of the mounted page. */
export const required = requiredQuery(selector => `PPT page is missing ${selector}`);

export { textCell } from "@molis-ai/molis-work-plugin-sdk/browser";

/** The first line of a text. */
export const firstLine = (value: string): string => value.trim().split("\n")[0]!.trim();
