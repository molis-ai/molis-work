import { randomUUID } from "node:crypto";
import {
  acceptanceErrors,
  type AcceptanceAttachRequest,
  type AcceptanceDecideRequest,
  type AcceptanceDeliverRequest,
  type AcceptanceEvidenceRef,
  type AcceptanceGap,
  type AcceptanceReadRequest,
  type AcceptanceReadResult,
  type AcceptanceReportInput,
  type AcceptanceReportRequest,
  type AcceptanceSetRequest,
  type AcceptanceSubject,
  type AcceptanceView,
  type AcceptanceWithdrawRequest,
} from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { mergeLine, mergeLines } from "@molis-ai/molis-work-plugin-sdk";
import type { SqliteBaselineDatabase } from "@molis-ai/molis-work-storage";
import { AcceptanceStore, acceptanceView, attachedTo, currentRequirements, standsOn, type DecisionVoucher, type DeliveryRow } from "./store.js";

export { ACCEPTANCE_JOURNAL, ACCEPTANCE_SCHEMA_SQL, acceptanceReplica, acceptanceSyncKey } from "./replica.js";
export { acceptanceRequirementTarget, projectDecisionVoucher } from "./voucher.js";
export { acceptanceView, type DecisionVoucher } from "./store.js";

// ── service.ts ──

/** Who is calling, as the Host established it: never read from an action's input. `session` is a session the Host itself bound. */
export interface AcceptanceCaller { project_id: string; actor_id: string; person: boolean; session: string | null }

/** What the platform can look up about cited evidence, asked as the caller. A lookup that fails is evidence that could not be read. */
export interface AcceptanceEvidencePorts {
  /** Whether this exact version is in the 成果库 for the caller to read. */
  artifactReadable(reference: ArtifactReference): Promise<boolean>;
  /** The Agent Host's own record of commands in one round of the caller's own session; "none" when that session has no such round. */
  checkRun(runId: string, callIds: readonly string[]): Promise<{ commands: ReadonlyArray<{ call_id: string; recorded: boolean; exit_code: number | null; timed_out: boolean; cancelled: boolean; changed_after: boolean }> } | "none">;
  /** The call was cancelled: a failed lookup is then the cancellation, not unreadable evidence. */
  stopped(): boolean;
  /** Re-checks caller authority after async evidence lookups, immediately before committing to SQLite. */
  beforeCommit?(): Promise<void>;
  /** Synchronous authority fence checked inside the SQLite transaction and when a lookup throws due to caller revocation. */
  assertCurrent?(): void;
}

/** The rest of a competing edit stays available in the append-only requirement history (decision 88 D6). */
function mergeStatement(base: string, mine: string, theirs: string): string {
  const line = mergeLine({ base, mine, theirs });
  if (line.other === null) return line.text;
  const merged = mergeLines({ base, mine, theirs });
  return merged.coarse || merged.marks.length ? mine : merged.text.trim() || mine;
}

const clean = (value: string | undefined) => { const text = value?.trim(); return text ? text : null; };
const sameSubject = (a: AcceptanceSubject["subject"], b: AcceptanceSubject["subject"]) => a.kind === b.kind && a.id === b.id;

function assertActive(ports: AcceptanceEvidencePorts, message: string): void {
  if (ports.stopped()) throw new ActionError("actions.cancelled", message, { text_key: "common.error.cancelled" });
  ports.assertCurrent?.();
}

/**
 * Checks any cited evidence references factually without assigning or downgrading evidence tiers (D-35):
 * reports with no cited evidence are recorded truthfully with `gap: null`; cited artifacts or command receipts
 * are looked up and record a factual gap only when unreadable, missing, failed, or mismatched.
 */
