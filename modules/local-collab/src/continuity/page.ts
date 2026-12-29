import { fillMessage } from "@molis-ai/molis-work-plugin-sdk";
import { readFile, readdir } from "node:fs/promises";
import { STANDALONE_PAGE_COLORS, escapeHtml, firstLocaleMatch, preferredHttpLanguages, safeJsonScriptLiteral } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Only installed packs may select a file. Request tags never become paths. */
export async function renderContinuityPage(preferredLocale: string | undefined, acceptLanguage?: string): Promise<string> {
  const directory = new URL("../../public/locales/", import.meta.url);
  const tags = (await readdir(directory)).filter(file => file.endsWith(".json")).map(file => file.slice(0, -5)).sort();
  const preferences = [preferredLocale, ...preferredHttpLanguages(acceptLanguage), Intl.DateTimeFormat().resolvedOptions().locale];
  const locale = firstLocaleMatch(preferences, tag => tags.find(available => available.toLowerCase() === tag)) ?? tags[0];
  if (!locale) throw new Error("Continuity has no installed language packs");
  const [template, pack] = await Promise.all([
    readFile(new URL("../continuity.html", directory), "utf8"),
    readFile(new URL(locale + ".json", directory), "utf8"),
  ]);
  const messages = JSON.parse(pack) as Record<string, string>;
  return template.replace(/\{\{([a-z-]+)\}\}/gu, (_, key: string) => {
    if (key === "locale") return escapeHtml(locale);
    if (key === "messages") return safeJsonScriptLiteral(messages);
    if (!Object.hasOwn(messages, key)) throw new Error("Missing continuity message: " + key);
    return escapeHtml(messages[key]!);
  });
}

/** The standalone page uses the same message formatter as a plugin page, served by its own origin under the page CSP. */
export async function readContinuityAsset(file: "client.js" | "style.css"): Promise<string> {
  const content = await readFile(new URL("../../public/" + file, import.meta.url), "utf8");
  return file === "client.js" ? `const fillMessage = ${fillMessage.toString()};\n${content}` : STANDALONE_PAGE_COLORS + "\n" + content;
}
