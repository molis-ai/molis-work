import type { RunView } from "../../plugins/native/coding/src/browser/main/shapes.js";
import { createRoundReading, type ReadContext } from "../../plugins/native/coding/src/page/round-reading.js";
import { codingTimelineWords } from "../../plugins/native/coding/src/page/timeline-words.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./page-text-packs.js";
import { CONTEXT } from "./coding-round-data.js";
export { command, ended, round, step, wrote, type Step } from "./coding-round-data.js";

/** Reads with the shipped words of a language, or does something else in it. */
export const inWords = <T>(locale: "zh" | "en" | "ja", job: (reading: ReturnType<typeof createRoundReading>) => T): T => {
  const packs = ["workbench", "coding"].map(owner => shippedPagePack(owner, locale));
  return withPagePacks(locale, packs, () => job(createRoundReading(codingTimelineWords(pageTextForPacks(locale, packs)))));
};
export const readRound = (run: RunView, context: Partial<ReadContext> = {}, locale: "zh" | "en" | "ja" = "zh") => inWords(locale, reading => reading.read(run, { ...CONTEXT, ...context }));
export const drawRound = (run: RunView, context: Partial<ReadContext> = {}, locale: "zh" | "en" | "ja" = "zh") => inWords(locale, reading => reading.draw(run, { ...CONTEXT, ...context }));
/** The line in words, with what already did not come out beside them. */
export const line = (run: RunView, context: Partial<ReadContext> = {}) => { const line = readRound(run, context).process; return [line?.text ?? "", ...(line?.amiss ? [line.amiss] : [])].join(" · "); };
/** The rows under the answer: what was made, then the checks and what did not finish, as the person reads them. */
export const rows = (run: RunView, context: Partial<ReadContext> = {}) => {
  const { made, results, unsettled } = readRound(run, context);
  return { made: made.map(row => [row.verb, row.name, row.meta].filter(Boolean).join(" ")), results: results.map(row => [row.name, row.meta].filter(Boolean).join(" · ")), marks: results.map(row => row.mark), unsettled: unsettled.map(one => one.text) };
};
