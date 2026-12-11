import { fillMessage } from "@molis-ai/molis-work-plugin-sdk";
import { matchLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { activeLocale } from "../web-locale.js";
import zh from "../../prompts/assistant-context.zh.json" with { type: "json" };
import en from "../../prompts/assistant-context.en.json" with { type: "json" };
import ja from "../../prompts/assistant-context.ja.json" with { type: "json" };

const packs = { zh, en, ja } satisfies Record<string, typeof zh>;

export function contextWords(locale?: string) {
  const language = matchLocale(locale ?? activeLocale(), ["zh", "en", "ja"] as const, "zh" as const);
  const words = packs[language];
  const text = (key: keyof typeof zh, args?: Record<string, string | number>) => fillMessage(words[key], args);
  const destination = (to: NonNullable<AssistantWorkObject["moved_to"]>) =>
    to.kind === "personal" ? words.personalDestination : text("projectDestination", { title: to.title });
  return { language, text, destination };
}
