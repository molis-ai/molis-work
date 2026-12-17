import { createHash, randomUUID } from "node:crypto";
import type { WorkspaceFileQuery, WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AutomationCategory, AutomationGap, AutomationPreferenceInput, AutomationReport, AutomationReportSaveResult } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { scanProjectAutomation, type ScanDirectory, type ScanServiceHints } from "./scan.js";
import { matchProjectAutomation, openCandidates, type AutomationCandidate } from "./match.js";
import { evidenceKey, fitKey, modelAutomationFit, type AutomationFit, type AutomationFitPort, type AutomationFitQuestion } from "./fit.js";
import { changeAutomationPreference, readAutomationPreferences } from "./preferences.js";
import { reportDocument } from "./report-document.js";

export { AUTOMATION_PREFERENCES_FILE, AUTOMATION_PREFERENCES_PATH, forgetAutomationPreferences, hideAutomationSuggestions } from "./preferences.js";
export { AUTOMATION_OFFERS_FILE, AUTOMATION_OFFERS_PATH, changeOfferRecord, forgetAutomationOffers, offersQuiet, readOfferRecord, setOffersQuiet, type Adoption, type AdoptedSkill, type OfferRecord, type OfferedItem } from "./offers.js";
export type { AutomationCandidate } from "./match.js";
export type { ScanServiceHints } from "./scan.js";
export type { AutomationFitPort } from "./fit.js";

type Project = { readonly actor: string; readonly project: string; readonly incarnation: string };
type Control = { beforeEffect(): void | Promise<void>; assertCurrent(): void };
export interface AutomationScanPorts {
  readonly directories: readonly ScanDirectory[];
  readonly locale?: string;
  /** The request's cancel: it ends the wait for the text model's verdicts. */
  readonly signal?: AbortSignal;
  /** A look the person did not ask for (the Assistant's periodic look): a candidate whose last ask got no verdict is not asked again. */
  readonly background?: boolean;
  read(query: WorkspaceFileQuery): Promise<WorkspaceFileResult>;
  /** What can be suggested, and the services' declared project hints the scan looks for. */
  candidates(): Promise<{ rows: readonly AutomationCandidate[]; gaps: readonly AutomationGap[]; hints?: readonly ScanServiceHints[]; assertCurrent(): void }>;
  assertCurrent(): void;
}
type SavedReport = {
  readonly actor: string;
  readonly input: { readonly title: string; readonly markdown: string; readonly request_id: string };
  readonly offered: ReadonlyMap<string, string>;
  assertSource(): void;
};

/** Verdicts kept in memory, so a project looked at again is not asked about again (a restart asks once more); past this many the oldest goes. */
const MAX_FITS = 4096;
const notHeld = () => new ActionError("actions.conflict", "Recommendation report missing", { text_key: "workbench.automation.error.report-missing" });

export class AutomationRecommender {
  /** Each window can save its original report repeatedly (AUT-07). A new project incarnation or a service restart releases it. */
  readonly #reports = new Map<string, { incarnation: string; byToken: Map<string, SavedReport> }>();
  readonly #fits = new Map<string, AutomationFit>();
  /** Candidates (by the same key) whose last ask got no verdict; only a look the person asked for asks again. */
  readonly #unanswered = new Set<string>();
  /** The judge of whether a skill or role fits a project: the Home's text model, or null when none is set up (tests give their own). */
  constructor(private readonly home: string, private readonly fit: () => AutomationFitPort | null = () => modelAutomationFit(home)) {}

  async scan(subject: Project, ports: AutomationScanPorts, control: Control): Promise<AutomationReport> {
    const assertCurrent = () => { requireSynchronous(control.assertCurrent()); requireSynchronous(ports.assertCurrent()); };
    // The candidates first: the services among them say which files, dependencies and Git hosts point at them.
    const directory = await ports.candidates();
    const files = await scanProjectAutomation(ports.directories, ports.read, control.assertCurrent, directory.hints ?? []);
    const gaps = [...files.gaps, ...directory.gaps];
    let preferences: AutomationReport["preferences"];
    try { preferences = readAutomationPreferences(this.home, subject); }
    catch { preferences = null; gaps.push({ code: "preferences-unavailable" }); }
    const open = openCandidates(directory.rows, gaps, files.existing);
    const fits = await this.#judge(open, files, gaps, { signal: ports.signal, background: ports.background === true }, assertCurrent);
    const complete = matchProjectAutomation(files.evidence, open, fits);
    const filtered = new Set(preferences?.choices.map(item => item.id));
    const groups = complete.map(group => ({ ...group, suggestions: group.suggestions.filter(item => !filtered.has(item.id)) }));
    const save_token = randomUUID();
    assertCurrent(); directory.assertCurrent();
    const previous = this.#reports.get(subject.project);
    if (previous && previous.incarnation !== subject.incarnation) this.#reports.delete(subject.project);
    // Proactive scans never expose a save operation. They must not evict an open report.
    if (ports.background) return { groups, evidence: files.evidence, gaps, preferences, save_token };
    const reports = this.#reports.get(subject.project) ?? { incarnation: subject.incarnation, byToken: new Map<string, SavedReport>() };
    const offered = new Map([...complete.flatMap(group => group.suggestions), ...preferences?.choices ?? []].map(item => [item.id, item.title]));
    reports.byToken.set(save_token, { actor: subject.actor, offered,
      input: { ...reportDocument(groups, gaps, ports.locale), request_id: "automation-report:" + save_token },
      assertSource: ports.assertCurrent });
    this.#reports.set(subject.project, reports);
    return { groups, evidence: files.evidence, gaps, preferences, save_token };
  }