async function checkCitedEvidence(report: AcceptanceReportInput, delivery: DeliveryRow, caller: AcceptanceCaller, ports: AcceptanceEvidencePorts): Promise<AcceptanceGap | null> {
  const evidence = report.evidence ?? [];
  if (!evidence.length) return null;
  const lookup = async <T>(read: () => Promise<T>): Promise<T | "unreadable"> => {
    try { return await read(); } catch (error) {
      if (ports.stopped()) throw error;
      ports.assertCurrent?.();
      return "unreadable";
    }
  };
  for (const reference of evidence) {
    if (reference.kind === "artifact_version" && await lookup(() => ports.artifactReadable({ version_uuid: reference.version_uuid })) !== true) return "evidence_unreadable";
  }
  const receipts = evidence.flatMap(reference => reference.kind === "command_receipt" ? [reference] : []);
  if (!receipts.length) return null;
  if (!caller.session) return "evidence_missing";
  if (!delivery.made_in_run || delivery.made_in_session !== caller.session || receipts.some(reference => reference.run_id !== delivery.made_in_run)) return "wrong_object";
  const pending = new Set(receipts.map(reference => reference.call_id));
  const run = await lookup(() => ports.checkRun(delivery.made_in_run!, [...pending].sort()));
  if (run === "unreadable") return "evidence_unreadable";
  if (run === "none") return "wrong_object";
  if (run.commands.some(command => !command.recorded || !pending.delete(command.call_id)) || pending.size) return "evidence_missing";
  if (run.commands.some(command => command.exit_code !== 0 || command.timed_out || command.cancelled)) return "check_failed";
  if (run.commands.some(command => command.changed_after)) return "wrong_object";
  return null;
}

/**
 * Requirements, deliveries, checks and the person's decisions for the objects of a project (specs/proactive-assistant §7.3.1). Every
 * operation is scoped to the caller's project; nothing here knows which plugin an object belongs to beyond the name it is filed under.
 */
class AcceptanceService {
  constructor(private readonly store: AcceptanceStore, private readonly now: () => string = () => new Date().toISOString(), private readonly vouched?: DecisionVoucher) {}

  /** The caller's project is the library's: a call made in one project never reads or writes another's record. */
  private scoped(caller: AcceptanceCaller): void {
    if (caller.project_id !== this.store.projectId) throw acceptanceErrors.scope("Acceptance project does not match the caller", { key: "common.error.invalid" });
  }

  private subject(input: AcceptanceSubject): AcceptanceSubject {
    const subject = { provider_id: input.provider_id.trim(), subject: { kind: input.subject.kind.trim(), id: input.subject.id.trim() } };
    if (!subject.provider_id || !subject.subject.kind || !subject.subject.id) throw acceptanceErrors.scope("Missing acceptance provider or subject identity", { key: "common.error.invalid" });
    return subject;
  }
  private view(caller: AcceptanceCaller, subject: AcceptanceSubject): AcceptanceView {
    this.scoped(caller);
    const subjectNo = this.store.subjectNo(subject, null);
    return acceptanceView(subject, subjectNo === null ? { requirements: [], deliveries: [], checks: [], decisions: [], evidence: [] } : this.store.rows(subjectNo), this.vouched);
  }
  private known(caller: AcceptanceCaller, subject: AcceptanceSubject): number {
    this.scoped(caller);
    const subjectNo = this.store.subjectNo(subject, null);
    if (subjectNo === null) throw acceptanceErrors.subject_unknown("No requirements recorded for this subject", { key: "workbench.acceptance.error.no-requirements" });
    return subjectNo;
  }

  /** Every object asked for, out of the one open store, in the order asked. */
  read(caller: AcceptanceCaller, request: AcceptanceReadRequest): AcceptanceReadResult { return { views: request.subjects.map(subject => this.view(caller, this.subject(subject))) }; }

