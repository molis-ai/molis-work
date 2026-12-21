import type { AutomationReport } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

const plain = (value: string) => value.replace(/[\r\n]/g, " ").replace(/[\\*_<>\x60\[\]#!]/g, "\\$&");

const CATEGORY_KEYS = {
  hooks: "workbench.automation-report.category.hooks",
  skills: "workbench.automation-report.category.skills",
  connections: "workbench.automation-report.category.connections",
  roles: "workbench.automation-report.category.roles",
  commands: "workbench.automation-report.category.commands",
} as const;

const CONFIDENCE_KEYS = {
  high: "workbench.automation-report.confidence.high",
  medium: "workbench.automation-report.confidence.medium",
} as const;

const NEXT_KEYS = {
  skill: "workbench.automation-report.next.skill",
  connection: "workbench.automation-report.next.connection",
  role: "workbench.automation-report.next.role",
} as const;

const GAP_KEYS = {
  "no-workspace": "workbench.automation-report.gap.no-workspace",
  budget: "workbench.automation-report.gap.budget",
  "document-buffer": "workbench.automation-report.gap.document-buffer",
  unreadable: "workbench.automation-report.gap.unreadable",
  "directory-unavailable": "workbench.automation-report.gap.directory-unavailable",
  "preferences-unavailable": "workbench.automation-report.gap.preferences-unavailable",
  "judgment-unavailable": "workbench.automation-report.gap.judgment-unavailable",
} as const;

export function reportDocument(groups: AutomationReport["groups"], gaps: AutomationReport["gaps"], locale?: string) {
  const text = (key: string) => readWorkbenchText(key, locale);
  const sections = groups.filter(group => group.suggestions.length).map(group => [
    "## " + text(CATEGORY_KEYS[group.category]),
    ...group.suggestions.map(row => [
      "### " + plain(row.title), text(CONFIDENCE_KEYS[row.confidence]), plain(row.reason), plain(row.effect),
      "**" + text("workbench.automation-report.requirements") + "**\n" + row.requirements.map(item => "- " + plain(item)).join("\n"),
      "**" + text("workbench.automation-report.risk") + "**  " + plain(row.risk),
      "**" + text("workbench.automation-report.evidence") + "**\n" + row.evidence.map(item => "- " + plain(item.workspace + " / " + item.path)).join("\n"),
      text(NEXT_KEYS[row.next.kind]),
    ].join("\n\n")),
  ].join("\n\n"));
  if (!sections.length) sections.push(text("workbench.automation-report.empty"));
  if (gaps.length) sections.push(text("workbench.automation-report.partial") + "\n\n" + gaps.map(gap => "- " + [
    text(GAP_KEYS[gap.code]), gap.category ? text(CATEGORY_KEYS[gap.category]) : "", gap.workspace ?? "", gap.path ?? "",
  ].filter(Boolean).map(plain).join(" · ")).join("\n"));
  return { title: text("workbench.automation-report.title"), markdown: sections.join("\n\n") };
}