  async change(subject: Project, input: AutomationPreferenceInput, control: Control): Promise<NonNullable<AutomationReport["preferences"]>> {
    const held = this.#held(subject, input.save_token), title = held.offered.get(input.suggestion_id);
    if (!title) throw new ActionError("actions.input_invalid", "Suggestion not in this report", { text_key: "workbench.automation.error.wrong-report" });
    return changeAutomationPreference(this.home, subject, input, title, {
      beforeEffect: control.beforeEffect, assertCurrent: () => { this.#held(subject, input.save_token); requireSynchronous(control.assertCurrent()); },
    });
  }

  async save(subject: Project, token: string, control: Control, create: (input: SavedReport["input"], control: Control) => Promise<AutomationReportSaveResult>) {
    const held = this.#held(subject, token);
    const assertCurrent = () => {
      this.#held(subject, token);
      requireSynchronous(control.assertCurrent());
      requireSynchronous(held.assertSource());
    };
    assertCurrent();
    return create(held.input, { beforeEffect: control.beforeEffect, assertCurrent });
  }

  /**
   * The text model's verdict on each open skill and role for this project's evidence, from memory when the same candidate (its words)
   * was judged against the same evidence with the same instruction and reply language. With no model, or a call that fails, the
   * candidates not judged before are not suggested and the report says so (`judgment-unavailable`); there is no other way to match them.
   */
  async #judge(candidates: readonly AutomationCandidate[], { evidence, dependencies, projectDocuments }: Omit<AutomationFitQuestion, "candidates">, gaps: AutomationGap[],
    { signal, background }: { signal: AbortSignal | undefined; background: boolean }, assertCurrent: () => void): Promise<ReadonlyMap<string, AutomationFit>> {
    const judged = candidates.filter(candidate => candidate.purpose);
    const fits = new Map<string, AutomationFit>();
    if (!judged.length || !evidence.length) return fits;
    const unjudged = (rows: readonly AutomationCandidate[]) => {
      for (const category of new Set<AutomationCategory>(rows.map(row => row.category))) {
        if (!gaps.some(gap => gap.code === "judgment-unavailable" && gap.category === category)) gaps.push({ code: "judgment-unavailable", category });
      }
    };
    const port = this.fit();
    if (!port) { unjudged(judged); return fits; }
    const project = createHash("sha256").update(JSON.stringify(evidence.map(entry => {
      const key = evidenceKey(entry);
      return [entry.workspace_id, entry.workspace, entry.path, dependencies.get(key), projectDocuments.get(key)];
    }))).digest("hex");
    const wording = port.wording();
    const memoryKey = (candidate: AutomationCandidate) => createHash("sha256")
      .update(JSON.stringify([fitKey(candidate), candidate.title, candidate.purpose, project, wording])).digest("hex");
    const ask: AutomationCandidate[] = [], skipped: AutomationCandidate[] = [];
    for (const candidate of judged) {
      const known = this.#fits.get(memoryKey(candidate));
      if (known) fits.set(fitKey(candidate), known);
      else if (background && this.#unanswered.has(memoryKey(candidate))) skipped.push(candidate);
      else ask.push(candidate);
    }
    unjudged(skipped);
    if (!ask.length) return fits;
    const remember = (key: string) => { if (this.#unanswered.size >= MAX_FITS) this.#unanswered.delete(this.#unanswered.values().next().value!); this.#unanswered.add(key); };
    let refused: unknown;
    try {
      const answered = await port.judge({ candidates: ask, evidence, dependencies, projectDocuments }, { ...signal ? { signal } : {},
        beforeDispatch: () => { try { assertCurrent(); } catch (error) { refused = error; throw error; } } });
      for (const candidate of ask) {
        const verdict = answered.get(fitKey(candidate));
        if (!verdict) { remember(memoryKey(candidate)); unjudged([candidate]); continue; }
        this.#unanswered.delete(memoryKey(candidate));
        if (this.#fits.size >= MAX_FITS) this.#fits.delete(this.#fits.keys().next().value!);
        this.#fits.set(memoryKey(candidate), verdict);
        fits.set(fitKey(candidate), verdict);
      }
    } catch (error) {
      // The project changing, or the person cancelling, ends the scan; any other failure only leaves these candidates unjudged.
      if (refused !== undefined || signal?.aborted) throw refused ?? error;
      for (const candidate of ask) remember(memoryKey(candidate));
      unjudged(ask);
    }
    return fits;
  }

  #held(subject: Project, token: string): SavedReport {
    const reports = this.#reports.get(subject.project);
    const held = reports?.incarnation === subject.incarnation ? reports.byToken.get(token) : undefined;
    if (!held || held.actor !== subject.actor) throw notHeld();
    return held;
  }
}
