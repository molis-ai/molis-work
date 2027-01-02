import { randomUUID } from "node:crypto";
import { fencedMaterials, fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  AUTOMATION_CATEGORIES, type AutomationCategory, type AutomationEvidence, type AutomationGap,
  type AutomationNext, type AutomationReport, type AutomationSuggestion,
} from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { isRecord, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { preparePrompt, promptFingerprint, promptRequest } from "../agent-definitions/instructions.js";
import { AUTOMATION_FIT } from "../agent-definitions/system-prompts.js";
import { hostTextGeneration, type HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { modelRoundLocale } from "../product-home.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

export interface AutomationCandidate {
  readonly category: AutomationCategory;
  readonly key: string;
  readonly title: string;
  /** A connection's service: matched by the files that hit its declared `project_hints`. */
  readonly service?: string;
  /** A check's folder and the file that names its command: it stands on that file and on nothing the model says. */
  readonly named_in?: Pick<AutomationEvidence, "workspace_id" | "path">;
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

/** The text model's verdict on the fit and existing setup of one skill or role for one project. */
export interface AutomationFit {
  readonly fits: boolean;
  readonly already_configured: boolean;
  readonly confidence: "high" | "medium";
  readonly reason: string;
  /** The cited evidence entries, by `evidenceKey`. */
  readonly evidence: readonly string[];
}
export interface AutomationFitQuestion {
  readonly candidates: readonly AutomationCandidate[];
  readonly evidence: readonly AutomationEvidence[];
  /** The dependency names each manifest among the evidence declares, by `evidenceKey`. */
  readonly dependencies: ReadonlyMap<string, readonly string[]>;
  /** Screened project instruction/rule files derived from EXTERNAL_TOOLS, by `evidenceKey`. */
  readonly projectDocuments: ReadonlyMap<string, string>;
}
export interface AutomationFitPort {
  /** Changes when the verdicts would be worded or judged differently: the person's edit of the instruction, or the reply language. */
  wording(): string;
  /** Verdicts by `fitKey`; a candidate the model did not answer for is absent. */
  judge(question: AutomationFitQuestion, request: { signal?: AbortSignal; beforeDispatch(): void }): Promise<ReadonlyMap<string, AutomationFit>>;
}

export const evidenceKey = (entry: Pick<AutomationEvidence, "workspace_id" | "path">) => JSON.stringify([entry.workspace_id, entry.path]);
export const fitKey = (candidate: Pick<AutomationCandidate, "category" | "key">) => JSON.stringify([candidate.category, candidate.key]);
export const fencedProjectDocument = (text: string) => fencedMaterials({ text }, `PROJECT_DOCUMENT_${randomUUID().replaceAll("-", "")}`);
const fencedProjectDocumentMaterial = (text: string) => fencedMaterialText({ text }, `PROJECT_DOCUMENT_${randomUUID().replaceAll("-", "")}`);

const FIT_SCHEMA = { type: "object", properties: { verdicts: { type: "array", items: { type: "object", properties: {
  candidate: { type: "integer" }, fits: { type: "boolean" }, already_configured: { type: "boolean" }, confidence: { type: "string", enum: ["high", "medium"] },
  reason: { type: "string" }, evidence: { type: "array", items: { type: "integer" } },
}, required: ["candidate", "fits", "already_configured", "reason", "evidence"] } } }, required: ["verdicts"] } as const;

/** The verdicts an answer gives, read as far as it goes; anything that is not a verdict on a candidate asked about is left out. */
function readFitVerdicts(answer: unknown, question: AutomationFitQuestion): Map<string, AutomationFit> {
  const verdicts = new Map<string, AutomationFit>();
  const rows = isRecord(answer) && Array.isArray(answer.verdicts) ? answer.verdicts : [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.fits !== "boolean" || typeof row.already_configured !== "boolean" || !Number.isSafeInteger(row.candidate)) continue;
    const candidate = question.candidates[row.candidate as number];
    if (!candidate || verdicts.has(fitKey(candidate))) continue;
    const cited = Array.isArray(row.evidence) ? row.evidence.flatMap(ref => {
      const entry = Number.isSafeInteger(ref) ? question.evidence[ref as number] : undefined;
      return entry ? [evidenceKey(entry)] : [];
    }) : [];
    if (row.fits && !row.already_configured && !cited.length) continue;
    verdicts.set(fitKey(candidate), { fits: row.fits, already_configured: row.already_configured, confidence: row.confidence === "high" ? "high" : "medium",
      reason: typeof row.reason === "string" ? row.reason.replace(/\s+/gu, " ").trim() : "", evidence: [...new Set(cited)] });
  }
  return verdicts;
}

/**
 * The model sees numbered evidence (folder, path, declared dependencies and project guidance files) and numbered candidates.
 * S-13: their text goes in the fixed untrusted data fence, outside system instructions and tool definitions.
 */
function fitMaterials({ candidates, evidence, dependencies, projectDocuments }: AutomationFitQuestion,
  projectDocument: (entry: AutomationEvidence, ref: number, text: string) => { text: string } | { material_id: string } = (_entry, _ref, text) => ({ text })) {
  return {
    project_evidence: evidence.map((entry, ref) => {
      const key = evidenceKey(entry), declared = dependencies.get(key), text = projectDocuments.get(key);
      return { ref, folder: entry.workspace, path: entry.path, ...(declared ? { dependencies: declared } : {}), ...(text === undefined ? {} : projectDocument(entry, ref, text)) };
    }),
    candidates: candidates.map((candidate, ref) => ({ ref, kind: candidate.category === "roles" ? "role" : "skill", name: candidate.title,
      description: candidate.purpose?.description ?? "", ...candidate.purpose?.when_to_use ? { when_to_use: candidate.purpose.when_to_use } : {} })),
  };
}

/** The Home's text model as the judge (`automation.fit`); null when no text model is set up. */
export function modelAutomationFit(home: string, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory: home })): AutomationFitPort | null {
  const generate = generation();
  if (!generate) return null;
  return {
    wording: () => JSON.stringify([promptFingerprint(home, AUTOMATION_FIT), modelRoundLocale(home)]),
    async judge(question, request) {
      const fence = `MATERIALS_${randomUUID().replaceAll("-", "")}`;
      const prompt = preparePrompt(home, { material_notice_offsets: [0], ...AUTOMATION_FIT, data: fencedMaterials(fitMaterials(question), fence) });
      const result = await generate(prompt.user, promptRequest(prompt, {
        structured: { name: "automation_fit", schema: FIT_SCHEMA }, maxOutputTokens: "model-window",
        ...(question.projectDocuments.size ? { onContextOverflow: () => {
          const text_materials: AgentOnDemandTextMaterial[] = [];
          const refs = fitMaterials(question, (entry, ref, text) => {
            const material_id = `project-document-${ref}`;
            text_materials.push({ material_id, title: entry.path, ...fencedProjectDocumentMaterial(text), delivery: "on-demand" });
            return { material_id };
          });
          return { prompt: fencedMaterials(refs, fence), text_materials };
        } } : {}),
        ...request.signal ? { signal: request.signal } : {}, beforeDispatch: () => request.beforeDispatch() }));
      // A withdrawn model or connection, or the person's cancel, drops the answer (C-09).
      result.validateResult();
      return readFitVerdicts(result.structured, question);
    },
  };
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
    if (candidate.named_in !== undefined) matches = [byKey.get(evidenceKey(candidate.named_in))].flatMap(entry => entry ?? []);
    else if (candidate.service !== undefined) matches = evidence.filter(entry => entry.hints?.some(hint => hint.service_id === candidate.service));
    else if (verdict?.fits && !verdict.already_configured) matches = verdict.evidence.flatMap(key => byKey.get(key) ?? []);
    else continue;
    if (!matches.length) continue;
    const id = sha256Json([candidate.category, candidate.key, ...candidate.service ? [["service", candidate.service]] : []]);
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
      confidence: verdict ? verdict.confidence : candidate.named_in !== undefined || matches.length >= 2 ? "high" : "medium" });
    byCategory.set(category, group);
  }
  return AUTOMATION_CATEGORIES.map(category => ({ category, suggestions: (byCategory.get(category) ?? [])
    .sort((a, b) => Number(b.confidence === "high") - Number(a.confidence === "high") || b.evidence.length - a.evidence.length
      || a.title.localeCompare(b.title)).slice(0, 2) }));
}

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
  check: "workbench.automation-report.next.check",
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
