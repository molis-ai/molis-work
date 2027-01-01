import { EXTERNAL_TOOLS } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { matchLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { currentLocale } from "./web-locale.js";

const TOOL_NAMES_BY_ID = new Map<string, Readonly<Record<string, string>>>(
  EXTERNAL_TOOLS.map((tool) => {
    const globalName = tool.display_name_en ?? tool.display_name;
    return [tool.id, { zh: tool.display_name, en: globalName, ja: globalName }] as const;
  }),
);

/** An outside tool by its name in the reader's language. */
export function localizedToolName(entryId: string, defaultName: string, locale?: string | null): string {
  const names = TOOL_NAMES_BY_ID.get(entryId);
  if (!names) return defaultName;
  return names[matchLocale(locale ?? currentLocale(), Object.keys(names), "en")] ?? defaultName;
}
