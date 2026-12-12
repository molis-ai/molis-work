import type { AutomationReport } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { readWorkbenchText } from "../ui-error-words.js";

const plain = (value: string) => value.replace(/[\r\n]/g, " ").replace(/[\\*_<>\x60\[\]#!]/g, "\\$&");

export function reportDocument(groups: AutomationReport["groups"], gaps: AutomationReport["gaps"], locale?: string) {
  const text = (key: string) => readWorkbenchText("workbench.automation-report." + key, locale);
  const sections = groups.filter(group => group.suggestions.length).map(group => [
    "## " + text("category." + group.category),
    ...group.suggestions.map(row => [
      "### " + plain(row.title), text("confidence." + row.confidence), plain(row.reason), plain(row.effect),
      "**" + text("requirements") + "**\n" + row.requirements.map(item => "- " + plain(item)).join("\n"),
      "**" + text("risk") + "**  " + plain(row.risk),
      "**" + text("evidence") + "**\n" + row.evidence.map(item => "- " + plain(item.workspace + " / " + item.path)).join("\n"),
      text("next." + row.next.kind),
    ].join("\n\n")),
  ].join("\n\n"));
  if (!sections.length) sections.push(text("empty"));
  if (gaps.length) sections.push(text("partial") + "\n\n" + gaps.map(gap => "- " + [
    text("gap." + gap.code), gap.category ? text("category." + gap.category) : "", gap.workspace ?? "", gap.path ?? "",
  ].filter(Boolean).map(plain).join(" · ")).join("\n"));
  return { title: text("title"), markdown: sections.join("\n\n") };
}
