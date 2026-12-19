import { bindPresentationOverviewHandler } from "@molis-ai/molis-work-plugin-sdk";
import { type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction,
  type PresentationDeclaration, type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import { RISK_READ } from "./actions.js";
import { RISK_KIND } from "./identity.js";
import { riskSeverity, type RiskRecord } from "./model.js";
import type { RiskStore } from "./store.js";

const values = definePresentationValuesAction("risk.presentation.values", [RISK_KIND], "风险显示字段", [...RISK_READ]);
const overview = definePresentationOverviewAction("risk.presentation.overview", "风险首页概况", [...RISK_READ]);
export const riskPresentationActions = [values, overview] as const;

/**
 * How a risk shows in rows, cards and the home page (batch 15 presentation): its status on the state ring, its seriousness in words.
 * The rings and the words are the page's (browser/parts.ts): a risk being mitigated spins, none asks for the person, and each state
 * reads as Risk's own word rather than the ring family's (an accepted risk is 「已接受」, not 「已暂停」).
 */
export const riskPresentation = {
  objects: [{
    kind: RISK_KIND,
    fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "severity", role: "summary" }, { key: "statement", role: "excerpt" },
      { key: "updated_at", role: "updated_at" }],
    status: { field: "status", map: { open: { ring: "idle", label: { key: "risk.status.open" } }, mitigating: { ring: "running", label: { key: "risk.status.mitigating" } },
      accepted: { ring: "paused", label: { key: "risk.status.accepted" } }, closed: { ring: "done", label: { key: "risk.status.closed" } } } },
    forms: { chip: { fields: ["title"] }, row: { fields: ["title", "status", "severity", "updated_at"] },
      card: { fields: ["title", "status", "severity", "statement", "updated_at"] }, peek: { fields: ["title", "status", "severity", "statement", "updated_at"] } },
    text: { lines: ["title", "status", "severity", "statement", "updated_at"] },
  }],
  overview: { capability_id: overview.capability_id },
} as const satisfies PresentationDeclaration;

const SEVERITY_KEYS = {
  high: "risk.presentation.severity-high",
  low: "risk.presentation.severity-low",
  medium: "risk.presentation.severity-medium",
} as const;

/** Which open risks to look at first: the most serious, then the most recently changed. */
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const firstToSee = (a: RiskRecord, b: RiskRecord) => SEVERITY_ORDER[riskSeverity(a)] - SEVERITY_ORDER[riskSeverity(b)]
  || b.updated_at.localeCompare(a.updated_at) || a.risk_id.localeCompare(b.risk_id);

export function createRiskPresentationHandlers(read: <T>(run: (store: RiskStore) => T) => T) {
  return [
    bindPresentationValuesHandler(values, (input) => read(store => ({ items: input.subjects.map((subject: ActionSubject): PresentationValueItem => {
      const risk = subject.kind === RISK_KIND ? store.find(subject.id) : null;
      if (!risk) return { subject, revision: "0", state: "deleted" };
      return { subject, revision: String(risk.revision), state: "ok", values: { title: risk.title, status: risk.status,
        severity: { key: SEVERITY_KEYS[riskSeverity(risk)] }, statement: risk.statement, updated_at: risk.updated_at } };
    }) }))),
    bindPresentationOverviewHandler(overview, 50, () => read(store => {
      const open = store.all().filter(risk => risk.status !== "closed").sort(firstToSee);
      return { summary: open.length ? { key: "risk.presentation.summary", args: [{ name: "count", kind: "number" as const, number: open.length }] } : { key: "risk.presentation.empty" },
        subjects: open.map(risk => ({ kind: RISK_KIND, id: risk.risk_id })), start: [] };
    })),
  ];
}