  /**
   * The list as it should stand. A requirement whose words or whose need of the person changed gets its next version, and what was
   * checked and decided for the earlier one stops counting; one no longer listed is withdrawn. Once something was delivered only the
   * person changes what was asked: an executor cannot move the bar it is measured against (PWA-146).
   */
  set(caller: AcceptanceCaller, request: AcceptanceSetRequest, assertCurrent?: () => void): AcceptanceView {
    const subject = this.subject(request.subject), at = this.now();
    const listed = request.requirements.map(item => ({ requirement_id: item.id.trim(), statement: item.statement.trim(), expected: clean(item.expected), part: clean(item.part), requires_person: item.requires_person === true }));
    if (listed.some(item => !item.requirement_id || !item.statement) || new Set(listed.map(item => item.requirement_id)).size !== listed.length) throw acceptanceErrors.invalid("Each requirement needs a unique identifier and a statement", { key: "workbench.acceptance.error.requirements-invalid" });
    this.store.write(() => {
      assertCurrent?.();
      this.scoped(caller);
      const subjectNo = this.store.subjectNo(subject, { at })!, rows = this.store.rows(subjectNo);
      // The initial set commits as a unit. Any history (including withdrawals) means it already happened.
      if (request.initialize_only && rows.requirements.length) return;
      if (rows.deliveries.length && !caller.person) throw acceptanceErrors.requirements_fixed("Only the person may edit requirements after delivery", { key: "workbench.acceptance.error.requirements-fixed" });
      const latest = new Map(rows.requirements.map(row => [row.requirement_id, row]));
      let nextPosition = rows.requirements.reduce((n, row) => Math.max(n, row.position + 1), 0);
      listed.forEach((incoming, offset) => {
        const last = latest.get(incoming.requirement_id), observed = request.requirements[offset]!.base_version;
        let item = incoming;
        if (observed !== undefined) {
          if (!last || last.withdrawn) throw acceptanceErrors.selection_changed("Requirement removed while editing", { key: "workbench.acceptance.error.edit-withdrawn" });
          if (observed !== last.version) {
            const base = rows.requirements.find(row => row.requirement_id === incoming.requirement_id && row.version === observed && !row.withdrawn);
            if (!base) throw acceptanceErrors.invalid("Unknown requirement edit baseline", { key: "workbench.acceptance.error.edit-base" });
            item = {
              ...incoming,
              statement: mergeStatement(base.statement, incoming.statement, last.statement),
              expected: incoming.expected === base.expected ? last.expected : incoming.expected,
              part: incoming.part === base.part ? last.part : incoming.part,
              requires_person: incoming.requires_person === base.requires_person ? last.requires_person : incoming.requires_person,
            };
          }
        }
        const position = request.merge ? last?.position ?? nextPosition++ : offset;
        const same = last && !last.withdrawn && last.statement === item.statement && last.expected === item.expected && last.part === item.part && last.requires_person === item.requires_person;
        if (!same) this.store.addRequirement(subjectNo, { ...item, version: (last?.version ?? 0) + 1, withdrawn: false, position, by_person: caller.person, created_at: at }, caller.actor_id);
      });
      if (!request.merge) for (const last of currentRequirements(rows.requirements)) {
        if (!listed.some(item => item.requirement_id === last.requirement_id)) this.store.addRequirement(subjectNo, { ...last, version: last.version + 1, withdrawn: true, by_person: caller.person, created_at: at }, caller.actor_id);
      }
    });
    return this.view(caller, subject);
  }

  /**
   * One more delivered version. The first touches every requirement; a later one must say which it touched, and only those go back
   * to "not yet checked or decided" — the rest keep what was found and decided on the version they stand on. Delivering satisfies
   * nothing (PWA-146). `made_in` is kept only when the Agent Host confirms the round is one of the caller's own session.
   */
  async deliver(caller: AcceptanceCaller, request: AcceptanceDeliverRequest, ports: AcceptanceEvidencePorts): Promise<AcceptanceView> {
    const subject = this.subject(request.subject), version = request.version.trim(), at = this.now();
    if (!version) throw acceptanceErrors.invalid("Missing delivery version", { key: "workbench.acceptance.error.version-required" });
    let madeIn: string | null = null;
    if (request.made_in && caller.session) {
      try { if (await ports.checkRun(request.made_in.run_id, []) !== "none") madeIn = request.made_in.run_id; } catch (error) {
        if (ports.stopped()) throw error;
        ports.assertCurrent?.();
      }
    }
    if (ports.beforeCommit) await ports.beforeCommit();
    assertActive(ports, "Delivery cancelled");
    this.store.write(() => {
      assertActive(ports, "Delivery cancelled");
      const subjectNo = this.known(caller, subject), rows = this.store.rows(subjectNo), last = rows.deliveries.at(-1);
      if (rows.deliveries.some(item => item.version === version)) throw acceptanceErrors.invalid("Version already delivered", { key: "workbench.acceptance.error.already-delivered" });
      const ids = new Set(currentRequirements(rows.requirements).map(row => row.requirement_id));
      let touches: string[] = [...ids];
      if (last) {
        if (!request.touches) throw acceptanceErrors.invalid("Redelivery lacks the list of affected requirements", { key: "workbench.acceptance.error.changes-required" });
        touches = [...new Set(request.touches.map(id => id.trim()))];
        const unknown = touches.find(id => !ids.has(id));
        if (unknown !== undefined) throw acceptanceErrors.requirement_unknown("Delivery refers to an unknown requirement", { key: "workbench.acceptance.error.requirement-missing" }, { requirement_id: unknown });
      }
      this.store.addDelivery(subjectNo, { round: (last?.round ?? 0) + 1, version, summary: clean(request.summary), touches, made_in_session: madeIn ? caller.session : null, made_in_run: madeIn, delivered_at: at }, caller.actor_id);
    });
    return this.view(caller, subject);
  }

