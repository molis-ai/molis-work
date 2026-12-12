import { createHash } from "node:crypto";
import { AUTOMATION_CATEGORIES, type AutomationEvidence, type AutomationGap, type AutomationNext,
  type AutomationCategory, type AutomationSuggestion } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { evidenceKey, fitKey, type AutomationFit } from "./fit.js";

export interface AutomationCandidate {
  readonly category: AutomationCategory;
  readonly key: string;
  readonly title: string;
  /** A connection's service: matched by the files that hit its declared `project_hints`. */
  readonly service?: string;
  /** What a skill or role is for, as its owner wrote it: the text model judges from this whether it fits the project. */
  readonly purpose?: { readonly description: string; readonly when_to_use?: string };
  readonly existing?: boolean;
  readonly names?: readonly string[];
  readonly reason: string;
  readonly effect: string;
  readonly requirements: readonly string[];
  readonly risk: string;
  readonly next: AutomationNext;
}

/** Candidates still worth suggesting after checking active state, structured project declarations and directory availability. */
export function openCandidates(candidates: readonly AutomationCandidate[], gaps: readonly AutomationGap[], existing: ReadonlySet<string>) {
  return candidates.filter(candidate => !candidate.existing && !(candidate.names ?? [candidate.key]).some(name => existing.has(name.toLowerCase()))
    && !gaps.some(gap => gap.category === candidate.category && gap.code === "directory-unavailable"));
}

/**
 * A connection is matched by the project files that hit its service's declared hints; a skill or role by the text model's verdict on
 * this project (`fits`, keyed by `fitKey`), with the evidence the model cited and its one-line reason. A candidate without a verdict
 * (no model, or the model did not answer for it) is not suggested.
 */
export function matchProjectAutomation(evidence: readonly AutomationEvidence[], candidates: readonly AutomationCandidate[],
  fits: ReadonlyMap<string, AutomationFit>) {
  const byCategory = new Map<AutomationCategory, AutomationSuggestion[]>();
  const byKey = new Map(evidence.map(entry => [evidenceKey(entry), entry]));
  for (const candidate of candidates) {
    const verdict = candidate.service === undefined ? fits.get(fitKey(candidate)) : undefined;
    let matches: readonly AutomationEvidence[];
    if (candidate.service !== undefined) matches = evidence.filter(entry => entry.hints?.some(hint => hint.service_id === candidate.service));
    else if (verdict?.fits && !verdict.already_configured) matches = verdict.evidence.flatMap(key => byKey.get(key) ?? []);
    else continue;
    if (candidate.service !== undefined && !matches.length) continue;
    const id = createHash("sha256").update(JSON.stringify([candidate.category, candidate.key, ...candidate.service ? [["service", candidate.service]] : []])).digest("hex");
    const group = byCategory.get(candidate.category) ?? [];
    if (group.some(item => item.id === id)) continue;
    const { category, title, effect, requirements, risk, next } = candidate;
    // A connection's evidence names only its own service's hints, not the other services the same file matched.
    const shown = matches.slice(0, 4).map(entry => {
      if (!entry.hints) return entry;
      const own = candidate.service === undefined ? [] : entry.hints.filter(hint => hint.service_id === candidate.service);
      const { hints: _all, ...rest } = entry;
      return own.length ? { ...rest, hints: own } : rest;
    });
    group.push({ id, category, title, reason: verdict?.reason || candidate.reason, effect, requirements, risk, next, evidence: shown,
      confidence: verdict ? verdict.confidence : matches.length >= 2 ? "high" : "medium" });
    byCategory.set(category, group);
  }
  return AUTOMATION_CATEGORIES.map(category => ({ category, suggestions: (byCategory.get(category) ?? [])
    .sort((a, b) => Number(b.confidence === "high") - Number(a.confidence === "high") || b.evidence.length - a.evidence.length
      || a.title.localeCompare(b.title)).slice(0, 2) }));
}
