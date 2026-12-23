import { catalogBoardText } from "@molis-ai/molis-work-app-workbench/board";
import { projectedLocalePack } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withPagePacks } from "./page-text-packs.js";

/** Renders with the component board's own words beside the workbench's, as the Host serves `/__ui/catalog`. */
export const withBoardText = <T>(locale: "zh" | "en" | "ja", render: () => T): T =>
  withPagePacks(locale, [projectedLocalePack(catalogBoardText.pack(locale)!, catalogBoardText.textOwner)], render);

/** What a missing word is drawn as, in each language: a test that only looks for a raw key would pass over it. */
export const UNAVAILABLE_WORDS = ["zh", "en", "ja"].map(locale => catalogBoardText.pack(locale)!.messages["common.text.unavailable"] as string);