  /**
   * A check of each named requirement, saved whatever it is worth. Evidence of another object or of a version that was never
   * delivered is saved as "wrong object", evidence of a delivered version the requirement no longer stands on as "out of date";
   * otherwise the platform weighs what is cited. Only a report with nothing to weigh against (nothing delivered yet, an unknown
   * requirement) is refused.
   */
  async report(caller: AcceptanceCaller, request: AcceptanceReportRequest, ports: AcceptanceEvidencePorts): Promise<AcceptanceView> {
    const subject = this.subject(request.subject), at = this.now();
    const reports = request.reports.map(report => {
      if (!report.checked.version.trim() || !report.method.trim() || !report.observed.trim()) {
        throw acceptanceErrors.invalid("Missing checked version, method or observations", { key: "workbench.acceptance.error.report-incomplete" });
      }
      const evidence = (report.evidence ?? []).map((ref): AcceptanceEvidenceRef => {
        if (ref.kind !== "artifact_version") return ref;
        if (!isUuid(ref.version_uuid)) throw acceptanceErrors.invalid("Invalid artifact version UUID in evidence", { key: "common.error.invalid" });
        return { kind: ref.kind, version_uuid: ref.version_uuid };
      });
      return { ...report, evidence };
    });
    const before = this.store.rows(this.known(caller, subject));
    if (!before.deliveries.length) throw acceptanceErrors.version_unknown("No delivery to check", { key: "workbench.acceptance.error.no-delivery" });
    // `undefined`: not this object, or not a version that was ever delivered — recorded as `wrong_object`.
    const assessed = currentRequirements(before.requirements);
    const citedGaps: Array<AcceptanceGap | null | undefined> = [];
    // Several requirements citing the same version or the same commands of the same round ask once (EVD-16): a report is one reading.
    const once = <T,>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>) => {
      const hit = cache.get(key) ?? read();
      cache.set(key, hit);
      return hit;
    };
    const readable = new Map<string, Promise<boolean>>();
    const runs = new Map<string, ReturnType<AcceptanceEvidencePorts["checkRun"]>>();
    const asked: AcceptanceEvidencePorts = { ...ports,
      artifactReadable: reference => once(readable, reference.version_uuid, () => ports.artifactReadable(reference)),
      checkRun: (runId, callIds) => once(runs, JSON.stringify([runId, callIds]), () => ports.checkRun(runId, callIds)) };
    for (const report of reports) {
      const delivery = before.deliveries.find(item => item.version === report.checked.version.trim());
      citedGaps.push(!delivery || (report.checked.subject && !sameSubject(report.checked.subject, subject.subject)) ? undefined : await checkCitedEvidence(report, delivery, caller, asked));
    }
    if (ports.beforeCommit) await ports.beforeCommit();
    assertActive(ports, "Acceptance report cancelled");
    this.store.write(() => {
      assertActive(ports, "Acceptance report cancelled");
      const subjectNo = this.known(caller, subject), rows = this.store.rows(subjectNo);
      reports.forEach((report, index) => {
        const requirement = assessed.find(row => row.requirement_id === report.requirement_id.trim());
        if (!requirement) throw acceptanceErrors.requirement_unknown("Report refers to an unknown requirement", { key: "workbench.acceptance.error.requirement-missing" }, { requirement_id: report.requirement_id });
        const stands = standsOn(rows.deliveries, requirement.requirement_id)!, checked = report.checked.version.trim(), cited = citedGaps[index];
        // Evidence of a delivered version the requirement does not stand on is marked stale rather than applied to the current delivery.
        const gap: AcceptanceGap | null = cited === undefined ? "wrong_object" : checked !== stands.version ? "evidence_stale" : cited;
        const round = gap === "wrong_object" || gap === "evidence_stale" ? stands.round : rows.deliveries.at(-1)!.round;
        this.store.addCheck(subjectNo, { requirement_id: requirement.requirement_id, requirement_version: requirement.version, round, kind: report.kind ?? "engineering", verdict: report.verdict,
          gap, checked_version: checked, method: report.method.trim(), observed: report.observed.trim(), evidence: report.evidence, reported_by: caller.actor_id, reported_at: at },
        { session: caller.session, actor_id: caller.actor_id });
      });
    });
    return this.view(caller, subject);
  }

  /**
   * One exact version put beside a requirement by the person, to look at when they decide. It is no check and no decision: the requirement
   * stands as before, delivered or not. The same version twice, or the same call again, adds nothing.
   */
  attach(caller: AcceptanceCaller, request: Omit<AcceptanceAttachRequest, "object"> & { version_uuid: string; title: string }, assertCurrent?: () => void): AcceptanceView {
    if (!caller.person) throw acceptanceErrors.person_only("Only the person may attach evidence", { key: "workbench.acceptance.error.person-evidence" });
    const subject = this.subject(request.subject), at = this.now(), title = request.title.trim();
    if (!isUuid(request.evidence_id) || !isUuid(request.version_uuid) || !title) throw acceptanceErrors.invalid("Evidence needs an id, an exact version and its title", { key: "common.error.invalid" });
    return this.store.write(() => {
      assertCurrent?.();
      const subjectNo = this.known(caller, subject), rows = this.store.rows(subjectNo);
      const requirement = currentRequirements(rows.requirements).find(row => row.requirement_id === request.requirement.id);
      if (!requirement || requirement.version !== request.requirement.version) throw acceptanceErrors.selection_changed("Requirement changed since it was shown", { key: "workbench.acceptance.error.requirement-changed" }, { requirement_id: request.requirement.id });
      const used = rows.evidence.find(row => row.evidence_id === request.evidence_id);
      if (used && (used.requirement_id !== requirement.requirement_id || used.requirement_version !== requirement.version || used.version_uuid !== request.version_uuid)) throw acceptanceErrors.invalid("Evidence id already in use", { key: "common.error.invalid" });
      if (!used && !attachedTo(rows.evidence, requirement).some(row => row.version_uuid === request.version_uuid)) {
        this.store.addEvidence(subjectNo, { evidence_id: request.evidence_id, requirement_id: requirement.requirement_id, requirement_version: requirement.version, round: rows.deliveries.at(-1)?.round ?? 0,
          version_uuid: request.version_uuid, title, withdrawn: false, recorded_at: at }, caller.actor_id);
      }
      return this.view(caller, subject);
    });
  }

  /** Takes one off again; the record keeps that it was there. */
  withdraw(caller: AcceptanceCaller, request: AcceptanceWithdrawRequest, assertCurrent?: () => void): AcceptanceView {
    if (!caller.person) throw acceptanceErrors.person_only("Only the person may take evidence off", { key: "workbench.acceptance.error.person-evidence" });
    const subject = this.subject(request.subject), at = this.now();
    return this.store.write(() => {
      assertCurrent?.();
      const subjectNo = this.known(caller, subject), { evidence } = this.store.rows(subjectNo), mine = evidence.filter(row => row.evidence_id === request.evidence_id);
      if (!mine.length) throw acceptanceErrors.evidence_unknown("No such evidence on this subject", { key: "workbench.acceptance.error.evidence-missing" });
      if (!mine.some(row => row.withdrawn)) this.store.addEvidence(subjectNo, { ...mine[0]!, withdrawn: true, recorded_at: at }, caller.actor_id);
      return this.view(caller, subject);
    });
  }

  /**
   * The person's selection, applied as it was frozen or not at all: the delivery being looked at must still be the current one and
   * every listed requirement still at the version shown. Each accepted or returned requirement is recorded against the delivery it
   * stands on, under one decision id; requirements not listed are untouched. Only the person's own call reaches here.
   */
  decide(caller: AcceptanceCaller, request: AcceptanceDecideRequest, decisionId: string = randomUUID(), beforeCommit?: () => void): AcceptanceView {
    if (!caller.person) throw acceptanceErrors.scope("Only the person can accept or return work", { key: "workbench.acceptance.error.person-only" });
    const subject = this.subject(request.subject), at = this.now();
    const items = [...request.accepts.map(item => ({ ...item, decision: "accepted" as const, note: null as string | null })), ...request.returns.map(item => ({ ...item, decision: "returned" as const, note: clean(item.note) }))];
    if (!items.length || new Set(items.map(item => item.id)).size !== items.length) throw acceptanceErrors.invalid("Acceptance requires a nonempty selection without duplicates", { key: "workbench.acceptance.error.selection-invalid" });
    return this.store.write(() => {
      const subjectNo = this.known(caller, subject), rows = this.store.rows(subjectNo), current = currentRequirements(rows.requirements), latest = rows.deliveries.at(-1);
      const prior = rows.decisions.filter(row => row.decision_id === decisionId);
      if (prior.length) {
        const expected = items.map(item => `${item.id}\u0000${item.version}\u0000${item.decision}\u0000${item.note ?? ""}`).sort();
        const actual = prior.map(row => `${row.requirement_id}\u0000${row.requirement_version}\u0000${row.decision}\u0000${row.note ?? ""}`).sort();
        const same = prior.length === items.length && prior.every(row => row.actor_id === caller.actor_id)
          && expected.every((entry, index) => entry === actual[index]);
        if (!same) throw acceptanceErrors.invalid("Decision ID already in use", { key: "common.error.invalid" });
      } else {
        if (!latest) throw acceptanceErrors.version_unknown("No delivery to accept", { key: "workbench.acceptance.error.no-delivery" });
        if (latest.version !== request.version.trim()) throw acceptanceErrors.selection_changed("Delivery changed after review", { key: "workbench.acceptance.error.version-changed" }, { version: latest.version });
        for (const item of items) {
          const requirement = current.find(row => row.requirement_id === item.id);
          if (!requirement || requirement.version !== item.version) throw acceptanceErrors.selection_changed("Requirement changed after review", { key: "workbench.acceptance.error.requirement-changed" }, { requirement_id: item.id });
          const stands = standsOn(rows.deliveries, requirement.requirement_id)!;
          this.store.addDecision(subjectNo, { decision_id: decisionId, requirement_id: requirement.requirement_id, requirement_version: requirement.version, stands_round: stands.round, version: stands.version,
            decision: item.decision, note: item.note, actor_id: caller.actor_id, decided_at: at });
        }
      }
      // The trusted-decision record goes in first: the view counts a decision only once its record is in this library (`vouched`).
      beforeCommit?.();
      return this.view(caller, subject);
    });
  }
}

export type { AcceptanceService };

/**
 * The service on one project's library (contract-design §10.2): the caller holds the connection and its transaction. `vouched` says
 * which trusted decisions this library holds the record of (the Host reads it from the project approvals); `now` is for tests.
 */
export function openAcceptance(db: SqliteBaselineDatabase, projectId: string, options: { now?: () => string; vouched?: DecisionVoucher } = {}): AcceptanceService {
  return new AcceptanceService(new AcceptanceStore(db, projectId), options.now, options.vouched);
}
